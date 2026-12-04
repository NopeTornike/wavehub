import Link from 'next/link'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { PublicGame, PublicTournamentSummary, TournamentFeePer, TournamentFormat, TournamentPrizes } from '@wavehub/shared-types'
import { TOURNAMENT_DETAIL_KEYS, tournamentEntryTotal, TournamentStatus } from '@wavehub/shared-types'
import AdminLayout from '../../components/AdminLayout'
import TournamentOps from '../../components/admin/TournamentOps'
import { api, errorMessage } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import { gel } from '../../lib/money'

const STATUS_LABELS: Record<TournamentStatus, string> = {
  [TournamentStatus.Draft]: 'დრაფტი (დამალული)',
  [TournamentStatus.Open]: 'რეგისტრაცია ღიაა',
  [TournamentStatus.Upcoming]: 'მოახლოებული',
  [TournamentStatus.InProgress]: 'მიმდინარე',
  [TournamentStatus.Completed]: 'დასრულებული',
}

const emptyForm = {
  gameId: '',
  name: '',
  description: '',
  prize: '',
  status: TournamentStatus.Upcoming as TournamentStatus,
  startDate: '',
  maxPlayers: 64,
  details: {} as Record<string, string>,
  rules: '',
  teamSize: 1,
  // Group points (owner 2026-11-10): per win / loss and the group-exit threshold ('' = not announced).
  pointsPerWin: 3,
  pointsPerLoss: 0,
  qualifyPoints: '' as string,
  // Round 7 (owner 2026-11-14): '' = by game (PUBG / Free Fire / Fortnite → battle royale), and how
  // many go through from each group / from the semifinal.
  format: '' as '' | TournamentFormat,
  groupAdvance: 2,
  semifinalAdvance: 4,
  // Paid entry (owner 2026-12-04): GEL charged from the registrant's balance; 0 = free.
  entryFeeGel: 0,
  entryFeePer: 'player' as TournamentFeePer,
  // Prize breakdown as editable text: one place per line "1st Place | 500 GEL | Gaming Gear, Hotel Stay".
  prizePlaces: '',
  specialRewards: '',
  prizeNote: '',
}

function prizesFromForm(form: { prizePlaces: string; specialRewards: string; prizeNote: string }): TournamentPrizes {
  const places = form.prizePlaces
    .split('\n')
    .map((line) => line.split('|').map((part) => part.trim()))
    .filter((parts) => parts[0])
    .map(([place, amount = '', rewards = '']) => ({
      place: place.slice(0, 30),
      amount: (amount || '—').slice(0, 30),
      rewards: rewards
        .split(',')
        .map((r) => r.trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 5),
    }))
    .slice(0, 10)
  const specialRewards = form.specialRewards
    .split(',')
    .map((r) => r.trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 6)
  return { places, specialRewards, note: form.prizeNote.trim().slice(0, 300) || null }
}

function prizesToForm(prizes: TournamentPrizes | undefined) {
  return {
    prizePlaces: (prizes?.places ?? []).map((p) => [p.place, p.amount, p.rewards.join(', ')].join(' | ')).join('\n'),
    specialRewards: (prizes?.specialRewards ?? []).join(', '),
    prizeNote: prizes?.note ?? '',
  }
}

// Only the filled-in details are sent (empty ones show "To be announced" on the public page).
function cleanDetails(details: Record<string, string>) {
  return Object.fromEntries(Object.entries(details).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v))
}

type TournamentForm = typeof emptyForm

