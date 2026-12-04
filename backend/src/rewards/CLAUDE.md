# backend/src/rewards — User Hub rewards

Owner request 2026-11-10 (`docs/design-mockups/round-6/02`): daily tasks staff write, each with XP;
a 7-day streak; a leaderboard top-10; the top 3 of each leaderboard **season** get staff-defined
prizes through a prize box the winner opens on `/hub`. (Seasons replaced weeks on 2026-12-04 — see
"Leaderboard seasons" below.)

## Rules
- **Days are Tbilisi time** (UTC+4, no DST — `tbilisiDay`, `dayStartUtc`); **weeks run Monday–Sunday**
  (`weekStartOf`). All helpers are pure and exported (unit-tested in the e2e spec).
- **Tasks** (`reward_tasks`): title, optional description, `trigger`, `target`, `xp`, `period`
  (`daily` = repeats each day, `once` = an achievement over all time), `isActive`, `sortOrder`.
  Staff choose *what* counts, never *who* did it. Triggers and the rows they count
  (`RewardsService.counts`, one SQL per window):
  - `login` / `visit_marketplace` / `visit_services` / `visit_steam` / `visit_tournaments` /
    `visit_coaching` — `reward_visits`, written by `POST rewards/checkin` (the shell, once a day per
    browser — `lib/rewards.ts`) and `POST rewards/visit {page}` (those pages; `/services` counts as
    both marketplace and services). Opening `/hub` counts as the check-in too. These are the only
    self-reported ones; each pays at most once a day.
  - Buying (orders as buyer, not pending/cancelled/refunded/expired, by order `createdAt`):
    `purchase` (any), `buy_skin` / `buy_account` / `buy_game_item` (listing category slug `skins` /
    `accounts` / `items`), `buy_steam_key` / `buy_service` (order `listingType`), `spend_amount`
    (**GEL**, sum of `buyerTotalWaveCoin`), `complete_order` (completed, by `completedAt`).
  - Money in: `topup` (count of positive `topup` ledger rows), `topup_amount` (**GEL**, their sum —
    "top up 40 GEL" = `topup_amount`, target 40), `redeem_promo` (`promo_redemptions`).
  - Social: `favorite_listing` / `favorite_coach` (`listing_favorites` / `coach_favorites`),
    `follow` / `follow_coach` (`user_follows`, coach = verified coach), `send_message` (`messages`
    sent), `review` (product reviews), `review_coach` (`coaching_session_reviews`).
  - `book_session` (not cancelled), `complete_session` (completed, by `completedAt`),
    `tournament_join` (teams the user captains or is a member of), `list_item` (listings created),
    `sell` (orders as seller completed).
  - `REWARD_AMOUNT_TRIGGERS` (shared-types) marks the GEL ones; the hub shows "12 / 40 GEL" and the
    admin form asks "how many GEL". `target` is 1–100000.
- **Done = by task id** (2026-11-14): a daily task is done when the user has a credit for it with
  today's key; an achievement when any credit for it exists. Editing a task (title, target, trigger,
  daily ↔ once) keeps it done for people who finished it and never pays twice. **Deleting and
  re-creating a task does reset it** (new id; the old XP stays) — edit instead.
