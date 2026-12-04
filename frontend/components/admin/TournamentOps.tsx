import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { AdminTournamentMatch, MatchRoomSide, MatchTeamStats, PublicTournamentMatch, PublicTournamentSummary, PublicTournamentTeam } from '@wavehub/shared-types'
import { TournamentMatchStage, TournamentMatchStatus, TournamentPaymentStatus, TournamentTeamStatus } from '@wavehub/shared-types'
import { api, errorMessage, type TournamentMatchInput } from '../../lib/api'
import { MATCH_STATUS_LABEL, STAGE_LABEL } from '../../lib/tournaments'
import { gel } from '../../lib/money'
import { BrPanel, BrResultsEditor, TeamGroupSelect } from './BattleRoyaleOps'

// Staff side of tournament teams and matches (backend admin/tournaments/:id/teams|matches): verify
// or reject registered teams, and record matches — stage, teams, map, best-of, time, status, score
// and per-player stats. Stats are typed one player per line:
//   name | kills | K/D | damage | rating | assists | mvp
// (empty cells stay empty; "mvp" / "*" in the last cell marks the MVP). A name written as
// @username links the player's WaveHub account, so the match page shows their profile photo
// (owner 2026-10-24); the team's players are offered as chips that insert that line.
// The in-game name is taken from the team roster when the account is on it.

// Paid entry (owner 2026-12-04): what each team did with the entry fee.
const PAYMENT_LABEL: Record<TournamentPaymentStatus, [string, string]> = {
  [TournamentPaymentStatus.NotRequired]: ['', ''],
  [TournamentPaymentStatus.Unpaid]: ['გადაუხდელი', 'unpaid'],
  [TournamentPaymentStatus.Paid]: ['გადახდილი', 'paid'],
  [TournamentPaymentStatus.Refunded]: ['დაბრუნებული', 'refunded'],
}

const TEAM_STATUS_LABEL: Record<TournamentTeamStatus, string> = {
  [TournamentTeamStatus.Pending]: 'მოლოდინში',
  [TournamentTeamStatus.Verified]: 'დადასტურებული',
  [TournamentTeamStatus.Rejected]: 'უარყოფილი',
}

type MatchForm = {
  stage: TournamentMatchStage
  groupName: string
  roundLabel: string
  teamAId: string
  teamBId: string
  map: string
  bestOf: number
  scheduledAt: string
  status: TournamentMatchStatus
  scoreA: string
  scoreB: string
  coachA: string
  coachB: string
  playersA: string
  playersB: string
}

const emptyMatch: MatchForm = {
  stage: TournamentMatchStage.Group,
  groupName: '',
  roundLabel: '',
  teamAId: '',
  teamBId: '',
  map: '',
  bestOf: 1,
  scheduledAt: '',
  status: TournamentMatchStatus.Scheduled,
  scoreA: '',
  scoreB: '',
  coachA: '',
  coachB: '',
  playersA: '',
  playersB: '',
}

const numOrNull = (value: string | undefined, int: boolean) => {
  const v = (value ?? '').trim()
  if (!v) return null
  const n = Number(v.replace(',', '.'))
  if (!Number.isFinite(n)) return null
  return int ? Math.round(n) : Math.round(n * 100) / 100
}

type RosterNames = Map<string, string>

function parsePlayers(text: string, coach: string, roster: RosterNames): MatchTeamStats | null {
  const players = text
    .split('\n')
    .map((line) => line.split('|').map((c) => c.trim()))
    .filter((cells) => cells[0])
    .slice(0, 10)
    .map(([name, kills, kd, damage, rating, assists, mvp]) => {
      const username = name.startsWith('@') ? name.slice(1).trim().slice(0, 40) : null
      return {
      name: (username ? roster.get(username.toLowerCase()) ?? username : name).slice(0, 30),
      ...(username ? { username } : {}),
      kills: numOrNull(kills, true),
      kd: numOrNull(kd, false),
      damage: numOrNull(damage, true),
      rating: numOrNull(rating, false),
      assists: numOrNull(assists, true),
      mvp: /^(mvp|\*|yes|1)$/i.test(mvp ?? ''),
      }
    })
  if (players.length === 0 && !coach.trim()) return null
  return { coach: coach.trim() || null, players }
}

