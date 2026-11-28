import { Injectable, Logger, Optional, ServiceUnavailableException, UnprocessableEntityException, UnsupportedMediaTypeException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { join } from 'path';
import { sniffFileType } from './file-sniff';
import { putObject, S3Config } from './s3-client';
import { VirusScanner } from './virus-scanner';

export interface StoredFile {
  url: string;
  // The type detected from the file's bytes (never the client-declared one) — persist this, not
  // `file.mimetype`.
  contentType: string;
}

// 'video' (MP4/WebM) is accepted only by callers that ask for it — never by 'attachment'.
export type UploadKind = 'image' | 'attachment' | 'video';

export function resolveUploadsDir(): string {
  return process.env.UPLOADS_DIR || join(process.cwd(), 'uploads');
}

// Pluggable upload storage, selected by STORAGE_DRIVER: `local` (default — files under
// UPLOADS_DIR, served by main.ts at /uploads) or `s3` (any S3-compatible object store; see
// s3-client.ts). Every caller goes through `save()`, so drivers are swappable without touching
// call sites. See backend/src/storage/CLAUDE.md.
//
// Regardless of driver, `save()` identifies the file by its bytes and derives the stored key/
// extension from that — the client's filename and Content-Type are never trusted (see
// file-sniff.ts), and the key is always a fresh UUID so path traversal via the filename is
// impossible.
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly driver = (process.env.STORAGE_DRIVER || 'local').toLowerCase();
  private s3?: S3Config;

  // Optional so `new StorageService()` (unit tests, scripts) still works — it then never scans.
  constructor(@Optional() private readonly scanner?: VirusScanner) {
    if (this.driver === 's3') {
      const region = process.env.S3_REGION || 'auto';
      const forcePathStyle = (process.env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false';
      this.s3 = {
        endpoint: process.env.S3_ENDPOINT || `https://s3.${region}.amazonaws.com`,
        region,
        bucket: process.env.S3_BUCKET || '',
        accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
        forcePathStyle,
      };
      if (!this.s3.bucket || !this.s3.accessKeyId || !this.s3.secretAccessKey || !process.env.S3_PUBLIC_BASE_URL) {
        throw new Error('STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_PUBLIC_BASE_URL');
      }
    } else if (this.driver !== 'local') {
      throw new Error(`Unsupported STORAGE_DRIVER "${this.driver}" (use "local" or "s3")`);
    }
  }

  async save(buffer: Buffer, _originalName: string, kind: UploadKind = 'attachment'): Promise<StoredFile> {
    const sniffed = sniffFileType(buffer);
    const accepted =
      !!sniffed && (kind === 'image' ? sniffed.isImage : kind === 'video' ? !!sniffed.isVideo : !sniffed.isVideo);
    if (!sniffed || !accepted) {
      throw new UnsupportedMediaTypeException(
        kind === 'image'
          ? 'File is not a valid JPG, PNG, or WEBP image'
          : kind === 'video'
            ? 'File is not a valid MP4 or WebM video'
            : 'File is not a valid JPG, PNG, WEBP, PDF, or ZIP file',
      );
    }
    // Videos play inline (<video>); everything else that isn't an image downloads.
    const inline = sniffed.isImage || !!sniffed.isVideo;

    // ClamAV (virus-scanner.ts; off without CLAMAV_HOST). An infected file is never stored. If the
    // scanner can't answer, documents (PDF/ZIP — the files other people download and open) are
    // refused until it's back; photos and videos, which are only ever shown inline, go through
    // (logged) so a scanner restart doesn't block listings and avatars.
    const verdict = await this.scanner?.scan(buffer);
    if (verdict?.status === 'infected') {
      this.logger.warn(`Upload refused, malware signature "${verdict.signature}" (${sniffed.mime}, ${buffer.length} bytes)`);
      throw new UnprocessableEntityException('This file was flagged by the virus scanner and was not uploaded');
    }
    if (verdict?.status === 'unavailable' && !inline) {
      throw new ServiceUnavailableException('File scanning is temporarily unavailable. Please try again in a minute');
    }
    const filename = `${randomUUID()}${sniffed.ext}`;

    if (this.s3) {
      try {
        await putObject(this.s3, `uploads/${filename}`, buffer, {
          'content-type': sniffed.mime,
          'cache-control': 'public, max-age=31536000, immutable',
          ...(inline ? {} : { 'content-disposition': 'attachment' }),
        });
      } catch (err) {
        this.logger.error('Object storage upload failed', err as Error);
        throw new ServiceUnavailableException('File storage is temporarily unavailable');
      }
      const base = (process.env.S3_PUBLIC_BASE_URL as string).replace(/\/+$/, '');
      return { url: `${base}/uploads/${filename}`, contentType: sniffed.mime };
    }

    const dir = resolveUploadsDir();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, filename), buffer);
    const publicBaseUrl = (process.env.BACKEND_PUBLIC_URL || 'http://localhost:4000').replace(/\/+$/, '');
    return { url: `${publicBaseUrl}/uploads/${filename}`, contentType: sniffed.mime };
  }

  // Best-effort removal of a file this service stored (local driver only — S3 objects are left in
  // place). Only a UUID filename under /uploads/ is ever touched, so a stored URL can't point it
  // anywhere else.
  async remove(url: string | null | undefined): Promise<void> {
    if (!url || this.s3) return;
    const m = /\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5})$/.exec(url);
    if (!m) return;
    await unlink(join(resolveUploadsDir(), m[1])).catch(() => undefined);
  }
}
