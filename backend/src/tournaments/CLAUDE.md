# tournaments

## Current model (2026-09-24 — supersedes the "first version" description below)
Built for docs/design-mockups 01–03, 07, 08, 10, 11, 13. Staff post a tournament, **teams** register,
staff **verify teams** and **record matches** (scores + per-player stats). Still no automated
matchmaking/bracket generation or prize payout — everything shown is what staff or captains entered.
- **Teams** (`tournament-team.entity.ts`, `tournament_teams`): every registration is a team.
  `tournaments.teamSize` (1 = solo). Solo: `POST tournaments/:id/register` creates a verified
  one-player team named after the user. Squad: `POST tournaments/:id/teams` (`RegisterTeamDto`:
  name, tag, coachName, `members` = exactly `teamSize` in-game names, no duplicates) — the caller
  is the captain, the team starts `pending`. Team names are unique per tournament
  (case-insensitive index); one team per captain per tournament. The captain's
  `tournament_registrations` row carries `teamId` (ON DELETE CASCADE), so "my tournaments" stays one
  query. `POST tournaments/:id/teams/mine/logo` (byte-sniffed image, 2MB), `POST
  tournaments/:id/withdraw` (only while `open`/`upcoming`). Capacity = `maxPlayers` players
  (= `floor(maxPlayers/teamSize)` teams); rejected teams don't count.
- **Registration runs in a transaction with `SELECT … FOR UPDATE` on the tournament row** — the old
  count-then-insert could overfill a tournament under concurrent requests (e2e
  `tournaments.e2e-spec.ts` fires 5 parallel registrations at a 2-player tournament).
- **Matches** (`tournament-match.entity.ts`, `tournament_matches`): stage
  (group/round/quarterfinal/semifinal/final), groupName, roundLabel, teamA/teamB (must belong to the
  tournament, not the same team; ON DELETE SET NULL → shows "TBD"), map, bestOf, scheduledAt,
  status (scheduled/live/completed), scoreA/B, `stats` jsonb `{a,b: {coach, players:[{name, kills,
  kd, damage, rating, assists, mvp}]}}` (bounded nested DTOs, missing stats stored as null).
- **Prize breakdown**: `tournaments.prizes` jsonb (`TournamentPrizes`: places with amount + rewards,
  specialRewards, note) via nested `PrizesDto`.
- **Rules**: still text, one rule per line, rendered as "Title: description".
- **Status** gained `in_progress`. `teamSize` can't change once teams exist (409).
- Public: `GET tournaments/:id/teams` (pending + verified; captain *username* only),
  `GET tournaments/:id/matches`, `GET tournaments/:id/matches/:matchId`. Own:
  `GET me/tournaments` (`MyTournamentEntry[]`), `GET me/tournament-matches` (matches of the caller's
  teams — captain only; squad members are in-game names, not linked accounts). Admin (same
  `TOURNAMENT_MANAGEMENT_ROLES`, all audit-logged): `GET admin/tournaments/:id/teams`,
  `POST admin/tournaments/:id/teams/:teamId/status`, `POST/POST/DELETE admin/tournaments/:id/matches[/:matchId]`.
- Migration `1784354000000-TournamentTeamsAndMatches` (moves existing registrations into verified
  one-player teams).
- Frontend: `/tournaments`, `/tournaments/mine`, `/tournaments/hub`, `/tournaments/[id]`,
  `/tournaments/[id]/matches`, `/tournaments/[id]/matches/[matchId]`, admin
  `components/admin/TournamentOps.tsx` — see `frontend/CLAUDE.md`.
- Tests: `tournaments.service.spec.ts` (17 unit), `test/tournaments.e2e-spec.ts` (roster/capacity/
  verification/privacy, matches, team-size lock, concurrency).

## Purpose
Admin-posted tournaments that users browse and self-register into. LAUNCH_PLAN.md §2b's confirmed
"right first version": no bracket/matchmaking engine, no automated prize payout — an admin creates
a tournament (game, name, description, prize as free text, start date, player cap, cover image),
users register with one click, and that's the whole lifecycle for this first version. Prize
distribution and match results are handled manually/off-platform, same as the static prototype
this was ported from.

