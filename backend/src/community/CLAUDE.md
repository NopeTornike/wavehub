# backend/src/community

## Purpose
Read-only aggregates behind the site shell ported from the static prototype: the sidebar/home
"N online" counter, per-game active-listing counts (home game grid, marketplace chips), the
marketplace seller-rank ordering, and the signed-in user's own **Wave rank** (topbar profile menu).
No writes, no entities of its own — it queries `users`, `listings`, `orders`, `reviews`, `games`.

## Key files
- `community.service.ts` — the four queries plus `computeWaveRank()` (pure, unit-tested) and the
  exported `ONLINE_WINDOW_MINUTES` (5). `coaching/coaches.service.ts` imports that constant so a
  coach card's online dot means exactly the same thing as the counter.
- `community.controller.ts` — `GET /stats/online`, `GET /stats/games`, `GET /stats/seller-ranks`
  (public) and `GET /me/wave-rank` (`AuthGuard`).
- `community.service.spec.ts` — Wave-rank weights/caps/tier boundaries.

## Data model
Uses `users.lastSeenAt` (migration `1784349000000-CommunityShellAndGameCatalogue`, which also seeded
the 14-game catalogue with `iconUrl`/`sortOrder`). `AuthGuard` calls `UsersService.touchLastSeen()`
on every guarded request; that UPDATE is conditional (only if the stored value is older than 60s) so
it's at most one write per user per minute, and its failure is swallowed — presence must never break
a request.

## Conventions & gotchas
- **Public routes return counts only**, never ids/usernames of who is online. The one per-person
  presence signal is the `online` flag on a *verified coach's* public directory card
  (`PublicCoachSummary.online`) — coaches are public service providers and the prototype's design
  shows it; nothing else exposes an individual's presence.
- "Online" = a guarded request within 5 minutes, accounts `active` or `pending_verification`
  (suspended/banned never count). It's a real signal, not a decoration (root rule #6) — a signed-out
  visitor browsing doesn't count.
- Wave rank uses the prototype's action weights (listing 15, sold 60, bought 20, review 25,
  recent-30-day event 75), but promotion is deliberately **three times harder**: progress and
  activity caps are 1500 each, score cap is 3000, and every tier threshold is tripled;
  tiers are `WAVE_RANK_TIERS` in shared-types. Only the inputs changed (real rows).
- Seller ranks are cached per process for 60s (every marketplace view asks for them).
- Reviews count only `status = 'published'` (the reviews module's real value — an earlier draft used
  `'visible'`, which silently counted nothing).

## Related modules
`users/` (lastSeenAt, touchLastSeen), `auth/` (AuthGuard writes presence), `coaching/` (reuses the
online window), `packages/shared-types` (`OnlineStats`, `GameListingCount`, `SellerRanks`,
`WaveRank`, `WAVE_RANK_TIERS`), `frontend/lib/shell.tsx` (the only consumer).

## Status
Built and verified against the local Postgres in the 2026-09-24 1:1 design port (sidebar counter,
home game counts, topbar Wave rank all render real numbers).

## 2026-09-24
Wave rank counts coaching too: a completed session is a sale for the coach and a purchase for the
student, a session review counts like a seller review, and completed sessions in the last 30 days
are recent events. `CommunityService` is exported (coach profiles show the coach's rank as a
0–100 "Wave Score").

- 2026-10-02: tier names are the owner's list (Starter → WaveHub Apex), same thresholds; each tier has
  an icon (`waveRankIcon` in shared-types, `/assets/rank-icons/rank-N.png`).

- 2026-10-07: **`GET stats/seller-tiers`** (public) → `{ [username]: tierName }` for active sellers
  with an active listing. Only the Wave rank name, same computation as `waveRank`, cached for 60s.
  Product cards show it under the seller's name. Covered by `test/client-round-2.e2e-spec.ts`.

- 2026-10-15: `GET stats/games` counts **item** listings only (services live on `/services`, keys on
  `/steam-keys`), matching the marketplace, which now lists items only.

## Marketplace sellers leaderboard (owner 2026-11-10, `docs/design-mockups/round-6/03`)
- Public `GET stats/seller-leaderboard?sort=overall|products|sales|rating&period=all|30d|7d` →
  `SellerLeaderboard` (top 5 rows + site-wide totals). Unknown values fall back to `overall` / `all`.
- Numbers (Steam keys excluded everywhere, since staff publish them):
  - **products** = the seller's `active` listings now (not period-bound);
  - **sales** = `completed` orders, `completedAt` inside the period;
  - **rating** = average + count of `published` reviews created inside the period.
- Order: overall = sales, review count, products, rating; each tab sorts by its own number first.
  "Highest rating" lists only sellers with ≥1 review in the period. Only `active` accounts. The
  verified mark is the `verified` badge in `user_badges`.
- Cached 60s per (sort, period) per process; `features.sellerLeaderboard = false` (Admin → Settings →
  site blocks) returns `{ visible: false, rows: [] }` without querying. `CommunityModule` imports
  `SettingsModule` for this (the settings service is `@Optional` so unit specs can build it bare).
- e2e: `test/owner-2026-11-12-seller-leaderboard.e2e-spec.ts`.

## Platform activity (2026-11-22)
`GET stats/activity` (public) → `PlatformActivity`: `newUsersToday` (accounts created since Tbilisi
midnight, active or pending), `totalListings` (active listings of active sellers), `solds` (completed
orders), `totalUsers` (active accounts — the home card's "N Gamers Trust WaveHubX"). Cached 60s per
process. The home card is hidden while `features.homeActivity` is off.
