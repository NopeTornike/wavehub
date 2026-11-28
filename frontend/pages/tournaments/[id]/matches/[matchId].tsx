import Link from 'next/link'
import { useRouter } from 'next/router'
import { Fragment, useEffect, useState } from 'react'
import type { MatchPlayerStat, MatchTeamStats, PublicTournamentMatch, PublicTournamentSummary, TournamentTeamRef } from '@wavehub/shared-types'
import Layout from '../../../../components/Layout'
import { api, errorMessage } from '../../../../lib/api'
import { TournamentMatchStatus } from '@wavehub/shared-types'
import { matchWinner, MATCH_STATUS_LABEL, STAGE_LABEL, TeamMark, TIcon, tournamentFormat } from '../../../../lib/tournaments'

// docs/design-mockups/07-match-details.jpg: scoreboard (teams, WINNER / DEFEATED, round, best-of,
// score), the match facts bar, each team's player table (kills, K/D, damage, rating, MVP, team total,
// coach) and Top Performers. Every number is what tournament staff recorded for this match; a stat
// nobody entered shows "—" and a performer card appears only when its stat exists.

type Line = MatchPlayerStat & { team: TournamentTeamRef | null }

const num = (value: number | null, digits = 0) => (value === null || value === undefined ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits }))

function totals(stats: MatchTeamStats | null) {
  const players = stats?.players ?? []
  const sum = (key: 'kills' | 'damage') => {
    const values = players.map((p) => p[key]).filter((v): v is number => v !== null)
    return values.length ? values.reduce((a, b) => a + b, 0) : null
  }
  const avg = (key: 'kd' | 'rating') => {
    const values = players.map((p) => p[key]).filter((v): v is number => v !== null)
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
  }
  return { kills: sum('kills'), damage: sum('damage'), kd: avg('kd'), rating: avg('rating') }
}

// A stat line's face: the linked account's photo, else the first letter (owner 2026-10-24).
function PlayerFace({ p }: { p: MatchPlayerStat }) {
  return p.avatarUrl ? (
    <i aria-hidden="true" className="has-photo" style={{ backgroundImage: `url("${p.avatarUrl}")` }} />
  ) : (
    <i aria-hidden="true">{p.name.slice(0, 1).toUpperCase()}</i>
  )
}

function PlayerName({ p }: { p: MatchPlayerStat }) {
  return p.username ? (
    <Link href={`/u/${encodeURIComponent(p.username)}`} title={`@${p.username}`}>
      {p.name}
    </Link>
  ) : (
    <>{p.name}</>
  )
}

function TeamTable({ team, stats, side, result, captain }: { team: TournamentTeamRef | null; stats: MatchTeamStats | null; side: 'a' | 'b'; result: 'won' | 'lost' | null; captain: string | null }) {
  const t = totals(stats)
  return (
    <section className={`wt-panel wt-team-stats side-${side}${result ? ` is-${result}` : ''}`}>
      <header>
        <TeamMark team={team} className="lg" />
        <span className="wt-team-head">
          <h2>{team?.name ?? 'TBD'}</h2>
          {(captain || result) && (
            <small>
              {captain && (
                <span className="wt-captain">
                  <span aria-hidden="true">♛</span> კაპიტანი: @{captain}
                </span>
              )}
              {result && <em className={`wt-result ${result}`}>{result === 'won' ? 'WINNER' : 'DEFEATED'}</em>}
            </small>
          )}
        </span>
        {stats?.coach && (
          <div className="wt-coach">
            <small>ქოუჩი</small>
            <strong>{stats.coach}</strong>
            <em>TEAM COACH</em>
          </div>
        )}
      </header>
      {!stats || stats.players.length === 0 ? (
        <p className="rules-pending">მოთამაშეების სტატისტიკა ჯერ არ გამოქვეყნებულა.</p>
      ) : (
        <div className="wt-stat-table" role="table">
          <div className="wt-stat-row head" role="row">
            <span>#</span>
            <span>მოთამაშე</span>
            <span>Kills</span>
            <span>K/D</span>
            <span>Damage</span>
            <span>Rating</span>
          </div>
          {stats.players.map((p, i) => (
            <div key={p.name} className={`wt-stat-row${p.mvp ? ' mvp' : ''}`} role="row">
              <span className="wt-rank">{i + 1}</span>
              <span className="wt-player">
                <PlayerFace p={p} />
                <span>
                  {p.mvp && <b>★ MVP</b>}
                  <strong>
                    <PlayerName p={p} />
                  </strong>
                </span>
              </span>
              <span className="accent">{num(p.kills)}</span>
              <span>{num(p.kd, 2)}</span>
              <span>{num(p.damage)}</span>
              <span className="accent">{num(p.rating, 1)}</span>
            </div>
          ))}
          <div className="wt-stat-row total" role="row">
            <span />
            <span>TEAM TOTAL</span>
            <span>{num(t.kills)}</span>
            <span>{num(t.kd, 2)}</span>
            <span>{num(t.damage)}</span>
            <span>{num(t.rating, 2)}</span>
          </div>
        </div>
      )}
    </section>
  )
}

