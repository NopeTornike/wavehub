import Link from 'next/link'
import { useEffect, useState, type CSSProperties } from 'react'
import type { PlatformActivity, PublicHomeCard, PublicTournamentSummary, SellerLeaderboard, TournamentLeaderboard } from '@wavehub/shared-types'
import { TournamentStatus } from '@wavehub/shared-types'
import Avatar from '../Avatar'
import RewardChest from '../rewards/RewardChest'
import { api } from '../../lib/api'
import { useFeatures } from '../../lib/features'
import { DEFAULT_HOME_CARDS, useHomeLayout } from '../../lib/home-layout'
import { sameSitePath } from '../HomeBanners'
import { tournamentPrimaryHref } from '../../lib/tournaments'
import { tournamentStart } from '../tournaments/MatchCountdownCard'
import { pollWhileVisible } from '../../lib/visible-poll'

// Home blocks from the owner's 2026-11-22 screens. Every number is a real aggregate.

const pad = (n: number) => String(Math.max(0, n)).padStart(2, '0')

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

// The open tournament whose start is soonest (registration open = status Open).
export function openForRegistration(tournaments: PublicTournamentSummary[], now: number): PublicTournamentSummary | null {
  const open = tournaments.filter((t) => t.status === TournamentStatus.Open)
  const ahead = open
    .map((t) => ({ t, at: tournamentStart(t)?.getTime() ?? null }))
    .filter((x): x is { t: PublicTournamentSummary; at: number } => x.at !== null && x.at > now)
    .sort((a, b) => a.at - b.at)
  return ahead[0]?.t ?? open[0] ?? null
}

// Image 1 (phones, where the hero video sits): "Join Tournaments — Compete • Win • Earn — Starts in
// HH:MM:SS — Register Now", only while a tournament's registration is open.
export function JoinTournamentStrip({ tournaments }: { tournaments: PublicTournamentSummary[] }) {
  const [base] = useState(() => Date.now())
  const target = openForRegistration(tournaments, base)
  const now = useNow(!!target)
  if (!target) return null
  const start = tournamentStart(target)?.getTime() ?? null
  const left = start !== null ? start - now : null
  const h = left !== null && left > 0 ? Math.floor(left / 3_600_000) : null
  const clock =
    left === null || left <= 0 || h === null
      ? null
      : h >= 100
        ? `${Math.floor(h / 24)}d ${pad(h % 24)}:${pad(Math.floor((left % 3_600_000) / 60_000))}`
        : `${pad(h)}:${pad(Math.floor((left % 3_600_000) / 60_000))}:${pad(Math.floor((left % 60_000) / 1000))}`
  return (
    <Link className="hj-strip" href={tournamentPrimaryHref(target)} aria-label={`${target.name} — რეგისტრაცია`}>
      <span className="hj-trophy" aria-hidden="true">
        <svg viewBox="0 0 48 48">
          <path d="M15 7h18v8c0 9-4 15-9 15s-9-6-9-15V7Zm0 5H7v4c0 7 4 10 10 10m16-14h8v4c0 7-4 10-10 10M24 30v7m-8 5h16m-12-5h8l2 5H18l2-5Z" />
        </svg>
      </span>
      <span className="hj-copy">
        <strong data-i18n-keep="">Join Tournaments</strong>
        <small data-i18n-keep="">Compete • Win • Earn</small>
      </span>
      <span className="hj-clock">
        <small data-i18n-keep="">{clock ? 'Starts in' : 'Registration open'}</small>
        <b>{clock ?? target.name}</b>
      </span>
      <span className="hj-cta" data-i18n-keep="">
        Register Now
      </span>
    </Link>
  )
}

