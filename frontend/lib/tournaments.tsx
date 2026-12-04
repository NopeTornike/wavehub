import type { ReactNode } from 'react'
import type { PublicTournamentMatch, PublicTournamentSummary, TournamentTeamRef } from '@wavehub/shared-types'
import { TournamentMatchStage, TournamentMatchStatus, TournamentStatus, tournamentEntryTotal } from '@wavehub/shared-types'
import { gel } from './money'
import { gameCover } from './games'
import { kaDate, kaDateTime } from './dates'

// Shared pieces of the tournament pages (docs/design-mockups 01–03, 07, 08, 10, 11, 13).

// Paid entry (owner 2026-12-04): the charged fee is `entryFeeGel` (per player or per team); the
// staff text in details.entryFee is shown only while no amount is set.
export function entryFeeText(t: Pick<PublicTournamentSummary, 'entryFeeGel' | 'entryFeePer' | 'details'>): string {
  const fee = Number(t.entryFeeGel) || 0
  if (fee > 0) return t.entryFeePer === 'team' ? `${gel(fee)} GEL / გუნდი` : `${gel(fee)} GEL / მოთამაშე`
  return t.details?.entryFee || 'უფასო'
}

// What the captain pays for the whole team (fee × players, or the flat team fee).
export function entryTotal(t: Pick<PublicTournamentSummary, 'entryFeeGel' | 'entryFeePer' | 'teamSize'>): number {
  return tournamentEntryTotal(t)
}

export const TOURNAMENT_BADGE: Record<TournamentStatus, [label: string, tone: string]> = {
  [TournamentStatus.Draft]: ['დრაფტი', 'completed'], // never public; admin views only
  [TournamentStatus.Open]: ['რეგისტრაცია ღიაა', 'open'],
  [TournamentStatus.Upcoming]: ['მალე', 'upcoming'],
  [TournamentStatus.InProgress]: ['მიმდინარე', 'live'],
  [TournamentStatus.Completed]: ['დასრულებული', 'completed'],
}

export const STAGE_LABEL: Record<TournamentMatchStage, string> = {
  [TournamentMatchStage.Group]: 'ჯგუფური ეტაპი',
  [TournamentMatchStage.Round]: 'რაუნდი',
  [TournamentMatchStage.QuarterFinal]: 'მეოთხედფინალი',
  [TournamentMatchStage.SemiFinal]: 'ნახევარფინალი',
  [TournamentMatchStage.Final]: 'ფინალი',
}

export const MATCH_STATUS_LABEL: Record<TournamentMatchStatus, string> = {
  [TournamentMatchStatus.Scheduled]: 'დაგეგმილი',
  [TournamentMatchStatus.Live]: 'მიმდინარე',
  [TournamentMatchStatus.Completed]: 'დასრულებული',
}

export function isActiveTournament(t: PublicTournamentSummary) {
  return t.status !== TournamentStatus.Completed
}

// When registration has closed, the match list is the most useful destination.
export function tournamentPrimaryHref(t: PublicTournamentSummary) {
  return t.status === TournamentStatus.InProgress || t.status === TournamentStatus.Completed
    ? `/tournaments/${t.id}/matches`
    : `/tournaments/${t.id}`
}

export function tournamentCover(t: PublicTournamentSummary, slugByGameId: Map<string, string>): string | null {
  return t.coverImageUrl ?? gameCover(slugByGameId.get(t.gameId))
}

// Formatted by hand (lib/dates.ts): `ka-GE` locale data is missing in some browsers, which then
// printed English dates on Georgian pages.
export function formatDay(value: string | null | undefined): string {
  if (!value) return ''
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value)
  return Number.isNaN(d.getTime()) ? value : kaDate(d)
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return ''
  return kaDateTime(value)
}

// "25 May, 2026" or "25 May – 28 May, 2026" when staff entered an end date (details.endDate).
export function tournamentDates(t: PublicTournamentSummary): string {
  const end = t.details?.endDate
  return end ? `${formatDay(t.startDate)} – ${formatDay(end)}` : formatDay(t.startDate)
}

// "Squad (4 Players)" as staff wrote it, else derived from the real team size.
export function tournamentFormat(t: PublicTournamentSummary): string {
  if (t.details?.format) return t.details.format
  return t.teamSize > 1 ? `${t.teamSize}v${t.teamSize}` : 'Solo'
}

export function teamInitials(team: Pick<TournamentTeamRef, 'name' | 'tag'> | null | undefined): string {
  if (!team) return '?'
  if (team.tag) return team.tag.slice(0, 3).toUpperCase()
  // "Team Alpha" → "TA", "Crimson Falcons" → "CF", "Wolves" → "WOL" (round 7: "TEA" read as a word).
  const words = team.name.trim().split(/\s+/).filter(Boolean)
  return (words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 3) : team.name.slice(0, 3)).toUpperCase()
}

export function TeamMark({ team, className = '' }: { team: TournamentTeamRef | null; className?: string }) {
  return (
    <span className={`wt-team-mark ${className}`.trim()} style={team?.logoUrl ? { backgroundImage: `url("${team.logoUrl}")` } : undefined} aria-hidden="true">
      {team?.logoUrl ? '' : teamInitials(team)}
    </span>
  )
}

// Winner side of a completed match, or null (not played / draw).
export function matchWinner(m: PublicTournamentMatch): 'a' | 'b' | null {
  if (m.status !== TournamentMatchStatus.Completed || m.scoreA === null || m.scoreB === null || m.scoreA === m.scoreB) return null
  return m.scoreA > m.scoreB ? 'a' : 'b'
}