Entirely new scope — `SPECIFICATION.md` has zero mentions of tournaments, so there was no existing
product decision to reconcile; `TOURNAMENT_MANAGEMENT_ROLES` reuses `backend/src/coaching/
CLAUDE.md`'s `COACH_MANAGEMENT_ROLES` trio (`OperationLead`, `MainAdministrator`,
`MarketplaceCoachingOpsManager`) as the closest existing precedent rather than inventing a new
role grouping for one small feature.

## Key files
- `tournament.entity.ts` — `Tournament`: `gameId` (FK to the existing `Game` taxonomy, required —
  unlike `Coach.gameId` this is not nullable, every tournament is for exactly one game), `name`
  (varchar 70), `description` (text), `prize` (varchar 60, deliberately free text — "5,000 WC",
  "1000 GEL", "Steam Wallet Code" all need to fit, not a WaveCoin amount column), `status`
  (`TournamentStatus`: `Open`/`Upcoming`/`Completed`, default `Upcoming`), `startDate` (date),
  `maxPlayers` (integer, default 64), `coverImageUrl` (nullable varchar, same `StorageService`
  pattern as `ListingImage`/`Coach` photos).
- `tournament-registration.entity.ts` — `TournamentRegistration`: `tournamentId`/`userId` FKs,
  both `onDelete: 'CASCADE'` (deleting a tournament or a user cleans up registrations
  automatically — verified in a real browser check: deleting a tournament with a live registration
  removed the registration row too, no orphan left behind), `@Unique(['tournamentId', 'userId'])`
  is the actual duplicate-registration guard, `registeredAt`.
- `tournaments.service.ts` — `TournamentsService`. Public: `browse` (game/status filter +
  pagination), `getOrThrow`, `register`, `listMyRegisteredIds`. Admin: `create`/`update`/
  `setCoverImage`/`remove`. **`toPublic()` deliberately does not include an "am I registered"
  field on the shared public shape** — see the gotcha below.
- `tournaments.controller.ts` — `TournamentsController`. `GET tournaments/mine` **must stay
  registered before** `GET tournaments/:id` — same Express route-ordering gotcha documented
  throughout this codebase (`backend/src/coaching/CLAUDE.md`, `backend/src/listings/CLAUDE.md`).
  Admin routes (`POST admin/tournaments`, `POST admin/tournaments/:id`, `POST
  admin/tournaments/:id/cover`, `DELETE admin/tournaments/:id`) are gated by `AdminGuard` +
  `@RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)` and audit-logged on every mutation, matching
  the non-negotiable rule in root `CLAUDE.md`.

## Data model
`tournaments` + `tournament_registrations` (migration: `CreateTournaments`). No seed data in the
migration — a fabricated tournament would violate root `CLAUDE.md` rule #6 ("never show fabricated
data as if real"); the one tournament visible in dev (`WaveHub PUBG Mobile Cup`) was created
through the real admin UI during verification, not seeded.

## Conventions & gotchas
- **No "am I registered" field on `PublicTournamentSummary`.** This was actually written once (a
  hardcoded `isRegistered: false`) and then removed — `AuthGuard` (`backend/src/auth/
  auth.guard.ts`) has no optional-auth mode anywhere in this codebase, so a public, cacheable
  `GET /tournaments` endpoint has no way to know who's asking. The real per-viewer state comes from
  a second, authenticated call: `GET /tournaments/mine` returns just the caller's own registered
  tournament ids, and the frontend cross-references the two client-side
  (`frontend/pages/tournaments/[id].tsx`). Don't re-add a personalized field to the public shape —
  add a new `/mine`-style endpoint instead, same pattern as `backend/src/coaching-sessions/
  CLAUDE.md`'s `mine-as-buyer`/`mine-as-coach`.
- **`register()` enforces three things, in order**: `status === Open`, `registeredCount <
  maxPlayers`, then attempts the insert and catches a Postgres `23505` unique-violation (the
  `@Unique(['tournamentId','userId'])` constraint) to turn a race-condition duplicate into a clean
  `ForbiddenException('You are already registered for this tournament')` instead of a raw 500 —
  same pattern as `ReviewsService`'s duplicate-review guard.
- **Entry can be paid (since 2026-12-04)** — see "Paid entry" at the end of this file. (It used to
  be always free.)
