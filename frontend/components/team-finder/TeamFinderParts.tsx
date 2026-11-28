/* eslint-disable @next/next/no-img-element */
import Link from 'next/link'
import type { ReactNode } from 'react'
import type { TeamFinderMember, TeamFinderPlayer, TeamFinderRole, TeamFinderStats, TeamFinderTeam } from '@wavehub/shared-types'
import { TEAM_FINDER_SIZE } from '@wavehub/shared-types'
import Avatar from '../Avatar'
import { gameCover } from '../../lib/games'
import { TIcon } from '../../lib/tournaments'

// Shared pieces of the CS2 Team Finder (owner 2026-11-22, `tf-` CSS). Every number on them is a real
// profile / team row; FACEIT level and ELO are FACEIT's own when `faceitVerified`, otherwise the
// level the player chose (shown as "not verified", and no ELO — never an invented one).

export const ROLE_LABEL: Record<TeamFinderRole, string> = { awp: 'AWP', igl: 'IGL', rifle: 'RIFLE' }
export const ROLE_HINT: Record<TeamFinderRole, string> = {
  awp: 'სნაიპერი',
  igl: 'გუნდის ლიდერი',
  rifle: 'შემტევი',
}

export function RolePill({ role }: { role: TeamFinderRole }) {
  return <span className={`tf-role tf-role-${role}`}>{ROLE_LABEL[role]}</span>
}

// FACEIT's 1–10 colours: grey 1, green 2–3, yellow 4–7, orange 8–9, red 10.
export function levelTone(level: number | null): string {
  if (level == null) return 'none'
  if (level <= 1) return 'l1'
  if (level <= 3) return 'l2'
  if (level <= 7) return 'l4'
  if (level <= 9) return 'l8'
  return 'l10'
}

export function LevelBadge({ level, verified, small }: { level: number | null; verified?: boolean; small?: boolean }) {
  return (
    <span className={`tf-lvl tf-${levelTone(level)}${small ? ' small' : ''}`} title={verified ? 'FACEIT-ით გადამოწმებული' : 'მოთამაშის მიერ მითითებული'}>
      <b>{level ?? '–'}</b>
      {verified && <i aria-hidden="true">✓</i>}
    </span>
  )
}

export const hoursLabel = (h: number) => `${h.toLocaleString('en-US')} სთ`

export function TfIcon({ name }: { name: string }) {
  return <TIcon name={name} />
}

export function TfHero({ step, title = 'TEAM FINDER', children }: { step: 1 | 2 | 3; title?: string; children?: ReactNode }) {
  const cover = gameCover('cs2')
  return (
    <header className="tf-hero" style={cover ? { backgroundImage: `linear-gradient(90deg, rgba(5,8,19,.96) 0%, rgba(5,8,19,.78) 45%, rgba(5,8,19,.35) 100%), url("${cover}")` } : undefined}>
      <div className="tf-hero-copy">
        <span className="tf-kicker">CS2 TOURNAMENT</span>
        <h1>{title}</h1>
        <p>იპოვე შენი გუნდი — 1 AWP, 1 IGL და 3 RIFLE, FACEIT Level-ით და გამოცდილებით შერჩეული.</p>
        {children}
      </div>
      <ol className="tf-steps" aria-label="ნაბიჯები">
        {[
          ['მონაცემების შეყვანა', 'როლი, საათები, FACEIT, Steam'],
          ['შემოწმება', 'FACEIT Level და ELO'],
          ['Team Finder', 'გუნდის ძებნა და შექმნა'],
        ].map(([label, sub], i) => (
          <li key={label} className={i + 1 < step ? 'done' : i + 1 === step ? 'current' : undefined}>
            <span>{i + 1 < step ? '✓' : i + 1}</span>
            <div>
              <strong>{label}</strong>
              <small>{sub}</small>
            </div>
          </li>
        ))}
      </ol>
    </header>
  )
}

