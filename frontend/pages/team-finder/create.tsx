/* eslint-disable @next/next/no-img-element */
import Link from 'next/link'
import { useRouter } from 'next/router'
import { useEffect, useMemo, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import type { TeamFinderMe, TeamFinderTeamStatus } from '@wavehub/shared-types'
import { TEAM_FINDER_SIZE } from '@wavehub/shared-types'
import Layout from '../../components/Layout'
import { OpenSlots, RosterRow, TfHero } from '../../components/team-finder/TeamFinderParts'
import { api, errorMessage } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import { PHOTO_SOURCE_MAX_BYTES } from '../../lib/image-resize'
import { TIcon } from '../../lib/tournaments'
import { openRolesFor } from '../../lib/team-finder'

// Create a team (owner 2026-11-22, image 8) — and, with `?edit=1`, the captain's team settings.
// The creator becomes captain; the 4 other places are filled by invites (they join only on consent).

const LEVELS: Array<{ label: string; min: number | null; max: number | null }> = [
  { label: 'ნებისმიერი Level', min: null, max: null },
  { label: 'Lvl 1 – 3', min: 1, max: 3 },
  { label: 'Lvl 4 – 7', min: 4, max: 7 },
  { label: 'Lvl 8 – 10', min: 8, max: 10 },
  { label: 'Lvl 10', min: 10, max: 10 },
]
const TIMES = ['', '12:00 – 16:00 (GMT+4)', '16:00 – 20:00 (GMT+4)', '20:00 – 01:00 (GMT+4)', '22:00 – 03:00 (GMT+4)', 'მოქნილი გრაფიკი']

export default function CreateTeam() {
  const router = useRouter()
  const { user, checked } = useAuth()
  const edit = router.query.edit === '1'
  const [me, setMe] = useState<TeamFinderMe | null>(null)
  const [name, setName] = useState('')
  const [tag, setTag] = useState('')
  const [description, setDescription] = useState('')
  const [level, setLevel] = useState(0)
  const [time, setTime] = useState('')
  const [status, setStatus] = useState<TeamFinderTeamStatus>('recruiting')
  const [logo, setLogo] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const preview = useMemo(() => (logo ? URL.createObjectURL(logo) : null), [logo])

  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview])

  useEffect(() => {
    if (checked && !user) void router.replace('/login?next=/team-finder/create')
  }, [checked, user, router])

  useEffect(() => {
    if (!user) return
    api
      .teamFinderMe()
      .then((m) => {
        setMe(m)
        const t = m.team
        if (t) {
          setName(t.name)
          setTag(t.tag ?? '')
          setDescription(t.description ?? '')
          setTime(t.trainingTime ?? '')
          setStatus(t.status)
          const i = LEVELS.findIndex((l) => l.min === t.levelMin && l.max === t.levelMax)
          setLevel(i >= 0 ? i : 0)
        }
      })
      .catch((err) => setError(errorMessage(err, 'ჩატვირთვა ვერ მოხერხდა.')))
  }, [user])

  const team = me?.team ?? null
  const profile = me?.profile ?? null
  const isCaptain = !!team && team.captainUsername === profile?.username

  function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) return setError('ლოგო: PNG, JPG ან WEBP.')
    if (file.size > PHOTO_SOURCE_MAX_BYTES) return setError('ფაილი ძალიან დიდია.')
    setError('')
    setLogo(file)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (name.trim().length < 2 || name.trim().length > 30) return setError('გუნდის სახელი: 2–30 სიმბოლო.')
    if (tag && !/^[A-Za-z0-9]{1,6}$/.test(tag)) return setError('თეგი: 6-მდე ლათინური ასო ან ციფრი.')
    setBusy(true)
    setError('')
    const payload = {
      name: name.trim(),
      tag: tag.trim(),
      description: description.trim(),
      levelMin: LEVELS[level].min,
      levelMax: LEVELS[level].max,
      trainingTime: time,
      status,
    }
    try {
      if (edit && team) await api.teamFinderUpdateTeam(payload)
      else await api.teamFinderCreateTeam(payload)
      if (logo) await api.teamFinderLogo(logo)
      await router.push('/team-finder')
    } catch (err) {
      setError(errorMessage(err, 'გუნდის შენახვა ვერ მოხერხდა.'))
      setBusy(false)
    }
  }

  const blocked = !me ? null : !profile ? 'profile' : edit ? (!isCaptain ? 'captain' : null) : team ? 'team' : null

  return (
    <Layout title={edit ? 'გუნდის პარამეტრები' : 'გუნდის შექმნა'} noIndex>
      <section className="tf-page">
        <Link className="wt-back" href="/team-finder">
          <TIcon name="back" /> Team Finder
        </Link>
        <TfHero step={3} title={edit ? 'TEAM SETTINGS' : 'CREATE TEAM'} />

        {!me ? (
          <div className="tf-card tf-empty">{error || 'იტვირთება…'}</div>
        ) : blocked ? (
          <div className="tf-card tf-empty">
            <TIcon name="info" />
            <strong>
              {blocked === 'profile' ? 'ჯერ შეავსე Team Finder-ის პროფილი' : blocked === 'team' ? 'შენ უკვე გუნდში ხარ — ერთი ანგარიში, ერთი გუნდი' : 'გუნდის პარამეტრებს მხოლოდ კაპიტანი ცვლის'}
            </strong>
            <Link className="tf-btn primary" href="/team-finder">
              Team Finder-ზე დაბრუნება
            </Link>
          </div>
        ) : (
          <div className="tf-layout">
            <form className="tf-main" onSubmit={submit} noValidate>
              <section className="tf-card tf-form">
                <h2>
                  <TIcon name="users" /> {edit ? 'გუნდის მონაცემები' : 'ახალი გუნდი'}
                </h2>
                <div className="tf-logo-field">
                  <label className="tf-logo-drop">
                    {preview || team?.logoUrl ? <img src={preview ?? team!.logoUrl!} alt="" /> : <TIcon name="shield" />}
                    <input type="file" accept="image/png,image/jpeg,image/webp" onChange={pick} />
                  </label>
                  <div>
                    <strong>გუნდის ლოგო</strong>
                    <small className="tf-muted">PNG, JPG ან WEBP · კვადრატული, მინ. 256×256 · 2MB-მდე</small>
                    <small className="tf-muted">ტურნირზე რეგისტრაციისას ლოგო გუნდს გადაყვება.</small>
                  </div>
                </div>
                <div className="tf-grid-2">
                  <label className="tf-field">
                    <span>გუნდის სახელი</span>
                    <input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} placeholder="მაგ. Georgian Wolves" />
                  </label>
                  <label className="tf-field">
                    <span>თეგი (არასავალდებულო)</span>
                    <input value={tag} maxLength={6} onChange={(e) => setTag(e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase())} placeholder="GWV" />
                  </label>
                </div>
                <label className="tf-field">
                  <span>
                    აღწერა <small className="tf-muted">{description.length}/200</small>
                  </span>
                  <textarea value={description} maxLength={200} rows={3} onChange={(e) => setDescription(e.target.value)} placeholder="რას ეძებთ, როდის ვარჯიშობთ, რა მიზნები გაქვთ…" />
                </label>
                <div className="tf-grid-3">
                  <label className="tf-field">
                    <span>საშუალო Level (FACEIT)</span>
                    <select value={level} onChange={(e) => setLevel(Number(e.target.value))}>
                      {LEVELS.map((l, i) => (
                        <option key={l.label} value={i}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="tf-field">
                    <span>ვარჯიშის დრო</span>
                    <select value={time} onChange={(e) => setTime(e.target.value)}>
                      {Array.from(new Set([...TIMES, time])).map((t) => (
                        <option key={t} value={t}>
                          {t || 'არ არის მითითებული'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="tf-field">
                    <span>სტატუსი</span>
                    <select value={status} onChange={(e) => setStatus(e.target.value as TeamFinderTeamStatus)}>
                      <option value="recruiting">ეძებს წევრებს</option>
                      <option value="closed">დახურული (არ ჩანს ძებნაში)</option>
                    </select>
                  </label>
                </div>
              </section>

              <section className="tf-card">
                <h3 className="tf-h3">
                  <TIcon name="users" /> შემადგენლობა {team ? team.members.length : 1}/{TEAM_FINDER_SIZE}
                </h3>
                <ul className="tf-roster">
                  {team ? team.members.map((m) => <RosterRow key={m.userId} p={m} captain={m.isCaptain} />) : profile && <RosterRow p={profile} captain />}
                  <OpenSlots roles={team ? team.openRoles : openRolesFor(profile ? [profile.role] : [])} />
                </ul>
                <p className="tf-muted">მოთამაშეებს მოიწვევ Team Finder-ის სიიდან („გუნდში მოწვევა“). ისინი გაწევრიანდებიან მხოლოდ დათანხმების შემდეგ.</p>
              </section>

              {error && (
                <p className="tf-error" role="alert">
                  {error}
                </p>
              )}
              <div className="tf-actions">
                <Link className="tf-btn ghost" href="/team-finder">
                  გაუქმება
                </Link>
                <button type="submit" className="tf-btn primary" disabled={busy}>
                  {busy ? 'ინახება…' : edit ? 'შენახვა' : 'გუნდის შექმნა'} <TIcon name="arrow" />
                </button>
              </div>
            </form>
            <aside className="tf-side">
              <section className="tf-card tf-info">
                <h3>
                  <TIcon name="shieldCheck" /> გუნდის შექმნის წესები
                </h3>
                <ul>
                  <li>შენ ხდები გუნდის კაპიტანი.</li>
                  <li>გუნდში 5 მოთამაშეა: 1 AWP, 1 IGL და 3 RIFLE.</li>
                  <li>ერთი ანგარიში — ერთი გუნდი.</li>
                  <li>სახელი უნიკალურია და შეურაცხმყოფელი არ უნდა იყოს.</li>
                </ul>
              </section>
              <section className="tf-card tf-how">
                <h3>
                  <TIcon name="path" /> რა ხდება შემდეგ?
                </h3>
                <ol>
                  <li>
                    <b>1</b>
                    <span>
                      <strong>მოიწვიე მოთამაშეები</strong>
                      <small>სიიდან, როლის მიხედვით.</small>
                    </span>
                  </li>
                  <li>
                    <b>2</b>
                    <span>
                      <strong>მიიღე მოთხოვნები</strong>
                      <small>მოთამაშეებს შეუძლიათ თავად მოითხოვონ გაწევრიანება.</small>
                    </span>
                  </li>
                  <li>
                    <b>3</b>
                    <span>
                      <strong>დარეგისტრირდი ტურნირზე</strong>
                      <small>როცა გუნდი 5/5-ია.</small>
                    </span>
                  </li>
                </ol>
              </section>
            </aside>
          </div>
        )}
      </section>
    </Layout>
  )
}
