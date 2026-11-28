# users

## Purpose
Owns the `User` entity and `UsersService` — the shared, read-mostly way for other modules to look
up a user without each reimplementing repository queries.

## Key files
- `user.entity.ts` — TypeORM entity: `id` (uuid), `username` (unique), `email` (unique),
  `firstName`, `lastName`, `passwordHash` (`select: false`), `role` (`'buyer' | 'seller'`, default
  `'buyer'`), `status` (`UserStatus` from `@wavehub/shared-types`, default `pending_verification`),
  `emailVerifiedAt` (nullable), `wavecoinBalance` (integer, default 0 — **never write to this
  directly, always go through `WalletService`**, see `backend/src/wallet/CLAUDE.md`),
  `sellerRatingAvg`/`sellerRatingCount` (nullable/0 default — **never write directly, only
  `ReviewsService` recomputes these**, see `backend/src/reviews/CLAUDE.md`; meaningless for a user
  with no listings, living here only as a stopgap until `seller_profiles` exists), `adminRole`
  (`AdminRole | null` from `@wavehub/shared-types`, nullable — null for every ordinary buyer/seller,
  same "pragmatic stopgap directly on `User`" precedent as the two fields above; see
  `backend/src/admin/CLAUDE.md` for the guard that reads it and why a separate `staff` table wasn't
  picked instead), `createdAt` (registration timestamp — used for admin sort/"new registrations"),
  `moderationReason` (nullable — the *latest* suspend/ban reason only, shown on the account itself;
  the full history is in `audit_logs`, never a second source of truth for it)
- `users.service.ts` — `findById`/`findByUsername`/`findByEmail`/`findStatusById` (id+status only,
  used by `AuthGuard`'s per-request suspended/banned check — see `backend/src/auth/CLAUDE.md`),
  `markEmailVerified`, `setPasswordHash`, `toPublicUser` (maps the entity to the `PublicUser` shape
  from `@wavehub/shared-types` — the one place that mapping happens, use it instead of
  hand-building a public user object elsewhere; includes `wavecoinBalance`, so `/auth/me` is how
  the frontend reads a logged-in user's spendable balance — see `frontend/pages/wallet.tsx` —
  there's no separate `GET /wallet/balance` endpoint), `toAdminUser` (maps to `AdminUserSummary` —
  a superset with `email`/`role`/`createdAt`/`moderationReason`, only ever returned from an
  admin-guarded route), `listAdmin`/`getAdminOne`/`suspend`/`restore`/`ban`/`unban` — the admin
  user-management primitives (see Conventions below for the guard clauses)
- `admin-users.controller.ts` — `AdminUsersController`: `GET /admin/users` (search/list),
  `GET /admin/users/:id`, `POST /admin/users/:id/suspend`/`/restore`/`/ban`/`/unban`. Declared and
  registered in `backend/src/admin/admin.module.ts`, **not** here — see that module's doc for why
  (a circular-import constraint, not an oversight).
- `users.module.ts` — exports `UsersService` for other modules to import

## Data model
`users` table. Schema built up across migrations: `InitUsersTable` (Phase 0 baseline),
`AddUserEmailStatusVerification` (adds `email`/`status`/`emailVerifiedAt`, Phase 1),
`CreateAuthTokenTables` (the two token tables that FK into `users`, Phase 1),
`CreateWalletLedger` (adds `wavecoinBalance`, Phase 2), `CreateReviewsSchema` (adds
`sellerRatingAvg`/`sellerRatingCount`, Phase 5), `AddUserAdminRole` (adds `adminRole`, Phase 8's
admin-foundation work), and `AddUserAdminManagementColumns` (adds `createdAt`/`moderationReason`,
alongside `admin-users.controller.ts`).

## Conventions & gotchas
- **`restore`/`unban` return a never-verified account to `pending_verification`, not `active`**
  (`statusAfterLifting`) — otherwise lifting a suspension bypassed the email-verification rule.
- `role` is still a blunt `'buyer' | 'seller'` flag, unrelated to `status`. Per the build plan, a
  future `seller_profiles` table (1:1 with `users`, created lazily on first listing) should become
  the real "is this person a seller" signal — don't build authorization logic that treats `role` as
  that gate once `seller_profiles` exists.
- `passwordHash` has `select: false` — `auth.service.ts` explicitly selects it when needed
  (password comparison, or updating it via `setPasswordHash`). Don't change the default.
- `UsersService.toPublicUser()` now reads the real `adminRole` column (no longer hardcoded `null`)
  — `/auth/me` and therefore `frontend/lib/auth.tsx`'s `useAuth()` reflect it for any logged-in
  staff account. There's still no admin-account-management flow (no way to *grant* `adminRole` via
  the API) — only a direct DB update can set one right now.
