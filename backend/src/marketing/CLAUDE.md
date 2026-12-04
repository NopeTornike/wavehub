# marketing

## Purpose
Promo codes and homepage banners (SPECIFICATION.md §5.13 "Marketing" + "Content Management").

## Promo codes
- `promo-code.entity.ts`: `promo_codes` (code uppercase `^[A-Z0-9_-]{3,30}$`, `amountWaveCoin` 1–1000,
  `maxRedemptions` 1–100000, `redeemedCount`, optional `startsAt`/`expiresAt`, `active`, internal
  `note`, `assignedUserId`) and `promo_redemptions` (UNIQUE `promoCodeId,userId`). Migration
  `1784374000000-PromoCodesBanners`; `assignedUserId` from `1784397000000-PromoCodeAssignedUser`.
- **How limits work** (owner question 2026-11-14): every account can use a code once (the UNIQUE
  row); `maxRedemptions` caps how many accounts can use it in total (2–3 = the first 2–3 accounts);
  `assignedUserId` makes it **personal** — only that account can redeem it, everyone else gets the
  same 404 "not valid" as an unknown code, so sharing it is useless. Set by username
  (`assignedUsername` on create / PATCH, `''`/null clears; unknown username → 400). Admin → Promo
  codes has a "ვისთვის" field, a "random code" button and a "ვისთვის" action per row.
- A code adds **spendable credit**: `WalletService.creditPromo` writes a `promo_credit` ledger row. It is
  not an earning, so it never becomes withdrawable (`availableToWithdraw` only counts order/session
  releases). `test/flows.ts#assertConserved` counts `promo_credit` with admin adjustments.
- `POST promo-codes/redeem` — AuthGuard + VerifiedEmailGuard, 5/min per IP. One transaction locks the
  code row (the cap holds under bursts), inserts the redemption (UNIQUE → 409 on reuse), bumps the
  counter and credits the wallet. Unknown / inactive / outside-window / someone else's personal codes all answer the same 404
  "This code is not valid" so codes can't be probed.