function playersToText(stats: MatchTeamStats | null): string {
  return (stats?.players ?? [])
    .map((p) => [p.username ? `@${p.username}` : p.name, p.kills, p.kd, p.damage, p.rating, p.assists, p.mvp ? 'mvp' : ''].map((v) => (v === null || v === undefined ? '' : String(v))).join(' | ').replace(/( \| )+$/, ''))
    .join('\n')
}

function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formFromMatch(m: PublicTournamentMatch): MatchForm {
  return {
    stage: m.stage,
    groupName: m.groupName ?? '',
    roundLabel: m.roundLabel ?? '',
    teamAId: m.teamA?.id ?? '',
    teamBId: m.teamB?.id ?? '',
    map: m.map ?? '',
    bestOf: m.bestOf,
    scheduledAt: toLocalInput(m.scheduledAt),
    status: m.status,
    scoreA: m.scoreA === null ? '' : String(m.scoreA),
    scoreB: m.scoreB === null ? '' : String(m.scoreB),
    coachA: m.stats.a?.coach ?? '',
    coachB: m.stats.b?.coach ?? '',
    playersA: playersToText(m.stats.a),
    playersB: playersToText(m.stats.b),
  }
}

function payload(form: MatchForm, roster: RosterNames): TournamentMatchInput | string {
  if (form.teamAId && form.teamAId === form.teamBId) return 'გუნდი საკუთარ თავს ვერ ეთამაშება.'
  const scoreA = numOrNull(form.scoreA, true)
  const scoreB = numOrNull(form.scoreB, true)
  if ((scoreA !== null && (scoreA < 0 || scoreA > 99)) || (scoreB !== null && (scoreB < 0 || scoreB > 99))) return 'ანგარიში: 0–99.'
  return {
    stage: form.stage,
    groupName: form.groupName.trim() || null,
    roundLabel: form.roundLabel.trim() || null,
    teamAId: form.teamAId || null,
    teamBId: form.teamBId || null,
    map: form.map.trim() || null,
    bestOf: form.bestOf,
    scheduledAt: form.scheduledAt ? new Date(form.scheduledAt).toISOString() : null,
    status: form.status,
    scoreA,
    scoreB,
    stats: { a: parsePlayers(form.playersA, form.coachA, roster), b: parsePlayers(form.playersB, form.coachB, roster) },
  }
}

// username (lower-case) → in-game name, from every team's linked roster.
function rosterNames(teams: PublicTournamentTeam[]): RosterNames {
  const map: RosterNames = new Map()
  for (const team of teams) for (const p of team.players) if (p.username) map.set(p.username.toLowerCase(), p.inGameName)
  return map
}

const appendLine = (text: string, line: string) => (text.trim() ? `${text.replace(/\s+$/, '')}\n${line}` : line)

// The team's linked players as chips: a click adds "@username | " for that player.
function PlayerChips({ team, onPick }: { team: PublicTournamentTeam | undefined; onPick: (line: string) => void }) {
  const players = team?.players.filter((p) => p.username) ?? []
  if (players.length === 0) return null
  return (
    <span className="to-player-chips">
      {players.map((p) => (
        <button key={p.username} type="button" onClick={() => onPick(`@${p.username} | `)} title={`@${p.username}`}>
          {p.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={p.avatarUrl} alt="" aria-hidden="true" />
          ) : (
            <i aria-hidden="true">{p.inGameName.slice(0, 1).toUpperCase()}</i>
          )}
          @{p.username}
        </button>
      ))}
    </span>
  )
}

