# team-finder

## Purpose
CS2 Team Finder (owner spec 2026-11-22): players register a role (AWP / IGL / RIFLE), CS2 hours,
FACEIT link, FACEIT level, Steam ID64 and Discord; the server checks FACEIT when it can; players
build 5-player teams (1 AWP, 1 IGL, 3 RIFLE) by auto search, invites or join requests; a full team's
captain registers it into a CS2 5v5 tournament. One account = one team.

## Key files
- `team-finder.entities.ts` — `team_finder_profiles` (PK `userId`), `team_finder_teams`,
  `team_finder_members` (unique `userId` = one team per user), `team_finder_invites` (`kind` invite |
  request, `status` pending / accepted / declined / cancelled), `team_finder_messages` (team chat,
  ≤500 chars). Migration `1784400000000-TeamFinder`.
- `faceit.service.ts` — FACEIT Data API v4 lookup by nickname (from the profile URL). Needs
  `FACEIT_API_KEY` (developers.faceit.com, server-side). Without it every lookup is `unavailable`.
- `team-finder.service.ts` — everything else, plus pure helpers `openRoles`, `distance`, `pickSquad`
  (unit-tested in `team-finder.service.spec.ts`).
- `team-finder.controller.ts` — `/team-finder/*`. `stats`, `teams`, `teams/:id` are public; the rest
  need `AuthGuard`; anything that creates something (profile, match, team, invite, request,
  tournament register) also needs `VerifiedEmailGuard`. Per-route `@Throttle`s.

## Behaviour
- **FACEIT check** (`check`): on save the server looks the nickname up. Found → level and ELO come
  from FACEIT, `faceitVerified = true`; if FACEIT's linked Steam ID differs from the one entered, the
  save is refused. Not found → refused. FACEIT unavailable (no key / down / rate limit) → the level
  the player picked is kept, ELO stays `null`, shown as "unverified" — never an invented ELO
  (rule #6). A daily cron (04:17) refreshes up to 300 verified profiles.
- A Steam ID64 belongs to one WaveHub account. Role can't change while on a team.
- **Auto search** (`POST match`, `skip` = ids already shown): (1) a recruiting team with the caller's
  role free, closest by level / ELO / hours within `TEAM_MATCH_LIMIT` → "Join" sends a join request;
  (2) else a new squad: the caller + the closest free player for each other slot (`pickSquad`) →
  "Join" (`POST match/squad`) creates the team with the caller as captain and invites the four;
  (3) else the nearest team with the role open; (4) else `none`.
- **Role slots** are enforced on every join (`openRoles`): a third RIFLE or a second AWP/IGL is
  refused. Joining happens only on consent — an invite is accepted by the player, a request by the
  captain; if a player was invited and also requested, the second action joins at once. Accepting
  locks the invite and team rows, so two accepts can't overfill a team; accepting cancels the
  player's other pending invites/requests.
- **Leave**: the captain's role passes to the longest-standing member; the last member leaving
  deletes the team. The captain can kick.
- **Privacy**: Discord is returned only to teammates (and the player); Steam ID only to its owner.
  Chat is members-only.
- **Tournament registration** (`POST team/register`): captain only, 5/5 only, CS2 5v5 tournaments;
  goes through `TournamentsService.registerTeam` with every member as a linked account, then
  `adoptTeamLogo` copies the Team Finder logo onto the tournament team.
- Notifications: `TeamFinderInvite`, `TeamFinderRequest`, `TeamFinderAccepted`.
- Feature flag `teamFinder` (`backend/src/settings/`) hides the nav entries and home card; the API
  stays reachable.

## Related modules
`tournaments` (registerTeam, adoptTeamLogo — exported service), `storage` (logo upload),
`notifications`, `settings` (flag), frontend `pages/team-finder/*`.

## Status
E2E: `backend/test/team-finder.e2e-spec.ts` (profile validation, FACEIT stub, squad → invites →
5/5, privacy, chat, tournament register, leave/handover, requests, role slots, kick). Real FACEIT
not exercised (no key in dev); set `FACEIT_API_KEY` in the VPS `.env` to turn verification on.

## Round 10 (2026-11-28)
- `GET stats` also returns `totalPlayers`, `teamsCreated`, `playersInTeams`, `pendingInvites`,
  `verifiedPlayers` (FACEIT-checked) and `registeredInTournaments` (finder teams whose captain
  captains a same-named tournament team). All live counts.
- `POST team/register` accepts `ageConsent` / `rulesConsent` for paid tournaments (see tournaments).