// Round 10 (owner): the whole Team Finder picture — every number is a live count from the server.
export function QuickStats({ stats }: { stats: TeamFinderStats | null }) {
  if (!stats) return null
  const tiles: Array<{ icon: string; label: string; value: number }> = [
    { icon: 'user', label: 'რეგისტრირებული მოთამაშე', value: stats.totalPlayers },
    { icon: 'search', label: 'ეძებს გუნდს', value: stats.activePlayers },
    { icon: 'shieldCheck', label: 'FACEIT-ით შემოწმებული', value: stats.verifiedPlayers },
    { icon: 'users', label: 'შექმნილი გუნდი', value: stats.teamsCreated },
    { icon: 'target', label: 'გუნდი ეძებს წევრებს', value: stats.recruitingTeams },
    { icon: 'checkCircle', label: 'სრული გუნდი (5/5)', value: stats.completeTeams },
    { icon: 'crosshair', label: 'მოთამაშე გუნდში', value: stats.playersInTeams },
    { icon: 'flag', label: 'ღია მოწვევა / მოთხოვნა', value: stats.pendingInvites },
    { icon: 'trophy', label: 'ტურნირზე დარეგისტრირებული გუნდი', value: stats.registeredInTournaments },
  ]
  return (
    <section className="tf-card tf-stats">
      <h3>
        <TIcon name="chart" /> Team Finder სტატისტიკა
      </h3>
      <ul className="tf-stats-grid">
        {tiles.map((t) => (
          <li key={t.label}>
            <TIcon name={t.icon} />
            <b>{t.value}</b>
            <span>{t.label}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function RoleBalance() {
  return (
    <section className="tf-card tf-balance">
      <h3>
        <TIcon name="shield" /> გუნდის როლური ბალანსი
      </h3>
      <div className="tf-balance-row">
        <span>
          <RolePill role="awp" /> <b>×1</b>
        </span>
        <span>
          <RolePill role="igl" /> <b>×1</b>
        </span>
        <span>
          <RolePill role="rifle" /> <b>×3</b>
        </span>
      </div>
      <p>ერთი როლის მოთამაშეები ლიმიტზე მეტად ერთ გუნდში ვერ მოხვდებიან — სისტემა ამას ავტომატურად აკონტროლებს.</p>
    </section>
  )
}

export function TeamLogo({ team, size = 56 }: { team: Pick<TeamFinderTeam, 'name' | 'tag' | 'logoUrl'>; size?: number }) {
  const initials = (team.tag || team.name)
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 3)
    .toUpperCase()
  return (
    <span className="tf-logo" style={{ width: size, height: size, fontSize: Math.round(size * 0.32) }} aria-hidden="true">
      {team.logoUrl ? <img src={team.logoUrl} alt="" /> : initials}
    </span>
  )
}

export function levelRange(team: TeamFinderTeam): string | null {
  if (team.levelMin && team.levelMax) return team.levelMin === team.levelMax ? `Lvl ${team.levelMin}` : `Lvl ${team.levelMin} – ${team.levelMax}`
  if (team.levelMin) return `Lvl ${team.levelMin}+`
  if (team.levelMax) return `Lvl ≤ ${team.levelMax}`
  return null
}

// Team card head (invite modal, suggestion, team list): logo, name, CS2, n/5, average level, hours.
export function TeamHead({ team, children }: { team: TeamFinderTeam; children?: ReactNode }) {
  const range = levelRange(team)
  return (
    <div className="tf-team-head">
      <TeamLogo team={team} />
      <div className="tf-team-name">
        <strong>
          {team.name}
          {team.tag && <em>[{team.tag}]</em>}
        </strong>
        <span className="tf-team-meta">
          <span className="tf-chip">CS2</span>
          <span className="tf-chip">
            <TIcon name="users" /> {team.members.length}/{TEAM_FINDER_SIZE}
          </span>
          {team.avgLevel != null && <span className="tf-chip">საშ. Lvl {team.avgLevel}</span>}
          {team.avgElo != null && <span className="tf-chip">~{team.avgElo} ELO</span>}
          <span className="tf-chip">{hoursLabel(team.totalHours)}</span>
          {range && <span className="tf-chip">{range}</span>}
        </span>
      </div>
      {children}
    </div>
  )
}

export function RosterRow({ p, captain, action, showDiscord }: { p: TeamFinderPlayer | TeamFinderMember; captain?: boolean; action?: ReactNode; showDiscord?: boolean }) {
  return (
    <li className="tf-roster-row">
      <Link href={`/u/${p.username}`} className="tf-who">
        <Avatar name={p.username} src={p.avatarUrl} size={38} />
        <span>
          <strong>
            {p.username}
            {captain && (
              <i className="tf-crown" title="კაპიტანი">
                <TIcon name="crown" />
              </i>
            )}
          </strong>
          {p.faceitNickname && <small>FACEIT: {p.faceitNickname}</small>}
        </span>
      </Link>
      <RolePill role={p.role} />
      <span className="tf-cell">
        <LevelBadge level={p.faceitLevel} verified={p.faceitVerified} small />
        {p.faceitElo != null && <small>{p.faceitElo} ELO</small>}
      </span>
      <span className="tf-cell tf-hours">{hoursLabel(p.hours)}</span>
      {showDiscord && p.discord && (
        <span className="tf-cell tf-discord" title="Discord">
          <DiscordGlyph /> {p.discord}
        </span>
      )}
      {action && <span className="tf-row-action">{action}</span>}
    </li>
  )
}

export function OpenSlots({ roles }: { roles: TeamFinderRole[] }) {
  return (
    <>
      {roles.map((role, i) => (
        <li key={`${role}-${i}`} className="tf-roster-row tf-open-slot">
          <span className="tf-who">
            <span className="tf-slot-plus">+</span>
            <span>
              <strong>თავისუფალი ადგილი</strong>
              <small>ეძებს: {ROLE_LABEL[role]}</small>
            </span>
          </span>
          <RolePill role={role} />
        </li>
      ))}
    </>
  )
}

export function DiscordGlyph() {
  return (
    <svg className="tf-discord-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M19.3 5.3A16.6 16.6 0 0 0 15.2 4l-.5 1a15.4 15.4 0 0 0-5.4 0l-.5-1a16.6 16.6 0 0 0-4.1 1.3C2.1 9.2 1.4 13 1.7 16.7A16.8 16.8 0 0 0 6.8 19.3l1.1-1.7a10.6 10.6 0 0 1-1.7-.8l.4-.3a11.9 11.9 0 0 0 10.8 0l.4.3a10.6 10.6 0 0 1-1.7.8l1.1 1.7a16.8 16.8 0 0 0 5.1-2.6c.4-4.3-.6-8-3-11.4ZM8.7 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm6.6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z" />
    </svg>
  )
}