// Image 2: Platform Activity — new users today, live listings, completed sales, "N gamers trust
// WaveHubX". Refreshed every minute (the "Live Updates" pill says exactly that).
export function PlatformActivityCard() {
  const features = useFeatures()
  const [data, setData] = useState<PlatformActivity | null>(null)
  const on = features?.homeActivity !== false
  useEffect(() => {
    if (!on) return
    const load = () => api.getPlatformActivity().then(setData).catch(() => undefined)
    load()
    return pollWhileVisible(load, 60_000)
  }, [on])
  if (!features || !on || !data) return null
  const tiles: Array<{ label: string; value: number; tone: string; icon: React.ReactNode }> = [
    { label: 'New Users Today', value: data.newUsersToday, tone: 'pink', icon: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0M19 4v6M16 7h6" /></> },
    { label: 'Total Listings', value: data.totalListings, tone: 'violet', icon: <><path d="m12 2.7 8 4.3v10l-8 4.3-8-4.3V7l8-4.3Z" /><path d="M4 7l8 4.3L20 7M12 11.3v10" /></> },
    { label: 'Solds', value: data.solds, tone: 'green', icon: <><path d="M5 8h14l-1.4 11.2a2 2 0 0 1-2 1.8H8.4a2 2 0 0 1-2-1.8L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2M9 14l2 2 4-4" /></> },
  ]
  return (
    <section className="pa-card" aria-labelledby="paTitle">
      <header>
        <h2 id="paTitle" data-i18n-keep="">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 12h4l3-8 4 16 3-8h4" />
          </svg>
          Platform Activity
        </h2>
        <span className="pa-live" data-i18n-keep="">
          <i aria-hidden="true"></i> Live Updates
        </span>
      </header>
      <div className="pa-tiles">
        {tiles.map((t) => (
          <div key={t.label} className={`pa-tile pa-${t.tone}`}>
            <span className="pa-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">{t.icon}</svg>
            </span>
            <b>{t.value.toLocaleString('en-US')}</b>
            <small data-i18n-keep="">{t.label}</small>
          </div>
        ))}
      </div>
      <footer className="pa-trust">
        <span className="pa-shield" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.4 7.5 9.5 4.4-1.1 7.5-4.9 7.5-9.5V6L12 3Z" />
            <path d="m8.8 12 2.2 2.2 4.4-4.4" />
          </svg>
        </span>
        <span data-i18n-keep="">
          <b>{data.totalUsers.toLocaleString('en-US')}</b> Gamers Trust WaveHubX
        </span>
      </footer>
    </section>
  )
}

// Image 3: the services as picture cards — square tiles, then the wide ones in their own row.
// Owner 2026-12-04: the cards come from the CMS (Admin → მთავარი გვერდი: image, texts, link, colour,
// wide / square, hide, order). Any count stays symmetrical: the squares share one row on desktop
// (two when there are more than six), and a phone's odd last tile spans the row.
const ART = (url: string) => `linear-gradient(180deg, rgba(6, 4, 18, .05) 0%, rgba(6, 4, 18, .55) 55%, rgba(6, 4, 18, .92) 100%), url("${url.replace(/"/g, '%22')}")`
function squareColumns(n: number): number {
  return n <= 6 ? Math.max(n, 1) : Math.ceil(n / Math.ceil(n / 6))
}
function ServiceCard({ card }: { card: PublicHomeCard }) {
  const chest = !card.imageUrl && card.art === 'chest'
  return (
    <Link
      href={sameSitePath(card.linkUrl) ?? card.linkUrl}
      className={`hs-card hs-${card.tone}${card.wide ? ' wide' : ''}${chest ? ' chest' : ''}${!card.imageUrl && !chest ? ' plain' : ''}`}
      style={card.imageUrl ? { backgroundImage: ART(card.imageUrl) } : undefined}
    >
      {chest && <RewardChest className="hs-chest" />}
      <span className="hs-copy">
        <strong data-i18n-keep="">{card.title}</strong>
        {card.subtitle && <small data-i18n-keep="">{card.subtitle}</small>}
      </span>
      <span className="hs-go" aria-hidden="true">
        ›
      </span>
    </Link>
  )
}
export function HomeServiceCards() {
  const features = useFeatures()
  const layout = useHomeLayout()
  return <ServiceCardsGrid cards={(layout?.cards ?? DEFAULT_HOME_CARDS).filter((c) => !c.requiresFeature || features?.[c.requiresFeature] !== false)} />
}

/** The cards laid out as on the home page (also Admin → მთავარი გვერდი's live preview). */
export function ServiceCardsGrid({ cards }: { cards: PublicHomeCard[] }) {
  const squares = cards.filter((c) => !c.wide)
  const wides = cards.filter((c) => c.wide)
  if (cards.length === 0) return null
  return (
    <div className="hs-wrap">
      {squares.length > 0 && (
        <div className="hs-grid hs-squares" style={{ '--hs-cols': squareColumns(squares.length) } as CSSProperties}>
          {squares.map((c) => (
            <ServiceCard key={c.id} card={c} />
          ))}
        </div>
      )}
      {wides.length > 0 && (
        <div className={`hs-grid hs-wides${wides.length === 2 && squares.length === 5 ? ' split' : ''}`} style={{ '--hs-cols': Math.min(wides.length, 3) } as CSSProperties}>
          {wides.map((c) => (
            <ServiceCard key={c.id} card={c} />
          ))}
        </div>
      )}
    </div>
  )
}

// Image 17 right column: leaderboards with Tournaments / Marketplace tabs. Tournament rows are the
// staff-entered ranking (hidden when staff hide it); marketplace rows are real sellers.
// Owner round 10: the leaderboard card's spare space carries the main sections instead of
// staying empty (Team Finder only while it is switched on).
function QuickLinks() {
  const features = useFeatures()
  const links: Array<[href: string, label: string, sub: string]> = [
    ['/marketplace', 'Marketplace', 'ანგარიშები, Skins, ნივთები'],
    ['/tournaments', 'Tournaments', 'დარეგისტრირდი და იასპარეზე'],
    ['/coaching', 'Coaching', 'ივარჯიშე Verified Coach-თან'],
    ...(features?.teamFinder === false ? [] : ([['/team-finder', 'Team Finder', 'იპოვე CS2 გუნდი']] as Array<[string, string, string]>)),
    ['/services', 'Individual Services', 'Rank Up, Coaching, Duo'],
  ]
  return (
    <nav className="hl-links" aria-label="სექციები">
      {links.map(([href, label, sub]) => (
        <Link key={href} href={href}>
          <strong data-i18n-keep="">{label}</strong>
          <small>{sub}</small>
          <span aria-hidden="true">›</span>
        </Link>
      ))}
    </nav>
  )
}

export function HomeLeaderboards() {
  const [tab, setTab] = useState<'tournaments' | 'marketplace'>('tournaments')
  const [tour, setTour] = useState<TournamentLeaderboard | null>(null)
  const [sellers, setSellers] = useState<SellerLeaderboard | null>(null)
  useEffect(() => {
    api.getTournamentLeaderboard().then(setTour).catch(() => setTour(null))
    api.getSellerLeaderboard('overall', 'all').then(setSellers).catch(() => setSellers(null))
  }, [])
  const hasTour = !!tour?.visible && (tour.players.length > 0 || tour.teams.length > 0)
  const hasSellers = !!sellers?.visible && sellers.rows.length > 0
  if (!hasTour && !hasSellers) return null
  const active = tab === 'tournaments' && hasTour ? 'tournaments' : hasSellers ? 'marketplace' : 'tournaments'
  return (
    <section className="hl-card" aria-labelledby="hlTitle">
      <header>
        <h2 id="hlTitle">
          <span className="hl-ico" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" />
              <path d="M8 6H5v1.5A3 3 0 0 0 8 10.5M16 6h3v1.5a3 3 0 0 1-3 3M12 13v4M8.5 20h7M9.5 17h5" />
            </svg>
          </span>
          <span data-i18n-keep="">Leaderboards</span>
        </h2>
        <div className="hl-tabs" role="tablist">
          {hasTour && (
            <button type="button" role="tab" aria-selected={active === 'tournaments'} className={active === 'tournaments' ? 'active' : undefined} onClick={() => setTab('tournaments')} data-i18n-keep="">
              Tournaments
            </button>
          )}
          {hasSellers && (
            <button type="button" role="tab" aria-selected={active === 'marketplace'} className={active === 'marketplace' ? 'active' : undefined} onClick={() => setTab('marketplace')} data-i18n-keep="">
              Marketplace
            </button>
          )}
        </div>
      </header>
      {active === 'tournaments' && tour ? (
        <div className="hl-cols">
          {[
            { label: 'Top Players', rows: tour.players },
            { label: 'Top Teams', rows: tour.teams },
          ]
            .filter((c) => c.rows.length > 0)
            .map((col) => (
              <div key={col.label}>
                <h3 data-i18n-keep="">{col.label}</h3>
                <ol>
                  {col.rows.slice(0, 5).map((e, i) => (
                    <li key={e.id} className={i < 3 ? `hl-top${i + 1}` : undefined}>
                      <b>{i + 1}</b>
                      <Avatar name={e.fullName ?? e.name} src={e.imageUrl} size={28} />
                      <span>{e.kind === 'player' ? (e.fullName ?? e.name) : e.name}</span>
                      <em>{e.points.toLocaleString('en-US')} <small data-i18n-keep="">PTS</small></em>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          <Link className="hl-all" href="/tournaments/ranking">
            სრული რეიტინგი ›
          </Link>
        </div>
      ) : sellers ? (
        <div className="hl-cols one">
          <div>
            <h3 data-i18n-keep="">Top Sellers</h3>
            <ol>
              {sellers.rows.slice(0, 5).map((r, i) => {
                const name = [r.firstName, r.lastName].filter(Boolean).join(' ') || r.username
                return (
                  <li key={r.username} className={i < 3 ? `hl-top${i + 1}` : undefined}>
                    <b>{i + 1}</b>
                    <Avatar name={name} src={r.avatarUrl} size={28} />
                    <Link href={`/u/${r.username}`}>{name}</Link>
                    <em>{r.sales} გაყიდვა</em>
                  </li>
                )
              })}
            </ol>
          </div>
          <Link className="hl-all" href="/marketplace#slTitle">
            ყველა გამყიდველი ›
          </Link>
        </div>
      ) : null}
      <QuickLinks />
    </section>
  )
}

// Image 17 right column: how escrow protects a purchase (a fact about the platform, not a number).
export function EscrowCard() {
  return (
    <Link className="he-card" href="/pages/payment-policy">
      <span className="he-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.4 7.5 9.5 4.4-1.1 7.5-4.9 7.5-9.5V6L12 3Z" />
          <rect x="9" y="10.5" width="6" height="5" rx="1" />
          <path d="M10.2 10.5V9a1.8 1.8 0 0 1 3.6 0v1.5" />
        </svg>
      </span>
      <span>
        <strong data-i18n-keep="">Escrow System</strong>
        <small>გადახდა ინახება, სანამ შეკვეთას არ დაადასტურებ.</small>
      </span>
      <i aria-hidden="true">›</i>
    </Link>
  )
}

// Image 17: the featured tournament's days / hours / minutes / seconds to its start.
export function TournamentCountdown({ tournament }: { tournament: PublicTournamentSummary }) {
  const start = tournamentStart(tournament)?.getTime() ?? null
  const now = useNow(start !== null)
  const left = start !== null ? start - now : null
  if (left === null || left <= 0) return null
  const units: Array<[number, string]> = [
    [Math.floor(left / 86_400_000), 'DAYS'],
    [Math.floor((left % 86_400_000) / 3_600_000), 'HRS'],
    [Math.floor((left % 3_600_000) / 60_000), 'MIN'],
    [Math.floor((left % 60_000) / 1000), 'SEC'],
  ]
  return (
    <div className="ht-clock" role="timer" aria-live="off" aria-label="ტურნირის დაწყებამდე">
      {units.map(([v, u]) => (
        <span key={u}>
          <b>{pad(v)}</b>
          <small data-i18n-keep="">{u}</small>
        </span>
      ))}
    </div>
  )
}
