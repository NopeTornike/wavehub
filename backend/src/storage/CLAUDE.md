# storage

## Purpose
File storage for everything a user uploads (listing images, order delivery files, dispute evidence,
tournament covers, coach intro videos). Every caller goes through `StorageService.save()`; the backend driver is chosen
by `STORAGE_DRIVER`.

## Key files
- `storage.service.ts` — `StorageService.save(buffer, originalName, kind = 'attachment')` →
  `{ url, contentType }`. `kind: 'image'` accepts only JPG/PNG/WEBP; `'attachment'` also accepts
  PDF/ZIP; `'video'` (2026-10-01, coach intro videos) accepts **only** MP4/WebM — and video is
  never accepted by `'attachment'`, so the existing upload routes can't be used to host video. Drivers:
  - **`local`** (default) — writes to `UPLOADS_DIR` (default `./uploads`; `/data/uploads` in the
    Docker image, a named volume) and returns `${BACKEND_PUBLIC_URL}/uploads/<name>`; `app.setup.ts`
    serves that directory at `/uploads`.
  - **`s3`** — any S3-compatible object store (AWS S3, Cloudflare R2, Backblaze B2, Hetzner, MinIO)
    via `s3-client.ts`: a ~100-line AWS SigV4 `PUT` over `fetch`, **no AWS SDK**. Objects go under
    `uploads/<uuid>.<ext>` with `Cache-Control: immutable` (and `Content-Disposition: attachment`
    for PDF/ZIP). Returns `${S3_PUBLIC_BASE_URL}/uploads/<name>` — reads never touch this server, so
    the bucket must be publicly readable (or fronted by a CDN). Env: `S3_ENDPOINT`, `S3_REGION`,
    `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_BASE_URL`,
    `S3_FORCE_PATH_STYLE` (default true; false = virtual-hosted style). The service throws at
    construction if the required ones are missing.
- `file-sniff.ts` — `sniffFileType(buffer)`: identifies JPEG/PNG/WEBP/PDF/ZIP by magic bytes, MP4 by
  its `ftyp` box + a known brand, WebM by the EBML header with a `webm` DocType.
- `s3-client.ts` — SigV4 signer (`signPutObject`, unit-tested) + `putObject`.
- `storage.service.ts` `remove(url)` — best-effort delete of a stored file (local driver, UUID names
  under `/uploads/` only; S3 objects are left).
- `video-compressor.ts` — `VideoCompressor.compress(buffer)` → small 720p MP4 or null (ffmpeg via
  `FFMPEG_PATH`, default `ffmpeg`; installed in `backend/Dockerfile`). Serial queue, 2 threads, 10-min
  kill; `idle()` for tests. Used for coach intro videos (`coaching/CLAUDE.md`).
- `virus-scanner.ts` — `VirusScanner.scan(buffer)` (null when off) → clean / infected / unavailable;
  `clamdScan` speaks clamd's INSTREAM protocol, never throws.
- `storage.module.ts` — exports `StorageService` and `VideoCompressor` (provides `VirusScanner`).
- `storage.spec.ts` — sniffing, local driver, path-traversal/disguised-file rejection, signer.

## Data model
None — files only. Callers persist the returned `url` (and `contentType`) in their own tables.

## Conventions & gotchas
- **Never trust the client's filename or Content-Type.** `save()` sniffs the bytes and derives both
  the extension and the stored content type from what it finds; the object name is always a fresh
  UUID, so `../` tricks in a filename are inert. A file that isn't a recognised type → HTTP 415.
  Before this, callers checked `file.mimetype` and kept `originalname`'s extension, so `evil.html`
  labelled `image/png` was stored and served as `text/html` from the API origin (stored XSS). Call
  sites still keep their own mimetype/size checks (cheap, give friendlier errors) but the sniff is
  the real gate. Callers persist `stored.contentType`, not `file.mimetype`.
- **Local files are served hardened** (`app.setup.ts`): `X-Content-Type-Options: nosniff`, a
  `Content-Security-Policy: default-src 'none'; sandbox`, immutable caching, and
  `Content-Disposition: attachment` for anything that isn't a jpg/png/webp/mp4/webm (videos are
  served inline so `<video>` can play them). Defence in depth on top
  of the sniff.
- **Local disk is single-server only**: it survives restarts (named volume, included in
  `scripts/backup.sh`) but not a server loss, and won't work with more than one backend instance.
  Use `s3` for anything else.
- **Body size limits** (owner decision 2026-10-03): multer per-route limits — 2 MB user photos
  (listing images, avatars/coach portraits, team logos), 5 MB staff game art/tournament covers, 8 MB banners, 20 MB order/dispute attachments, 25 MB coach
  intro videos (since 2026-11-06, compressed after upload) — + Caddy's 27 MB `request_body` cap. The frontend downscales
  photos over 2 MB in the browser before uploading (`frontend/lib/image-resize.ts`). Upload routes are also rate-limited (`common/throttle.ts` `UPLOAD_THROTTLE`).
- Uploading to S3 fails closed: a provider error is logged (status only) and the client gets a
  generic 503; nothing is recorded in the database.
- **Virus scanning (ClamAV, 2026-11-28)**: `save()` streams every file that passed the type sniff to
  clamd (`virus-scanner.ts`, INSTREAM over TCP, 30 s timeout) before storing it. Infected → **422**
  `This file was flagged by the virus scanner and was not uploaded` (logged with the signature, nothing
  stored). Scanner unreachable / timed out / clamd error → **PDF/ZIP refused with 503** (the files other
  people download and open), **images and videos let through** (logged; they are only shown inline, and a
  clamd restart shouldn't block listings and avatars). Off when `CLAMAV_HOST` is unset (dev, CI, e2e);
  production uses the compose `clamav` service (`clamav/clamav`, 3 GB cap, signatures in the
  `clamav_db` volume, refreshed by freshclam every 2 h). Tests: `virus-scanner.spec.ts` (protocol,
  against a fake clamd) and `test/virus-scan.e2e-spec.ts` (verdicts → HTTP, scan stubbed).
- Switching drivers later doesn't migrate existing files; old rows keep their old absolute URLs.

## Related modules
- `backend/src/listings/`, `orders/`, `disputes/`, `tournaments/`, `coaching/` — the callers.
- `backend/src/app.setup.ts` — serves `/uploads` for the local driver.
- `backend/src/config/production-config.ts` — validates the `s3` settings in production.

## Status
Local driver verified end to end in the e2e suite (real upload, disguised-html rejection, served
headers). The S3 driver's signer is unit-tested against the SigV4 spec (signing-key vector from
AWS's docs + a cross-check with an independent implementation) but **has never been run against a
real S3/R2/B2 endpoint** — do a real upload during launch verification.

## Moving to object storage (prepared, not switched on)
`move-uploads-to-s3.ts` (compiled to `dist/storage/move-uploads-to-s3.js`) copies `UPLOADS_DIR` to the
bucket under the s3 driver's keys and rewrites stored URLs in every text/varchar/jsonb/array column
from `BACKEND_PUBLIC_URL/uploads/` to `S3_PUBLIC_BASE_URL/uploads/`. Dry run by default; `--apply`
does it. Then set `STORAGE_DRIVER=s3` and restart. Needs the owner's bucket credentials.
