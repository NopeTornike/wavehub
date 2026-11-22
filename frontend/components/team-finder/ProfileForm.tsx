import { useState } from 'react'
import type { FormEvent } from 'react'
import type { TeamFinderMe, TeamFinderProfile, TeamFinderRole } from '@wavehub/shared-types'
import { TEAM_FINDER_ROLES } from '@wavehub/shared-types'
import { api, errorMessage } from '../../lib/api'
import { TIcon } from '../../lib/tournaments'
import { DiscordGlyph, ROLE_HINT, ROLE_LABEL } from './TeamFinderParts'

const FACEIT_URL = /^https?:\/\/(?:www\.)?faceit\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?players\/[A-Za-z0-9_.-]{2,32}(?:[/?#].*)?$/
const STEAM_ID = /^7656119\d{10}$/
const DISCORD = /^[a-z0-9_.]{2,32}$/

const ROLE_ICON: Record<TeamFinderRole, string> = { awp: 'crosshair', igl: 'crown', rifle: 'target' }

// Step 1 of the owner's flow (and "manage data" later): role, hours, FACEIT link, level, Steam ID64,
// Discord. The server checks FACEIT when it can (level + ELO come back from FACEIT), so the level
// picked here is only the fallback.
export default function ProfileForm({
  profile,
  faceitAvailable,
  inTeam,
  onSaved,
  onCancel,
}: {
  profile: TeamFinderProfile | null
  faceitAvailable: boolean
  inTeam: boolean
  onSaved: (me: TeamFinderMe) => void
  onCancel?: () => void
}) {
  const [role, setRole] = useState<TeamFinderRole | null>(profile?.role ?? null)
  const [hours, setHours] = useState(profile ? String(profile.hours) : '')
  const [faceitUrl, setFaceitUrl] = useState(profile?.faceitUrl ?? '')
  const [level, setLevel] = useState(profile?.faceitLevel ? String(profile.faceitLevel) : '')
  const [steamId, setSteamId] = useState(profile?.steamId64 ?? '')
  const [discord, setDiscord] = useState(profile?.discord ?? '')
  const [steamHelp, setSteamHelp] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    const h = Number(hours)
    if (!role) return setError('აირჩიე შენი როლი.')
    if (!Number.isInteger(h) || h < 0 || h > 50000) return setError('CS2-ის საათები მთელი რიცხვით (0–50000).')
    if (!FACEIT_URL.test(faceitUrl.trim())) return setError('ჩაწერე FACEIT პროფილის ბმული (https://www.faceit.com/en/players/NickName).')
    if (!level) return setError('აირჩიე FACEIT Level.')
    if (!STEAM_ID.test(steamId.trim())) return setError('Steam ID64 არის 17 ციფრი და იწყება 7656119-ით.')
    if (!DISCORD.test(discord.trim().toLowerCase())) return setError('ჩაწერე Discord-ის username (ასოები, ციფრები, _ და .).')
    setBusy(true)
    setError('')
    try {
      const me = await api.teamFinderSaveProfile({
        role,
        hours: h,
        faceitUrl: faceitUrl.trim(),
        faceitLevel: Number(level),
        steamId64: steamId.trim(),
        discord: discord.trim().toLowerCase(),
      })
      onSaved(me)
    } catch (err) {
      setError(errorMessage(err, 'მონაცემების შენახვა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="tf-card tf-form" onSubmit={submit} noValidate>
      <h2>
        <span className="tf-num">1</span> შეიყვანე შენი მონაცემები
      </h2>
      <p className="tf-muted">ეს მონაცემები გამოიყენება გუნდის შესარჩევად. Discord-ს მხოლოდ შენი თანაგუნდელები ნახავენ, Steam ID-ს — მხოლოდ შენ.</p>

      <fieldset className="tf-field">
        <legend>აირჩიე შენი როლი</legend>
        <div className="tf-role-tiles">
          {TEAM_FINDER_ROLES.map((r) => (
            <button
              key={r}
              type="button"
              className={`tf-role-tile tf-role-${r}${role === r ? ' active' : ''}`}
              aria-pressed={role === r}
              disabled={inTeam && profile?.role !== r}
              onClick={() => setRole(r)}
            >
              <TIcon name={ROLE_ICON[r]} />
              <strong>{ROLE_LABEL[r]}</strong>
              <small>{ROLE_HINT[r]}</small>
            </button>
          ))}
        </div>
        {inTeam && <small className="tf-muted">როლს გუნდში ყოფნისას ვერ შეცვლი — ჯერ დატოვე გუნდი.</small>}
      </fieldset>

      <div className="tf-grid-2">
        <label className="tf-field">
          <span>CS2-ში ნათამაშები საათები</span>
          <input inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="მაგ. 2500" />
        </label>
        <label className="tf-field">
          <span>FACEIT Level (მინიმუმ)</span>
          <select value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">აირჩიე Level</option>
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                Level {n}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="tf-field">
        <span>FACEIT პროფილის ბმული</span>
        <input value={faceitUrl} onChange={(e) => setFaceitUrl(e.target.value)} placeholder="https://www.faceit.com/en/players/NickName" autoComplete="off" />
        <small className="tf-muted">
          {faceitAvailable ? 'Level-ს და ELO-ს FACEIT-იდან ავიღებთ — ზემოთ არჩეული Level შეიცვლება რეალურით.' : 'FACEIT-ის ავტომატური შემოწმება ჯერ ჩართული არ არის — გამოჩნდება შენ მიერ არჩეული Level, ნიშნით „გადაუმოწმებელი“.'}
        </small>
      </label>

      <label className="tf-field">
        <span>Steam ID64</span>
        <input inputMode="numeric" value={steamId} onChange={(e) => setSteamId(e.target.value.replace(/\D/g, '').slice(0, 17))} placeholder="76561198XXXXXXXXX" autoComplete="off" />
        <button type="button" className="tf-link" onClick={() => setSteamHelp((v) => !v)} aria-expanded={steamHelp}>
          <TIcon name="info" /> სად ვნახო Steam ID?
        </button>
        {steamHelp && (
          <small className="tf-help">
            Steam-ში გახსენი პროფილი → „Account details“ — ID ჩანს სახელის ქვეშ (17 ციფრი, იწყება 7656119-ით). ასევე ჩანს პროფილის ბმულში: steamcommunity.com/profiles/<b>7656119…</b>. FACEIT-ის შემოწმებისას ID უნდა ემთხვეოდეს FACEIT-ზე მიბმულ Steam-ს.
          </small>
        )}
      </label>

      <label className="tf-field">
        <span>
          <DiscordGlyph /> Discord username
        </span>
        <input value={discord} onChange={(e) => setDiscord(e.target.value)} placeholder="მაგ. nika_cs" autoComplete="off" />
      </label>

      {error && (
        <p className="tf-error" role="alert">
          {error}
        </p>
      )}
      <div className="tf-actions">
        {onCancel && (
          <button type="button" className="tf-btn ghost" onClick={onCancel}>
            გაუქმება
          </button>
        )}
        <button type="submit" className="tf-btn primary" disabled={busy}>
          {busy ? 'მოწმდება…' : profile ? 'შენახვა და შემოწმება' : 'შეამოწმე და გააგრძელე'} <TIcon name="arrow" />
        </button>
      </div>
    </form>
  )
}