const PATHS: Record<string, ReactNode> = {
  trophy: <><path d="M7 3h10v5a5 5 0 0 1-10 0V3Z" /><path d="M7 5H3v2a4 4 0 0 0 4 4m10-6h4v2a4 4 0 0 1-4 4M12 13v4m-4 4h8m-6-4h4" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a5.5 5.5 0 0 1 3.5 6" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  back: <path d="M19 12H5M11 6l-6 6 6 6" />,
  chevron: <path d="m9 6 6 6-6 6" />,
  chevronLeft: <path d="m15 6-6 6 6 6" />,
  pin: <><path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12Z" /><circle cx="12" cy="9" r="2.5" /></>,
  layers: <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />,
  target: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /></>,
  map: <path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15" />,
  chart: <path d="M4 20V10m6 10V4m6 16v-7m4 7H2" />,
  trend: <path d="m3 17 6-6 4 4 8-8m-5 0h5v5" />,
  grid: <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />,
  refresh: <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" />,
  star: <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" />,
  crosshair: <><circle cx="12" cy="12" r="7" /><path d="M12 2v5m0 10v5M2 12h5m10 0h5" /></>,
  burst: <path d="M12 2v5m0 10v5M2 12h5m10 0h5M5 5l3.5 3.5m7 7L19 19M5 19l3.5-3.5m7-7L19 5" />,
  hands: <path d="M7 11 4 14l5 5 3-3M17 11l3 3-5 5-3-3M8 10l4-4 4 4" />,
  bracket: <path d="M4 5h5v6H4m0 8h5v-6M9 8h4v8H9m4-4h7" />,
  gamepad: <><path d="M6 8h12a4 4 0 0 1 4 4v1a4 4 0 0 1-7 2.6L14 14h-4l-1 1.6A4 4 0 0 1 2 13v-1a4 4 0 0 1 4-4Z" /><path d="M7 11v3m-1.5-1.5h3M16 12h.01M18 14h.01" /></>,
  shield: <path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6l-7-3Z" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" /></>,
  shieldCheck: <><path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></>,
  calendarClock: <><path d="M20 10V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M16 3v4M8 3v4M3 10h17" /><circle cx="17" cy="17" r="4" /><path d="M17 15.5V17l1 1" /></>,
  crown: <path d="m3 8 4.5 4L12 5l4.5 7L21 8l-2 11H5L3 8Z" />,
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
  checkCircle: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
  xCircle: <><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6m0-6-6 6" /></>,
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4Zm9-13 4 4" />,
  key: <><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9m-4 4 3 3m-6 0 2 2" /></>,
  seat: <path d="M5 11V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v5M3 11h18v5H3zM5 16v4m14-4v4" />,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  bars: <path d="M5 20v-6m7 6V8m7 12V4" />,
  flag: <path d="M5 21V4m0 0h11l-2 4 2 4H5" />,
  list: <path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  skull: <><path d="M12 3a8 8 0 0 0-8 8c0 2.6 1.2 4.4 3 5.6V20h10v-3.4c1.8-1.2 3-3 3-5.6a8 8 0 0 0-8-8Z" /><circle cx="9" cy="11" r="1.6" /><circle cx="15" cy="11" r="1.6" /><path d="M10 20v-2m4 2v-2" /></>,
  heart: <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z" />,
  doubleChevron: <path d="m6 6 6 6-6 6m6-12 6 6-6 6" />,
  path: <path d="M4 4h5v5H4zM4 15h5v5H4zM9 6.5h4v11H9m4-5.5h4M17 9.5h3v5h-3z" />,
}

export function TIcon({ name, className }: { name: keyof typeof PATHS | string; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      {PATHS[name]}
    </svg>
  )
}

// Group tables with points (owner 2026-11-10): W-L and points from completed group matches,
// using the tournament's own points per win / loss. Sorted by points, then wins, losses, name.
export type Standing = { team: TournamentTeamRef; wins: number; losses: number; points: number }

export function groupStandings(matches: PublicTournamentMatch[], pointsPerWin = 3, pointsPerLoss = 0): Array<[string, Standing[]]> {
  const groups = new Map<string, Map<string, Standing>>()
  for (const m of matches.filter((x) => x.stage === TournamentMatchStage.Group)) {
    const key = m.groupName || 'A'
    const table = groups.get(key) ?? new Map<string, Standing>()
    groups.set(key, table)
    for (const team of [m.teamA, m.teamB]) if (team && !table.has(team.id)) table.set(team.id, { team, wins: 0, losses: 0, points: 0 })
    const winner = matchWinner(m)
    if (winner && m.teamA && m.teamB) {
      const [w, l] = winner === 'a' ? [m.teamA, m.teamB] : [m.teamB, m.teamA]
      const ws = table.get(w.id)!
      const ls = table.get(l.id)!
      ws.wins += 1
      ws.points += pointsPerWin
      ls.losses += 1
      ls.points += pointsPerLoss
    }
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, table]) => [
      name,
      [...table.values()].sort((x, y) => y.points - x.points || y.wins - x.wins || x.losses - y.losses || x.team.name.localeCompare(y.team.name)),
    ])
}

// The caller's side of a match ('a' / 'b'), or null when neither team is theirs.
export function mySide(m: PublicTournamentMatch, myTeamIds: Set<string>): 'a' | 'b' | null {
  if (m.teamA && myTeamIds.has(m.teamA.id)) return 'a'
  if (m.teamB && myTeamIds.has(m.teamB.id)) return 'b'
  return null
}
