# shared-types

## Purpose
Enums and API shapes shared between the NestJS backend and the Next.js frontend, so the two apps
can't silently drift on things like order/dispute/wallet status values. Types only — no business
logic, no runtime dependencies. Consumed as TS source in dev/test/frontend; compiled to `dist/` only for the
production backend image (see the `exports` gotcha below).

## Key files
- `src/index.ts` — everything lives in this one file for now; split into multiple files only if it
  grows past a few hundred lines.

## Data model
N/A — this package has no persistence of its own. It mirrors enum values that the backend's TypeORM
entities and migrations are the actual source of truth for (see each domain module's own CLAUDE.md).

## Conventions & gotchas
- Enum string values here MUST match the corresponding Postgres check-constraint/enum values exactly
  — if a migration changes an enum's underlying values, update this file in the same change.
- **Source in dev, compiled JS only for the production backend.** `main`/`types` point at
  `src/index.ts`, and both `ts-node`/jest and Next.js resolve that TypeScript directly through the
  workspace symlink. But plain `node` (the production `node backend/dist/main.js`) cannot load
  TypeScript — the compiled backend crashed with `SyntaxError: Unexpected token 'export'` on its
  first import (found by actually running the built artifact during the launch-readiness pass; the
  Docker image had never worked). Fix: `exports` maps a custom condition `wavehub-node-prod` to
  `dist/index.js` (built by `npm run build -w packages/shared-types`, which `npm run backend:build`
  runs first), and production starts node with `--conditions=wavehub-node-prod` (`backend`'s `start`
  and `migration:run:prod` scripts, `backend/docker-entrypoint.sh`). The condition name is
  deliberately unusual — a bundler's built-in `production` condition would have made Next.js pick the
  (unbuilt) `dist` too. `dist/` is gitignored.
- Keep this package to types/enums only. If you're tempted to add a helper function here, ask whether
  it belongs in the specific backend/frontend module instead.
- **`Public*` interfaces (`PublicListingSummary`, `PublicListingDetail`, `PublicSeller`,
  `PublicReview`, etc.) describe API response shapes, not TypeORM entities** — they're hand-written
  to match what a controller actually returns (see `ListingsService#browseActive`/`#findPublicById`),
  deliberately excluding internal-only fields even where the entity would already exclude them
  (e.g. `User.passwordHash` is `select: false`) — treat that as defense in depth, not a reason to
  skip typing the public shape explicitly. **If you change what a controller returns, update the
  matching `Public*` interface in the same change** — nothing enforces these stay in sync
  automatically (there's no runtime validation against them), they're a discipline, not a contract.
- **`RequirementField`/`FaqEntry` are the canonical definitions** — `backend/src/listings/
  service-details.entity.ts` re-exports them (`export type { RequirementField, FaqEntry }`) for
  backward-compat import paths rather than defining its own copy. If you're adding a new type that
  started life in an entity file, prefer moving it here and re-exporting, following this precedent,
  rather than leaving two competing definitions.

## Related modules
- Every backend domain module (`backend/src/orders/`, `backend/src/wallet/`, `backend/src/disputes/`,
  etc.) imports its relevant enums from here instead of redefining them locally.
- `frontend/` imports these same enums for status displays, form options, and API response typing.

## Status
Scaffolded in Phase 0 with the full enum set anticipated by the build plan. As of Phase 1,
`UserStatus` and `PublicUser`/`AuthMeResponse` are live and actually consumed (`backend/src/users/
user.entity.ts` and `users.service.ts#toPublicUser`, `frontend/lib/api.ts`) — keep those three in
sync across both apps if they change. `AdminRole` was expanded from a 3-value placeholder to the
real 6 named roles (client's "Staff Management System" docs — see `SPECIFICATION.md` §5.13) and now
has a real backing column (`users.adminRole`, Phase 8's admin-foundation work) — `toPublicUser()`
reads it for real, no longer hardcoded `null` (see `backend/src/users/CLAUDE.md` and
`backend/src/admin/CLAUDE.md`, whose `AdminGuard` is the actual consumer that gates on it).
`PublicUser` gained `wavecoinBalance` when the frontend wallet page first needed somewhere to read
it from — a real `GET wallet/balance` endpoint exists now too (see
`backend/src/withdrawals/CLAUDE.md`), returning the fuller `PublicWalletBalance`, but `/auth/me`
still carries the raw spendable number for anywhere that just needs the header display, not the
full breakdown. `PublicOrderSummary`/`PublicOrderDetail`/`PublicOrderParty`/
`PublicOrderListingRef`/`PublicOrderPackageRef`/`PublicOrderDeliveryFile` were added alongside
`backend/src/orders/`'s `OrdersService#toSummary` and the frontend's `orders/` pages — same
hand-written-not-derived-from-the-entity discipline as the `PublicListing*` shapes. `PublicMessage`
was added alongside `backend/src/chat/` — `ConversationType`/`MessageType`/`MessageStatus` now have
a backing table too (`ChatService#toPublicMessage`). `PublicDispute`/`PublicDisputeMessage`/
`PublicDisputeEvidence` were added alongside `backend/src/disputes/` — `DisputeStatus`/
`DisputeResolution` now have a backing table too (`DisputesService#toPublic`).
`PublicWalletBalance`/`PublicWalletTransaction`/`PublicWithdrawRequest` were added alongside
`backend/src/withdrawals/` — `WithdrawStatus`/`WithdrawMethod` now have a backing table too
(previously scaffolded-but-unused since Phase 0), and `PublicWalletTransaction` finally gives
`WalletLedgerType`/`WalletLedgerStatus` (backed by `wallet_ledger_entries` since Phase 2, but with
no response shape of its own until now) a `Public*` wrapper, since `GET wallet/transactions` needed
one. `NotificationType`/`PublicNotification` were added alongside `backend/src/notifications/` —
this is a genuinely new enum (not a Phase-0-scaffolded-then-later-used one like every other enum in
this file), since notifications weren't anticipated with a placeholder the way order/wallet/dispute
concepts were. Every enum in this file now has both a backing table and at least one `Public*`
consumer.

`CoachingSessionStatus`/`PublicCoachingSession` (2026-09-16, shipped and verified against a real
Postgres instance — see `backend/src/coaching/CLAUDE.md`) were added alongside
`backend/src/coaching/coaching-session.entity.ts`. `WalletLedgerType` also gained three new values
in the same change (`SessionEscrowHold`/`SessionRelease`/`SessionRefund`) — structurally identical
to the existing `Order*` trio, kept distinct so a ledger listing can tell an order charge from a
session charge apart (`backend/src/wallet/WalletService.getBalanceSummary()` sums both together
when computing a user's earnings — see that module's `CLAUDE.md` for a real bug this asymmetry
caused and how it was fixed). `NotificationType` gained `SessionBooked`/`SessionCompleted`/
`SessionCancelled` for the same feature.

`TournamentStatus`/`PublicTournamentSummary`/`PublicTournamentDetail` (2026-09-16) were added
alongside `backend/src/tournaments/` — admin-posted tournaments with self-service registration; see
that module's `CLAUDE.md` for why the public shape deliberately carries no per-viewer
"am I registered" field. `PublicConversationSummary` (2026-09-17) was added alongside Direct
(non-order) messaging in `backend/src/chat/` — reuses the existing `ConversationType`/`MessageType`/
`PublicMessage` rather than new enums, since Direct conversations share the same underlying tables
as Order chat.

`ListingType` gained a third value, `DigitalKey` (2026-09-17, Steam Keys — LAUNCH_PLAN.md §2d), and
`KeyInventoryStatus`/`SellerListingKeySummary` were added alongside it — see
`backend/src/listings/CLAUDE.md` (the entity/encryption side) and `backend/src/orders/CLAUDE.md`
(the race-safe purchase-claim and key-reveal side, including a real concurrency bug found and fixed
during verification) for the full writeup. `PublicListingSummary`/`PublicListingDetail` were **not**
changed — a DigitalKey listing's live available-key count is reported through the existing
`stockQuantity` field (computed, never the stored column) rather than a new field, keeping the
public shape's surface area the same across all three listing types.

## Subscriptions
`SubscriptionAudience`, `SubscriptionStatus`, `SubscriptionPerks` (all keys optional, extend here),
`PublicSubscriptionPlan`, `PublicUserSubscription`, `AdminSubscriptionPlanSummary`;
`profileBadge: string | null` on `PublicUserProfile` and `PublicCoachSummary`.
- **Battle-royale tournaments (2026-11-14)**: `TournamentFormat` / `TOURNAMENT_FORMATS`,
  `BR_PLACEMENT_POINTS` + `brMatchPoints(placement, kills)`, and the pure `brBracket` / `brMatchTeams`
  that both the backend (room access, "my matches") and the dashboard pages use — keep them pure so
  both sides always agree on who is in which stage (`backend/src/tournaments/CLAUDE.md`).
- `NotificationType.TournamentMatchResult` (`tournament_match_result`, 2026-11-14): a battle-royale
  team's place / kills / points in a lobby match that it didn't win (1st place uses `TournamentMatchWon`).
- **Round 8 (2026-11-19)**: `BrPlayerStat` (`name`, `userId`, `username`, `avatarUrl`, `kills`, `damage`,
  `assists`, `survival` seconds — last three nullable) as `MatchTeamResult.players`;
  `TournamentLeaderboardEntry` gains `fullName`, `nickname`, `country` (ISO alpha-2), `losses`, `draws`.
- **2026-11-22**: Team Finder types (`TeamFinderRole`, `TEAM_FINDER_ROLES`, `TEAM_FINDER_SIZE`,
  `TeamFinderProfile`, `TeamFinderPlayer`, `TeamFinderTeam`, `TeamFinderTeamStatus`,
  `TeamFinderInvite`, `TeamFinderMe`, `TeamFinderSuggestion`, `TeamFinderStats`, chat message),
  `PlatformActivity`, `NotificationType.TeamFinderInvite` / `TeamFinderRequest` / `TeamFinderAccepted`,
  and `PlatformFeatures.homeCountdown` / `homeActivity` / `teamFinder`.
