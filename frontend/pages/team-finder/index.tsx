import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createPortal } from 'react-dom'
import type {
  PublicCoachSummary,
  PublicTournamentSummary,
  TeamFinderInvite,
  TeamFinderMe,
  TeamFinderMessage,
  TeamFinderPlayer,
  TeamFinderRole,
  TeamFinderStats,
  TeamFinderSuggestion,
  TeamFinderTeam,
} from '@wavehub/shared-types'
import { ConsentKind, tournamentIsPaid, TEAM_FINDER_ROLES, TEAM_FINDER_SIZE, TournamentStatus } from '@wavehub/shared-types'
import ConsentCheck from '../../components/ConsentCheck'
import Layout from '../../components/Layout'
import Avatar from '../../components/Avatar'
import ProfileForm from '../../components/team-finder/ProfileForm'
import {
  DiscordGlyph,
  hoursLabel,
  LevelBadge,
  levelRange,
  OpenSlots,
  QuickStats,
  ROLE_LABEL,
  RoleBalance,
  RolePill,
  RosterRow,
  TeamHead,
  TeamLogo,
  TfHero,
} from '../../components/team-finder/TeamFinderParts'
import { api, errorMessage } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import { useAuthModal } from '../../lib/auth-modal'
import { kaDateTime } from '../../lib/dates'
import { useFeatures } from '../../lib/features'
import { useShell } from '../../lib/shell'
import { entryFeeText, entryTotal, TIcon } from '../../lib/tournaments'
import { gel } from '../../lib/money'
import { pollWhileVisible } from '../../lib/visible-poll'

// CS2 Team Finder (owner 2026-11-22). Three states on one page:
//   1. no profile → the data form (role, hours, FACEIT link + level, Steam ID64, Discord);
//   2. profile, no team → "profile verified" bar, auto search (a recruiting team with my role free,
//      or a 1 AWP / 1 IGL / 3 RIFLE squad around me), players / teams lists, invites;
//   3. on a team → the 5-slot team card (Discord visible to teammates only), team chat, captain
//      tools (invites, requests, kick, edit), 5/5 tournament registration, leave.
// Online dots from the mockups are left out: no online indicators on the public site (owner 2026-11-14).

type Tab = 'players' | 'teams'