- **Crediting**: `GET rewards/hub` checks today's and yesterday's daily tasks and all achievements,
  and inserts `reward_xp` rows with a per-user unique `key` (`task:<id>:<day>`, `task:<id>:once`,
  `streak:<day>`) using `ON CONFLICT DO NOTHING` — a task pays once however many requests race. XP is
  credited only when the hub is opened (yesterday is re-checked, so a 23:59 task isn't lost); the
  ledger `createdAt` decides which season the XP counts for, so a finalized season never changes.
- **Levels**: level L starts at `50·L·(L−1)` XP (`levelFor`). The profile card's name is the user's
  real Wave rank.
- **Streak**: consecutive days with a `login` visit ending today (or yesterday). Every 7th day pays
  `platform_settings.rewardStreakBonusXp` (default 200) once and sends a `reward_streak`
  notification. The 7 boxes show the position in the current 7-day cycle.
- **Leaderboard**: XP earned in the current season, active **non-staff** accounts only, top 10, ties
  broken by who got there first; cached 30s per season. `me.place` is the caller's rank (null for staff).
- **Prizes**: `reward_prizes` (place 1–3: title, description, image — uploads keep transparency).
  An hourly cron (`7 * * * *`, `finalizeEndedPeriods`) settles every season that has ended and isn't
  settled: the top 3 with a configured prize get a `reward_wins` row (prize snapshotted;
  `weekStart` = the season's first day) — unique `(weekStart, place)` makes it safe on several
  instances and repeat runs — plus a `reward_weekly_prize` notification and a staff-bell entry.
  `POST admin/rewards/finalize {periodStart?}` runs it by hand: with `periodStart` that one season
  (404 unknown, 400 not ended yet), without it every ended season (the Admin → Rewards button).
  The winner opens the box (`POST rewards/wins/:id/open`, winner only, 404 otherwise); staff hand
  the prize over themselves and mark it delivered. **No money moves automatically** — a prize is a
  description; if it's balance, staff add it through the normal audited wallet tools.
- **Switch**: `platform_settings.features.rewardsHub` (Admin → Rewards). Off → the hub returns
  `{ enabled: false }`, check-ins / visits are ignored, the cron does nothing, the sidebar link hides.

## API
- Player (session): `GET rewards/hub`, `POST rewards/checkin`, `POST rewards/visit`,
  `POST rewards/wins/:id/open`.
- Staff (Super Admin, Operation Lead, Main Administrator; every mutation audit-logged as
  `rewards.*`): `GET admin/rewards`, `POST admin/rewards/tasks`, `POST admin/rewards/tasks/:id`,
  `DELETE admin/rewards/tasks/:id` (earned XP stays — the ledger's `taskId` becomes NULL),
  `POST admin/rewards/prizes/:place` (empty title removes it), `POST admin/rewards/prizes/:place/image`,
  `POST admin/rewards/settings {streakBonusXp?, enabled?}`, `POST admin/rewards/wins/:id/delivered`,
  `POST admin/rewards/finalize`.

## Leaderboard seasons (owner 2026-12-04)
"The leaderboard should end after a month … now it should go to 25 January."
- `reward_periods` (`startDay` date PK, `endDay`, `finalizedAt`; migration
  `1784404000000-RewardPeriods`, seeded `2026-11-30 → 2027-01-25`). The season containing today is
  the current one. When the last one has ended, the next is created lazily (`currentPeriod`, insert
  `ON CONFLICT DO NOTHING`): it starts the day after and lasts one calendar month (`nextPeriod`:
  same day-of-month next month minus a day, clamped — `addMonths`). Cached 30 s per day.
- Staff move the running season's last day: `POST admin/rewards/settings {periodEnd: 'YYYY-MM-DD'}`
  (400 if before today / the start, or more than 24 months out). Audited with the other settings.
- API: `GET rewards/hub` returns `periodStart`, `periodEnd`, `periodEndsAt` (and the old
  `weekStart` / `weekEndsAt` as aliases for cached clients) and `xp.period`; `RewardWinView.periodEnd`
  (a win from before seasons falls back to its week's Sunday); `GET admin/rewards` has
  `period: {start, end, endsAt}`.

## Schema
Migration `1784396000000-RewardsHub`: `reward_tasks`, `reward_visits` (PK userId+day+page),
`reward_xp` (unique userId+key, index on createdAt), `reward_prizes`, `reward_wins` (unique
weekStart+place — since seasons, `weekStart` holds the season's first day), `platform_settings.rewardStreakBonusXp`;
`reward_periods` (`1784404000000-RewardPeriods`). Seeds the mockup's starter tasks (all
real checks; staff can edit or switch them off). Raw SQL throughout — no TypeORM entities.

## Tests
`backend/test/owner-2026-11-12-rewards.e2e-spec.ts`: helpers, once-per-day crediting, staff kept off
the board, the 7-day bonus once, task CRUD + validation, season helpers, finalization exactly once
(current season 400, unknown 404, the cron settles nothing twice), moving the season end, winner-only
opening, delivered flag, switch off, audit rows.

## Frontend
`/hub` (`pages/hub.tsx`, `uh-` CSS), `components/rewards/RewardChest.tsx` (the drawn chest; `open`
animates the lid), Admin → `pages/admin/rewards.tsx` (`rw-` CSS), `lib/rewards.ts`,
`lib/features.ts`. See `frontend/CLAUDE.md`.