- `prize` is plain free text, not a WaveCoin amount — don't try to parse or sum it, and don't
  connect it to `WalletService` (see above).

## Related modules
- `backend/src/admin/` — `AdminGuard`/`@RequireAdminRole`/audit logging that every admin mutation
  here goes through.
- `backend/src/storage/` — backs `setCoverImage()`, identical shape to `ListingsService.addImage()`.
- `backend/src/coaching/` — the closest existing precedent for the admin-role grouping and the
  public-vs-`/mine` split; read that module's doc first if either pattern is unclear here.
- `packages/shared-types/` — `TournamentStatus`, `PublicTournamentSummary`/`PublicTournamentDetail`
  (currently identical shapes; kept as two names in case the detail view needs to grow fields the
  list view shouldn't carry).
- `frontend/pages/tournaments/{index,[id]}.tsx`, `frontend/pages/admin/tournaments.tsx` — see
  `frontend/CLAUDE.md` for what's built and how it's wired.

## Status
**Done (2026-09-16)** — backend and frontend both real, not mocked. Migrated and verified against
a live Postgres instance and through a real browser click-through (not just curl): logged in as
`testadmin`, created a tournament through the real admin UI (game/name/description/prize/status/
date/maxPlayers), uploaded a real cover image (`POST admin/tournaments/:id/cover`, confirmed via a
direct DB check that `coverImageUrl` pointed at the uploaded file), browsed the public
`/tournaments` list and confirmed the card grid + status-tab filter render correctly, opened the
detail page and clicked through all four tabs (General/Prize Pool/Rules/Top Players — the latter
two are static content, same as the static-prototype reference, not per-tournament data the
backend has), registered as a buyer and confirmed the "REGISTERED ✓" state updates immediately
with no reload, confirmed the registration row in a direct `psql` query, edited the tournament
through the admin UI and confirmed the change rendered, deleted a test tournament via the API and
confirmed via `psql` that its registration row was cascade-deleted too. 9 unit tests
(`tournaments.service.spec.ts`) cover `register()`'s three-step validation (status/capacity/
duplicate) and the admin CRUD methods.

**Found and fixed a real, pre-existing bug during this verification pass** (not scoped to
tournaments — it silently affected every uploaded image in the whole app): `helmet()`'s default
`Cross-Origin-Resource-Policy: same-origin` header on every response, including everything under
`/uploads`, was making the browser silently drop any `<img>`/`background-image` load of an
uploaded file from the frontend's origin (`ERR_BLOCKED_BY_RESPONSE.NotSameOrigin` — not a CORS
error, so `read_network_requests` was the only way this surfaced; nothing about it showed up in
`read_console_messages`). Fixed in `backend/src/main.ts` by passing `crossOriginResourcePolicy: {
policy: 'cross-origin' }` into `helmet()` — safe because this app's frontend and backend are
deliberately cross-origin already (see `CORS_ORIGIN` right below that line). This likely means
every previously-"verified" image-upload feature in this app (listing photos, coach profile
photos) has silently never rendered in a real browser until now — worth a quick re-check next time
any of those pages are touched, since their own `CLAUDE.md` Status sections don't mention this.

