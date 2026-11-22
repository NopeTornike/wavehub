import Link from 'next/link'
import { useRouter } from 'next/router'
import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../lib/auth'
import { useCart } from '../lib/cart'
import { useShell } from '../lib/shell'
import { useFeatures } from '../lib/features'

// The sidebar's owner-defined navigation order plus the Marketplace flyout listing games. Real
// data behind it: the game list is the games table (GET /stats/games), the Messages pill is the real
// unread direct-message count and the Cart pill is the cart. No "N online" line (owner 2026-11-14).
/* eslint-disable @next/next/no-img-element */

type NavItem = {
  id: string
  label: string
  href: string
  icon: string
  iconClass: string
  count?: 'message' | 'cart'
  match: (path: string) => boolean
}

const NAV: NavItem[] = [
  { id: 'index', label: 'Home', href: '/', icon: 'home-icon.svg', iconClass: 'nav-icon-home', match: (p) => p === '/' },
  { id: 'messages', label: 'Messages', href: '/messages', icon: 'sidebar-message-icon.svg', iconClass: 'nav-icon-messages', count: 'message', match: (p) => p.startsWith('/messages') },
  {
    id: 'marketplace',
    label: 'Marketplace',
    href: '/marketplace',
    icon: 'marketplace-icon.svg',
    iconClass: 'nav-icon-marketplace',
    match: (p) => p === '/marketplace' || p.startsWith('/listings'),
  },
  { id: 'coaching', label: 'Coaching', href: '/coaching', icon: 'sidebar-coaching-icon.svg', iconClass: 'nav-icon-coaching', match: (p) => p.startsWith('/coaching') },
  { id: 'tournaments', label: 'Tournaments', href: '/tournaments', icon: 'tournaments-icon.svg', iconClass: 'nav-icon-tournaments', match: (p) => p.startsWith('/tournaments') },
  { id: 'services', label: 'Services', href: '/services', icon: 'active-services-icon.svg', iconClass: 'nav-icon-marketplace', match: (p) => p === '/services' || p.startsWith('/sell/services') },
  { id: 'steam-keys', label: 'Steam Keys', href: '/steam-keys', icon: 'steam-logo.png', iconClass: 'steam-side-icon', match: (p) => p.startsWith('/steam-keys') || p.startsWith('/sell/digital-keys') },
  { id: 'cart', label: 'Cart', href: '/cart', icon: 'sidebar-cart-icon.svg', iconClass: 'nav-icon-cart', count: 'cart', match: (p) => p.startsWith('/cart') },
  { id: 'favorites', label: 'Favorites', href: '/favorites', icon: 'favorites-icon.svg', iconClass: 'nav-icon-heart', match: (p) => p.startsWith('/favorites') },
  { id: 'settings', label: 'Settings', href: '/profile', icon: 'settings-icon.svg', iconClass: 'nav-icon-about', match: (p) => p === '/profile' },
]

// Signed-in only (docs/design-mockups/09).
const DASHBOARD: NavItem = { id: 'dashboard', label: 'Dashboard', href: '/dashboard', icon: 'dashboard-icon.svg', iconClass: 'nav-icon-home', match: (p) => p === '/dashboard' }
// Signed-in, while Super Admin keeps the rewards hub on (owner 2026-11-10, round-6/02).
// CS2 Team Finder (owner 2026-11-22), while Super Admin keeps it on (Admin → Settings → site blocks).
const TEAM_FINDER: NavItem = { id: 'team-finder', label: 'Team Finder', href: '/team-finder', icon: 'team-finder-icon.svg', iconClass: 'nav-icon-home', match: (p) => p.startsWith('/team-finder') }
const USER_HUB: NavItem = { id: 'user-hub', label: 'User Hub', href: '/hub', icon: 'user-hub-icon.svg', iconClass: 'nav-icon-home', match: (p) => p === '/hub' }

export default function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter()
  const { user } = useAuth()
  const { count: cartCount } = useCart()
  const { unreadMessages, games } = useShell()
  const [gameMenuOpen, setGameMenuOpen] = useState(false)
  const gameMenuRef = useRef<HTMLDivElement>(null)
  const path = router.pathname
  const features = useFeatures()

  useEffect(() => {
    if (!gameMenuOpen) return
    const onClick = (event: MouseEvent) => {
      if (gameMenuRef.current && !gameMenuRef.current.contains(event.target as Node)) setGameMenuOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setGameMenuOpen(false)
    }
    document.addEventListener('click', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [gameMenuOpen])

  const pill = (item: NavItem) => {
    if (item.count === 'message') return <span className="nav-pill" id="messageCount">{unreadMessages}</span>
    if (item.count === 'cart') return <span className="nav-pill" id="cartNavCount" data-cart-count="">{cartCount}</span>
    return null
  }

  const linkBody = (item: NavItem) => (
    <>
      <span className={`nav-icon ${item.iconClass}`} aria-hidden="true">
        <img src={`/assets/${item.icon}`} alt="" />
      </span>
      <span>{item.label}</span>
    </>
  )

  return (
    <>
      {/* Navigation stays in English in both languages (owner, 2026-10-15). */}
      <aside className="sidebar" id="sidebar" aria-label="WaveHub navigation" data-i18n-keep="">
        <Link className="brand" href="/" aria-label="WaveHub home" onClick={onClose}>
          <img src="/assets/logo-wavehubx-main.png" alt="WaveHubX" />
        </Link>

        <nav className="side-nav" aria-label="Main pages">
          {(user ? [NAV[0], DASHBOARD, ...(features?.rewardsHub ? [USER_HUB] : []), ...NAV.slice(1)] : NAV)
            .flatMap((item) => (item.id === 'tournaments' && features?.teamFinder ? [item, TEAM_FINDER] : [item]))
            .map((item) => {
            const active = item.match(path)
            if (item.id === 'marketplace') {
              return (
                <div key={item.id} className={`marketplace-game-menu${gameMenuOpen ? ' open' : ''}`} ref={gameMenuRef}>
                  <a
                    className={`side-link${active ? ' active' : ''}`}
                    href={item.href}
                    data-section="Marketplace"
                    aria-haspopup="true"
                    aria-expanded={gameMenuOpen}
                    onClick={(event) => {
                      // Same as the prototype: the Marketplace entry toggles the game flyout; "all games" is inside it.
                      event.preventDefault()
                      setGameMenuOpen((value) => !value)
                    }}
                  >
                    {linkBody(item)}
                    <span className="marketplace-menu-arrow" aria-hidden="true"></span>
                  </a>
                  <div className="marketplace-game-dropdown" aria-label="Marketplace games">
                    <Link href="/marketplace" onClick={onClose}>
                      All Games
                    </Link>
                    {games.map((game) => (
                      <Link key={game.slug} href={`/marketplace?game=${game.slug}`} onClick={onClose}>
                        {game.name}
                      </Link>
                    ))}
                  </div>
                </div>
              )
            }
            return (
              <Link
                key={item.id}
                className={`side-link${active ? ' active' : ''}`}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                onClick={onClose}
              >
                {linkBody(item)}
                {pill(item)}
              </Link>
            )
          })}
          {/* Orders, Settings and Admin live in the profile menu (Tornike 2026-10-01 removed them here). */}
        </nav>

        {/* The "N Online" line was removed at the owner's request (2026-11-14): no online
            indicators anywhere on the public site. */}
      </aside>
      <div className="scrim" id="scrim" hidden={!open} onClick={onClose} />
    </>
  )
}