// Mirrors backend/src/tournaments/dto (Create/UpdateTournamentDto) so the admin sees a Georgian
// hint before the round-trip instead of a raw class-validator message. Returns '' when valid.
function validate(form: TournamentForm): string {
  if (!form.gameId) return 'აირჩიეთ თამაში.'
  const name = form.name.trim()
  if (name.length < 3 || name.length > 70) return 'სახელი უნდა იყოს 3–70 სიმბოლო.'
  const description = form.description.trim()
  if (description.length < 10 || description.length > 3000) return 'აღწერა უნდა იყოს 10–3000 სიმბოლო.'
  const prize = form.prize.trim()
  if (prize.length < 1 || prize.length > 60) return 'პრიზი უნდა იყოს 1–60 სიმბოლო.'
  if (!form.startDate) return 'მიუთითეთ დაწყების თარიღი.'
  if (!Number.isInteger(form.maxPlayers) || form.maxPlayers < 2) return 'მოთამაშეების მაქსიმუმი უნდა იყოს მთელი რიცხვი, მინიმუმ 2.'
  if (!Number.isInteger(form.teamSize) || form.teamSize < 1 || form.teamSize > 10) return 'გუნდის ზომა: 1–10.'
  if (form.maxPlayers < form.teamSize) return 'მოთამაშეების მაქსიმუმი გუნდის ზომაზე ნაკლები ვერ იქნება.'
  if (!(form.entryFeeGel >= 0 && form.entryFeeGel <= 10000) || Math.round(form.entryFeeGel * 100) !== form.entryFeeGel * 100) return 'მონაწილეობის საფასური: 0–10000 GEL, მაქსიმუმ 2 ათწილადი.'
  return ''
}