// TEAM TOTAL under each panel with VS between them (owner round 10 target): the team's recorded
// kills, and a bar for its share of both teams' kills.
function TotalsStrip({ a, b }: { a: MatchTeamStats | null; b: MatchTeamStats | null }) {
  const ka = totals(a).kills
  const kb = totals(b).kills
  if (ka === null && kb === null) return null
  const sum = (ka ?? 0) + (kb ?? 0)
  const share = (k: number | null) => (sum > 0 ? ((k ?? 0) / sum) * 100 : 0)
  return (
    <div className="wt-totals-strip">
      {(
        [
          ['a', ka],
          ['b', kb],
        ] as const
      ).map(([side, k], i) => (
        <Fragment key={side}>
          {i === 1 && <span className="wt-vs" aria-hidden="true">VS</span>}
          <div className={`wt-total-card side-${side}`}>
            <span>TEAM TOTAL</span>
            <b>{num(k)}</b>
            <i>
              <em style={{ width: `${share(k)}%` }} />
            </i>
          </div>
        </Fragment>
      ))}
    </div>
  )
}

export default function MatchDetails() {
  const router = useRouter()
  const { id, matchId } = router.query as { id?: string; matchId?: string }
  const [match, setMatch] = useState<PublicTournamentMatch | null>(null)
  const [tournament, setTournament] = useState<PublicTournamentSummary | null>(null)
  const [error, setError] = useState('')
  const [captains, setCaptains] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!id) return
    api
      .listTournamentTeams(id)
      .then((teams) => setCaptains(Object.fromEntries(teams.map((team) => [team.id, team.captainUsername]))))
      .catch(() => setCaptains({}))
  }, [id])

  useEffect(() => {
    if (!id || !matchId) return
    Promise.all([api.getTournamentMatch(id, matchId), api.getTournament(id)])
      .then(([m, t]) => {
        setMatch(m)
        setTournament(t)
      })
      .catch((err) => setError(errorMessage(err, 'მატჩი ვერ მოიძებნა.')))
  }, [id, matchId])

  // Battle royale: the Match Results page (owner 2026-11-19) is this match's page.
  const brRedirect = tournament?.format === 'battle_royale' && match ? `/tournaments/${match.tournamentId}/results?match=${match.id}` : null
  useEffect(() => {
    if (brRedirect) void router.replace(brRedirect)
  }, [brRedirect, router])

  if (!match) {
    return (
      <Layout title="მატჩი" noIndex={!!error}>
        <section className="wt-page">{error ? <div className="wt-empty"><strong>{error}</strong><p><Link href="/tournaments">ტურნირები</Link></p></div> : <div className="marketplace-empty">იტვირთება…</div>}</section>
      </Layout>
    )
  }

  const winner = matchWinner(match)
  const captainOf = (team: TournamentTeamRef | null) => (team ? captains[team.id] ?? null : null)
  const br = tournament?.format === 'battle_royale'
  // Round-7/39: no score before the match starts.
  const started = match.status !== TournamentMatchStatus.Scheduled
  const lines: Line[] = [
    ...(match.stats.a?.players ?? []).map((p) => ({ ...p, team: match.teamA })),
    ...(match.stats.b?.players ?? []).map((p) => ({ ...p, team: match.teamB })),
  ]
  const best = (key: 'kills' | 'damage' | 'assists') =>
    lines.filter((l) => l[key] !== null).sort((x, y) => (y[key] ?? 0) - (x[key] ?? 0))[0] ?? null
  const mvp = lines.find((l) => l.mvp) ?? null
  const performers: Array<[key: string, label: string, icon: string, line: Line | null, value: string, unit: string]> = [
    ['most-kills', 'მეტი მკვლელობა', 'crosshair', best('kills'), num(best('kills')?.kills ?? null), 'KILLS'],
    ['mvp', 'MVP', 'star', mvp, num(mvp?.kd ?? null, 2), 'K/D'],
    ['most-damage', 'მეტი დაზიანება', 'burst', best('damage'), num(best('damage')?.damage ?? null), 'DAMAGE'],
    ['most-assists', 'მეტი ასისტი', 'hands', best('assists'), num(best('assists')?.assists ?? null), 'ASSISTS'],
  ]
  const winnerName = winner === 'a' ? match.teamA?.name : winner === 'b' ? match.teamB?.name : null

  return (
    <Layout title={br ? `${match.tournamentName} — ${match.roundLabel || STAGE_LABEL[match.stage]}` : `${match.teamA?.name ?? 'TBD'} vs ${match.teamB?.name ?? 'TBD'}`}>
      <section className="wt-page wt-match">
        <Link className="wt-back" href="/tournaments/hub">
          <TIcon name="back" /> ტურნირის ჰაბზე დაბრუნება
        </Link>
        <header className="wt-page-title">
          <h1>მატჩის დეტალები</h1>
          <p>
            {match.tournamentName} — მატჩის დეტალური მიმოხილვა.
          </p>
        </header>

        {br ? (
          <section className="wt-panel wt-br-results">
            <header className="wt-panel-head">
              <h2>
                {match.groupName ? `Group ${match.groupName} • ` : `${STAGE_LABEL[match.stage]} • `}
                {match.roundLabel || 'Match'}
              </h2>
              <span className={`wt-score-pill ${match.status}`}>{MATCH_STATUS_LABEL[match.status]}</span>
            </header>
            {match.results.length === 0 ? (
              <p className="rules-pending">შედეგები მატჩის შემდეგ გამოქვეყნდება.</p>
            ) : (
              <div className="wt-br-table" role="table" aria-label="მატჩის შედეგები">
                <div className="head" role="row">
                  <span>Place</span>
                  <span>Team</span>
                  <span>Kills</span>
                  <span>Pts</span>
                </div>
                {match.results.map((r) => (
                  <div key={r.team.id} role="row" className={r.placement === 1 ? 'first' : undefined}>
                    <span>{r.placement ? `#${r.placement}` : '—'}</span>
                    <span className="team">
                      <TeamMark team={r.team} />
                      <strong>{r.team.name}</strong>
                    </span>
                    <span>{r.kills}</span>
                    <b>{r.points}</b>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : (
        <section className="wt-scoreboard">
          <div className={`wt-score-team side-a${winner === 'a' ? ' won' : winner === 'b' ? ' lost' : ''}`}>
            <TeamMark team={match.teamA} className="lg" />
            <span>
              <strong>{match.teamA?.name ?? 'TBD'}</strong>
              {winner && <em>{winner === 'a' ? 'WINNER' : 'DEFEATED'}</em>}
            </span>
          </div>
          <div className="wt-score-center">
            <small>
              {match.roundLabel || STAGE_LABEL[match.stage]} • BEST OF {match.bestOf}
            </small>
            <div className="wt-score">
              <b className={winner === 'b' ? 'lost' : ''}>{started ? (match.scoreA ?? '–') : '–'}</b>
              <i>:</i>
              <b className={winner === 'a' ? 'lost' : ''}>{started ? (match.scoreB ?? '–') : '–'}</b>
            </div>
            <span className={`wt-score-pill ${match.status}`}>{winnerName ? `${winnerName} won` : MATCH_STATUS_LABEL[match.status]}</span>
          </div>
          <div className={`wt-score-team side-b${winner === 'b' ? ' won' : winner === 'a' ? ' lost' : ''}`}>
            <span>
              <strong>{match.teamB?.name ?? 'TBD'}</strong>
              {winner && <em>{winner === 'b' ? 'WINNER' : 'DEFEATED'}</em>}
            </span>
            <TeamMark team={match.teamB} className="lg" />
          </div>
        </section>
        )}

        <section className="wt-facts-bar">
          {(
            [
              ['target', 'რაუნდი', match.roundLabel || STAGE_LABEL[match.stage]],
              ['map', 'რუკა', match.map || '—'],
              ['calendar', 'თარიღი', match.scheduledAt ? new Date(match.scheduledAt).toLocaleDateString('ka-GE', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'],
              ['clock', 'დრო', match.scheduledAt ? new Date(match.scheduledAt).toLocaleTimeString('ka-GE', { hour: '2-digit', minute: '2-digit' }) : '—'],
              ['users', 'მატჩის ტიპი', tournament ? tournamentFormat(tournament) : '—'],
            ] as const
          ).map(([icon, label, value]) => (
            <div key={label}>
              <TIcon name={icon} />
              <span>
                <small>{label}</small>
                <strong>{value}</strong>
              </span>
            </div>
          ))}
        </section>

        {!br && (
        <>
          <div className="wt-team-stats-grid">
            <TeamTable team={match.teamA} stats={match.stats.a} side="a" captain={captainOf(match.teamA)} result={winner === 'a' ? 'won' : winner === 'b' ? 'lost' : null} />
            <TeamTable team={match.teamB} stats={match.stats.b} side="b" captain={captainOf(match.teamB)} result={winner === 'b' ? 'won' : winner === 'a' ? 'lost' : null} />
          </div>
          <TotalsStrip a={match.stats.a} b={match.stats.b} />
        </>
        )}

        {lines.length > 0 && (
          <section className="wt-panel wt-performers">
            <h2>საუკეთესო მოთამაშეები</h2>
            <div>
              {performers.map(([key, label, icon, line, value, unit]) =>
                line ? (
                  <article key={key} className={`wt-performer ${key}`}>
                    <small>
                      <TIcon name={icon} />
                      {label}
                    </small>
                    <PlayerFace p={line} />
                    <span>
                      <strong>
                        <PlayerName p={line} />
                      </strong>
                      <em>{line.team?.name ?? ''}</em>
                    </span>
                    <b>
                      {value}
                      <small>{unit}</small>
                    </b>
                  </article>
                ) : null,
              )}
            </div>
          </section>
        )}

        <div className="wt-match-actions">
          <Link className="wt-outline-btn lg" href={`/tournaments/${match.tournamentId}/dashboard`}>
            <TIcon name="bracket" /> სრული ბრეკეტი
          </Link>
          <Link className="wt-primary-btn" href="/tournaments/hub">
            <TIcon name="back" /> ტურნირის ჰაბზე დაბრუნება
          </Link>
        </div>
      </section>
    </Layout>
  )
}