## 2026-09 details + rules (supersedes "no per-tournament rules field")
Migration `1784353000000-TournamentDetails`: `details` jsonb (default `{}`) and `rules` text.
`details` is validated with listings' `@IsItemAttributes` (same bounds) and its known keys/labels
are `TOURNAMENT_DETAIL_KEYS` in shared-types (format, mode, region, platform, checkInTime,
startTime, registrationDeadline, entryFee, teamSize, minimumRank, bracketType, matches, whoCanJoin,
communication, organizer — the prototype's pre-join facts). `rules` ≤5000 chars, one rule per line.
Admin create/edit (`/admin/tournaments`) has a collapsible details form + rules textarea; the public
detail page (`tournaments/[id].tsx`, the prototype's pre-join layout) shows "To be announced" for any
unset fact, Entry Fee defaults to free, and the Rules tab lists the real rules (or the prototype's
"not published yet" line). Its Prize tab shows the real prize only and the Teams tab the real
registration count — the prototype's invented prize split and demo teams are not ported (rule #6).
Note: sending `{"details": {"__proto__": ...}}` is stripped by class-transformer and so saves `{}` —
harmless (no pollution), just clears the details.

## 2026-10-01 Draft status
- `TournamentStatus.Draft` = not published. Public `GET tournaments` excludes drafts (even with
  `?status=draft`), and `GET tournaments/:id`, `/teams`, `/matches`, `/matches/:matchId` answer 404 for
  a draft (`getPublishedOrThrow`); drafts are also dropped from "My Tournaments" and the hub's matches.
  Registration already requires `open`.
- Staff use `GET admin/tournaments` (all, incl. drafts) and `GET admin/tournaments/:id/matches`
  (tournament-management roles); `pages/admin/tournaments.tsx` and `TournamentOps` call these.
- Publish = set the status to `open`/`upcoming`/… via the normal admin update.

## 2026-10-01 Registration fields + linked team accounts (supersedes "one-click solo" / "in-game names only")
- **No one-click registration.** Solo `POST tournaments/:id/register` takes `RegisterSoloDto`
  (`inGameName` 1–30, `inGameId` 2–40, letters/digits/`#-_.:`/space — Riot `Name#TAG`, Steam `STEAM_0:1:…`).
- **Squads link real accounts**: `RegisterTeamDto.players` = exactly `teamSize` × `{player, inGameName,
  inGameId}`, where `player` is a WaveHub username (case-insensitive, leading `@` ok) or account id.
  Every account must be `active`; the captain must be one of them (stored first); no account twice;
  nobody already on a team in this tournament (409). Teammates get a `tournament_team_added`
  notification (best-effort, deep-links to the tournament).
- Table `tournament_team_members` (`tournament-team-member.entity.ts`, migration
  `1784359000000-TournamentTeamMembers`): one row per player, `UNIQUE (tournamentId, userId)` named
  `UQ_tournament_team_members_user` (the DB backstop; `registerLocked` maps its 23505 to 409 — the name
  must not contain "name", which maps to the team-name conflict). The migration backfilled each
  existing team's captain; older squads' other players remain names in `members` only.
  `tournament_teams.members` (in-game names, roster order) is still written — match stats and the
  player count use it.
- `PublicTournamentTeam.players` (`username`, `avatarUrl`, `inGameName`, `isCaptain`); `inGameId` is
  only included for staff (`GET admin/tournaments/:id/teams`, status changes) and the caller's own
  team (`GET me/tournaments`, registration responses) — never on the public Teams tab (e2e-checked).
- **Teammates are participants**: `GET me/tournaments`, `GET tournaments/mine` and
  `GET me/tournament-matches` include teams the caller plays on, not just captains. Only the captain
  withdraws (which cascades the member rows).
- `GET tournaments/player-lookup?q=` (AuthGuard, `LOOKUP_THROTTLE` 30/min) → `{id, username,
  avatarUrl}` of an active account, else 404; registered before `GET tournaments/:id`.
- Tests: unit (roster rules, captain-first order, notifications), e2e `tournaments.e2e-spec.ts`
  (linked accounts, lookup, privacy of in-game ids, teammates in My Tournaments/hub).

## Discord contact (client feedback #6, 2026-10-04)
- `tournament_teams.discord` (migration `1784382000000-TournamentTeamDiscord`) is **required** on
  solo and squad registration. `DISCORD_CONTACT` in `dto/register-team.dto.ts` accepts a
  `discord.gg` / `discord.com` invite or a Discord username.
- `toPublicTeam` exposes it only with `withInGameIds`, i.e. to staff and the caller's own team
  (`GET me/tournaments`). It never appears on the public Teams tab.
- After registering, the frontend goes to `/tournaments/[id]/registered`: success, start, the
  community Discord, and a button to the hub.

## 2026-10-24 Staff notification + linked stat players
- A squad registration (team `pending`) notifies the tournament staff (`notifyStaff`, key
  `team:<id>`). `TOURNAMENT_MANAGEMENT_ROLES` now lives in `tournaments.service.ts`; the controller
  imports it.
- **Match stat lines can name a WaveHub account**: `MatchPlayerStatDto.username` (a username, a
  leading `@`, or an account id).
  - It is resolved on save to `userId`, stored in the `stats` jsonb. An unknown or inactive
    account is a 400.
  - Every public match read (`withPlayerAccounts`) adds the account's current `username` and
    `avatarUrl`; inactive accounts fall back to the plain name.
  - Admin entry: `@username | kills | …` lines, plus chips for the team's linked players
    (`components/admin/TournamentOps.tsx`). The match page shows the photo and links the profile.

## 2026-10-28 Game room (tournament dashboard)
Migration `1784389000000-TournamentGameRoom`.
- **Room details**: `tournament_matches.room` jsonb holds `{ a?, b? }`. Each side is a
  `MatchRoomSide`: `{ open, roomId, password, slot, serverUrl }`.
  - PUBG-style lobbies use roomId / password / slot.
  - CS2-style matches use `serverUrl`.
  - `ROOM_SERVER_URL` in `dto/match.dto.ts` allows only `steam://connect/host[:port]` or `https://`.
- **Staff**:
  - `POST admin/tournaments/:id/matches/:matchId/room` (`MatchRoomDto`) sets the sides. It is
    audited as `tournament.match_room`, with only open flags in the metadata and never the
    passwords.
  - `GET admin/tournaments/:id/matches` now returns `AdminTournamentMatch` (the public match plus
    `room`).
- **Players**: `GET me/tournament-matches/:matchId/room` returns `MatchRoomView`.
  - 403 unless the caller is a member of team A or B and that team is **verified**. A rejected or
    removed team loses access.
  - 404 for a draft tournament.
  - `status: 'available'` only when staff opened that side and it has details. Otherwise it is
    `'locked'`, with no details at all.
  - It carries `gameName` and the game's `launchUrl`.
- **The room is never part of a public or "my matches" response** (`toPublicMatch` doesn't read it;
  e2e-checked).
- **Launch link**: `games.launchUrl`, editable in Admin → Games (`UpdateGameDto.launchUrl`, https
  only). PUBG Mobile is seeded with the owner's universal link.
- Frontend:
  - `components/GameRoomCard.tsx` sits on `/tournaments/hub` under "Upcoming match". It is
    available (tap to open) or "დაბლოკილია 🔒", has copy buttons and an "Open <game>" /
    "Go to server" button, and polls every 30s.
  - Admin → Tournaments → match → "თამაშის ოთახი" is the per-team editor.
- e2e: `test/client-round-5.e2e-spec.ts`.

## 2026-11-01 Game room for pending teams + redesign
- Production: Tornike's team (SHADOW VIPERS) was `pending` but already scheduled in matches, so
  `GET me/tournament-matches/:id/room` answered 403 and the card hid itself — it looked missing.
- Now a member (or the captain, for older squads linked only by `captainUserId`) of a **pending**
  team gets 200 with `status: 'locked'`, `teamPending: true` and `room: null` — never any details,
  even if staff already opened that side. Rejected teams and outsiders still get 403.
  `MatchRoomView.teamPending` is new in shared-types.
- `components/GameRoomCard.tsx` follows Tornike's before/after screens: checklist (Room ID /
  password / slot), lock notice (or "team not verified yet"), "View" button, then copyable details,
  info note and "Open <game>".
- e2e: `test/client-round-5.e2e-spec.ts` ("a pending team sees the card locked…").

## 2026-11-06 Game Manager
`TOURNAMENT_MANAGEMENT_ROLES` includes `AdminRole.GameManager`. Every admin tournament route checks
the tournament's game against its tournament games (`assertTournamentInScope`; create and a
`gameId` change check the new game); `GET admin/tournaments` is filtered to them. Team-registration
staff notifications go only to Game Managers of that game. See `backend/src/admin/CLAUDE.md`.