- Admin (Super Admin only, audit-logged `promo_code.create|update`): `GET/POST admin/promo-codes`,
  `PATCH admin/promo-codes/:id` (`maxRedemptions` can't go below `redeemedCount`).

## Banners
- `banner.entity.ts`: `banners` (title, subtitle, `imageUrl`, `linkUrl`, `buttonLabel`, `active`,
  optional window, `sortOrder`). `linkUrl` must be a site path (`/coaching`) or `https://` URL
  (`BANNER_LINK`) — no `javascript:` or protocol-relative links.
- `GET banners` (public): active, in window, with an image, ≤10. Admin (Super Admin + Main
  Administrator, audit-logged `banner.*`): list/create/update/delete, `POST admin/banners/:id/image`
  (byte-sniffed image via `StorageService`, 8MB). A banner can't be published without an image.
- Frontend: `components/HomeBanners.tsx` on the homepage (renders nothing without banners),
  `pages/admin/banners.tsx`, `pages/admin/promo-codes.tsx`, `components/PromoCodeForm.tsx` (wallet).

## Tests
`test/marketing.e2e-spec.ts`.

## 2026-10-04 Promo code delete
`DELETE admin/promo-codes/:id` (Super Admin) removes a code **only while `redeemedCount = 0`** — the
condition is inside the DELETE, so a racing redemption turns it into a 409, never a lost record.
A used code is deactivated (`PATCH … {active:false}`) instead. Audited (`promo_code.delete`).

## 2026-10-07 Banner placements ("every banner editable from the CMS")
- `banners.placement` (migration `1784383000000-BannerPlacements`, CHECK-constrained, default
  `home_strip` so existing banners kept showing). Values are `BannerPlacement` in shared-types, with
  Georgian labels in `BANNER_PLACEMENT_LABELS`:
  - `home_hero` — replaces the home page's top marketplace cover. The built-in image stays while
    none is published; several rotate.
  - `home_strip` — the rotating strip above Coaching & Tournaments.
  - `marketplace_top`, `services_top`, `steam_top`, `coaching_top`, `tournaments_top` — a strip at
    the top of that page, rendering nothing until one is published.
- `GET banners?placement=` filters (validated enum; omitted = every placement). Create/update accept
  `placement`.
- Frontend:
  - `components/HomeBanners.tsx` takes `placement` and exports `useBanners(placement)` (the home
    hero uses it);
  - Admin → Banners has a placement select on create and per banner, and lists banners grouped by
    placement.
- Game covers/tiles stay in Admin → Games (`backend/src/listings/` game catalogue).
- Covered by `test/client-feedback.e2e-spec.ts` and `test/marketing.e2e-spec.ts`.

- **2026-10-07: banner text is optional.**
  - `title` may be empty (`CreateBannerDto.title` is `@IsOptional`, stored as `''`), so a banner
    can be a photo only.
  - The frontend draws the CTA button only when both `linkUrl` and `buttonLabel` are set. With a
    link and no button label, the whole banner is the link.
  - The home hero (`HeroBanner` in `pages/index.tsx`) lays text out left: title, subtitle, then
    the button.
  - Covered by `test/client-round-2.e2e-spec.ts`.

## 2026-10-24 Video banners
- `banners.videoUrl` (migration `1784386000000-BannerVideo`). `POST admin/banners/:id/video`
  (multipart `file`, byte-sniffed MP4/WebM via `StorageService` kind `'video'`, ≤20MB —
  `MAX_BANNER_VIDEO_BYTES`, kept under Caddy's 22MB body limit) and `DELETE admin/banners/:id/video`.
  Both content roles, `UPLOAD_THROTTLE`d, audit-logged (`banner.set_video` / `banner.clear_video`).
- A banner can be published with a photo **or** a video. Removing the video of a banner that has no
  photo also takes it offline (it would be empty).
- `PublicBanner.videoUrl`: the frontend plays it muted/inline with only a pause button, no photo
  behind it, and moves to the next slide when it ends (photos still rotate every 7s) — every
  placement (`components/BannerSlides.tsx`).
- e2e: `test/marketing.e2e-spec.ts` ("banner video").

## 2026-10-24 Banner label + featured coach (owner round 4, screenshot 02)
- Migration `1784388000000-BannerKickerCoach`: `banners.kicker` varchar(60) (small label above the
  title, e.g. "WaveHubX Coach Interview") and `banners.coachId` (FK coaches, ON DELETE SET NULL).
- `BannerDto.kicker` / `coachId`. Picking a coach that isn't verified + active + not removed is a 400.
- `PublicBanner.coach` = `{ id, name, avatarUrl, gameName }`, resolved on every read (`coachChips`):
  first + last name, the user's photo, the coach's game. A coach suspended or removed later shows as
  `null`, so the chip disappears. It carries no username, email or ids beyond the coach id.
  `AdminBanner.coachId` keeps the stored pick, so Admin can see a coach that has dropped off.
- e2e: `test/marketing.e2e-spec.ts` ("banner label + featured coach").

## 2026-11-08 Banner videos compressed
- `setBannerVideo` stores the upload, deletes the previous video file, and hands the upload to
  `VideoCompressor.replaceLater` (`storage/CLAUDE.md`): a smaller 720p MP4 replaces `videoUrl` when
  it is still the same upload. `clearBannerVideo` deletes the file. (The live 11s hero loop was 8MB
  and stuttered on phones.)
- Frontend: the hero's play/pause control (`components/BannerSlides.tsx` `BannerVideo bigPlay`) is
  YouTube-style — hidden while playing, flashed after a tap / shown on mouse movement, persistent
  while paused, a spinner while buffering. No `:hover` visibility rules (a phone tap left `:hover`
  stuck, which kept the button on screen and made it flicker).

## 2026-12-04 Home page CMS (Admin → მთავარი გვერდი)
Owner: "admin should change the image of these and the texts too from the CMS … hide, rearrange,
image changing, all." Files: `home-card.entity.ts`, `home-cms.service.ts`, `home-cms.controller.ts`,
`dto/home-cms.dto.ts`; migration `1784405000000-HomeCms`.
- **`home_service_cards`**: the home page's picture cards (Marketplace / Tournaments / Coaching /
  Rewards / Team Finder / CS2 SKINS / Individual Services). Columns: `title` (≤40), `subtitle` (≤60),
  `linkUrl` (`BANNER_LINK`: site path or `https://`), `imageUrl` (upload or a bundled `/assets/…`),
  `art` (`chest` = the drawn reward chest when there's no photo), `tone` (pink / violet / cyan / gold
  — the card's accent), `wide` (own row under the squares), `requiresFeature` (`rewardsHub` /
  `teamFinder`: the frontend hides the card while that feature switch is off), `visible`, `sortOrder`.
  CHECK constraints on `tone` / `art` / `requiresFeature`. The migration seeds the seven cards exactly
  as the home showed them (bundled images), so nothing changes on deploy.
- **`home_sections`** (`key` PK, `visible`): show / hide whole home blocks. Keys are shared-types
  `HOME_SECTION_KEYS` (services, escrow, featuredItems, competition, leaderboards, bannerStrip, steam,
  cta, howItWorks, faq) with Georgian `HOME_SECTION_LABELS`. A missing row = visible.
- **Public**: `GET home/layout` (`@EdgeCache` short) → `{ cards (visible only, in order),
  hiddenSections }`.
- **Admin** (Super Admin + Main Administrator, `CONTENT_ROLES`, every write audit-logged):
  `GET admin/home` (all cards + every section's state), `POST admin/home/cards` (max 12, appended
  last), `PATCH admin/home/cards/:id`, `POST admin/home/cards/:id/image` (byte-sniffed image, 8MB,
  `UPLOAD_THROTTLE`; 415 for a non-image; the old uploaded file is deleted), `DELETE
  admin/home/cards/:id/image`, `DELETE admin/home/cards/:id`, `POST admin/home/cards/order` (`ids` =
  every card exactly once, else 400; row-locked transaction), `POST admin/home/sections`
  (`sections: [{key, visible}]`, a key twice = 400). Audit actions `home_card.create|update|set_image|
  clear_image|delete|reorder`, `home_section.update`.
- `storage.remove()` only deletes `/uploads/<uuid>` files, so clearing a seeded card's bundled
  `/assets/…` image never touches the bundle.
- Frontend: `frontend/lib/home-layout.ts` (`useHomeLayout`, `sectionShown`, `DEFAULT_HOME_CARDS` as
  the fallback when the API is unreachable), `components/home/HomeBlocks.tsx#ServiceCardsGrid`,
  `pages/index.tsx` (each section checks `sectionShown`), `pages/admin/home.tsx`.
- e2e: `test/home-cms.e2e-spec.ts` (seed, roles + validation, card lifecycle + audit, sections).
