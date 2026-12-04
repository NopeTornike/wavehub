import Link from 'next/link'
import { useMemo } from 'react'
import type { PublicTournamentSummary } from '@wavehub/shared-types'
import { TournamentStatus } from '@wavehub/shared-types'
import { useShell } from '../../lib/shell'
import { entryFeeText, formatDay, TIcon, tournamentCover, tournamentPrimaryHref } from '../../lib/tournaments'
import { tournamentStart } from './MatchCountdownCard'

// /tournaments FEATURED section (owner 2026-11-22, image 15): the soonest open tournament (else
// upcoming, else live) as a banner — "WAVEHUBX PRESENTS", the real name, chips from its own facts,
// register / details — then prize pool, entry fee, teams n/max, start date, and up to four facts
// staff entered (format, region, check-in, registration deadline). Nothing is shown that the
// tournament doesn't carry.

const PRIORITY: TournamentStatus[] = [TournamentStatus.Open, TournamentStatus.Upcoming, TournamentStatus.InProgress]

export function pickFeatured(items: PublicTournamentSummary[]): PublicTournamentSummary | null {
  const now = Date.now()
  for (const status of PRIORITY) {
    const list = items
      .filter((t) => t.status === status)
      .map((t) => ({ t, at: tournamentStart(t)?.getTime() ?? Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => (a.at > now ? a.at : a.at + 1e15) - (b.at > now ? b.at : b.at + 1e15))
    if (list[0]) return list[0].t
  }
  return null
}

export default function FeaturedTournament({ tournaments, allHref = '#wtBoard' }: { tournaments: PublicTournamentSummary[] | null; allHref?: string }) {
  const { games } = useShell()
  const slugById = useMemo(() => new Map(games.map((g) => [g.gameId, g.slug])), [games])
  const t = tournaments ? pickFeatured(tournaments) : null
  if (!t) return null
  const d = t.details ?? {}
  const cover = tournamentCover(t, slugById)
  const team = t.teamSize > 1
  const chips = [t.gameName, team ? `${t.teamSize}v${t.teamSize}` : 'Solo', d.bracketType, team ? `${t.maxTeams} Teams` : `${t.maxPlayers} Players`, d.platform].filter(Boolean) as string[]
  const facts = [
    d.format && { icon: 'layers', label: 'ფორმატი', value: d.format },
    d.region && { icon: 'globe', label: 'რეგიონი / სერვერი', value: d.region },
    d.checkInTime && { icon: 'clock', label: 'Check-in დრო', value: d.checkInTime },
    d.registrationDeadline && { icon: 'calendarClock', label: 'რეგისტრაციის ბოლო ვადა', value: d.registrationDeadline },
    d.minimumRank && { icon: 'shield', label: 'მინიმალური რანკი', value: d.minimumRank },
  ].filter(Boolean).slice(0, 4) as Array<{ icon: string; label: string; value: string }>
  const open = t.status === TournamentStatus.Open
  const start = [formatDay(t.startDate), d.startTime].filter(Boolean).join(' · ')

  return (
    <section className="ft-wrap" aria-labelledby="ftTitle">
      <header className="ft-head">
        <span className="ft-label">
          <TIcon name="star" /> FEATURED
        </span>
        {allHref.startsWith('#') ? (
          <a className="ft-all" href={allHref}>
            ყველა ტურნირი <TIcon name="chevron" />
          </a>
        ) : (
          <Link className="ft-all" href={allHref}>
            ყველა ტურნირი <TIcon name="chevron" />
          </Link>
        )}
      </header>
      <div className="ft-banner" style={cover ? { backgroundImage: `linear-gradient(90deg, rgba(6,6,20,.95) 0%, rgba(6,6,20,.72) 48%, rgba(6,6,20,.2) 100%), url("${cover}")` } : undefined}>
        <span className="ft-presents" data-i18n-keep="">
          WAVEHUB<em>X</em> PRESENTS
        </span>
        <h2 id="ftTitle">{t.name}</h2>
        {d.slogan && <p className="ft-slogan">{d.slogan}</p>}
        <div className="ft-chips">
          {chips.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <div className="ft-btns">
          {open && (
            <Link className="ft-btn primary" href={`/tournaments/${t.id}`}>
              <TIcon name="trophy" /> რეგისტრაცია
            </Link>
          )}
          <Link className="ft-btn ghost" href={tournamentPrimaryHref(t)}>
            ტურნირის დეტალები <TIcon name="arrow" />
          </Link>
        </div>
      </div>
      <div className="ft-stats">
        <div className="ft-stat ft-gold">
          <TIcon name="trophy" />
          <small>საპრიზო ფონდი</small>
          <b>{t.prize || '—'}</b>
        </div>
        <div className="ft-stat ft-pink">
          <TIcon name="key" />
          <small>შესვლის საფასური</small>
          <b>{entryFeeText(t)}</b>
        </div>
        <div className="ft-stat ft-violet">
          <TIcon name="users" />
          <small>{team ? 'გუნდები' : 'მოთამაშეები'}</small>
          <b>{team ? `${t.teamCount} / ${t.maxTeams}` : `${t.registeredCount} / ${t.maxPlayers}`}</b>
        </div>
        <div className="ft-stat ft-cyan">
          <TIcon name="calendar" />
          <small>დაწყება</small>
          <b>{start || '—'}</b>
        </div>
      </div>
      {facts.length > 0 && (
        <ul className="ft-facts">
          {facts.map((f) => (
            <li key={f.label}>
              <TIcon name={f.icon} />
              <span>
                <small>{f.label}</small>
                <b>{f.value}</b>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