- `status` starts at `pending_verification` on every new registration and flips to `active` only
  via `AuthService.verifyEmail()` (see `backend/src/auth/CLAUDE.md`) — don't set it directly from
  outside that flow, except via `suspend`/`restore`/`ban`/`unban` below.
- `suspend`/`ban` both refuse to act if it wouldn't make sense: `suspend` refuses on an
  already-banned user (ban is the stronger action — unban first), `restore`/`unban` refuse unless
  the user is currently `suspended`/`banned` respectively. `ban` itself has no guard — it's always
  the strongest available action regardless of current status. None of these check *who's* calling
  — role gating happens entirely in `admin-users.controller.ts`'s `@RequireAdminRole(...)`, per
  SPECIFICATION.md §5.13: suspend/restore → Super Admin + Operation Lead + Main Administrator;
  ban/unban → Super Admin only (Trust & Safety Officer's own CANNOT list explicitly excludes
  independent banning — it can only "recommend," and there's no approval-queue workflow built yet
  to action that recommendation).
- Suspending/banning a user takes effect on their **next guarded request**, not instantly — see
  `backend/src/auth/CLAUDE.md`'s note on `AuthGuard`'s per-request status check (added alongside
  this feature specifically so a ban isn't a no-op against an already-issued session cookie).
- **`UsersModule` is deliberately a leaf module** — no other module imports, no controller of its
  own besides `UsersService`. The public seller-profile route (`GET /users/:username`) needs both
  `UsersService` and `ListingsService`, but `UsersModule` importing `ListingsModule` would be
  circular (`AuthModule` already imports `UsersModule`, and `ListingsModule` imports `AuthModule`)
  — same reasoning `AdminModule`'s own comment documents for why `AdminUsersController` lives
  there instead of here. So `UsersController` is declared in `ListingsModule` instead
  (`backend/src/listings/listings.module.ts`), even though the file itself lives in this
  directory for discoverability. If you add a new cross-module public-facing route here, check
  this constraint before picking where to register the controller.

## Related modules
- `backend/src/auth/` — the primary consumer; also owns direct write access to this entity for
  registration/status changes (this module intentionally doesn't expose a generic `update()`).
- `backend/src/wallet/` — the only module allowed to write `wavecoinBalance`.
- `backend/src/reviews/` — the only module allowed to write `sellerRatingAvg`/`sellerRatingCount`.
- `backend/src/admin/` — `AdminGuard` reads `adminRole` on every admin-guarded request; nothing
  else should read or write it outside a direct DB update today.
- `backend/src/listings/` — `UsersController` (public `GET /users/:username`, see gotcha below)
  is declared in `ListingsModule`, not here, and calls `ListingsService.countActiveBySeller()`.
- `packages/shared-types/` — `UserStatus`, `AdminRole`, `PublicUser`, and `PublicUserProfile` come
  from here; keep them in sync if this entity's shape changes.

## Status
Covers what registration/login/session/verification/wallet-balance/admin-role-checking/admin
user-management need today. Fields the build plan's fuller schema adds later: `avatar_url`, `bio`,
`theme_pref` (no phase assigned yet). `admin_role` is no longer one of these — it landed in Phase
8's admin-foundation work, ahead of the original Phase 11 estimate, because three other modules'
admin-only methods needed something real to gate on. Suspend/restore/ban/unban (Phase 11c) closed
the loop: those admin-only methods elsewhere finally had a real user-management screen wired to
them (`frontend/pages/admin/users.tsx`). Still no way to *grant* `adminRole` itself via the API —
only a direct DB update.

## Profile badge
`GET users/:username` (in `users.controller.ts`) returns `profileBadge` from the user's active
Seller/Coach plan, falling back to their Buyer plan, else `null`.

## 2026-09 profile fields (supersedes "fields added later" in Status)
- `lastSeenAt` (timestamptz) — written by `AuthGuard` via `touchLastSeen()` (conditional UPDATE,
  ≤1 write/user/minute, failures swallowed). Feeds `community/`'s online counter and the coach
  card's `online` flag. Never returned by any public user route.
- `bio` (varchar 300), `avatarUrl`, `mainGameIds` (uuid[], ≤2) — migration
  `1784352000000-UserProfileFields`. Edited through `GET/PATCH me/profile` and `POST me/avatar`
  (`profile.controller.ts`, declared in `ListingsModule`; avatar upload is byte-sniffed by
  `StorageService`, so HTML-as-PNG is a 415). Username is not editable there (400).
- `GET /users/:username` now also returns `bio`, `avatarUrl`, `mainGames`; `toPublicUser` carries
  `avatarUrl` (the topbar shows the photo).

## 2026-09-24 profile fields
`location`, `tagline`, `platform`, `preferredRole`, `achievement` (self-entered, shown on
`/u/[username]`, docs/design-mockups/12) — `PATCH /me/profile`. The public profile also carries
computed facts from `backend/src/profiles/` (follows, role, deals, reviews, badges, online).


## 2026-10-01 Super Admin powers (supersedes "no way to grant adminRole" in Status)
- `POST admin/users/:id/role` (`SetAdminRoleDto`: `adminRole` enum or `null`, `reason` 3–300) —
  **Super Admin only** (`@RequireAdminRole()`), audit `user.set_admin_role` with from/to/reason.
  `UsersService#setAdminRole` refuses: changing your own role, giving a role to a non-`active`
  account, and demoting the **last** Super Admin (409).
- `POST admin/users/:id/wallet-adjustment` (`WalletAdjustmentDto`: integer ≠ 0, ±100000, `reason`
  5–300) — Super Admin only (SPECIFICATION.md §5.13 explicitly forbids Support from changing
  balances), audit `user.wallet_adjust`. Goes through `WalletService#adminAdjust` (see
  `backend/src/wallet/CLAUDE.md`). `AdminModule` imports `WalletModule` for this.
- `POST admin/users/:id/wallet-zero` (`WalletZeroDto`: `reason` 5–300) — Super Admin only
  (owner 2026-11-14): sets the spendable balance to exactly 0, tetri included (`adminAdjust` takes
  whole GEL only), via `WalletService#adminZero` (one `admin_adjustment` row for −balance). Escrow
  held for open orders/sessions isn't in the balance and isn't touched. 400 if already 0. Audit
  `user.wallet_zero`, `wallet_adjusted` notification. UI: "ბალანსის განულება" in the same panel
  (uses the reason field).
- UI: Admin → Users "მართვა" panel, rendered for Super Admins only. e2e: `test/admin-powers.e2e-spec.ts`.

## 2026-10-01 Public user search (feature 11)
`GET users/search?q=` (`SearchUsersDto`: 2–40 chars; a leading `@` is ignored) → `PublicUserSearchResult[]`
= `{id, username, avatarUrl}` only. Rules:
- **Active accounts only**: suspended, banned and unverified accounts are excluded.
- **Matching**: case-insensitive substring match on username, with `%`/`_`/`\` escaped so they
  match literally. Ranked exact match → prefix match → contains, then shorter usernames first.
- **Limits**: at most 8 results; `SEARCH_THROTTLE` = 60/min per IP.
- **Route order**: registered before `GET users/:username`, which would otherwise swallow "search".

Covered by `test/user-search.e2e-spec.ts`, and the `security.e2e-spec.ts` privacy sweep now walks it.

- 2026-10-01: Support Specialist may also adjust WaveCoin (capped) and suspend/restore non-staff
  users when a Super Admin enables it — see `backend/src/settings/CLAUDE.md` "Support permissions".

## 2026-10-15 Profile title + registration counts
- `users.profileTitle` (`ProfileTitle`: player / seller / coach / pro_player / streamer /
  content_creator / collector, CHECK constraint; null = automatic) and `profileTitleByStaff`
  (migration `1784385000000-CoachRemovalProfileTitle`).
  - The user picks it in Settings (`PATCH me/profile { profileTitle }`). Seller and Coach only while
    true (`ProfilesService#eligibleTitles`): a listing that passed review or a completed sale /
    a verified, active, non-removed coach. A staff-set title can't be changed by the user (403).
  - `POST admin/users/:id/profile-title { title | null }` — user-management roles (Operation Lead,
    Main Administrator, Super Admin), audit `user.set_profile_title`. Any title; null gives the
    choice back. `AdminUserSummary` carries both fields.
  - `GET users/:username` returns `title` (staff-set as is; the user's pick while still true;
    otherwise the automatic role). Shown in English in both languages.
- `GET admin/users/registration-stats` (any staff role, counts only): `total`, `verified`,
  `today`, `last7Days` — Tbilisi calendar days. Registered before `:id`.

## Round 10 (2026-11-28)
`users` gained `dateOfBirth`, `termsVersion`, `identityStatus` (unverified / pending / verified /
rejected), `sellerType`, `sellerTypeVerified`. `POST /admin/users/:id/compliance` (user-management
roles, `reason` required, audited `user.set_compliance` with before/after) sets seller type +
verification, identity status and a DOB correction; changing the type without verifying resets the
verified flag. `AdminUserSummary` returns all five.