function TournamentFields({
  idPrefix,
  form,
  games,
  onChange,
}: {
  idPrefix: string
  form: TournamentForm
  games: PublicGame[]
  onChange: (next: TournamentForm) => void
}) {
  return (
    <>
      <div className="stack-form-grid">
        <label className="field" htmlFor={`${idPrefix}-game`}>
          თამაში
          <select id={`${idPrefix}-game`} value={form.gameId} onChange={(e) => onChange({ ...form, gameId: e.target.value })} required>
            <option value="">აირჩიეთ თამაში</option>
            {games.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field" htmlFor={`${idPrefix}-name`}>
          სახელი
          <input id={`${idPrefix}-name`} value={form.name} onChange={(e) => onChange({ ...form, name: e.target.value })} required />
        </label>
      </div>
      <label className="field" htmlFor={`${idPrefix}-description`}>
        აღწერა
        <textarea id={`${idPrefix}-description`} rows={3} value={form.description} onChange={(e) => onChange({ ...form, description: e.target.value })} required />
      </label>
      <div className="stack-form-grid">
        <label className="field" htmlFor={`${idPrefix}-prize`}>
          პრიზი <small>მაგ. 5,000 GEL</small>
          <input id={`${idPrefix}-prize`} value={form.prize} onChange={(e) => onChange({ ...form, prize: e.target.value })} required />
        </label>
        <label className="field" htmlFor={`${idPrefix}-status`}>
          სტატუსი
          <select id={`${idPrefix}-status`} value={form.status} onChange={(e) => onChange({ ...form, status: e.target.value as TournamentStatus })}>
            {Object.values(TournamentStatus).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="field" htmlFor={`${idPrefix}-date`}>
          დაწყების თარიღი
          <input id={`${idPrefix}-date`} type="date" value={form.startDate} onChange={(e) => onChange({ ...form, startDate: e.target.value })} required />
        </label>
        <label className="field" htmlFor={`${idPrefix}-max`}>
          მაქს. მოთამაშეები
          <input id={`${idPrefix}-max`} type="number" min={2} step={1} value={form.maxPlayers} onChange={(e) => onChange({ ...form, maxPlayers: Number(e.target.value) })} required />
        </label>
        <label className="field" htmlFor={`${idPrefix}-team`}>
          გუნდის ზომა <small>1 = სოლო; გუნდები ვერ შეიცვლება რეგისტრაციის შემდეგ</small>
          <input id={`${idPrefix}-team`} type="number" min={1} max={10} step={1} value={form.teamSize} onChange={(e) => onChange({ ...form, teamSize: Number(e.target.value) })} required />
        </label>
      </div>
      <div className="stack-form-grid">
        <label className="field" htmlFor={`${idPrefix}-fee`}>
          მონაწილეობის საფასური (GEL) <small>0 = უფასო; ჩამოიჭრება რეგისტრაციისას ბალანსიდან. ვერ შეიცვლება, როცა ერთი გუნდი მაინც გადაიხდის</small>
          <input id={`${idPrefix}-fee`} type="number" min={0} max={10000} step={0.01} value={form.entryFeeGel} onChange={(e) => onChange({ ...form, entryFeeGel: Number(e.target.value) })} required />
        </label>
        <label className="field" htmlFor={`${idPrefix}-feeper`}>
          საფასური ითვლება
          <select id={`${idPrefix}-feeper`} value={form.entryFeePer} onChange={(e) => onChange({ ...form, entryFeePer: e.target.value as TournamentFeePer })}>
            <option value="player">თითო მოთამაშეზე (× გუნდის ზომა)</option>
            <option value="team">მთელ გუნდზე ერთად</option>
          </select>
        </label>
        <p className="field note" style={{ alignSelf: 'end', margin: 0 }}>
          კაპიტანი გადაიხდის: <b>{gel(tournamentEntryTotal(form))} GEL</b>
        </p>
      </div>
      <div className="stack-form-grid">
        <label className="field" htmlFor={`${idPrefix}-ppw`}>
          ქულა მოგებაზე <small>ჯგუფის ცხრილი</small>
          <input id={`${idPrefix}-ppw`} type="number" min={0} max={100} step={1} value={form.pointsPerWin} onChange={(e) => onChange({ ...form, pointsPerWin: Number(e.target.value) })} required />
        </label>
        <label className="field" htmlFor={`${idPrefix}-ppl`}>
          ქულა წაგებაზე
          <input id={`${idPrefix}-ppl`} type="number" min={0} max={100} step={1} value={form.pointsPerLoss} onChange={(e) => onChange({ ...form, pointsPerLoss: Number(e.target.value) })} required />
        </label>
        <label className="field" htmlFor={`${idPrefix}-qual`}>
          ჯგუფიდან გასვლის ზღვარი <small>ქულა; ცარიელი = არ ჩანს</small>
          <input id={`${idPrefix}-qual`} type="number" min={0} max={10000} step={1} value={form.qualifyPoints} onChange={(e) => onChange({ ...form, qualifyPoints: e.target.value })} />
        </label>
      </div>
      <div className="stack-form-grid">
        <label className="field" htmlFor={`${idPrefix}-format`}>
          ტურნირის ფორმატი <small>Battle Royale = ჯგუფის ყველა გუნდი ერთ მატჩში (PUBG)</small>
          <select id={`${idPrefix}-format`} value={form.format} onChange={(e) => onChange({ ...form, format: e.target.value as '' | TournamentFormat })}>
            <option value="">თამაშის მიხედვით</option>
            <option value="battle_royale">Battle Royale (ჯგუფები → ნახევარფინალი → ფინალი)</option>
            <option value="versus">გუნდი გუნდის წინააღმდეგ (CS2: ჯგუფები → პლეიოფი)</option>
          </select>
        </label>
        <label className="field" htmlFor={`${idPrefix}-gadv`}>
          ჯგუფიდან გადის <small>Top N თითო ჯგუფიდან</small>
          <input id={`${idPrefix}-gadv`} type="number" min={1} max={16} step={1} value={form.groupAdvance} onChange={(e) => onChange({ ...form, groupAdvance: Number(e.target.value) })} required />
        </label>
        <label className="field" htmlFor={`${idPrefix}-sadv`}>
          ნახევარფინალიდან ფინალში <small>Top N (Battle Royale)</small>
          <input id={`${idPrefix}-sadv`} type="number" min={1} max={32} step={1} value={form.semifinalAdvance} onChange={(e) => onChange({ ...form, semifinalAdvance: Number(e.target.value) })} required />
        </label>
      </div>
      <details className="field" open>
        <summary>საპრიზო ფონდის განაწილება (Prize Pool ჩანართი)</summary>
        <label className="field" htmlFor={`${idPrefix}-places`}>
          ადგილები <small>თითო ხაზზე: ადგილი | თანხა | ჯილდოები მძიმით (მაგ. „1st Place | 500 GEL | Gaming Gear, Hotel Stay“)</small>
          <textarea id={`${idPrefix}-places`} rows={3} value={form.prizePlaces} onChange={(e) => onChange({ ...form, prizePlaces: e.target.value })} />
        </label>
        <div className="stack-form-grid">
          <label className="field" htmlFor={`${idPrefix}-special`}>
            სპეციალური ჯილდოები <small>მძიმით</small>
            <input id={`${idPrefix}-special`} value={form.specialRewards} onChange={(e) => onChange({ ...form, specialRewards: e.target.value })} />
          </label>
          <label className="field" htmlFor={`${idPrefix}-pnote`}>
            შენიშვნა
            <input id={`${idPrefix}-pnote`} maxLength={300} value={form.prizeNote} onChange={(e) => onChange({ ...form, prizeNote: e.target.value })} />
          </label>
        </div>
      </details>
      <details className="field" open>
        <summary>ფორმატი, ინფორმაცია და წესები (ცარიელი ველი საჯაროდ ჩანს როგორც „მალე გამოცხადდება“)</summary>
        <div className="stack-form-grid">
          {TOURNAMENT_DETAIL_KEYS.map(([key, label]) => (
            <label key={key} className="field" htmlFor={`${idPrefix}-d-${key}`}>
              {label}
              <input
                id={`${idPrefix}-d-${key}`}
                maxLength={160}
                value={form.details[key] ?? ''}
                onChange={(e) => onChange({ ...form, details: { ...form.details, [key]: e.target.value } })}
              />
            </label>
          ))}
        </div>
        <label className="field" htmlFor={`${idPrefix}-rules`}>
          წესები <small>თითო ხაზზე: „სათაური: აღწერა“</small>
          <textarea id={`${idPrefix}-rules`} rows={4} maxLength={5000} value={form.rules} onChange={(e) => onChange({ ...form, rules: e.target.value })} />
        </label>
      </details>
    </>
  )
}

export default function AdminTournaments() {
  const [allGames, setGames] = useState<PublicGame[]>([])
  // A Game Manager can only pick its own tournament games (the API refuses the others).
  const scopeIds = useAuth().user?.staffScopes?.tournamentGameIds ?? null
  const games = scopeIds ? allGames.filter((g) => scopeIds.includes(g.id)) : allGames
  const [items, setItems] = useState<PublicTournamentSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const [form, setForm] = useState(emptyForm)
  const [creating, setCreating] = useState(false)
  const [formError, setFormError] = useState('')

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState(emptyForm)
  const [editError, setEditError] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)

  const coverInputRef = useRef<HTMLInputElement | null>(null)
  const [coverTargetId, setCoverTargetId] = useState<string | null>(null)
  const [opsId, setOpsId] = useState<string | null>(null)

  // Quiet refresh (no spinner flash) — used after every mutation. Staff endpoint: the public one
  // hides drafts, so an edited draft used to vanish from this list after saving.
  const reload = () =>
    api
      .adminBrowseTournaments(100)
      .then((res) => {
        setItems(res.items)
        setError('')
      })
      .catch((err) => setError(errorMessage(err, 'ჩატვირთვა ვერ მოხერხდა.')))

  useEffect(() => {
    let cancelled = false
    Promise.all([api.listGames(), api.adminBrowseTournaments(100)])
      .then(([g, t]) => {
        if (cancelled) return
        setGames(g)
        setItems(t.items)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, 'ჩატვირთვა ვერ მოხერხდა.'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const createTournament = async (event: FormEvent) => {
    event.preventDefault()
    const problem = validate(form)
    if (problem) {
      setFormError(problem)
      return
    }
    setFormError('')
    setCreating(true)
    try {
      await api.adminCreateTournament({
        gameId: form.gameId,
        name: form.name.trim(),
        description: form.description.trim(),
        prize: form.prize.trim(),
        status: form.status,
        startDate: form.startDate,
        maxPlayers: form.maxPlayers,
        details: cleanDetails(form.details),
        rules: form.rules.trim() || undefined,
        teamSize: form.teamSize,
        pointsPerWin: form.pointsPerWin,
        pointsPerLoss: form.pointsPerLoss,
        qualifyPoints: form.qualifyPoints === '' ? null : Number(form.qualifyPoints),
        ...(form.format ? { format: form.format } : {}),
        groupAdvance: form.groupAdvance,
        semifinalAdvance: form.semifinalAdvance,
        entryFeeGel: form.entryFeeGel,
        entryFeePer: form.entryFeePer,
        prizes: prizesFromForm(form),
      })
      setForm(emptyForm)
      await reload()
    } catch (err) {
      setFormError(errorMessage(err, 'შექმნა ვერ მოხერხდა.'))
    } finally {
      setCreating(false)
    }
  }

  const startEdit = (t: PublicTournamentSummary) => {
    setEditingId(t.id)
    setEditError('')
    setEditForm({
      gameId: t.gameId,
      name: t.name,
      description: t.description,
      prize: t.prize,
      status: t.status,
      startDate: t.startDate.slice(0, 10),
      maxPlayers: t.maxPlayers,
      details: { ...(t.details ?? {}) },
      rules: t.rules ?? '',
      teamSize: t.teamSize,
      pointsPerWin: t.pointsPerWin ?? 3,
      pointsPerLoss: t.pointsPerLoss ?? 0,
      qualifyPoints: t.qualifyPoints === null || t.qualifyPoints === undefined ? '' : String(t.qualifyPoints),
      format: t.format,
      groupAdvance: t.groupAdvance,
      semifinalAdvance: t.semifinalAdvance,
      entryFeeGel: t.entryFeeGel ?? 0,
      entryFeePer: t.entryFeePer ?? 'player',
      ...prizesToForm(t.prizes),
    })
  }

  const saveEdit = async (event: FormEvent) => {
    event.preventDefault()
    if (!editingId) return
    const problem = validate(editForm)
    if (problem) {
      setEditError(problem)
      return
    }
    setEditError('')
    setSavingEdit(true)
    try {
      await api.adminUpdateTournament(editingId, {
        gameId: editForm.gameId,
        name: editForm.name.trim(),
        description: editForm.description.trim(),
        prize: editForm.prize.trim(),
        status: editForm.status,
        startDate: editForm.startDate,
        maxPlayers: editForm.maxPlayers,
        details: cleanDetails(editForm.details),
        rules: editForm.rules.trim(),
        teamSize: editForm.teamSize,
        pointsPerWin: editForm.pointsPerWin,
        pointsPerLoss: editForm.pointsPerLoss,
        qualifyPoints: editForm.qualifyPoints === '' ? null : Number(editForm.qualifyPoints),
        ...(editForm.format ? { format: editForm.format } : {}),
        groupAdvance: editForm.groupAdvance,
        semifinalAdvance: editForm.semifinalAdvance,
        entryFeeGel: editForm.entryFeeGel,
        entryFeePer: editForm.entryFeePer,
        prizes: prizesFromForm(editForm),
      })
      setEditingId(null)
      await reload()
    } catch (err) {
      setEditError(errorMessage(err, 'განახლება ვერ მოხერხდა.'))
    } finally {
      setSavingEdit(false)
    }
  }

  const remove = async (t: PublicTournamentSummary) => {
    if (!window.confirm(`წაშალოთ ტურნირი „${t.name}“?`)) return
    setBusyId(t.id)
    try {
      await api.adminDeleteTournament(t.id)
      await reload()
    } catch (err) {
      setError(errorMessage(err, 'წაშლა ვერ მოხერხდა.'))
    } finally {
      setBusyId(null)
    }
  }

  const pickCover = (id: string) => {
    setCoverTargetId(id)
    coverInputRef.current?.click()
  }

  const onCoverChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !coverTargetId) return
    setBusyId(coverTargetId)
    try {
      await api.adminSetTournamentCover(coverTargetId, file)
      await reload()
    } catch (err) {
      setError(errorMessage(err, 'სურათის ატვირთვა ვერ მოხერხდა.'))
    } finally {
      setBusyId(null)
      setCoverTargetId(null)
    }
  }

  return (
    <AdminLayout title="ტურნირები">
      <h1 className="page-title">ტურნირები</h1>
      <p className="page-subtitle">ტურნირების შექმნა, რედაქტირება და მართვა</p>
      <p className="lb-admin-link">
        <Link className="button" href="/admin/tournaments/leaderboard">
          🏆 ლიდერბორდის მართვა
        </Link>
      </p>

      {error && (
        <div className="status-text status-error" role="alert">
          {error}
        </div>
      )}

      <form className="stack-form" onSubmit={createTournament}>
        <h2>ახალი ტურნირი</h2>
        {formError && (
          <div className="status-text status-error" role="alert">
            {formError}
          </div>
        )}
        <TournamentFields idPrefix="new" form={form} games={games} onChange={setForm} />
        <button type="submit" className="button" disabled={creating}>
          {creating ? 'იქმნება…' : 'ტურნირის შექმნა'}
        </button>
      </form>

      <input type="file" accept="image/*" ref={coverInputRef} className="sr-only" tabIndex={-1} aria-label="ტურნირის ქოვერის სურათი" onChange={onCoverChosen} />

      <h2 style={{ fontSize: '1rem' }}>ყველა ტურნირი</h2>
      {loading ? (
        <div className="empty-state">იტვირთება…</div>
      ) : items.length === 0 ? (
        <div className="empty-state">ტურნირები არ არის.</div>
      ) : (
        <div className="order-list">
          {items.map((t) =>
            editingId === t.id ? (
              <form key={t.id} className="stack-form" style={{ marginBottom: 0 }} onSubmit={saveEdit}>
                <h2>რედაქტირება: {t.name}</h2>
                {editError && (
                  <div className="status-text status-error" role="alert">
                    {editError}
                  </div>
                )}
                <TournamentFields idPrefix={`edit-${t.id}`} form={editForm} games={games} onChange={setEditForm} />
                <div className="admin-row-actions">
                  <button type="submit" className="button" disabled={savingEdit}>
                    {savingEdit ? 'ინახება…' : 'შენახვა'}
                  </button>
                  <button type="button" className="button" onClick={() => setEditingId(null)}>
                    გაუქმება
                  </button>
                </div>
              </form>
            ) : (
              <div key={t.id}>
              <div className="admin-row">
                <div className="admin-row-main">
                  <strong>{t.name}</strong>
                  <span className="note" style={{ margin: 0 }}>
                    {t.gameName} · {STATUS_LABELS[t.status]} · {t.registeredCount}/{t.maxPlayers} მოთამაშე
                    {t.teamSize > 1 ? ` · ${t.teamCount}/${t.maxTeams} გუნდი (${t.teamSize}-კაციანი)` : ' · სოლო'} · {t.prize} ·{' '}
                    {new Date(t.startDate).toLocaleDateString('ka-GE', { month: 'short', day: 'numeric', year: 'numeric' })}
                    {!t.coverImageUrl && ' · ქოვერის გარეშე'}
                  </span>
                </div>
                <div className="admin-row-actions">
                  <button type="button" className="button" disabled={busyId === t.id} onClick={() => pickCover(t.id)}>
                    სურათი
                  </button>
                  <button type="button" className="button" disabled={busyId === t.id} onClick={() => startEdit(t)}>
                    რედაქტირება
                  </button>
                  <button type="button" className="button" aria-expanded={opsId === t.id} onClick={() => setOpsId(opsId === t.id ? null : t.id)}>
                    გუნდები და მატჩები
                  </button>
                  <button type="button" className="button" disabled={busyId === t.id} onClick={() => remove(t)}>
                    წაშლა
                  </button>
                </div>
              </div>
              {opsId === t.id && <TournamentOps tournament={t} onChanged={reload} />}
              </div>
            ),
          )}
        </div>
      )}
    </AdminLayout>
  )
}