export default function TeamFinderPage() {
  const { user, checked } = useAuth()
  const { openLogin } = useAuthModal()
  const features = useFeatures()
  const { games } = useShell()
  const cs2 = useMemo(() => games.find((g) => g.slug === 'cs2') ?? null, [games])
  const [me, setMe] = useState<TeamFinderMe | null>(null)
  const [stats, setStats] = useState<TeamFinderStats | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState(false)
  const userId = user?.id

  const flash = (text: string) => {
    setNotice(text)
    setError('')
  }

  const loadMe = useCallback(() => {
    if (!userId) return Promise.resolve()
    return api
      .teamFinderMe()
      .then((m) => setMe(m))
      .catch((err) => setError(errorMessage(err, 'Team Finder-ის ჩატვირთვა ვერ მოხერხდა.')))
  }, [userId])

  useEffect(() => {
    api.teamFinderStats().then(setStats).catch(() => setStats(null))
  }, [me?.team?.id, me?.team?.members.length])

  useEffect(() => {
    void loadMe()
  }, [loadMe])

  // Invites / requests arrive from other players: refresh every 20s while the tab is visible.
  useEffect(() => {
    if (!userId) return
    return pollWhileVisible(() => void loadMe(), 20000)
  }, [userId, loadMe])

  const apply = (next: TeamFinderMe, text?: string) => {
    setMe(next)
    if (text) flash(text)
  }

  const run = async (fn: () => Promise<TeamFinderMe>, ok: string, fallback: string) => {
    try {
      apply(await fn(), ok)
    } catch (err) {
      setNotice('')
      setError(errorMessage(err, fallback))
    }
  }

  const disabled = features && !features.teamFinder
  const profile = me?.profile ?? null
  const team = me?.team ?? null
  const step: 1 | 2 | 3 = !profile ? 1 : 3

  return (
    <Layout title="Team Finder" description="WaveHubX CS2 Team Finder — იპოვე გუნდი FACEIT Level-ით, როლით და გამოცდილებით.">
      <section className="tf-page">
        <TfHero step={user ? step : 1} />

        {disabled ? (
          <div className="tf-card tf-empty">
            <TIcon name="lock" />
            <strong>Team Finder დროებით გათიშულია</strong>
          </div>
        ) : !checked ? (
          <div className="tf-card tf-empty">იტვირთება…</div>
        ) : !user ? (
          <div className="tf-layout">
            <div className="tf-main">
              <div className="tf-card tf-signin">
                <h2>შედი, რომ დაიწყო გუნდის ძებნა</h2>
                <p className="tf-muted">Team Finder-ისთვის საჭიროა WaveHubX-ის ანგარიში — შეავსებ როლს, საათებს, FACEIT-ს და Steam-ს, ჩვენ კი შენს დონეზე გუნდს შეგირჩევთ.</p>
                <button type="button" className="tf-btn primary" onClick={() => openLogin('/team-finder')}>
                  შესვლა <TIcon name="arrow" />
                </button>
              </div>
              <HowItWorks />
            </div>
            <aside className="tf-side">
              <QuickStats stats={stats} />
              <RoleBalance />
            </aside>
          </div>
        ) : !me ? (
          <div className="tf-card tf-empty">{error || 'იტვირთება…'}</div>
        ) : (
          <>
            {(notice || error) && (
              <p className={error ? 'tf-error tf-banner' : 'tf-ok tf-banner'} role={error ? 'alert' : 'status'}>
                {error || notice}
                <button type="button" aria-label="დახურვა" onClick={() => (setError(''), setNotice(''))}>
                  ×
                </button>
              </p>
            )}

            {me.invites[0] && !team && (
              <InviteModal
                invite={me.invites[0]}
                myRole={profile?.role ?? null}
                onAnswer={(accept) =>
                  run(
                    () => api.teamFinderRespond(me.invites[0].id, accept ? 'accept' : 'decline'),
                    accept ? `შეუერთდი გუნდს „${me.invites[0].team.name}“!` : 'მოწვევა უარყოფილია.',
                    'პასუხის გაგზავნა ვერ მოხერხდა.',
                  )
                }
              />
            )}

            {!profile || editing ? (
              <div className="tf-layout">
                <div className="tf-main">
                  <ProfileForm
                    profile={profile}
                    faceitAvailable={me.faceitAvailable}
                    inTeam={!!team}
                    onCancel={profile ? () => setEditing(false) : undefined}
                    onSaved={(next) => {
                      setEditing(false)
                      apply(next, next.profile?.faceitVerified ? 'პროფილი გადამოწმდა FACEIT-ით!' : 'პროფილი შენახულია.')
                    }}
                  />
                </div>
                <aside className="tf-side">
                  <NextSteps />
                  <ImportantInfo />
                  <RoleBalance />
                </aside>
              </div>
            ) : (
              <>
                <VerifiedBar me={me} onEdit={() => setEditing(true)} onRefresh={() => run(() => api.teamFinderRefresh(), 'FACEIT-ის მონაცემები განახლდა.', 'FACEIT-ის შემოწმება ვერ მოხერხდა.')} />
                <div className="tf-layout">
                  <div className="tf-main">
                    {team ? (
                      <MyTeamPanel me={me} team={team} onChange={apply} onError={(t) => (setNotice(''), setError(t))} />
                    ) : (
                      <AutoSearch me={me} onChange={apply} onError={(t) => (setNotice(''), setError(t))} />
                    )}
                    {!team && me.sent.length > 0 && <SentList me={me} onChange={apply} onError={(t) => (setNotice(''), setError(t))} />}
                    <Browser me={me} onChange={apply} onError={(t) => (setNotice(''), setError(t))} />
                  </div>
                  <aside className="tf-side">
                    <MyTeamAside team={team} me={me} />
                    <SuggestedCoach gameId={cs2?.gameId ?? null} />
                    <QuickStats stats={stats} />
                  </aside>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </Layout>
  )
}

// ---------------------------------------------------------------------------

function HowItWorks() {
  return (
    <section className="tf-card tf-how">
      <h3>
        <TIcon name="info" /> როგორ მუშაობს Team Finder
      </h3>
      <ol>
        <li>
          <b>1</b>
          <span>
            <strong>შეავსე პროფილი</strong>
            <small>როლი (AWP / IGL / RIFLE), საათები, FACEIT, Steam ID64 და Discord.</small>
          </span>
        </li>
        <li>
          <b>2</b>
          <span>
            <strong>FACEIT-ის შემოწმება</strong>
            <small>სისტემა FACEIT-იდან იღებს შენს რეალურ Level-ს და ELO-ს.</small>
          </span>
        </li>
        <li>
          <b>3</b>
          <span>
            <strong>ავტომატური ძებნა</strong>
            <small>5 კაციანი გუნდი: 1 AWP, 1 IGL, 3 RIFLE — მსგავსი Level-ით და გამოცდილებით.</small>
          </span>
        </li>
        <li>
          <b>4</b>
          <span>
            <strong>ითამაშე ტურნირებში</strong>
            <small>სრულ (5/5) გუნდს კაპიტანი ტურნირზე არეგისტრირებს.</small>
          </span>
        </li>
      </ol>
    </section>
  )
}

function NextSteps() {
  return (
    <section className="tf-card tf-how">
      <h3>
        <TIcon name="path" /> რა ხდება შემდეგ?
      </h3>
      <ol>
        <li>
          <b>1</b>
          <span>
            <strong>მონაცემების შემოწმება</strong>
            <small>FACEIT-ის Level, ELO და Steam-ის ანგარიში.</small>
          </span>
        </li>
        <li>
          <b>2</b>
          <span>
            <strong>გუნდის ძებნა</strong>
            <small>ავტომატური შერჩევა ან გუნდში მოთხოვნის გაგზავნა.</small>
          </span>
        </li>
        <li>
          <b>3</b>
          <span>
            <strong>გუნდი და ტურნირი</strong>
            <small>გუნდის ჩატი, Discord და ტურნირზე რეგისტრაცია.</small>
          </span>
        </li>
      </ol>
    </section>
  )
}

function ImportantInfo() {
  return (
    <section className="tf-card tf-info">
      <h3>
        <TIcon name="shieldCheck" /> მნიშვნელოვანი ინფორმაცია
      </h3>
      <ul>
        <li>ერთი ანგარიში — ერთი გუნდი.</li>
        <li>FACEIT-ზე მიბმული Steam უნდა ემთხვეოდეს შენს Steam ID64-ს.</li>
        <li>Discord ჩანს მხოლოდ შენი გუნდის წევრებისთვის.</li>
        <li>ტურნირზე რეგისტრაცია — მხოლოდ სრული (5/5) გუნდით, კაპიტნის მიერ.</li>
      </ul>
    </section>
  )
}

function VerifiedBar({ me, onEdit, onRefresh }: { me: TeamFinderMe; onEdit: () => void; onRefresh: () => void }) {
  const p = me.profile!
  return (
    <div className={`tf-verified${me.team ? ' in-team' : ''}`}>
      <span className="tf-verified-icon">
        <TIcon name={me.team ? 'users' : p.faceitVerified ? 'checkCircle' : 'info'} />
      </span>
      <div className="tf-verified-copy">
        <strong>{me.team ? 'შენ გუნდში ხარ!' : p.faceitVerified ? 'პროფილი გადამოწმებულია!' : 'პროფილი შენახულია'}</strong>
        <small>
          {me.team
            ? `${me.team.name} · ${me.team.members.length}/${TEAM_FINDER_SIZE}`
            : p.faceitVerified
              ? 'FACEIT-ის მონაცემები დადასტურებულია — შეგიძლია გუნდის ძებნა.'
              : me.faceitAvailable
                ? 'FACEIT ახლა ვერ შემოწმდა — სცადე განახლება.'
                : 'Level მითითებულია შენ მიერ (გადაუმოწმებელი).'}
        </small>
      </div>
      <div className="tf-verified-me">
        <Avatar name={p.username} src={p.avatarUrl} size={40} />
        <span>
          <strong>{p.faceitNickname ?? p.username}</strong>
          <small>
            <RolePill role={p.role} /> <LevelBadge level={p.faceitLevel} verified={p.faceitVerified} small /> {p.faceitElo != null && <>{p.faceitElo} ELO</>}
          </small>
        </span>
        <span className="tf-steam">
          Steam ID
          <b>{p.steamId64}</b>
        </span>
      </div>
      <div className="tf-verified-actions">
        {me.faceitAvailable && (
          <button type="button" className="tf-btn ghost small" onClick={onRefresh}>
            <TIcon name="refresh" /> FACEIT
          </button>
        )}
        <button type="button" className="tf-btn ghost small" onClick={onEdit}>
          <TIcon name="edit" /> მონაცემების მართვა
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------

function AutoSearch({ me, onChange, onError }: { me: TeamFinderMe; onChange: (m: TeamFinderMe, t?: string) => void; onError: (t: string) => void }) {
  const [suggestion, setSuggestion] = useState<TeamFinderSuggestion | null>(null)
  const [skip, setSkip] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const p = me.profile!

  async function search(more: string[]) {
    setBusy(true)
    try {
      const s = await api.teamFinderMatch(more)
      setSuggestion(s)
      if (s.kind === 'squad') setName((n) => n || `${p.faceitNickname ?? p.username} Squad`.slice(0, 30))
    } catch (err) {
      onError(errorMessage(err, 'ძებნა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }

  function another() {
    if (!suggestion || suggestion.kind === 'none') return void search(skip)
    const ids = suggestion.kind === 'team' ? [suggestion.team.id] : suggestion.players.filter((x) => x.userId !== p.userId).map((x) => x.userId)
    const next = [...skip, ...ids].slice(-200)
    setSkip(next)
    void search(next)
  }

  async function join() {
    if (!suggestion || suggestion.kind === 'none') return
    setBusy(true)
    try {
      if (suggestion.kind === 'team') {
        onChange(await api.teamFinderRequest(suggestion.team.id), `მოთხოვნა გაეგზავნა გუნდს „${suggestion.team.name}“ — კაპიტანი დაგიდასტურებს.`)
      } else {
        const others = suggestion.players.filter((x) => x.userId !== p.userId).map((x) => x.userId)
        if (name.trim().length < 2) {
          onError('ჩაწერე გუნდის სახელი (მინ. 2 სიმბოლო).')
          return
        }
        onChange(await api.teamFinderAcceptSquad(name.trim(), others), 'გუნდი შეიქმნა! 4 მოთამაშეს გაეგზავნა მოწვევა — გაწევრიანდებიან დათანხმებისას.')
      }
      setSuggestion(null)
    } catch (err) {
      onError(errorMessage(err, 'მოქმედება ვერ შესრულდა.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="tf-card tf-search">
      <div className="tf-search-head">
        <span className="tf-search-icon">
          <TIcon name="search" />
        </span>
        <div>
          <h2>გუნდის ძებნა</h2>
          <p className="tf-muted">სისტემა შეგირჩევს გუნდს შენი როლით ({ROLE_LABEL[p.role]}), FACEIT Level-ით, ELO-თი და საათებით. ერთი როლის მოთამაშეები ლიმიტზე მეტად ერთად არ ხვდებიან.</p>
        </div>
        <div className="tf-search-btns">
          <button type="button" className="tf-btn primary" disabled={busy} onClick={() => (suggestion ? another() : search(skip))}>
            <TIcon name="search" /> {busy ? 'ვეძებთ…' : suggestion ? 'სხვა გუნდის ძებნა' : 'ავტომატური ძებნა'}
          </button>
          <Link className="tf-btn ghost" href="/team-finder/create">
            <TIcon name="users" /> გუნდის შექმნა
          </Link>
        </div>
      </div>

      {suggestion?.kind === 'none' && (
        <div className="tf-suggest-empty">
          <strong>ჯერ შესაფერისი გუნდი ვერ მოიძებნა</strong>
          <span>ახლა საკმარისი თავისუფალი მოთამაშე არ არის ყველა როლზე. შექმენი გუნდი და მოიწვიე მოთამაშეები სიიდან, ან სცადე მოგვიანებით.</span>
        </div>
      )}

      {suggestion?.kind === 'team' && (
        <div className="tf-suggest">
          <span className="tf-suggest-label">შემოთავაზებული გუნდი · აქვს თავისუფალი {ROLE_LABEL[p.role]} ადგილი</span>
          <TeamHead team={suggestion.team} />
          <ul className="tf-roster">
            {suggestion.team.members.map((m) => (
              <RosterRow key={m.userId} p={m} captain={m.isCaptain} />
            ))}
            <OpenSlots roles={suggestion.team.openRoles} />
          </ul>
          <div className="tf-actions">
            <button type="button" className="tf-btn ghost" onClick={another} disabled={busy}>
              სხვა გუნდის ძებნა
            </button>
            <button type="button" className="tf-btn primary" onClick={join} disabled={busy}>
              შეუერთდი <TIcon name="arrow" />
            </button>
          </div>
        </div>
      )}

      {suggestion?.kind === 'squad' && (
        <div className="tf-suggest">
          <span className="tf-suggest-label">შემოთავაზებული შემადგენლობა · 1 AWP · 1 IGL · 3 RIFLE</span>
          <ul className="tf-roster">
            {suggestion.players.map((x) => (
              <RosterRow key={x.userId} p={x} captain={x.userId === p.userId} />
            ))}
          </ul>
          <label className="tf-field">
            <span>გუნდის სახელი</span>
            <input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} />
          </label>
          <p className="tf-muted">„შეუერთდი“ — შექმნის გუნდს (შენ კაპიტანი) და დანარჩენ 4-ს გაუგზავნის მოწვევას. თითოეული გაწევრიანდება მხოლოდ თანხმობით.</p>
          <div className="tf-actions">
            <button type="button" className="tf-btn ghost" onClick={another} disabled={busy}>
              სხვა გუნდის ძებნა
            </button>
            <button type="button" className="tf-btn primary" onClick={join} disabled={busy}>
              შეუერთდი <TIcon name="arrow" />
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function SentList({ me, onChange, onError }: { me: TeamFinderMe; onChange: (m: TeamFinderMe, t?: string) => void; onError: (t: string) => void }) {
  return (
    <section className="tf-card">
      <h3 className="tf-h3">
        <TIcon name="clock" /> გაგზავნილი მოთხოვნები
      </h3>
      <ul className="tf-mini-list">
        {me.sent.map((inv) => (
          <li key={inv.id}>
            <TeamLogo team={inv.team} size={36} />
            <span>
              <strong>{inv.team.name}</strong>
              <small>
                {inv.team.members.length}/{TEAM_FINDER_SIZE} · ელოდება კაპიტანს
              </small>
            </span>
            <button
              type="button"
              className="tf-btn ghost small"
              onClick={() =>
                api
                  .teamFinderRespond(inv.id, 'cancel')
                  .then((m) => onChange(m, 'მოთხოვნა გაუქმდა.'))
                  .catch((err) => onError(errorMessage(err, 'გაუქმება ვერ მოხერხდა.')))
              }
            >
              გაუქმება
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------------------

function InviteModal({ invite, myRole, onAnswer }: { invite: TeamFinderInvite; myRole: TeamFinderRole | null; onAnswer: (accept: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const team = invite.team
  const answer = async (accept: boolean) => {
    setBusy(true)
    await onAnswer(accept)
    setBusy(false)
  }
  // On <body>: inside .app-shell (its own stacking layer) the notification toasts and the phone
  // bottom bar covered the Accept / Decline buttons.
  if (typeof document === 'undefined') return null
  return createPortal(
    <div className="tf-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="tf-invite-title">
      <div className="tf-modal">
        <header>
          <span className="tf-modal-icon">
            <TIcon name="users" />
          </span>
          <div>
            <h2 id="tf-invite-title">გუნდში მოწვევა</h2>
            <small>{kaDateTime(new Date(invite.createdAt))}</small>
          </div>
        </header>
        <p className="tf-muted">
          კაპიტანმა <b>{team.captainUsername}</b> მოგიწვია გუნდში. ნახე შემადგენლობა და გადაწყვიტე.
        </p>
        <div className="tf-modal-team">
          <TeamHead team={team}>
            <span className="tf-verified-chip">
              <TIcon name="shieldCheck" /> CS2
            </span>
          </TeamHead>
          <ul className="tf-roster">
            {team.members.map((m) => (
              <RosterRow key={m.userId} p={m} captain={m.isCaptain} />
            ))}
          </ul>
          {myRole && (
            <div className="tf-your-role">
              <span>შენი როლი ამ გუნდში</span>
              <RolePill role={myRole} />
            </div>
          )}
        </div>
        <div className="tf-actions">
          <button type="button" className="tf-btn ghost" disabled={busy} onClick={() => answer(false)}>
            უარი
          </button>
          <button type="button" className="tf-btn primary" disabled={busy} onClick={() => answer(true)}>
            გუნდში გაწევრიანება <TIcon name="arrow" />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// ---------------------------------------------------------------------------

function Browser({ me, onChange, onError }: { me: TeamFinderMe; onChange: (m: TeamFinderMe, t?: string) => void; onError: (t: string) => void }) {
  const [tab, setTab] = useState<Tab>('players')
  const [role, setRole] = useState<TeamFinderRole | ''>('')
  const [minLevel, setMinLevel] = useState('')
  const [q, setQ] = useState('')
  const [players, setPlayers] = useState<TeamFinderPlayer[] | null>(null)
  const [teams, setTeams] = useState<TeamFinderTeam[] | null>(null)
  const team = me.team
  const isCaptain = !!team && team.captainUsername === me.profile?.username
  const invitedIds = new Set(me.sent.filter((s) => s.kind === 'invite').map((s) => s.player.userId))
  const requestedTeams = new Set(me.sent.filter((s) => s.kind === 'request').map((s) => s.team.id))
  const memberKey = `${team?.id ?? ''}:${team?.members.length ?? 0}:${me.sent.length}`

  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => {
      if (tab === 'players') {
        api
          .teamFinderPlayers({ role: role || undefined, minLevel: minLevel ? Number(minLevel) : undefined, q: q.trim() || undefined })
          .then((rows) => alive && setPlayers(rows))
          .catch(() => alive && setPlayers([]))
      } else {
        api
          .teamFinderTeams({ role: role || undefined, q: q.trim() || undefined })
          .then((rows) => alive && setTeams(rows))
          .catch(() => alive && setTeams([]))
      }
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [tab, role, minLevel, q, memberKey])

  const invite = (p: TeamFinderPlayer) =>
    api
      .teamFinderInvite(p.userId)
      .then((m) => onChange(m, `${p.username}-ს გაეგზავნა მოწვევა.`))
      .catch((err) => onError(errorMessage(err, 'მოწვევა ვერ გაიგზავნა.')))

  const request = (t: TeamFinderTeam) =>
    api
      .teamFinderRequest(t.id)
      .then((m) => onChange(m, `მოთხოვნა გაეგზავნა გუნდს „${t.name}“.`))
      .catch((err) => onError(errorMessage(err, 'მოთხოვნა ვერ გაიგზავნა.')))

  const openRoles = team?.openRoles ?? []
  const list = tab === 'players' ? players : teams

  return (
    <section className="tf-card tf-browser">
      <div className="tf-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'players'} className={tab === 'players' ? 'active' : undefined} onClick={() => setTab('players')}>
          <TIcon name="user" /> მოთამაშეები <small>ეძებენ გუნდს</small>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'teams'} className={tab === 'teams' ? 'active' : undefined} onClick={() => setTab('teams')}>
          <TIcon name="users" /> გუნდები <small>ეძებენ წევრებს</small>
        </button>
      </div>
      <div className="tf-filters">
        <label className="tf-search-input">
          <TIcon name="search" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tab === 'players' ? 'მოძებნე მოთამაშე' : 'მოძებნე გუნდი'} aria-label="ძებნა" />
        </label>
        <select value={role} onChange={(e) => setRole(e.target.value as TeamFinderRole | '')} aria-label="როლი">
          <option value="">{tab === 'players' ? 'ყველა როლი' : 'ნებისმიერი თავისუფალი როლი'}</option>
          {TEAM_FINDER_ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
        {tab === 'players' && (
          <select value={minLevel} onChange={(e) => setMinLevel(e.target.value)} aria-label="მინიმალური Level">
            <option value="">ნებისმიერი Level</option>
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                Level {n}+
              </option>
            ))}
          </select>
        )}
      </div>

      {list === null ? (
        <div className="tf-empty small">იტვირთება…</div>
      ) : list.length === 0 ? (
        <div className="tf-empty small">{tab === 'players' ? 'ამ ფილტრით თავისუფალი მოთამაშე არ არის.' : 'ამ ფილტრით გუნდი არ ეძებს წევრებს.'}</div>
      ) : tab === 'players' ? (
        <ul className="tf-table">
          <li className="tf-table-head" aria-hidden="true">
            <span>მოთამაშე</span>
            <span>როლი</span>
            <span>FACEIT</span>
            <span>საათები</span>
            <span></span>
          </li>
          {players!.map((p) => {
            const can = isCaptain && openRoles.includes(p.role)
            return (
              <RosterRow
                key={p.userId}
                p={p}
                action={
                  invitedIds.has(p.userId) ? (
                    <span className="tf-chip">მოწვეულია</span>
                  ) : can ? (
                    <button type="button" className="tf-btn primary small" onClick={() => invite(p)}>
                      გუნდში მოწვევა
                    </button>
                  ) : !team ? (
                    <Link className="tf-btn ghost small" href="/team-finder/create" title="მოსაწვევად ჯერ შექმენი გუნდი">
                      გუნდში მოწვევა
                    </Link>
                  ) : isCaptain ? (
                    <span className="tf-chip muted" title="ამ როლის ადგილი შევსებულია">{ROLE_LABEL[p.role]} შევსებულია</span>
                  ) : null
                }
              />
            )
          })}
        </ul>
      ) : (
        <ul className="tf-team-list">
          {teams!.map((t) => {
            const mine = me.profile ? t.openRoles.includes(me.profile.role) : false
            const range = levelRange(t)
            return (
              <li key={t.id} className="tf-team-row">
                <TeamLogo team={t} size={48} />
                <span className="tf-team-name">
                  <strong>
                    {t.name}
                    {t.tag && <em>[{t.tag}]</em>}
                  </strong>
                  <small>
                    <TIcon name="crown" /> {t.captainUsername}
                    {range && <> · {range}</>}
                    {t.trainingTime && <> · {t.trainingTime}</>}
                  </small>
                </span>
                <span className="tf-team-avatars">
                  {t.members.map((m) => (
                    <Avatar key={m.userId} name={m.username} src={m.avatarUrl} size={28} />
                  ))}
                </span>
                <span className="tf-cell">
                  <b>
                    {t.members.length}/{TEAM_FINDER_SIZE}
                  </b>
                  <small>{t.avgLevel != null ? `საშ. Lvl ${t.avgLevel}` : ''}</small>
                </span>
                <span className="tf-open-roles">
                  {Array.from(new Set(t.openRoles)).map((r) => (
                    <RolePill key={r} role={r} />
                  ))}
                </span>
                <span className="tf-row-action">
                  {requestedTeams.has(t.id) ? (
                    <span className="tf-chip">გაგზავნილია</span>
                  ) : !team && mine ? (
                    <button type="button" className="tf-btn primary small" onClick={() => request(t)}>
                      მოთხოვნა
                    </button>
                  ) : !team ? (
                    <span className="tf-chip muted">შენი როლი შევსებულია</span>
                  ) : null}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------

function MyTeamAside({ team, me }: { team: TeamFinderTeam | null; me: TeamFinderMe }) {
  if (!team) {
    return (
      <section className="tf-card tf-myteam-aside">
        <h3>
          <TIcon name="users" /> ჩემი გუნდი
        </h3>
        <p className="tf-muted">ჯერ გუნდში არ ხარ. შექმენი შენი გუნდი და მოიწვიე მოთამაშეები, ან გამოიყენე ავტომატური ძებნა.</p>
        <Link className="tf-btn primary block" href="/team-finder/create">
          + გუნდის შექმნა
        </Link>
        {me.invites.length > 1 && <p className="tf-muted">კიდევ {me.invites.length - 1} მოწვევა გელოდება.</p>}
      </section>
    )
  }
  const range = levelRange(team)
  return (
    <section className="tf-card tf-myteam-aside">
      <h3>
        <TIcon name="users" /> ჩემი გუნდი
      </h3>
      <div className="tf-aside-team">
        <TeamLogo team={team} size={48} />
        <span>
          <strong>{team.name}</strong>
          <small>
            {team.members.length}/{TEAM_FINDER_SIZE} · {team.status === 'recruiting' ? 'ეძებს წევრებს' : 'დახურული'}
          </small>
        </span>
      </div>
      <ul className="tf-facts">
        {range && (
          <li>
            <span>Level</span>
            <b>{range}</b>
          </li>
        )}
        {team.avgElo != null && (
          <li>
            <span>საშ. ELO</span>
            <b>~{team.avgElo}</b>
          </li>
        )}
        <li>
          <span>საათები ჯამში</span>
          <b>{hoursLabel(team.totalHours)}</b>
        </li>
        {team.trainingTime && (
          <li>
            <span>ვარჯიშის დრო</span>
            <b>{team.trainingTime}</b>
          </li>
        )}
      </ul>
      <Link className="tf-btn ghost block" href="/tournaments/hub">
        <TIcon name="trophy" /> ჩემი ტურნირები
      </Link>
    </section>
  )
}

function SuggestedCoach({ gameId }: { gameId: string | null }) {
  const [coach, setCoach] = useState<PublicCoachSummary | null | undefined>(undefined)
  useEffect(() => {
    if (!gameId) return
    let alive = true
    api
      .browseCoaches({ gameId, sort: 'rating', limit: 1 })
      .then((r) => alive && setCoach(r.items[0] ?? null))
      .catch(() => alive && setCoach(null))
    return () => {
      alive = false
    }
  }, [gameId])
  if (!coach) return null
  const name = [coach.firstName, coach.lastName].filter(Boolean).join(' ') || coach.username
  return (
    <section className="tf-card tf-coach">
      <h3>
        <TIcon name="star" /> შემოთავაზებული CS2 ქოუჩი
      </h3>
      <div className="tf-coach-row">
        <Avatar name={name} src={coach.avatarUrl} size={52} />
        <span>
          <strong>{name}</strong>
          <small>
            {coach.ratingAvg && coach.ratingCount > 0 ? (
              <>
                ★ {Number(coach.ratingAvg).toFixed(1)} ({coach.ratingCount})
              </>
            ) : (
              'ახალი ქოუჩი'
            )}
            {coach.rank && <> · {coach.rank}</>}
          </small>
        </span>
      </div>
      {coach.specialty && <p className="tf-muted">{coach.specialty}</p>}
      <Link className="tf-btn primary block" href={`/coaching/${coach.id}/book`}>
        გუნდური სესიის დაჯავშნა
      </Link>
      <Link className="tf-link" href={`/coaching/${coach.id}`}>
        პროფილის ნახვა <TIcon name="chevron" />
      </Link>
    </section>
  )
}

// ---------------------------------------------------------------------------

function MyTeamPanel({ me, team, onChange, onError }: { me: TeamFinderMe; team: TeamFinderTeam; onChange: (m: TeamFinderMe, t?: string) => void; onError: (t: string) => void }) {
  const isCaptain = team.captainUsername === me.profile?.username
  const [chatOpen, setChatOpen] = useState(false)
  const [regOpen, setRegOpen] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const full = team.members.length >= TEAM_FINDER_SIZE
  const range = levelRange(team)

  const act = (fn: () => Promise<TeamFinderMe>, ok: string, fallback: string) =>
    fn()
      .then((m) => onChange(m, ok))
      .catch((err) => onError(errorMessage(err, fallback)))

  return (
    <>
      <section className="tf-card tf-team">
        <div className="tf-team-top">
          <TeamLogo team={team} size={64} />
          <div className="tf-team-name">
            <strong>
              {team.name}
              {team.tag && <em>[{team.tag}]</em>}
            </strong>
            <span className="tf-team-meta">
              {range && <span className="tf-chip">{range}</span>}
              {team.avgElo != null && <span className="tf-chip">~{team.avgElo} ELO</span>}
              <span className={`tf-chip ${full ? 'ok' : ''}`}>
                <TIcon name="users" /> {team.members.length}/{TEAM_FINDER_SIZE}
              </span>
              <span className="tf-chip">{team.status === 'recruiting' ? 'ეძებს წევრებს' : 'დახურული'}</span>
            </span>
            {team.description && <p className="tf-muted">{team.description}</p>}
          </div>
          {isCaptain && (
            <Link className="tf-btn ghost small" href="/team-finder/create?edit=1">
              <TIcon name="edit" /> პარამეტრები
            </Link>
          )}
        </div>

        <ul className="tf-member-cards">
          {team.members.map((m) => (
            <li key={m.userId} className={`tf-member tf-member-${m.role}`}>
              {m.isCaptain && (
                <span className="tf-member-crown" title="კაპიტანი">
                  <TIcon name="crown" />
                </span>
              )}
              <Link href={`/u/${m.username}`} className="tf-member-photo">
                <Avatar name={m.username} src={m.avatarUrl} size={60} />
              </Link>
              <strong>{m.username}</strong>
              <RolePill role={m.role} />
              <span className="tf-member-stats">
                <LevelBadge level={m.faceitLevel} verified={m.faceitVerified} small />
                <small>{m.faceitElo != null ? `${m.faceitElo} ELO` : 'ELO —'}</small>
              </span>
              <small className="tf-member-hours">{hoursLabel(m.hours)}</small>
              {m.discord && (
                <span className="tf-member-discord" title="Discord — ჩანს მხოლოდ გუნდისთვის">
                  <DiscordGlyph /> {m.discord}
                </span>
              )}
              {isCaptain && !m.isCaptain && (
                <button
                  type="button"
                  className="tf-kick"
                  onClick={() => window.confirm(`${m.username} გუნდიდან გაირიცხოს?`) && act(() => api.teamFinderKick(m.userId), `${m.username} გაირიცხა.`, 'გარიცხვა ვერ მოხერხდა.')}
                >
                  გარიცხვა
                </button>
              )}
            </li>
          ))}
          {team.openRoles.map((r, i) => (
            <li key={`open-${r}-${i}`} className="tf-member open">
              <span className="tf-slot-plus">+</span>
              <strong>თავისუფალი</strong>
              <RolePill role={r} />
              <small>{isCaptain ? 'მოიწვიე სიიდან ქვემოთ' : 'ელოდება მოთამაშეს'}</small>
            </li>
          ))}
        </ul>

        <div className="tf-team-actions">
          <button type="button" className="tf-btn primary" onClick={() => setChatOpen((v) => !v)} aria-expanded={chatOpen}>
            <TIcon name="layers" /> გუნდის ჩატი
          </button>
          <Link className="tf-btn ghost" href={`/u/${team.captainUsername}`}>
            <TIcon name="user" /> კაპიტნის პროფილი
          </Link>
          {isCaptain && (
            <button type="button" className="tf-btn ghost" onClick={() => setRegOpen((v) => !v)} aria-expanded={regOpen} disabled={!full} title={full ? undefined : 'რეგისტრაციისთვის საჭიროა 5/5 გუნდი'}>
              <TIcon name="trophy" /> ტურნირზე რეგისტრაცია
            </button>
          )}
          {confirmLeave ? (
            <span className="tf-confirm">
              {isCaptain && team.members.length > 1 ? 'კაპიტნობა გადავა სხვა წევრზე. ' : ''}დარწმუნებული ხარ?
              <button type="button" className="tf-btn danger small" onClick={() => act(() => api.teamFinderLeave(), 'გუნდი დატოვე.', 'გუნდის დატოვება ვერ მოხერხდა.')}>
                დიახ, დატოვება
              </button>
              <button type="button" className="tf-btn ghost small" onClick={() => setConfirmLeave(false)}>
                არა
              </button>
            </span>
          ) : (
            <button type="button" className="tf-btn danger" onClick={() => setConfirmLeave(true)}>
              <TIcon name="xCircle" /> გუნდის დატოვება
            </button>
          )}
        </div>
        {isCaptain && !full && <p className="tf-muted tf-note">ტურნირზე რეგისტრაცია ჩაირთვება, როცა გუნდი შეივსება (5/5).</p>}
        {regOpen && isCaptain && full && <TournamentRegister onError={onError} />}
      </section>

      {chatOpen && <TeamChat />}

      {isCaptain && (me.requests.length > 0 || me.sent.length > 0) && (
        <section className="tf-card">
          {me.requests.length > 0 && (
            <>
              <h3 className="tf-h3">
                <TIcon name="flag" /> გაწევრიანების მოთხოვნები
              </h3>
              <ul className="tf-roster">
                {me.requests.map((r) => (
                  <RosterRow
                    key={r.id}
                    p={r.player}
                    action={
                      <>
                        <button type="button" className="tf-btn ghost small" onClick={() => act(() => api.teamFinderRespond(r.id, 'decline'), 'მოთხოვნა უარყოფილია.', 'ვერ მოხერხდა.')}>
                          უარი
                        </button>
                        <button type="button" className="tf-btn primary small" onClick={() => act(() => api.teamFinderRespond(r.id, 'accept'), `${r.player.username} გუნდშია!`, 'ვერ მოხერხდა.')}>
                          მიღება
                        </button>
                      </>
                    }
                  />
                ))}
              </ul>
            </>
          )}
          {me.sent.length > 0 && (
            <>
              <h3 className="tf-h3">
                <TIcon name="clock" /> გაგზავნილი მოწვევები
              </h3>
              <ul className="tf-roster">
                {me.sent.map((s) => (
                  <RosterRow
                    key={s.id}
                    p={s.player}
                    action={
                      <button type="button" className="tf-btn ghost small" onClick={() => act(() => api.teamFinderRespond(s.id, 'cancel'), 'მოწვევა გაუქმდა.', 'ვერ მოხერხდა.')}>
                        გაუქმება
                      </button>
                    }
                  />
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </>
  )
}

function TournamentRegister({ onError }: { onError: (t: string) => void }) {
  const { games } = useShell()
  const { user, refresh } = useAuth()
  const balance = user?.wavecoinBalance ?? 0
  const cs2 = games.find((g) => g.slug === 'cs2')
  const [list, setList] = useState<PublicTournamentSummary[] | null>(null)
  const [done, setDone] = useState<string[]>([])
  // Round 10: a paid tournament opens the two required ticks before registering.
  const [confirming, setConfirming] = useState<string | null>(null)
  const [ageOk, setAgeOk] = useState(false)
  const [rulesOk, setRulesOk] = useState(false)
  useEffect(() => {
    if (!cs2) return
    let alive = true
    api
      .browseTournaments({ gameId: cs2.gameId, status: TournamentStatus.Open, limit: 20 })
      .then((r) => alive && setList(r.items.filter((t) => t.teamSize === TEAM_FINDER_SIZE)))
      .catch(() => alive && setList([]))
    return () => {
      alive = false
    }
  }, [cs2])

  const register = (t: PublicTournamentSummary) => {
    const paid = tournamentIsPaid(t)
    if (paid && confirming !== t.id) {
      setConfirming(t.id)
      setAgeOk(false)
      setRulesOk(false)
      return
    }
    return api
      .teamFinderRegister(t.id, paid ? { ageConsent: true, rulesConsent: true } : {})
      .then(() => {
        setDone((d) => [...d, t.id])
        setConfirming(null)
        // Paid entry (owner 2026-12-04): the captain was charged — show the new balance.
        if (entryTotal(t) > 0) void refresh()
      })
      .catch((err) => onError(errorMessage(err, 'რეგისტრაცია ვერ მოხერხდა.')))
  }

  return (
    <div className="tf-register">
      <h3 className="tf-h3">
        <TIcon name="trophy" /> ღია CS2 ტურნირები (5v5)
      </h3>
      {list === null ? (
        <div className="tf-empty small">იტვირთება…</div>
      ) : list.length === 0 ? (
        <div className="tf-empty small">ახლა 5v5 CS2 ტურნირზე რეგისტრაცია ღია არ არის.</div>
      ) : (
        <ul className="tf-mini-list">
          {list.map((t) => (
            <li key={t.id}>
              <span className="tf-tour-icon">
                <TIcon name="trophy" />
              </span>
              <span>
                <Link href={`/tournaments/${t.id}`}>
                  <strong>{t.name}</strong>
                </Link>
                <small>
                  {t.teamCount}/{t.maxTeams} გუნდი{t.prize ? ` · ${t.prize}` : ''}
                  {entryTotal(t) > 0 || t.details.entryFee ? ` · ${entryFeeText(t)}` : ''}
                </small>
              </span>
              {done.includes(t.id) ? (
                <Link className="tf-btn ghost small" href={`/tournaments/hub?t=${t.id}`}>
                  დარეგისტრირებულია ✓
                </Link>
              ) : (
                <button type="button" className="tf-btn primary small" disabled={confirming === t.id && (!ageOk || !rulesOk || balance < entryTotal(t))} onClick={() => void register(t)}>
                  {confirming === t.id ? 'დადასტურება' : 'რეგისტრაცია'}
                </button>
              )}
              {confirming === t.id && !done.includes(t.id) && (
                <div className="tf-consents">
                  <ConsentCheck kind={ConsentKind.TournamentAge} checked={ageOk} onChange={setAgeOk} text="ვადასტურებ, რომ გუნდის ყველა წევრი არის 18 წლის ან უფროსი და აქვს ტურნირში მონაწილეობის კანონიერი უფლება." />
                  <ConsentCheck kind={ConsentKind.TournamentRules} checked={rulesOk} onChange={setRulesOk} />
                  {entryTotal(t) > 0 && (
                    <p className={`tf-fee${balance < entryTotal(t) ? ' is-short' : ''}`}>
                      <b>{`მონაწილეობის საფასური: ${gel(entryTotal(t))} GEL`}</b>
                      <span>{`ჩამოგეჭრება ბალანსიდან (ბალანსი: ${gel(balance)} GEL).`}</span>
                      {balance < entryTotal(t) && <Link href={`/wallet?topup=${Math.ceil(entryTotal(t) - balance)}`}>ბალანსის შევსება</Link>}
                    </p>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="tf-muted">გუნდი რეგისტრირდება შემადგენლობით: FACEIT nickname და Steam ID64 თითოეულისთვის. ორგანიზატორი შეამოწმებს და დაადასტურებს.</p>
    </div>
  )
}

function TeamChat() {
  const { user } = useAuth()
  const [messages, setMessages] = useState<TeamFinderMessage[] | null>(null)
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const end = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const load = () => api.teamFinderMessages().then(setMessages).catch(() => setMessages((m) => m ?? []))
    load()
    return pollWhileVisible(load, 5000)
  }, [])

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [messages?.length])

  async function send(e: FormEvent) {
    e.preventDefault()
    const text = body.trim()
    if (!text) return
    setSending(true)
    try {
      setMessages(await api.teamFinderPostMessage(text))
      setBody('')
      setError('')
    } catch (err) {
      setError(errorMessage(err, 'შეტყობინება ვერ გაიგზავნა.'))
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="tf-card tf-chat">
      <h3 className="tf-h3">
        <TIcon name="layers" /> გუნდის ჩატი
      </h3>
      <div className="tf-chat-list">
        {messages === null ? (
          <div className="tf-empty small">იტვირთება…</div>
        ) : messages.length === 0 ? (
          <div className="tf-empty small">ჯერ შეტყობინება არ არის — დაწერე პირველი.</div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`tf-msg${m.username === user?.username ? ' mine' : ''}`}>
              <Avatar name={m.username} src={m.avatarUrl} size={30} />
              <div>
                <span>
                  <b>{m.username}</b> <small>{kaDateTime(new Date(m.createdAt))}</small>
                </span>
                <p>{m.body}</p>
              </div>
            </div>
          ))
        )}
        <div ref={end} />
      </div>
      <form className="tf-chat-form" onSubmit={send}>
        <input value={body} maxLength={500} onChange={(e) => setBody(e.target.value)} placeholder="დაწერე გუნდს…" aria-label="შეტყობინება" />
        <button type="submit" className="tf-btn primary" disabled={sending || !body.trim()}>
          გაგზავნა
        </button>
      </form>
      {error && <p className="tf-error">{error}</p>}
    </section>
  )
}