// Each team's game room for one match (owner 2026-10-28): open / locked, and that team's details —
// Room ID / password / slot for a lobby game (PUBG), or a server link for CS2 (steam://connect/…).
// Only that team's players see them, on their tournament dashboard; locked shows "დაბლოკილია".
const EMPTY_SIDE: MatchRoomSide = { open: false, roomId: null, password: null, slot: null, serverUrl: null }

function RoomEditor({ match, tournamentId, onSaved, lobby }: { match: AdminTournamentMatch; tournamentId: string; onSaved: (m: AdminTournamentMatch) => void; lobby?: boolean }) {
  const [sides, setSides] = useState({ a: { ...EMPTY_SIDE, ...(match.room.a ?? {}) }, b: { ...EMPTY_SIDE, ...(match.room.b ?? {}) } })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (side: 'a' | 'b', patch: Partial<MatchRoomSide>) => setSides((s) => ({ ...s, [side]: { ...s[side], ...patch } }))
  const save = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const clean = (x: MatchRoomSide): MatchRoomSide => ({ open: x.open, roomId: x.roomId?.trim() || null, password: x.password?.trim() || null, slot: x.slot?.trim() || null, serverUrl: x.serverUrl?.trim() || null })
      onSaved(await api.adminSetMatchRoom(tournamentId, match.id, lobby ? { a: clean(sides.a) } : { a: clean(sides.a), b: clean(sides.b) }))
    } catch (err) {
      setError(errorMessage(err, 'შენახვა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="stack-form to-room" onSubmit={save}>
      <p className="note">
        {lobby
          ? 'Battle Royale: ერთი ლობი მატჩის ყველა გუნდისთვის — ჩართეთ „ხელმისაწვდომია“ და შეავსეთ Room ID და პაროლი. ცარიელი ან გამორთული = „დაბლოკილია“.'
          : 'თითო გუნდს ცალკე: ჩართეთ „ხელმისაწვდომია“ და შეავსეთ მონაცემები. PUBG — Room ID, პაროლი, ადგილი; CS2 — სერვერის ბმული (steam://connect/…). ცარიელი ან გამორთული = „დაბლოკილია“.'}
      </p>
      <div className="stack-form-grid">
        {(lobby ? (['a'] as const) : (['a', 'b'] as const)).map((side) => {
          const team = lobby ? { id: 'lobby', name: 'ლობი — ყველა გუნდი', tag: null, logoUrl: null } : side === 'a' ? match.teamA : match.teamB
          const v = sides[side]
          return (
            <fieldset key={side} className="to-room-side" disabled={!team}>
              <legend>{lobby ? team!.name : team ? `გუნდი ${side.toUpperCase()} — ${team.name}` : `გუნდი ${side.toUpperCase()} — TBD`}</legend>
              <label className="to-room-open">
                <input type="checkbox" checked={v.open} onChange={(e) => set(side, { open: e.target.checked })} /> ხელმისაწვდომია
              </label>
              <label className="field">
                Room ID
                <input maxLength={40} value={v.roomId ?? ''} onChange={(e) => set(side, { roomId: e.target.value })} />
              </label>
              <label className="field">
                პაროლი
                <input maxLength={40} value={v.password ?? ''} onChange={(e) => set(side, { password: e.target.value })} />
              </label>
              <label className="field">
                ადგილი (მაგ. #4)
                <input maxLength={20} value={v.slot ?? ''} onChange={(e) => set(side, { slot: e.target.value })} />
              </label>
              <label className="field">
                სერვერის ბმული (CS2)
                <input maxLength={300} placeholder="steam://connect/123.45.67.89:27015" value={v.serverUrl ?? ''} onChange={(e) => set(side, { serverUrl: e.target.value })} />
              </label>
            </fieldset>
          )
        })}
      </div>
      {error && (
        <p className="status-text status-error" role="alert">
          {error}
        </p>
      )}
      <div className="admin-row-actions">
        <button type="submit" className="button" disabled={busy}>
          {busy ? 'ინახება…' : 'ოთახის შენახვა'}
        </button>
      </div>
    </form>
  )
}

// One-line result entry on a match row (owner 2026-11-10: "the admin panel is tiring to fill"):
// two scores + save marks the match completed — points, the group table and the players' win/loss
// notifications follow from that.
function QuickScore({ tournamentId, match, onSaved }: { tournamentId: string; match: AdminTournamentMatch; onSaved: () => void }) {
  const [a, setA] = useState(match.scoreA === null ? '' : String(match.scoreA))
  const [b, setB] = useState(match.scoreB === null ? '' : String(match.scoreB))
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const save = async () => {
    const sa = Number(a)
    const sb = Number(b)
    if (a.trim() === '' || b.trim() === '' || !Number.isInteger(sa) || !Number.isInteger(sb) || sa < 0 || sb < 0) return setNote('ჩაწერე ორივე ანგარიში.')
    setBusy(true)
    setNote('')
    try {
      await api.adminUpdateTournamentMatch(tournamentId, match.id, { scoreA: sa, scoreB: sb, status: TournamentMatchStatus.Completed })
      setNote('შენახულია ✓')
      onSaved()
    } catch (err) {
      setNote(errorMessage(err, 'შენახვა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="to-quick">
      <span className="to-quick-team">{match.teamA?.name ?? 'TBD'}</span>
      <input inputMode="numeric" aria-label="ანგარიში A" value={a} onChange={(e) => setA(e.target.value.replace(/\D/g, '').slice(0, 3))} />
      <b>:</b>
      <input inputMode="numeric" aria-label="ანგარიში B" value={b} onChange={(e) => setB(e.target.value.replace(/\D/g, '').slice(0, 3))} />
      <span className="to-quick-team">{match.teamB?.name ?? 'TBD'}</span>
      <button type="button" className="button" disabled={busy || !match.teamA || !match.teamB} onClick={() => void save()}>
        {busy ? '…' : 'შედეგი ✓'}
      </button>
      {note && <small>{note}</small>}
    </div>
  )
}

// Every pairing of the picked teams as one group's matches, spaced in time (owner 2026-11-10).
function RoundRobinPanel({ tournamentId, teams, onDone }: { tournamentId: string; teams: PublicTournamentTeam[]; onDone: () => void }) {
  const verified = teams.filter((t) => t.status === TournamentTeamStatus.Verified)
  const [picked, setPicked] = useState<string[]>(() => verified.map((t) => t.id))
  const [group, setGroup] = useState('A')
  const [startAt, setStartAt] = useState('')
  const [gap, setGap] = useState(60)
  const [map, setMap] = useState('')
  const [bestOf, setBestOf] = useState(1)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const toggle = (id: string) => setPicked((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]))
  const n = picked.length
  const run = async () => {
    if (n < 2) return setNote('აირჩიე მინიმუმ 2 გუნდი.')
    if (!startAt) return setNote('მიუთითე პირველი მატჩის დრო.')
    setBusy(true)
    setNote('')
    try {
      const res = await api.adminTournamentRoundRobin(tournamentId, { teamIds: picked, groupName: group.trim() || 'A', startAt: new Date(startAt).toISOString(), intervalMinutes: gap, map: map.trim() || null, bestOf })
      setNote(res.created ? `შეიქმნა ${res.created} მატჩი ✓ — მოთამაშეებს შეტყობინება მიუვიდათ.` : 'ახალი წყვილი არ დარჩა — ეს მატჩები უკვე არსებობს.')
      onDone()
    } catch (err) {
      setNote(errorMessage(err, 'შედგენა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="field to-rr">
      <summary>⚡ ჯგუფის მატჩების ავტომატური შედგენა</summary>
      <p className="note">მონიშნე გუნდები — ყველა ყველასთან ითამაშებს ერთხელ ({n >= 2 ? `${(n * (n - 1)) / 2} მატჩი` : '—'}). უკვე არსებული წყვილები არ მეორდება.</p>
      {verified.length < 2 ? (
        <p className="note">ჯერ დაადასტურე მინიმუმ 2 გუნდი.</p>
      ) : (
        <>
          <div className="to-rr-teams">
            {verified.map((t) => (
              <label key={t.id} className={picked.includes(t.id) ? 'on' : undefined}>
                <input type="checkbox" checked={picked.includes(t.id)} onChange={() => toggle(t.id)} />
                {t.name}
              </label>
            ))}
          </div>
          <div className="stack-form-grid">
            <label className="field">
              ჯგუფი
              <input maxLength={10} value={group} onChange={(e) => setGroup(e.target.value)} />
            </label>
            <label className="field">
              პირველი მატჩის დრო
              <input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
            </label>
            <label className="field">
              შუალედი (წუთი)
              <input type="number" min={0} max={1440} value={gap} onChange={(e) => setGap(Math.max(0, Math.min(1440, Number(e.target.value) || 0)))} />
            </label>
            <label className="field">
              რუკა
              <input maxLength={40} value={map} onChange={(e) => setMap(e.target.value)} placeholder="მაგ. Erangel" />
            </label>
            <label className="field">
              Best of
              <input type="number" min={1} max={9} value={bestOf} onChange={(e) => setBestOf(Number(e.target.value) || 1)} />
            </label>
          </div>
          <div className="admin-row-actions">
            <button type="button" className="button" disabled={busy} onClick={() => void run()}>
              {busy ? 'იქმნება…' : 'მატჩების შედგენა'}
            </button>
          </div>
        </>
      )}
      {note && <p className="note">{note}</p>}
    </details>
  )
}

export default function TournamentOps({ tournament, onChanged }: { tournament: PublicTournamentSummary; onChanged: () => void }) {
  const [teams, setTeams] = useState<PublicTournamentTeam[]>([])
  const [matches, setMatches] = useState<AdminTournamentMatch[]>([])
  const [roomFor, setRoomFor] = useState<string | null>(null)
  const [resultsFor, setResultsFor] = useState<string | null>(null)
  const br = tournament.format === 'battle_royale'
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [form, setForm] = useState<MatchForm>(emptyMatch)

  const load = useCallback(() => {
    Promise.all([api.adminListTournamentTeams(tournament.id), api.adminListTournamentMatches(tournament.id)])
      .then(([t, m]) => {
        setTeams(t)
        setMatches(m)
      })
      .catch((err) => setError(errorMessage(err, 'ჩატვირთვა ვერ მოხერხდა.')))
  }, [tournament.id])

  useEffect(() => {
    load()
  }, [load])

  const setTeamStatus = async (team: PublicTournamentTeam, status: TournamentTeamStatus) => {
    setBusy(true)
    try {
      await api.adminSetTournamentTeamStatus(tournament.id, team.id, status)
      load()
      onChanged()
    } catch (err) {
      setError(errorMessage(err, 'სტატუსის შეცვლა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }

  const saveMatch = async (event: FormEvent) => {
    event.preventDefault()
    const body = payload(form, rosterNames(teams))
    if (typeof body === 'string') return setError(body)
    setBusy(true)
    setError('')
    try {
      if (editing === 'new') await api.adminCreateTournamentMatch(tournament.id, body)
      else if (editing) await api.adminUpdateTournamentMatch(tournament.id, editing, body)
      setEditing(null)
      load()
    } catch (err) {
      setError(errorMessage(err, 'მატჩის შენახვა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }

  const deleteMatch = async (m: PublicTournamentMatch) => {
    if (!window.confirm('წავშალოთ მატჩი?')) return
    setBusy(true)
    try {
      await api.adminDeleteTournamentMatch(tournament.id, m.id)
      load()
    } catch (err) {
      setError(errorMessage(err, 'წაშლა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }

  // A team that hasn't paid its entry fee can't be verified (the API refuses it).
  const pending = teams.filter((t) => t.status === TournamentTeamStatus.Pending && t.paymentStatus !== TournamentPaymentStatus.Unpaid)
  const verifyAll = async () => {
    if (!window.confirm(`დავადასტუროთ ${pending.length} გუნდი?`)) return
    setBusy(true)
    try {
      for (const team of pending) await api.adminSetTournamentTeamStatus(tournament.id, team.id, TournamentTeamStatus.Verified)
      load()
      onChanged()
    } catch (err) {
      setError(errorMessage(err, 'სტატუსის შეცვლა ვერ მოხერხდა.'))
      load()
    } finally {
      setBusy(false)
    }
  }

  const liveTeams = teams.filter((t) => t.status !== TournamentTeamStatus.Rejected)
  const teamOptions = (
    <>
      <option value="">TBD</option>
      {liveTeams.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </>
  )

  return (
    <div className="stack-form" style={{ marginTop: 8 }}>
      {error && (
        <div className="status-text status-error" role="alert">
          {error}
        </div>
      )}

      <ol className="to-steps">
        <li className={pending.length === 0 && teams.length > 0 ? 'done' : undefined}>გუნდების დადასტურება</li>
        <li className={matches.length > 0 ? 'done' : undefined}>მატჩების შედგენა</li>
        <li className={matches.some((m) => m.room.a?.open || m.room.b?.open) ? 'done' : undefined}>ოთახის გახსნა მატჩამდე</li>
        <li className={matches.some((m) => m.status === TournamentMatchStatus.Completed) ? 'done' : undefined}>შედეგის ჩაწერა</li>
      </ol>

      <h2>
        გუნდები ({teams.length})
        {pending.length > 1 && (
          <button type="button" className="button to-inline-btn" disabled={busy} onClick={() => void verifyAll()}>
            ყველა მოლოდინში მყოფის დადასტურება ({pending.length})
          </button>
        )}
      </h2>
      {teams.length === 0 ? (
        <p className="note">ჯერ არავინ დარეგისტრირებულა.</p>
      ) : (
        <div className="order-list">
          {teams.map((team) => (
            <div key={team.id} className="admin-row">
              <div className="admin-row-main">
                <strong>
                  {team.name}
                  {team.tag ? ` [${team.tag}]` : ''} — {TEAM_STATUS_LABEL[team.status]}
                  {br && team.groupName ? ` · ჯგუფი ${team.groupName}` : ''}
                  {team.paymentStatus && PAYMENT_LABEL[team.paymentStatus][0] && (
                    <span className={`to-pay to-pay-${PAYMENT_LABEL[team.paymentStatus][1]}`}>
                      {PAYMENT_LABEL[team.paymentStatus][0]}
                      {team.paymentStatus === TournamentPaymentStatus.Paid && team.entryFeePaid ? ` · ${gel(team.entryFeePaid)} GEL` : ''}
                    </span>
                  )}
                </strong>
                <span className="note" style={{ margin: 0 }}>
                  კაპიტანი @{team.captainUsername}
                  {team.coachName ? ` · ქოუჩი: ${team.coachName}` : ''}
                </span>
                {/* Linked accounts with in-game name + ID (staff-only); older teams list names only. */}
                <ul className="to-players">
                  {team.members.map((member) => {
                    const p = team.players.find((x) => x.inGameName === member)
                    return (
                      <li key={member}>
                        <b>{member}</b>
                        {p?.inGameId && <code>ID {p.inGameId}</code>}
                        {p?.username ? (
                          <a href={`/u/${encodeURIComponent(p.username)}`} target="_blank" rel="noreferrer">
                            @{p.username}
                          </a>
                        ) : (
                          <small>ანგარიში არ არის მიბმული</small>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
              <div className="admin-row-actions">
                {br && team.status !== TournamentTeamStatus.Rejected && <TeamGroupSelect tournamentId={tournament.id} team={team} onSaved={load} />}
                {team.status !== TournamentTeamStatus.Verified && (
                  <button type="button" className="button" disabled={busy || team.paymentStatus === TournamentPaymentStatus.Unpaid} title={team.paymentStatus === TournamentPaymentStatus.Unpaid ? 'საფასური გადაუხდელია' : undefined} onClick={() => void setTeamStatus(team, TournamentTeamStatus.Verified)}>
                    დადასტურება
                  </button>
                )}
                {team.status !== TournamentTeamStatus.Rejected && (
                  <button type="button" className="button" disabled={busy} onClick={() => void setTeamStatus(team, TournamentTeamStatus.Rejected)}>
                    უარყოფა
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <h2>მატჩები ({matches.length})</h2>
      {br ? (
        <BrPanel tournament={tournament} teams={teams} matches={matches} onDone={load} />
      ) : (
        <RoundRobinPanel key={teams.map((t) => `${t.id}${t.status}`).join()} tournamentId={tournament.id} teams={teams} onDone={load} />
      )}
      {matches.map((m) =>
        editing === m.id ? null : (
          <div key={m.id} className="admin-row">
            <div className="admin-row-main">
              <strong>
                {br
                  ? `${m.stage === TournamentMatchStage.Group && m.groupName ? `Group ${m.groupName}` : STAGE_LABEL[m.stage]}${m.roundLabel ? ` • ${m.roundLabel}` : ''}${m.results.length ? ` — 1-ლი: ${m.results.find((r) => r.placement === 1)?.team.name ?? '—'}` : ''}`
                  : `${m.teamA?.name ?? 'TBD'} vs ${m.teamB?.name ?? 'TBD'} ${m.scoreA !== null && m.scoreB !== null ? `(${m.scoreA}:${m.scoreB})` : ''}`}
              </strong>
              <span className="note" style={{ margin: 0 }}>
                {STAGE_LABEL[m.stage]}
                {m.groupName ? ` ${m.groupName}` : ''} · {MATCH_STATUS_LABEL[m.status]} · Bo{m.bestOf}
                {m.map ? ` · ${m.map}` : ''}
                {m.scheduledAt ? ` · ${new Date(m.scheduledAt).toLocaleString('ka-GE')}` : ''}
              </span>
            </div>
            <div className="admin-row-actions">
              <button
                type="button"
                className="button"
                onClick={() => {
                  setForm(formFromMatch(m))
                  setEditing(m.id)
                }}
              >
                რედაქტირება
              </button>
              {br && (
                <button type="button" className="button" onClick={() => setResultsFor((id) => (id === m.id ? null : m.id))}>
                  {`შედეგები${m.results.length ? ` (${m.results.length})` : ''}`}
                </button>
              )}
              <button type="button" className="button" onClick={() => setRoomFor((id) => (id === m.id ? null : m.id))}>
                {`თამაშის ოთახი${m.room.a?.open || m.room.b?.open ? ' · ღიაა' : ''}`}
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => void deleteMatch(m)}>
                წაშლა
              </button>
            </div>
            {br && resultsFor === m.id && (
              <BrResultsEditor
                key={`${m.id}:${m.results.length}:${m.status}`}
                tournament={tournament}
                match={m}
                matches={matches}
                teams={teams}
                onSaved={() => {
                  load()
                  onChanged()
                }}
              />
            )}
            {!br && m.teamA && m.teamB && <QuickScore key={`${m.id}:${m.scoreA}:${m.scoreB}`} tournamentId={tournament.id} match={m} onSaved={load} />}
            {roomFor === m.id && (
              <RoomEditor
                lobby={br}
                match={m}
                onSaved={(next) => {
                  setMatches((list) => list.map((x) => (x.id === next.id ? next : x)))
                  setRoomFor(null)
                }}
                tournamentId={tournament.id}
              />
            )}
          </div>
        ),
      )}

      {editing ? (
        <form className="stack-form" onSubmit={saveMatch}>
          <h2>{editing === 'new' ? 'ახალი მატჩი' : 'მატჩის რედაქტირება'}</h2>
          <div className="stack-form-grid">
            <label className="field">
              ეტაპი
              <select value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value as TournamentMatchStage })}>
                {Object.values(TournamentMatchStage).map((s) => (
                  <option key={s} value={s}>
                    {STAGE_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              ჯგუფი <small>მაგ. A (ჯგუფური ეტაპისთვის)</small>
              <input maxLength={10} value={form.groupName} onChange={(e) => setForm({ ...form, groupName: e.target.value })} />
            </label>
            <label className="field">
              რაუნდის სახელი <small>მაგ. Round 1</small>
              <input maxLength={40} value={form.roundLabel} onChange={(e) => setForm({ ...form, roundLabel: e.target.value })} />
            </label>
            <label className="field">
              გუნდი A
              <select value={form.teamAId} onChange={(e) => setForm({ ...form, teamAId: e.target.value })}>
                {teamOptions}
              </select>
            </label>
            <label className="field">
              გუნდი B
              <select value={form.teamBId} onChange={(e) => setForm({ ...form, teamBId: e.target.value })}>
                {teamOptions}
              </select>
            </label>
            <label className="field">
              რუკა
              <input maxLength={40} value={form.map} onChange={(e) => setForm({ ...form, map: e.target.value })} />
            </label>
            <label className="field">
              Best of
              <input type="number" min={1} max={9} value={form.bestOf} onChange={(e) => setForm({ ...form, bestOf: Number(e.target.value) || 1 })} />
            </label>
            <label className="field">
              დრო
              <input type="datetime-local" value={form.scheduledAt} onChange={(e) => setForm({ ...form, scheduledAt: e.target.value })} />
            </label>
            <label className="field">
              სტატუსი
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as TournamentMatchStatus })}>
                {Object.values(TournamentMatchStatus).map((s) => (
                  <option key={s} value={s}>
                    {MATCH_STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              ანგარიში A
              <input inputMode="numeric" value={form.scoreA} onChange={(e) => setForm({ ...form, scoreA: e.target.value })} />
            </label>
            <label className="field">
              ანგარიში B
              <input inputMode="numeric" value={form.scoreB} onChange={(e) => setForm({ ...form, scoreB: e.target.value })} />
            </label>
          </div>
          <details className="field">
            <summary>მოთამაშეების სტატისტიკა (არასავალდებულო)</summary>
            <p className="note">თითო ხაზზე: სახელი ან @username | kills | K/D | damage | rating | assists | mvp. @username-ით მითითებულ მოთამაშეს პროფილის ფოტო გამოუჩნდება.</p>
            <div className="stack-form-grid">
              <label className="field">
                ქოუჩი A
                <input maxLength={30} value={form.coachA} onChange={(e) => setForm({ ...form, coachA: e.target.value })} />
              </label>
              <label className="field">
                ქოუჩი B
                <input maxLength={30} value={form.coachB} onChange={(e) => setForm({ ...form, coachB: e.target.value })} />
              </label>
              <label className="field">
                გუნდი A — მოთამაშეები
                <textarea rows={5} value={form.playersA} onChange={(e) => setForm({ ...form, playersA: e.target.value })} />
                <PlayerChips team={teams.find((t) => t.id === form.teamAId)} onPick={(line) => setForm((f) => ({ ...f, playersA: appendLine(f.playersA, line) }))} />
              </label>
              <label className="field">
                გუნდი B — მოთამაშეები
                <textarea rows={5} value={form.playersB} onChange={(e) => setForm({ ...form, playersB: e.target.value })} />
                <PlayerChips team={teams.find((t) => t.id === form.teamBId)} onPick={(line) => setForm((f) => ({ ...f, playersB: appendLine(f.playersB, line) }))} />
              </label>
            </div>
          </details>
          <div className="admin-row-actions">
            <button type="submit" className="button" disabled={busy}>
              {busy ? 'ინახება…' : 'შენახვა'}
            </button>
            <button type="button" className="button" onClick={() => setEditing(null)}>
              გაუქმება
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          className="button"
          onClick={() => {
            setForm(emptyMatch)
            setEditing('new')
          }}
        >
          + მატჩის დამატება
        </button>
      )}
    </div>
  )
}
