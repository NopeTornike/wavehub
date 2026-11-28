# listings

## Purpose
Marketplace listings — gaming *services* (rank push, coaching, duo play — priced via `packages`,
with a seller-defined requirements form), simple *item* listings (accounts/skins — priced
directly), and (2026-09-17) *digital key* listings — a secret, single-use activation code (Steam
key or similar) sold from a per-listing inventory rather than described by a single row. Owns the
moderation lifecycle (draft → pending_review → active/rejected → paused). See root `CLAUDE.md` for
why the listing types exist under one shared concept.

## Key files
- `listing.entity.ts` — the shared base row every listing has, regardless of type. `priceWaveCoin`
  is used directly by both Item and DigitalKey listings (a key's price is fixed per listing, same
  as an item's); `stockQuantity` is Item-only — a DigitalKey listing's "stock" is never stored
  here, see `ListingKeyInventory` below. `resaleRightsAttestedAt` is DigitalKey-only (null for
  Service/Item) — the seller's confirmation, at creation time, that they have the legal right to
  resell these keys (LAUNCH_PLAN.md §2d's compliance ask).
- `service-details.entity.ts` / `item-details.entity.ts` — 1:1 type-specific extensions (only one
  exists per listing, matching `listing.type`). **DigitalKey has no equivalent details table** —
  everything type-specific about a key listing lives in `ListingKeyInventory` instead.
- `listing-key-inventory.entity.ts` — `ListingKeyInventory`: one row per secret key. `listingId`
  FK (cascade), `keyValueEncrypted` (AES-256-GCM ciphertext, see `key-encryption.util.ts` — the
  plaintext is never stored), `status` (`KeyInventoryStatus`: `available`/`sold`/`revoked`),
  `orderId` (nullable, unique — set once sold, never unset), `soldAt`.
- `key-encryption.util.ts` — `encryptKeyValue`/`decryptKeyValue`, standalone and unit-tested
  (`key-encryption.util.spec.ts`) same as `bog-signature.util.ts`/`same-origin.util.ts` elsewhere
  in this codebase. `KEY_ENCRYPTION_SECRET` env var, same required-in-production/insecure-dev-
  fallback pattern as `JWT_SECRET` — see that file's own comment.
- `package.entity.ts` — child rows of a service-type listing only
- `listing-image.entity.ts`, `category.entity.ts`, `game.entity.ts` — supporting tables
- `listing-lifecycle.ts` — `assertValidTransition(from, to)`, the **only** place status transitions
  are validated; every status change anywhere must go through this
- `listings.service.ts` — creation, ownership checks, the lifecycle, image upload, public
  browse/detail, and (new) `addKeys`/`listKeys`/`removeKey` — the seller-facing key-inventory
  management trio. See the gotcha below on what `listKeys` deliberately never returns.
- `listings.controller.ts` — routes, including `POST`/`GET listings/:id/keys` and
  `DELETE listings/:id/keys/:keyId` (see Status below for exactly which admin-side ones don't exist
  yet)
- `dto/` — `CreateListingDto` (one DTO for all three listing types, see its own comment for why
  cross-field validation is imperative in the service rather than decorator-based),
  `CreatePackageDto`, `BrowseListingsDto`, `RejectListingDto`, `AddListingKeysDto` (bulk
  paste-a-list upload, 1–500 keys per call)

## Data model
`categories`, `games` (fixed taxonomy, seeded by the `CreateListingsSchema` migration itself — see
that migration's `CATEGORIES`/`GAMES` constants, not a separate seed script), `listings`,
`listing_images`, `service_details`, `item_details`, `packages`. All in one migration
(`CreateListingsSchema`) since they landed together as one cohesive schema. `listing_key_inventory`
and `listings.resaleRightsAttestedAt` (migration: `CreateDigitalKeys`) came later, alongside
Steam Keys.

## Conventions & gotchas
- **Every status change goes through `assertValidTransition`** (`listing-lifecycle.ts`). The
  allowed graph: `draft/rejected → pending_review → active/rejected`, `active ⇄ paused`. Don't
  mutate `listing.status` directly anywhere, including in future modules — import and use this.
  `backend/src/orders/orders.service.ts` is the first outside caller (auto-pausing a unique/
  last-unit item listing when it sells out, and un-pausing it if that order is later cancelled) —
  it imports this function under an alias (`assertValidListingTransition`) rather than mutating
  status directly; follow that pattern for any other cross-module listing-status change.
- **`approve`/`reject` now have real HTTP routes** — `POST listings/:id/approve` and
  `POST listings/:id/reject`, guarded by `AdminGuard` + `@RequireAdminRole(MarketplaceCoachingOpsManager)`
  (Super Admin passes any admin-guarded route implicitly — see `backend/src/admin/CLAUDE.md`). The
  role comes straight from SPECIFICATION.md §5.13.4's CAN list, not a guess. Both routes audit-log
  via `AdminAuditService` in the controller, not the service — `ListingsService.approve`/`.reject`
  themselves are unchanged (no actor param), same signatures as before.
- **`GET listings/pending-review`** (same role as approve/reject) is the queue those two routes
  act on — `ListingsService.listPendingReview()` returns `AdminListingSummary[]`
  (`@wavehub/shared-types`), a purpose-built projection, not the raw entity — a bare
  `Listing.seller` relation would leak the seller's full `User` row (email, `wavecoinBalance`,
  etc.) into an approval-queue table that has no reason to see it. **Must stay registered before
  `GET listings/:id`** in `listings.controller.ts` — Express matches routes in registration order,
  so `:id` would otherwise swallow `pending-review` as if it were an id. Rendered by
  `frontend/pages/admin/listings.tsx`.
- **Public listing responses project `seller` through `toPublicSeller()`** (id, username, first/last
  name, rating aggregates — exactly the shared `PublicSeller` type). Until the launch-readiness
  pass, `browseActive`/`findPublicById` serialized the joined `User` entity, so every anonymous
  `GET /listings` leaked each seller's **email, WaveCoin balance, admin role and moderation
  reason**. `backend/test/security.e2e-spec.ts` sweeps every response for such fields — keep any new
  read path that joins a user going through a projection like this one.
- **`findPublicById`/`browseActive` only ever return `Active` listings.** A draft/pending/paused
  listing is 404 to anyone but its owner (who uses `findMine` instead). Don't add a "preview" path
  that bypasses this without deciding who's allowed to see a non-active listing and why.
- **`browseActive` computes `startingPriceWaveCoin` per item** — the listing's own `priceWaveCoin`
  for item-type listings, or the cheapest package's price for service-type listings (which don't
  have their own price). This isn't a stored column; it's one batched `MIN(priceWaveCoin) GROUP BY
  listingId` query over `packages` for the service-type ids in the current page, merged onto each
  item in memory — not N+1 (one extra query per page, not per listing). See
  `packages/shared-types/CLAUDE.md` for the corresponding `PublicListingSummary` field.
- **Ownership is checked on every seller-facing mutation** (`getOwnedListing` — throws
  `ForbiddenException` if `listing.sellerId !== callerId`). Every new seller-facing method must call
  this before touching a listing by id; don't trust an id path param alone.
- **`CreateListingDto` intentionally doesn't use `@ValidateIf` for type-specific required fields**
  (e.g. item needs `priceWaveCoin`, service doesn't). With one DTO covering two listing types,
  decorator-based conditional validation got hard to read quickly — the check is a plain `if` at the
  top of `createDraft` instead. See `listings.service.spec.ts` for the tests covering this branch.
- **Image storage goes through `StorageService`** (`backend/src/storage/`), not directly to disk —
  it validates the file's real type by magic bytes (an HTML file labelled `image/png` is rejected
  with 415) and supports local disk or S3-compatible storage; see that module's doc.
- Max 5 images/listing, JPG/PNG/WEBP only, 2MB/file (`MAX_IMAGE_BYTES`, also the multer limit; 5MB before 2026-10-03 — the frontend downscales bigger phone photos first) — enforced in `ListingsService.addImage`, not
  just at the multer/interceptor level (interceptor-level limits alone wouldn't produce a clean API
  error, just a raw multipart failure).
- **`listKeys` never returns the key value, encrypted or plaintext, even to the listing's own
  seller.** Once uploaded, a seller has no way to read a key back through this app — matching real
  key-reseller platforms, and consistent with "keep your own record before pasting it in." The only
  place a plaintext key is ever reconstructed is `OrdersService#getRevealedKey`, for the buyer who
  bought it, exactly once per request (see `backend/src/orders/CLAUDE.md`).
- **`addKeys`/`removeKey` both re-check `listing.type === DigitalKey`** even though only a
  DigitalKey listing's page would ever call them — defense against a seller hitting these routes
  directly against a Service/Item listing id they own.
- **`removeKey` is a soft delete** (`status → revoked`), not a `DELETE` row — its `WHERE` clause
  only ever matches a currently-`available` row, so attempting to "remove" an already-`sold` key
  cleanly 404s instead of silently no-op'ing on the wrong row or, worse, ever touching a sold key's
  row.
- **DigitalKey `stockQuantity` in `browseActive`/`findPublicById`'s response is always a live
  `COUNT(*) WHERE status = 'available'`, batched the same way `startingPriceWaveCoin` is computed
  for service listings** (one extra grouped query per page, not per listing) — never a stored
  column. If you add a new listing read path, don't forget this override or a DigitalKey listing
  will show `stockQuantity: null` from the DB row instead of its real count.

## Related modules
- `backend/src/auth/` — every seller-facing route is `AuthGuard`-protected via `@CurrentUserId()`.
- `backend/src/storage/` — image persistence.
- `packages/shared-types/` — `ListingType` (now three values), `ListingStatus`,
  `KeyInventoryStatus` enums, `SellerListingKeySummary` response shape.
- `backend/src/orders/` — references `listings`/`packages` by id at purchase time (snapshotting
  price/delivery-time onto the `Order`), drives listing pause/unpause for item sell-outs and
  DigitalKey sellouts, and is the only place a key is ever claimed
  (`SELECT ... FOR UPDATE SKIP LOCKED`) or revealed — read that module's doc before changing
  anything about how a listing's price, stock, or key inventory is read.
- `backend/src/reviews/` — writes `listing.ratingAvg`/`ratingCount` (added by the `CreateReviewsSchema`
  migration) whenever a review is created, hidden, or restored; this module doesn't write those
  columns itself.
- `backend/src/admin/` — `AdminGuard`/`@RequireAdminRole`/`AdminAuditService`, used by the
  `approve`/`reject` routes. `pause` still has no admin route — only the seller-facing
  `pause`/`unpause` exist; an admin-forced pause (distinct from a seller's own) wasn't part of this
  pass, don't assume it exists.

## Status
Seller-facing CRUD (create draft, add packages, add images, submit for review, pause/unpause),
public browse/detail, admin approve/reject + the pending-review queue, and being purchasable (via
`backend/src/orders/`) are all implemented and unit-tested where the logic doesn't require a live
DB (the lifecycle state machine and the item/service branching in `createDraft`). The admin queue
is now reachable from a real frontend page (`frontend/pages/admin/listings.tsx`), not just curl.
Not yet built: listing edit after draft
(a submitted/active listing can't currently be revised — only paused, or rejected and resubmitted
from scratch), an admin-forced pause route (see the gotcha above), search/filtering beyond the
basic category/game/type query params (`backend/src/search/` per the build plan is its own future
module). The frontend has real `marketplace`/`listings/[id]` pages consuming
`browseActive`/`findPublicById`, a real checkout button, and (new) real seller-facing pages at
`frontend/pages/sell/digital-keys/{index,[id]}.tsx` for creating and managing DigitalKey listings
specifically — see `frontend/CLAUDE.md`. There is still no generic "create a listing" page for
Service/Item — that gap predates and is broader than Steam Keys, not something this pass closed.

**Digital Key listings (2026-09-17) — shipped and verified against the live Postgres instance**,
including real concurrent-purchase testing, not just curl. See `backend/src/orders/CLAUDE.md`'s
Status section for the full verification writeup (the claim logic lives in `OrdersService#purchase`,
not here) — including a real correctness bug found and fixed during that verification pass. Backend:
`ListingKeyInventory` entity, `key-encryption.util.ts` (unit-tested — round-trip/tamper/malformed-
input coverage), `addKeys`/`listKeys`/`removeKey` (unit-tested — encryption-never-leaks,
ownership, type-gating, and the soft-delete 404 case), `CreateDigitalKeys` migration. Frontend: a
real seller flow (create listing → paste-a-list key upload → submit for review → key inventory
list with remove) and the existing `marketplace`/`listings/[id]`/`orders/[id]` pages extended to
handle the new type (price/stock display, a "final sale, no cancellation" notice, and a
buyer-only key-reveal panel on the order page) — verified end to end in a real two-account
(seller + buyer) browser click-through: created a listing, uploaded 2 keys, submitted, approved as
admin, bought both keys as two separate real purchases, revealed each key (confirmed it matched
exactly what was uploaded), watched the topbar WaveCoin balance update live after each purchase,
and confirmed the listing auto-paused after the last key sold.

**A real, previously-invisible correctness bug was found and fixed by concurrent-purchase testing
during this pass** (not something any unit test with a fake repository could have caught): the
original claim query used `manager.query()` (raw SQL) to run the `SELECT ... FOR UPDATE SKIP
LOCKED` claim, and checked `claimed.length === 0` to detect "no key available." `manager.query()`'s
actual return value for a raw parameterized `UPDATE ... RETURNING` is a 2-element tuple
`[rows, affectedCount]`, not a plain rows array — so `claimed.length` was always `2`, and the
"out of stock" check could never fire, meaning a purchase could succeed (charging the buyer, and
creating a real `paid` order) even when the claim query matched **zero** key rows, leaving an order
with no key ever assigned to it. Fixed by switching to TypeORM's `QueryBuilder`
`.update(ListingKeyInventory).set(...).where(rawSubquery).execute()`, checking the returned
`UpdateResult.affected` (a stable, documented number) instead. Verified correct with a dedicated
Node script issuing 5 genuinely concurrent claims against 3 real rows through the actual connection
pool (exactly 3 succeeded, 2 correctly got `affected: 0`, no double-claims), then re-verified
against the full HTTP `purchase()` path with multiple real concurrent buyers.

**A separate, pre-existing issue was found (not caused by this change; since FIXED 2026-09-22 —
see `backend/src/wallet/CLAUDE.md`, lock-account-first + retry-on-deadlock)**: firing
many truly-simultaneous purchase requests **from the same buyer account** can deadlock on
`WalletService.debitForOrder`'s `SELECT ... FOR UPDATE` lock on that buyer's `users` row (Postgres
error `40P01`, surfaced as a 500). Reproduced identically against an unmodified Item-listing
purchase, confirming it's a general `WalletService`/`OrdersService` locking-strategy gap, not
anything specific to Steam Keys — normal usage (different buyers, or one buyer clicking "buy" once)
never hits it. Flagged as a follow-up rather than fixed here since it needs a real fix across the
whole wallet-locking strategy (e.g. retry-on-deadlock or a different lock ordering), not a
listings/orders-local patch. See `backend/src/wallet/CLAUDE.md`.

## Subscription perk: featured boost
`browseActive` left-joins (quoted aliases) `user_subscriptions`/`subscription_plans` and orders by a
`featured_boost` select ahead of `isFeatured`/`createdAt`, so a seller with an active/past_due
Seller-Coach plan whose `perks.featuredListings` is true sorts first — live, no cached flag. The
`GET users/:username` profile now returns `profileBadge` too. `ListingsModule` imports
`SubscriptionsModule`. See `backend/src/subscriptions/CLAUDE.md`.

## 2026-09 design-port additions (supersede the Status gaps above)
Added while porting the prototype's marketplace/seller flow 1:1 (commits `fee10df` and the follow-up):
- **Generic seller create flow exists now** (the "no create page for Service/Item" note above is
  stale): the marketplace "Become a seller" modal (`frontend/components/SellerModal.tsx`) creates
  Item listings (accounts / skins) with up to **10** images (6 until 2026-11-01) (`MAX_IMAGES_PER_LISTING`) and a
  per-game `attributes` object.
- **`itemAttributes`** — `CreateListingDto.attributes`, validated by
  `dto/item-attributes.validator.ts` (`@IsItemAttributes`): plain object, ≤40 keys matching
  `/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/`, `__proto__`/`constructor`/`prototype` refused, string values
  ≤300 chars, finite numbers ≤1e9, booleans. Rendered by the detail page's game-specific and
  Access & Delivery grids. Reused by `tournaments/` for `details`.
- **Revising a live listing**: `PATCH /listings/:id` (`dto/update-listing.dto.ts`) — an Active or
  Paused listing goes back to `PendingReview` (lifecycle now allows Active/Paused → PendingReview);
  editing while already `PendingReview` is a 409. `DELETE /listings/:id` only for a listing with no
  orders (409 "pause it instead" otherwise; an FK 23503 race also maps to 409).
- **Favourites**: `listing_favorites` (`listing-favorite.entity.ts`, registered in `app.module.ts`
  **and** `data-source.ts` — missing either gives `No metadata for "ListingFavorite"`),
  `GET me/favorites`, `GET me/favorites/ids`, `POST/DELETE listings/:id/favorite`;
  summaries carry `favoriteCount`.
- **Browse**: `q` (escaped ILIKE on title/description), `game` (slug), `featured`, and `sort`
  (`newest|oldest|price_asc|price_desc`, price = item price or the cheapest package).
- `findPublicById` adds `sellerCompletedOrders` (the detail page's completed-orders tile).
- `GET/PATCH me/profile` + `POST me/avatar` (`users/profile.controller.ts`) are declared in this
  module (it already has the User repo + StorageService) — see `users/CLAUDE.md`.
- Item categories `accounts` / `skins` (migration `1784350000000-FavoritesAndItemCategories` moved
  item listings off the service categories).
- A **digital-key** listing renders the prototype's `steam-game-detail.html` layout on
  `/listings/[id]` (frontend only; same buy/cart/favourite calls).

## 2026-09-24 Steam games (docs/design-mockups 04/05)
- **Digital-key listings now have an `item_details` row too** (attributes only, `isUnique=false`) —
  the "DigitalKey has no details table" note above is stale. Keys' stock still lives in
  `listing_key_inventory`. Attributes are the seller-entered Steam facts (`STEAM_GENRES` in
  shared-types): `tagline`, `genre`, `region`, `edition`, `language`, `compareAtPrice`, `trailerUrl`.
  A key listing created before this has no row; `update()` inserts one on first attribute save.
- **`compareAtPrice` rule** (`assertCompareAtPrice`, create + update): a whole number strictly above
  the listing price, else 400 — the UI shows it struck through with a discount %, so it must never
  advertise a discount that doesn't exist.
- Browse: `genre` (must be a `STEAM_GENRES` key; `EXISTS` on `item_details.attributes->>'genre'`) and
  `sort=popular` (`ordersCount` desc). `findMine` returns `itemAttributes` so edit forms prefill.
- `DELETE listings/:id/images/:imageId` (owner only; 404 once gone). Seller UI:
  `frontend/pages/sell/digital-keys/[id].tsx` (facts + photos), `components/SteamFactsFields.tsx`.
- Trailer links are only rendered when they match YouTube/Vimeo `https://` (frontend `TRAILER_URL`),
  opened with `rel="noopener noreferrer nofollow"`.
- Tests: `listings.service.spec.ts` (key details row, compare-at rule), `test/steam.e2e-spec.ts`.


## 2026-09-26 Admin game catalogue
- `games.service.ts` + `admin-games.controller.ts` (`/admin/games`, roles Operation Lead / Main
  Administrator / Marketplace & Coaching Ops Manager, plus Super Admin): list every game with its
  listing count, create (`name` 2–40, `slug` lowercase-hyphenated, both unique — name
  case-insensitively via `UQ_games_name_lower`), update `name`/`isActive`/`sortOrder`, upload or
  clear `icon`/`cover`/`tile` art (StorageService content-sniffs; non-images → 415). Every write is
  audit-logged (`game.create|update|set_image|clear_image`).
- **The slug is immutable** (not in `UpdateGameDto`): URLs (`/marketplace?game=`) and the frontend's
  bundled art map key on it. **Games are never deleted** — listings, coaches and tournaments
  reference them; `isActive=false` hides a game from `GET /games`, `GET /stats/games` (home grid)
  and every picker while its existing listings keep working.
- Migration `1784357000000-GameArtwork` adds `coverUrl`/`tileUrl`. `GET /games` and
  `GET /stats/games` return the art; the frontend registers it (`lib/games.ts#registerGameArt`)
  and prefers uploads over the bundled `/assets` art. e2e: `test/games.e2e-spec.ts`.

## 2026-09-26 Service listings become sellable from the site
- Frontend: `pages/sell/services/{index,[id]}.tsx` (+ `components/ServiceEditors.tsx`). Step 1 creates
  the draft (service category only, optional game, title, description, buyer questions, FAQ); step 2
  adds 1–5 packages and photos, then submits.
- Rules added in `listings.service.ts`: a service must use a `service`/`both` category; requirement
  keys unique and dropdowns non-empty; requirements/FAQ are service-only (create and PATCH);
  **max 5 packages**, kept in the order added (`sortOrder`); **package add/remove on an
  Active/Paused service sends it back to review** and is refused while it's in review; **a service
  can't be submitted with no packages** (409). DTO bounds: ≤10 questions (key `[a-z0-9_]{1,40}`,
  label ≤80, ≤20 dropdown options ≤60), ≤10 FAQ (q 3–200, a 3–1000), package price ≤100000,
  delivery 1–90 days, ≤8 features ≤100 chars, ≤20 revisions.
- `GET listings/mine/:id` (owner, any status) and `GET admin/listings/:id` (moderator preview,
  Marketplace Ops role) return `ListingForEdit` — full text, photos, packages, questions, FAQ,
  item attributes, seller username only (no PII). Admin → Listings has a "Details" expander.
- e2e: `test/services.e2e-spec.ts` (validation, package cap/order, submit gate, owner/stranger/admin
  views, approval, purchase with requirement answers, re-review on live edits).

## 2026-10-01 Steam games are staff-published; admin-picked Featured Items
- **Only staff create digital-key listings** (`STEAM_PUBLISHER_ROLES`: Super Admin, Operation Lead,
  Main Administrator, Marketplace & Coaching Ops Manager — mirrored in `frontend/lib/roles.ts`) and
  they **must** use the `steam-games` category (`STEAM_CATEGORY_SLUG`; migration
  `1784358000000-SteamGamesCategory` created it and moved existing keys into it). Others get 403/400.
- **Steam keys are not marketplace products**: `browseActive` with no `type` (and not `featured`)
  excludes `digital_key`; they live on `/steam-keys` only. Community per-game counts exclude them.
- **Main photo**: `POST listings/:id/images/:imageId/cover` (owner) moves an image to `sortOrder` 0;
  every read path sorts images by `sortOrder` (`sortImages`), removal renumbers.
- **Featured**: `GET admin/listings` (`AdminListingSearchDto`: `q` title/seller, `status`, `type`,
  `featured`, `limit` ≤100) and `POST admin/listings/:id/featured` (`SetFeaturedDto`, audit
  `listing.feature|unfeature`), Marketplace Ops role. Public `featured=true` = admin `isFeatured` OR
  a featured-perk seller; the home "Featured Items" rail now requests `featured=true`.
  UI: Admin → Listings → "ყველა განცხადება · რჩეული" tab.
- e2e: `test/steam.e2e-spec.ts` (staff-only + category, main photo, featured), `digital-keys`.

## 2026-10-01 Editing listings (bug 9) + Super Admin edits any listing
- **Root cause of "sellers can't edit their products":** the edit API worked, but the UI barely
  exposed it. The only editor was a modal hidden in Profile/Orders → My Listings, limited to
  title/description/price. A seller's own listing page (`/listings/[id]`) had no edit action at
  all, and the photos, main photo and per-game details (level, rank, region, platform…) entered at
  creation could not be changed anywhere. A non-active item card even linked back to `/profile`.
  Fixed with the full editor (`frontend/components/ListingEditor.tsx`, `/sell/items/[id]`), linked
  from the listing page ("განცხადების რედაქტირება") and My Listings → Edit.
- **New photos are now moderated:** `addImage` by the seller on an Active/Paused listing sends it back
  to `PendingReview`, and is refused (409) while a review is pending — same rules as a text edit.
  Previously a photo added after approval went live unseen. Removing photos and choosing the main
  photo only touch approved images, so they never re-trigger review.
- **Super Admin edits any listing**: `PATCH admin/listings/:id` (same `UpdateListingDto`),
  `POST admin/listings/:id/images`, `POST admin/listings/:id/images/:imageId/cover`,
  `DELETE admin/listings/:id/images/:imageId`, `POST/DELETE admin/listings/:id/packages[/:packageId]`.
  These are `@RequireAdminRole()` (Super Admin only) and audit-logged as
  `listing.admin_update|admin_add_image|admin_set_cover|admin_remove_image|admin_add_package|admin_remove_package`.
  - The service methods take a `ListingEditor` — the seller's user id, or `STAFF_EDITOR`, which
    skips the ownership check and the back-to-review / mid-review rules, since staff are the
    moderators.
  - UI: `/admin/listings/[id]`, linked from Admin → Listings rows and from "რედაქტირება (ადმინი)"
    on any listing page.
- e2e: `test/listing-edit.e2e-spec.ts` — draft/pending/active/rejected item edits, photo moderation,
  and Super Admin edits (other staff 403, no re-review, audit).

## 2026-10-03 Items category
Item listings now come in three kinds: accounts, skins and **items** — `itemAttributes.kind`
(`'account' | 'skin' | 'item'` in shared-types) plus the `items` category (migration
`1784376000000-ItemsCategory`, type `item`, idempotent `ON CONFLICT (slug) DO NOTHING`). No schema
change otherwise; the marketplace filters by category id. Listing photos are capped at 2MB.

## 2026-10-04 Staff moderation of live listings + seller-status gate
- `POST admin/listings/:id/take-down {reason}` (Marketplace & Coaching Ops / Super Admin) → status
  `rejected` + reason, Featured cleared, seller notified; the seller must fix and resubmit.
  `POST admin/listings/:id/restore` → back to `active` (admin-only path — `Rejected → Active` is
  deliberately NOT in the lifecycle table, because that table also gates the seller's own unpause).
  `DELETE admin/listings/:id` — Super Admin, only never-ordered listings (409 otherwise). All audited.
- **A suspended/banned seller's listings leave the marketplace**: browse, detail, favourites, the
  per-game counts (community), `GET order-quote` and purchase all require `seller.status = active`.
- Covered by `test/admin-crud.e2e-spec.ts`.

## 2026-10-04 client feedback
- **Staff Steam key stocking (#5)**: `GET|POST admin/listings/:id/keys`,
  `DELETE admin/listings/:id/keys/:keyId`.
  - `STEAM_PUBLISHER_ROLES`, so any Steam publisher can stock a game, not only its creator.
  - `addKeys` / `listKeys` / `removeKey` take a `ListingEditor` (owner or `STAFF_EDITOR`).
  - Audited with **counts / ids only**: key values are never returned or logged.
  - The frontend splits a pasted list on whitespace, commas and semicolons (it used to split on
    newlines only, which is why only one key was added).
- `findMine` adds `favoriteCount` (My Listings stats). `findPublicById` sets `seller.verified` from
  the Verified badge, and `PublicSeller` gains `avatarUrl` and `verified`.

## 2026-10-07 Admin → Steam (`steam-admin.controller.ts`)
- Guarded by `STEAM_PUBLISHER_ROLES` at class level; every route 404s for non-Steam listings
  (`assertSteamGame`). The old `/sell/digital-keys` only listed the caller's own games, so staff
  couldn't see or stock a game someone else had added.
- Routes:
  - `GET admin/steam-games` — `steamCatalogue()`: every digital-key listing, whoever created it,
    with cover, available / sold key counts, orders, status and creator. No private user fields.
  - `GET admin/steam-games/:id` — `ListingForEdit`.
  - `PATCH admin/steam-games/:id` — `UpdateListingDto` with `STAFF_EDITOR`, applied as-is with no
    re-review.
  - `POST …/images`, `POST …/images/:imageId/cover`, `DELETE …/images/:imageId`.
  - `POST …/publish` — `steamSetLive`: Draft / Pending / Rejected / Paused → Active; needs ≥1
    available key, else 409.
  - `POST …/pause` — Active → Paused.
- Keys still use `admin/listings/:id/keys`. Everything is audited (`steam.*`, `listing.keys_add`).
- Frontend: `/admin/steam` (catalogue, KPIs, search / status filter, new-game panel; `?new=1`
  opens it) and `/admin/steam/[id]` (hero with publish / pause, `AdminKeyInventory`, photos,
  details). `/sell/digital-keys[/id]` redirect there for staff.
- Covered by `test/client-feedback.e2e-spec.ts`.

## 2026-10-07 Duplicate posts ("the same post uploaded 6 times")
- Cause: listing photos shared the 20/min upload throttle, so a 6-photo post could get 429s
  part-way. The seller pressed Publish again, and every retry created a **new** listing. One seller
  on prod ended up with 10 copies of one post, with 0–6 photos each.
- `createDraft` refuses the same seller + same title (`lower(trim())`) + same type within 2 minutes
  with a 409 ("You just created this listing…", Georgian in the frontend's `KNOWN_MESSAGES`). An
  older twin is allowed: a real second listing with the same title is fine.
- `POST listings/:id/images` has its own `LISTING_PHOTO_THROTTLE` (60/min, `common/throttle.ts`).
- The seller modal is idempotent: a failed publish keeps the draft id and the files already
  uploaded, and a retry updates that draft (`PATCH`) and uploads only the missing photos.
- Covered by `test/client-round-2.e2e-spec.ts` (409 rules, 24 photo uploads in a minute) and
  `listings.service.spec.ts`. E2E specs must give drafts unique titles.

- 2026-10-15: the duplicate-post check also ignores repeated spaces (`regexp_replace(lower(trim(title)),
  '\\s+', ' ')`). Production showed reposts differing only by a double space. The production logs
  also showed 68 refused re-creates in 4 minutes and 55 throttled edits in one minute from one
  seller pressing Publish repeatedly; uploads now read the photo into memory first (see
  `frontend/CLAUDE.md`).

## 2026-10-24
- **Coaching is not a service category.** `assertServiceCategory` refuses slug `coaching` for a
  new service listing (403). Coaching is sold through coach profiles. `/sell/services` hides it.
- Every path that puts a listing into `pending_review` notifies the listing moderators
  (`notifyReviewers` → `notifyStaff`, key `listing:<id>`). The paths are:
  - `submitForReview`;
  - `update` of a live listing;
  - `backToReviewIfLive` (new photo / package change).

## 2026-10-28 Automatic badges (`listing-badges.service.ts`)
Migration `1784390000000-ListingBadges`.
- **New data**:
  - `listing_view_hours`: views per listing per hour. It is written by `recordView` from
    `GET listings/:id`, counting one visitor at most once per listing per hour (an in-memory key
    from a hash of IP + user agent; nothing is stored about the visitor).
  - `listings.previousPriceWaveCoin` and `priceDroppedAt`: a cut of ≥10% in `update()` records
    them; raising the price back to or above the old price clears them.
  - `contentUpdatedAt`: a changed title or description, or any attributes, in `update()`.
  - `verifiedAt`: `POST admin/listings/:id/verified {verified}`, Marketplace Ops / Super Admin,
    audited as `listing.verify|unverify`. It is shown in Admin → Listings → all.
- **Rules** (badges are computed per read, never stored):

  | Badge | Rule |
  |---|---|
  | HOT | ≥100 views and ≥5 new favourites in 48h |
  | MOST POPULAR | top 10 by views + 3×favourites + 10×orders in 30 days, score ≥50 |
  | MOST VIEWED | top 10 by 30-day views, ≥50 views |
  | TRENDING | ≥20 views in 24h and ≥1.5× the previous 24h |
  | PRICE DROP | a ≥10% cut within 7 days |
  | JUST UPDATED | content edited within 48h |
  | VERIFIED | `verifiedAt` set |

  - The minimums on the two top-10 lists stop a small marketplace from badging everything.
  - The two top-10 lists are cached for 5 minutes (`resetCache()` for tests).
  - The owner's PREMIUM, BEST DEAL, RARE and FEATURED rows were removed by the owner.
- **Output**: `PublicListingSummary.badges` and detail `badges` are in `LISTING_BADGE_ORDER`.
  - A failure returns no badges rather than breaking browse.
  - Frontend: `components/ListingBadges.tsx` shows up to 2 on product cards and all on the listing
    and Steam pages.
- e2e: `test/client-round-5.e2e-spec.ts`.

## 2026-11-06 SOLD overlay + Game Manager
- `listings.soldAt` / `soldRemovedAt` (migration `1784392000000-GameManagerAndSold`).
  `POST admin/listings/:id/sold {sold}` (`SetSoldDto`; Marketplace Ops, Game Manager for its games,
  Super Admin; audited `listing.mark_sold|unmark_sold`). Item listings only, Active or Paused
  (a paused one goes back to Active so the overlay is seen).
- While `soldAt` is set: `purchase` and `GET order-quote` answer 409 "This listing has been sold";
  the seller can't edit, add photos/packages, submit or unpause (409, `assertNotSold`); order
  cancel / dispute restock no longer un-pause it. Public responses carry `soldAt` (entity spread) —
  the frontend draws the owner's banner (`components/SoldOverlay.tsx`).
- `sweepSoldListings` (`@Cron('*/10 * * * *')`, `SOLD_VISIBLE_MS` 24h): pauses it, clears Featured,
  sets `soldRemovedAt` — so it leaves every public read. Kept in the DB (orders/reviews point at
  it). Unmarking a removed listing puts it back Active.
- Game Manager: `GET admin/listings` and `GET listings/pending-review` are filtered to its
  marketplace games; approve / reject / take-down / restore / verified / sold / the
  `admin/listings/:id` editor routes check `assertInScope`. Featured, delete and Steam stay closed.
  `AdminListingSummary` gained `soldAt`, `gameId`.

## Owner round 2026-11-08
- **Manual badges**: `listings.manualBadges text[]` (migration `1784393000000`). `POST
  admin/listings/:id/badges { badges }` (MODERATORS + Game Manager scope via `assertInScope`, audited
  `listing.set_badges`) replaces the list; allowed values are `MANUAL_LISTING_BADGES` (hot, trending,
  price_drop, most_popular, most_viewed, just_updated). `ListingBadgesService` merges them with the
  earned ones. Admin → Listings → all → "ბეიჯები".
- **Sale price**: `itemAttributes.compareAtPrice` (whole number above the price, `assertCompareAtPrice`)
  is the struck-through "was" price on the card and product page; editable in `ListingEditor` by the
  seller and by staff.
- Listing detail adds `sellerResponseMinutes` (median from `chat/response-time.ts`, null below
  `MIN_RESPONSE_SAMPLES`) for the "response time" tile.

## Owner round 2026-11-09
- **Cover over the photo** (like SOLD, but the listing stays on the site): `listings.coverOverlay`
  (`'gift' | 'custom' | null`) + `coverOverlayUrl` (migration `1784394000000-CoverOverlayAndPin`).
  `POST admin/listings/:id/cover-overlay { overlay: 'gift' | 'none' }` and multipart
  `POST admin/listings/:id/cover-overlay/image` (custom image, 2MB, content-sniffed by
  `StorageService`; the replaced file is removed). MODERATORS + Game Manager for its games
  (`assertInScope`); audited `listing.set_cover` / `listing.remove_cover`. Not on Steam keys; only
  Active/Paused (a paused one goes back to Active). While set, `GET order-quote` and `POST orders`
  answer 409 "This listing is not for sale right now". Frontend: `components/SoldOverlay.tsx`
  draws it (`/assets/gift-overlay.png` is the owner's Tournament Gift badge with a transparent background, centred over the dimmed photo like SOLD; a custom image renders the same way — the frontend trims its transparent border and keeps alpha before upload, see `frontend/CLAUDE.md`), `purchaseBlocked()`
  hides the cart button and disables Buy.
- **Pin**: `listings.pinnedAt`. `POST admin/listings/:id/pin { pinned }` (Marketplace Ops + Super
  Admin, like Featured; audited `listing.pin|unpin`; only Active listings). Public browse orders
  `pinnedAt ASC NULLS LAST` first under **every** sort (the owner wants pins to stay put), then the
  chosen sort; Admin → Listings lists pinned rows first too.
- Admin → Listings row also has "ფასი · ფასდაკლება": price + sale ("old") price for item listings,
  via `PATCH admin/listings/:id` (Super Admin, Game Manager for its games). e2e:
  `test/owner-2026-11-09.e2e-spec.ts`.

## Round 10 (2026-11-28)
- `POST /listings` requires `sellerTermsConsent: true` (the owner's "legal right to sell + seller
  terms" sentence); `createDraft` records a `seller_listing` consent with the listing id.
- `toPublicSeller` adds `sellerType` (private / business / official) and `sellerTypeVerified`, set by
  staff in `POST /admin/users/:id/compliance` and shown on the product page.