## 2026-11-10 Points, notifications, round-robin, leaderboard (owner round 6)
Migration `1784395000000-TournamentPointsRemindersLeaderboard`. Mockups: `docs/design-mockups/round-6/`.
- **Points**: `tournaments.pointsPerWin` (3), `pointsPerLoss` (0), `qualifyPoints` (null = not
  announced), on create/update DTOs and `PublicTournamentSummary`. The frontend computes the group
  table (`lib/tournaments.tsx` `groupStandings`) — points come only from completed group matches.
- **Player notifications** (`tournament-notifier.service.ts`, `TournamentNotifier`). Every player on a
  team is notified: roster rows plus `captainUserId`. All of it is best-effort, so a failed
  notification never fails the staff action. Each event:
  - team verified / rejected → `tournament_team_verified` / `_rejected`;
  - match created or its teams / time changed → `tournament_match_scheduled`;
  - staff open a room side (closed → open with details) → `tournament_room_open` for that side only,
    and it never carries the room details;
  - result: a match goes `completed` with unequal scores → `tournament_match_won` ("A 2:1 B · +3
    ქულა") for the winners and `tournament_match_lost` ("წააგეთ — გამარჯვებული: X") for the losers.
    Sent once, claimed with `resultNotifiedAt`. The migration stamped already-completed matches, so
    the release notified nobody.
  - status moved into `in_progress` → `tournament_started` (fire-and-forget);
  - reminders: `@Cron('*/5 * * * *') sweepReminders` sends the 1-hour reminder and the 24-hour one,
    each once. Both are claimed with `UPDATE … RETURNING`. The 1-hour reminder also stamps the 24-hour
    one, so a late-scheduled match gets one message. Changing `scheduledAt` clears both stamps.
    Draft and completed tournaments are skipped.
- **Round-robin**: `POST admin/tournaments/:id/matches/round-robin` (`RoundRobinDto`: 2–16 team ids,
  group, startAt, intervalMinutes, map, bestOf). It creates every pairing of one group using the
  circle method (`Round N` labels), spaced `intervalMinutes` apart. Pairings already in that group
  are skipped, so a second click creates 0. Audited as `tournament.round_robin`.
- **Leaderboard** (`tournament-leaderboard-entry.entity.ts`, `tournament_leaderboard_entries`,
  `TournamentLeaderboardService`). Entries are hand-entered:
  - `player` rows link an active account, entered as `@username` or an id;
  - `team` rows are a name plus an optional logo (`POST …/:entryId/logo`, 2MB, byte-sniffed);
  - every row has wins / kills / points and an optional game.
  - Public `GET tournaments/leaderboard?gameId=` returns `{visible, players (top 3), teams (top 5)}`,
    ordered by points, then wins, then kills. It is cached for 30s per game filter and cleared on any
    staff change. Player rows show only public profile data.
  - The show/hide switch is `platform_settings.features.tournamentLeaderboard`, set with
    `POST admin/tournament-leaderboard/visibility`. When hidden, the response is `visible: false`
    with no rows.
  - Staff routes are `GET/POST admin/tournament-leaderboard[/:entryId]`, `DELETE …/:entryId`,
    `…/logo` and `…/visibility`. They take `TOURNAMENT_MANAGEMENT_ROLES`; Game Managers are limited
    to their games, and a row with no game is outside their scope. All of them are audited
    (`tournament.leaderboard_*`).
- e2e: `test/owner-2026-11-10-tournaments.e2e-spec.ts`.

## 2026-11-14 Battle royale format + Tournament Dashboard (owner round 7, Gio; docs/design-mockups/round-7)

- **`tournaments.format`** — `versus` (A-vs-B matches; CS2) or `battle_royale` (all teams of a group /
  stage in one lobby match; PUBG). Migration `1784398000000-BattleRoyaleTournaments` adds it (default
  `versus`) and sets existing `pubg-mobile` / `free-fire` / `fortnite` tournaments to `battle_royale`;
  a new tournament without `format` gets that game-based default (`defaultFormat`, `BR_GAME_SLUGS`).
  Also `groupAdvance` (Top N per group → semifinal / playoffs, default 2) and `semifinalAdvance` (Top N
  of the semifinal → final, default 4), and `tournament_teams.groupName` (staff-assigned, `A`–`H`).
- **`tournament_match_results`** (unique `matchId`+`teamId`): placement (nullable), kills, points.
  Points are computed server-side by shared-types `brMatchPoints` — the standard PUBG table
  `BR_PLACEMENT_POINTS = [10,6,5,4,3,2,1,1]` + 1 per kill. A "win" = 1st place in a match.
- **Standings are never stored** — shared-types `brBracket(matches, teams, {groupAdvance,
  semifinalAdvance, completed})` derives group tables, the semifinal table (top `groupAdvance` of every
  group once all group matches are completed, plus any team with a semifinal result), the final
  (top `semifinalAdvance` of a completed semifinal, plus any team with a final result) and the
  champion (final completed). `brMatchTeams` says who plays a match: its results, else the group's
  teams / the stage's qualified teams. The backend uses it for room access and `/me/tournament-matches`.
- Staff routes (all audited, tournament-scope checked, declared before `matches/:matchId`):
  `POST admin/tournaments/:id/teams/:teamId/group {groupName|null}`,
  `POST admin/tournaments/:id/groups/auto {groups, reset?}` (verified teams, smallest group first),
  `POST admin/tournaments/:id/matches/battle-royale {stage, groupName?, count 1–12, startAt,
  intervalMinutes, map?}` (roundLabel "Match k/N"), `POST admin/tournaments/:id/matches/:matchId/results
  {results:[{teamId, placement|null, kills}], complete?}` (replaces the match's results; duplicate team
  or place → 400).
- **Game room**: a battle-royale match has ONE lobby — `room.a`, shown to every team `brMatchTeams`
  puts in the match (side `a`); staff edit it as one "lobby" in Admin → Tournaments.
- **Versus fix (round-7/39)**: a scheduled match given both scores without a status is completed
  (`applyMatchDto`); the match list / details pages also show "VS" instead of a score until a match is
  live or completed.
- **Notifications (same `TournamentNotifier`, branching on `tournaments.format`)**: the players of a
  battle-royale match are `brMatchTeams` (results, else the group's teams / the qualified teams),
  resolved by `TournamentsService.brTeamsOf` (registered on the notifier with `setBrTeamsResolver` —
  the notifier can't inject the service, which already injects it).
  - scheduled: `adminBrMatches` (and time changes) → `tournament_match_scheduled` "Group A · Match 1/5 ·
    date · „tournament“". A semifinal / final lobby nobody has qualified for yet notifies no one.
  - room: opening the lobby (side a) → `tournament_room_open` to every team in it, no details.
  - reminders: the 5-minute sweep includes battle-royale matches; when nobody plays one yet, the
    claimed stamp is given back so the teams are reminded once they are known.
  - result: once per match (`resultNotifiedAt`), when it is completed with results → 1st place gets
    `tournament_match_won` ("გილოცავთ, 1-ლი ადგილი! 🏆"), every other team `tournament_match_result`
    ("მატჩის შედეგი: 3rd ადგილი", body place · kills · +points), linking the match page.
  e2e: `test/battle-royale.e2e-spec.ts`.

## 2026-11-19 Tournament Ranking + per-player battle-royale stats (owner round 8)

Migration `1784399000000-TournamentRankingAndPlayerStats`.
- **Leaderboard rows** gain `nickname` (≤40, shown as “The Tiger”), `country` (ISO alpha-2, stored
  upper-case), `losses`, `draws` — all hand-entered in Admin → Tournaments → Leaderboard (Players /
  Teams tabs). An empty string clears nickname / country. The public view adds `fullName` (first +
  last name, else the username) for player rows.
- **`GET tournaments/ranking?kind=player|team&gameId=`** (declared before `tournaments/:id`): the Top 10
  of one kind (`RANKING_SIZE`), ordered like the leaderboard, cached 30 s alongside it (every save /
  delete / visibility change clears both caches). Same show/hide switch: hidden →
  `{ visible: false, entries: [] }`. No PII (public projection only).
- **Per-player stats in a battle-royale match result**: `tournament_match_results.players` jsonb
  (default `[]`), lines `{ name, userId, kills, damage, assists, survival (seconds) }` (≤8 per team;
  kills 0–99, damage 0–100000, assists 0–99, survival 0–7200, each of the last three nullable).
  `POST admin/tournaments/:id/matches/:matchId/results` takes `results[].players`; a name written
  `@username` is linked to that account (unknown → 400). The public match carries the lines with the
  account's current `username` / `avatarUrl` filled in by `withPlayerAccounts`. Team kills stay their
  own field (the admin editor fills it with the sum of the lines).
e2e: `test/battle-royale.e2e-spec.ts` (player stats, ranking).
- **2026-11-22 (Team Finder)**: `TournamentsModule` exports `TournamentsService`; Team Finder
  registers a full 5/5 team through `registerTeam` and then calls `adoptTeamLogo(teamId, url)` to copy
  its logo onto the tournament team. See `backend/src/team-finder/CLAUDE.md`.

## Round 10 — paid tournaments (2026-11-28)
A tournament is paid when `isPaidTournament(details)` (shared-types: entry fee not empty / 0 / free /
უფასო). Then `register` and `registerTeam` (and Team Finder's `team/register`, which passes them
through) need `ageConsent` + `rulesConsent` (400), every player's account DOB must show 18+
(`assertAdultPlayers`, 403 naming the players), and each player gets `tournament_age` +
`tournament_rules` consent rows with the tournament id. Free tournaments are unchanged.

## Paid entry (owner 2026-12-04)
"On tournament registration the payment isn't taken — whoever registers should pay, then register
… who already registered: ask for payment on login, and keep them pending while they haven't paid."
- **Fee**: `tournaments.entryFeeGel` (numeric 10,2, 0 = free) and `entryFeePer` (`player` | `team`).
  The captain pays `tournamentEntryTotal(t)` (shared-types): fee × `teamSize`, or the flat team fee.
  Staff set it in Admin → Tournaments; `details.entryFee` stays display text only (the UI shows the
  numeric fee via `entryFeeText` when one is set). Migration `1784403000000-TournamentEntryFees`
  copied the number out of the old `details.entryFee` text ("25 ლარი / ადამიანზე" → 25 per player;
  "გუნდ…" / "team" → per team).
- **Registration charges in the same transaction** (`registerLocked`): tournament row lock →
  `WalletService.lockAccount(registrant)` before any insert (lock order, `wallet/CLAUDE.md`) →
  team + rows → `debitForTournament` (ledger `tournament_entry`, negative, `tentry:<teamId>:<ms>`)
  → team `paymentStatus = paid`, `entryFeePaid`, `paidAt`. Short balance → 403 `Insufficient
  WaveCoin balance for the entry fee`, nothing is kept. Team Finder's registration goes through
  `registerTeam`, so it is charged too. `requirePaidConsents` now uses `tournamentIsPaid(t)` (numeric
  fee or the old text).
- **Team payment status** (`tournament_teams.paymentStatus`): `not_required` | `unpaid` | `paid` |
  `refunded`, plus `entryFeePaid`, `paidAt` and `verifyOnPayment` (pending only for the money — a
  solo team, or a squad staff had already verified; paying verifies it again).
- **Teams that owe** (`unpaid`): the migration marked every non-rejected team of a paid draft /
  upcoming / open tournament unpaid and moved verified ones to pending (`verifyOnPayment`). Setting
  or changing a fee later does the same (`syncPaymentStatuses`, notifies captains with
  `tournament_payment_due`); removing it returns them to `not_required` (and verified when
  `verifyOnPayment`). The fee can't change once any team has paid (409).
- **Paying later**: `POST tournaments/:id/teams/mine/pay` (captain, verified email; tournament open
  or upcoming) debits the current total; `verifyOnPayment` teams become verified (players notified),
  other squads stay pending and staff get a "team paid" task. `GET me/tournament-payments` lists the
  caller's unpaid teams (`TournamentPaymentDue[]`) — the frontend's after-login reminder.
- **Staff**: verifying an unpaid team is 409 `This team has not paid the entry fee yet`; "verify all"
  skips unpaid teams. Rejecting a paid team refunds exactly `entryFeePaid` to the captain
  (`refundTournamentEntry`, ledger `tournament_refund`) → `refunded`; bringing a refunded team back
  makes it `unpaid` again.
- **Refunds**: also on the captain's withdraw (before the team is deleted) and on tournament delete
  (every paid team, before the cascade). Captains get `tournament_entry_refunded`. A tournament that
  just runs to completion keeps the fees (no prize money moves through the system).
- Tests: `tournaments.service.spec.ts` ("entry fee", paid register), `test/tournament-entry-fees.e2e-spec.ts`;
  `test/flows.ts#assertConserved` counts `tournament_entry` + `tournament_refund` rows.
