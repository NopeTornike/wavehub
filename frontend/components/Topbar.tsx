import Link from 'next/link'
import { useRouter } from 'next/router'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { WAVE_RANK_TIERS } from '@wavehub/shared-types'
import type { PublicUserSearchResult } from '@wavehub/shared-types'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { useAuthModal } from '../lib/auth-modal'
import { useCart } from '../lib/cart'
import { useFeatures } from '../lib/features'
import { useShell } from '../lib/shell'
import LanguageSwitcher from './LanguageSwitcher'
import NotificationCenter from './NotificationCenter'
import RankIcon from './RankIcon'
import { gel } from '../lib/money'

// The static prototype's global topbar (profile-nav.js#standardizeTopbars + getProfileMenuMarkup),
// markup-for-markup, on real data: the search box submits to /marketplace?q=, the message/cart/
// notification badges are real counts, the wallet pill is the real WaveCoin balance, and the
// profile dropdown's Wave rank tier/level/points come from GET /me/wave-rank.
//
// Plain <img> (not next/image) throughout: these are fixed-size decorative icons the prototype's
// CSS sizes directly, and next/image's wrapper spans would change the selectors' structure.
/* eslint-disable @next/next/no-img-element */

// A plain person outline for a visitor who isn't signed in (instead of a "?" in the avatar circle).
function GuestIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </svg>
  )
}

function initials(firstName?: string, lastName?: string, username?: string) {
  const source = [firstName, lastName].filter(Boolean).join(' ') || username || '?'
  return source
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase()
}

const ICONS = {
  services: 'M4 8h16v11H4z|M9 8V5h6v3|M4 13h16',
  orders: 'm4 7 8-4 8 4-8 4-8-4Z|M4 7v10l8 4 8-4V7M12 11v10',
  support: 'M4 13v-2a8 8 0 0 1 16 0v2|M4 12H2v5a2 2 0 0 0 2 2h2v-7H4Zm16 0h2v5a2 2 0 0 1-2 2h-2v-7h2ZM18 19c0 2-2 2-4 2',
  profile: 'M4 21v-2a8 8 0 0 1 16 0v2',
  plans: 'M4 7h16v12H4zM4 11h16M8 3v4M16 3v4',
  admin: 'M12 3 20 6v6c0 5-3.2 8.2-8 10-4.8-1.8-8-5-8-10V6l8-3Z',
  tournaments: 'M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4Z|M17 6h3v2a3 3 0 0 1-3 3M7 6H4v2a3 3 0 0 0 3 3',
  wallet: 'M4 7h16v12H4z|M4 10h16|M15 15h3',
  sell: 'M12 5v14M5 12h14',
  team: 'M3 20v-1a6 6 0 0 1 12 0v1|M16 4.5a3 3 0 0 1 0 6|M18 14a5 5 0 0 1 3 4.6V20',
  bracket: 'M4 5h5v4H4zM4 15h5v4H4zM15 10h5v4h-5z|M9 7h2.5v10H9M11.5 12H15',
}

// The desktop header's section links (same destinations as the sidebar's main items).
const TOP_NAV: { label: string; href: string; tone: string; icon: string; match: (p: string) => boolean }[] = [
  { label: 'Marketplace', tone: 'pink', href: '/marketplace', icon: 'M4 9h16l-1.2 10.2a1 1 0 0 1-1 .8H6.2a1 1 0 0 1-1-.8L4 9Z|M8.5 9V7a3.5 3.5 0 0 1 7 0v2', match: (p) => p.startsWith('/marketplace') || p.startsWith('/listings') },
  { label: 'Coaching', tone: 'cyan', href: '/coaching', icon: 'M3 9l9-4 9 4-9 4-9-4Z|M7 11v4.5c0 1.4 2.2 2.5 5 2.5s5-1.1 5-2.5V11|M21 9v5', match: (p) => p.startsWith('/coaching') },
  { label: 'Tournaments', tone: 'gold', href: '/tournaments', icon: ICONS.tournaments, match: (p) => p.startsWith('/tournaments') },
  { label: 'Services', tone: 'violet', href: '/services', icon: 'M14.7 6.3a4 4 0 0 0-5.4 5.2L4 16.8V20h3.2l5.3-5.3a4 4 0 0 0 5.2-5.4l-2.5 2.5-2.3-.4-.4-2.3 2.5-2.5Z', match: (p) => p === '/services' || p.startsWith('/sell/services') },
  { label: 'Steam Keys', tone: 'blue', href: '/steam-keys', icon: 'M15 4a5 5 0 1 1-4.6 7L4 17.4V20h3v-2h2v-2h2l1.4-1.4A5 5 0 0 1 15 4Z|M16 8h.01', match: (p) => p.startsWith('/steam-keys') },
]

function MenuIcon({ paths, circle }: { paths: string; circle?: [number, number, number] }) {
  return (
    <span className="profile-menu-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        {circle && <circle cx={circle[0]} cy={circle[1]} r={circle[2]} />}
        {paths.split('|').map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </span>
  )
}

// A page that filters its own content from the topbar search box (orders.html's "Search orders,
// games or users..."): the box then drives that page's filter live instead of submitting to
// /marketplace.
export type TopbarSearch = { value: string; onChange: (value: string) => void; placeholder: string; label: string }

export default function Topbar({
  onMenuClick,
  sidebarOpen,
  action,
  pageSearch,
}: {
  onMenuClick: () => void
  sidebarOpen: boolean
  action?: ReactNode
  pageSearch?: TopbarSearch
}) {
  const router = useRouter()
  const { user, checked, logout } = useAuth()
  const { openLogin } = useAuthModal()
  const { count: cartCount } = useCart()
  const { unreadMessages, unreadNotifications, waveRank } = useShell()
  const [profileOpen, setProfileOpen] = useState(false)
  // "My Tournaments" opens two shortcuts in place (owner 2026-11-19): My Team / Tournament Dashboard.
  const [tournamentsOpen, setTournamentsOpen] = useState(false)
  const features = useFeatures()
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [search, setSearch] = useState('')
  // Phones (home page): the search box is a 40px icon; tapping it opens a full-width search field.
  const [searchOpen, setSearchOpen] = useState(false)
  const searchInput = useRef<HTMLInputElement>(null)
  // Live user suggestions under the search box (GET users/search, debounced; ≥2 characters).
  const [userHits, setUserHits] = useState<PublicUserSearchResult[]>([])
  const [suggestOpen, setSuggestOpen] = useState(false)
  const searchRef = useRef<HTMLFormElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const bellRef = useRef<HTMLButtonElement>(null)

  const signedIn = checked && Boolean(user)
  const avatar = user ? initials(user.firstName, user.lastName, user.username) : '?'
  // profile-nav.js#applyAvatar: an uploaded photo replaces the initials via .avatar-image.
  const photo = user?.avatarUrl ?? null
  const avatarClass = `avatar avatar-hot${photo ? ' avatar-image' : ''}`
  const avatarStyle = photo ? { backgroundImage: `url("${photo}")` } : undefined
  const avatarText = photo ? '' : avatar
  const fullName = user ? [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username : 'სტუმრის ანგარიში'
  const rankName = waveRank?.name ?? WAVE_RANK_TIERS[0][0]
  const nextRank = waveRank?.nextName ?? WAVE_RANK_TIERS[1][0]
  // The return path is only known after hydration (a statically prerendered page's server HTML has
  // no query string), so it's filled in client-side to avoid a server/client href mismatch.
  const [returnTo, setReturnTo] = useState('')
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReturnTo(router.asPath)
  }, [router.asPath])
  const loginHref = returnTo ? `/login?next=${encodeURIComponent(returnTo)}` : '/login'

  useEffect(() => {
    const q = router.query.q
    // Keep the box in sync with a /marketplace?q= the user navigated to (back/forward, shared links).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSearch(typeof q === 'string' ? q : '')
  }, [router.query.q])

  useEffect(() => {
    const q = search.trim().replace(/^@/, '')
    if (q.length < 2 || q.length > 40) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUserHits([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      api
        .searchUsers(q)
        .then((rows) => {
          if (!cancelled) setUserHits(rows)
        })
        .catch(() => {
          if (!cancelled) setUserHits([])
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [search])

  useEffect(() => {
    if (!suggestOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) setSuggestOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [suggestOpen])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSuggestOpen(false)
  }, [router.asPath])

  useEffect(() => {
    if (!profileOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setProfileOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProfileOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [profileOpen])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setProfileOpen(false)
    setNotificationsOpen(false)
  }, [router.asPath])

  const submitSearch = (event: FormEvent) => {
    event.preventDefault()
    const q = search.trim()
    router.push(q ? `/marketplace?q=${encodeURIComponent(q)}` : '/marketplace')
  }

  const closeMenu = () => setProfileOpen(false)

  return (
    <header className="topbar global-topbar">
      <button
        className="menu-toggle"
        id="menuToggle"
        type="button"
        aria-label="მენიუს გახსნა"
        aria-controls="sidebar"
        aria-expanded={sidebarOpen}
        onClick={onMenuClick}
      >
        <span></span>
        <span></span>
        <span></span>
      </button>

      <Link className="mobile-header-brand" href="/" aria-label="WaveHubX home">
        <img src="/assets/logo-wavehubx-main.png" alt="WaveHubX" />
      </Link>

      {pageSearch ? (
        <form className="search-box" role="search" aria-label={pageSearch.label} onSubmit={(event) => event.preventDefault()}>
          <span className="search-icon" aria-hidden="true">
            /
          </span>
          <input
            id="pageSearch"
            type="search"
            placeholder={pageSearch.placeholder}
            autoComplete="off"
            maxLength={100}
            value={pageSearch.value}
            onChange={(event) => pageSearch.onChange(event.target.value)}
          />
        </form>
      ) : (
        <form
          className={`search-box${suggestOpen && search.trim().length >= 2 ? ' is-suggesting' : ''}${searchOpen ? ' is-open' : ''}`}
          role="search"
          aria-label="ძიება"
          onSubmit={(event) => {
            setSearchOpen(false)
            submitSearch(event)
          }}
          ref={searchRef}
        >
          <span className="search-icon" aria-hidden="true">
            /
          </span>
          {/* Only shown while the box is collapsed to an icon (phones): opens the search field. */}
          <button
            type="button"
            className="search-open-btn"
            aria-label="ძიების გახსნა"
            onClick={() => {
              setSearchOpen(true)
              window.setTimeout(() => searchInput.current?.focus(), 0)
            }}
          />
          {searchOpen && (
            <button type="button" className="search-close-btn" aria-label="ძიების დახურვა" onClick={() => setSearchOpen(false)}>
              ×
            </button>
          )}
          <input
            ref={searchInput}
            id="marketSearch"
            type="search"
            placeholder="მოძებნე თამაშები, სერვისები ან მოთამაშეები..."
            autoComplete="off"
            maxLength={100}
            value={search}
            role="combobox"
            aria-autocomplete="list"
            aria-controls="searchSuggestions"
            aria-expanded={suggestOpen && search.trim().length >= 2}
            onFocus={() => setSuggestOpen(true)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setSuggestOpen(false)
                setSearchOpen(false)
              }
            }}
            onChange={(event) => {
              setSearch(event.target.value)
              setSuggestOpen(true)
            }}
          />
          {suggestOpen && search.trim().length >= 2 && (
            <div className="search-suggest" id="searchSuggestions" role="listbox" aria-label="ძიების შედეგები">
              {userHits.length > 0 && (
                <>
                  <p className="search-suggest-title">მომხმარებლები</p>
                  {userHits.map((u) => (
                    <Link key={u.id} role="option" aria-selected={false} className="search-suggest-user" href={`/u/${encodeURIComponent(u.username)}`}>
                      <i style={u.avatarUrl ? { backgroundImage: `url("${u.avatarUrl}")` } : undefined} aria-hidden="true">
                        {u.avatarUrl ? '' : u.username.slice(0, 1).toUpperCase()}
                      </i>
                      <span>@{u.username}</span>
                    </Link>
                  ))}
                </>
              )}
              <Link role="option" aria-selected={false} className="search-suggest-market" href={`/marketplace?q=${encodeURIComponent(search.trim())}`}>
                მოძებნე მარკეტში: „{search.trim()}“
              </Link>
            </div>
          )}
        </form>
      )}

      {/* Desktop only (≥1280px): the main sections in the gap between search and the icons
          (owner 2026-11-28). Phones/tablets keep the sidebar + bottom nav. */}
      <nav className="topbar-nav" aria-label="Main sections" data-i18n-keep="">
        {TOP_NAV.map((item) => {
          const active = item.match(router.pathname)
          return (
            <Link key={item.href} href={item.href} data-tone={item.tone} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {item.icon.split('|').map((d) => (
                  <path key={d} d={d} />
                ))}
              </svg>
              <span>{item.label}</span>
            </Link>
          )
        })}
      </nav>

      <div className={`top-actions${signedIn ? ' is-signed-in' : ''}`}>
        <LanguageSwitcher header />
        <Link className="icon-button" href={signedIn ? '/messages' : loginHref} aria-label="შეტყობინებები" title="შეტყობინებები">
          <img className="message-icon-image" src="/assets/message-icon.svg" alt="" aria-hidden="true" />
          <span className="message-notification-badge" hidden={unreadMessages === 0}>
            {unreadMessages > 99 ? '99+' : unreadMessages}
          </span>
        </Link>
        <Link className="icon-button cart-top-button" href="/cart" aria-label="კალათა" title="კალათა">
          <img className="cart-icon-image" src="/assets/cart-icon.png" alt="" aria-hidden="true" />
          <strong className="cart-badge" data-cart-count="">
            {cartCount}
          </strong>
        </Link>
        <button
          ref={bellRef}
          className={`icon-button has-alert${unreadNotifications > 0 ? ' has-notifications' : ''}`}
          type="button"
          aria-label="შეტყობინებები"
          title="შეტყობინებები"
          aria-haspopup="dialog"
          aria-expanded={notificationsOpen}
          onClick={(event) => {
            event.stopPropagation()
            setNotificationsOpen((open) => !open)
          }}
        >
          <span aria-hidden="true">!</span>
          <span className="notification-count-badge" hidden={unreadNotifications === 0}>
            {unreadNotifications > 99 ? '99+' : unreadNotifications}
          </span>
        </button>
        {/* Signed out there is no balance to show (owner screenshot 07: "0 GEL" + "?"). */}
        {signedIn && (
          <Link className="home-top-wallet" href="/wallet" aria-label="Wallet balance">
            <span id="homeTopWalletBalance">{gel(user?.wavecoinBalance)}</span> GEL
          </Link>
        )}

        {action}
        <div className="profile-menu" id="profileMenu" ref={menuRef}>
          <button
            className="profile-chip"
            id="profileButton"
            type="button"
            aria-label="Profile menu"
            aria-haspopup="true"
            aria-expanded={profileOpen}
            onClick={() => setProfileOpen((open) => !open)}
          >
            <span className={avatarClass} id="profileAvatar" style={avatarStyle}>
              {user ? avatarText : <GuestIcon />}
            </span>
          </button>

          <div className="profile-dropdown profile-dropdown-rich" id="profileDropdown" hidden={!profileOpen}>
            <div className="profile-dropdown-head">
              <span className="profile-panel-avatar-wrap">
                <span className={avatarClass} id="profilePanelAvatar" style={avatarStyle}>
                  {avatarText}
                </span>
              </span>
              <div className="profile-dropdown-identity">
                <div className="profile-dropdown-name-row">
                  <strong id="profileFullName">{fullName}</strong>
                  {user?.status === 'active' && (
                    <span className="profile-verified-mark" aria-label="Verified">
                      ✓
                    </span>
                  )}
                </div>
                <small>
                  <RankIcon name={rankName} className="profile-rank-icon" />
                  <span id="profileDropdownRank">{rankName}</span>
                </small>
                <span className="profile-tier">
                  <RankIcon name={rankName} className="profile-rank-icon" />
                  <b id="profileTierName">{rankName}</b>
                  <i aria-hidden="true">→</i>
                  <strong id="profileNextTier">{nextRank}</strong>
                </span>
              </div>
            </div>

            <div className="profile-level-row" aria-label="ანგარიშის დონე">
              <span>
                Lv. <strong id="profileDropdownLevel">{waveRank?.level ?? 1}</strong>
              </span>
              <i>
                <b id="profileDropdownProgress" style={{ width: `${Math.round(((waveRank?.score ?? 0) / 1000) * 100)}%` }}></b>
              </i>
              <small>
                <span id="profileDropdownXp">{waveRank?.score ?? 0}</span> / <span id="profileDropdownXpGoal">3000</span> WAVE PTS
              </small>
            </div>

            {/* The account menu is English in both languages, in the owner's order (2026-10-15). */}
            <nav className="profile-dropdown-links" aria-label="Profile shortcuts" data-i18n-keep="">
              {/* Tornike's order (2026-10-29); Settings moved to the sidebar. */}
              <div className="profile-dropdown-group">
                <Link href={signedIn ? '/orders' : loginHref} onClick={closeMenu}>
                  <MenuIcon paths={ICONS.orders} />
                  <span>My Orders</span>
                  <i aria-hidden="true">›</i>
                </Link>
                <Link href={signedIn ? '/profile#profileListings' : loginHref} onClick={closeMenu}>
                  <MenuIcon paths={ICONS.services} />
                  <span>My Listings</span>
                  <i aria-hidden="true">›</i>
                </Link>
                {signedIn ? (
                  <>
                    <button type="button" className={`pm-toggle${tournamentsOpen ? ' open' : ''}`} aria-expanded={tournamentsOpen} aria-controls="pmTournaments" onClick={() => setTournamentsOpen((v) => !v)}>
                      <MenuIcon paths={ICONS.tournaments} />
                      <span>My Tournaments</span>
                      <i aria-hidden="true">›</i>
                    </button>
                    <div className="pm-sub" id="pmTournaments" hidden={!tournamentsOpen}>
                      <Link href="/tournaments/hub" onClick={closeMenu}>
                        <MenuIcon paths={ICONS.team} circle={[9, 8, 3.2]} />
                        <span>My Team</span>
                        <i aria-hidden="true">›</i>
                      </Link>
                      <Link href="/tournaments/dashboard" onClick={closeMenu}>
                        <MenuIcon paths={ICONS.bracket} />
                        <span>Tournament Dashboard</span>
                        <i aria-hidden="true">›</i>
                      </Link>
                      {features?.teamFinder && (
                        <Link href="/team-finder" onClick={closeMenu}>
                          <MenuIcon paths={ICONS.team} circle={[9, 8, 3.2]} />
                          <span>Team Finder</span>
                          <i aria-hidden="true">›</i>
                        </Link>
                      )}
                    </div>
                  </>
                ) : (
                  <Link href={loginHref} onClick={closeMenu}>
                    <MenuIcon paths={ICONS.tournaments} />
                    <span>My Tournaments</span>
                    <i aria-hidden="true">›</i>
                  </Link>
                )}
                <Link href={signedIn ? '/marketplace?sell=1' : loginHref} onClick={closeMenu}>
                  <MenuIcon paths={ICONS.sell} />
                  <span>Sell</span>
                  <i aria-hidden="true">›</i>
                </Link>
                <Link href={signedIn ? '/sell/services' : loginHref} onClick={closeMenu}>
                  <MenuIcon paths={ICONS.services} />
                  <span>Sell Service</span>
                  <i aria-hidden="true">›</i>
                </Link>
                <Link href={signedIn ? '/support/chat' : loginHref} onClick={closeMenu}>
                  <MenuIcon paths={ICONS.support} />
                  <span>Contact Support</span>
                  <i aria-hidden="true">›</i>
                </Link>
                <Link href={signedIn ? '/wallet' : loginHref} onClick={closeMenu}>
                  <MenuIcon paths={ICONS.wallet} />
                  <span>Wallet</span>
                  <i aria-hidden="true">›</i>
                </Link>
                <Link id="profilePublicLink" href={user ? `/u/${user.username}` : loginHref} onClick={closeMenu}>
                  <MenuIcon paths={ICONS.profile} circle={[12, 8, 4]} />
                  <span>My Profile</span>
                  <i aria-hidden="true">›</i>
                </Link>
                <Link href={signedIn ? '/plans' : loginHref} onClick={closeMenu}>
                  <MenuIcon paths={ICONS.plans} />
                  <span>WavehubX Subscriptions</span>
                  <i aria-hidden="true">›</i>
                </Link>
                {user?.adminRole && (
                  <Link href="/admin" onClick={closeMenu}>
                    <MenuIcon paths={ICONS.admin} />
                    <span>Admin Panel</span>
                    <i aria-hidden="true">›</i>
                  </Link>
                )}
              </div>
            </nav>

            <div className="auth-entry-actions" id="authEntryActions" hidden={signedIn}>
              <button
                className="auth-open-button"
                type="button"
                onClick={() => {
                  closeMenu()
                  openLogin(returnTo)
                }}
              >
                შესვლა
              </button>
              <Link className="auth-open-button primary" href="/register" onClick={closeMenu}>
                ანგარიშის შექმნა
              </Link>
            </div>

            <button
              className="logout-button"
              id="logoutButton"
              type="button"
              hidden={!signedIn}
              disabled={!signedIn}
              onClick={() => {
                closeMenu()
                void logout()
              }}
            >
              Log Out
            </button>
          </div>
        </div>
      </div>

      <div className={`mobile-header-auth${signedIn ? ' is-signed-in' : ''}`} aria-label="Account actions">
        <button type="button" className="mobile-sign-in" onClick={() => openLogin(returnTo)}>
          Sign In
        </button>
        <Link className="join" href="/register">
          Join
        </Link>
        <Link className="mobile-user-profile" id="mobileUserProfile" href={user ? `/u/${user.username}` : loginHref} aria-label="Open profile">
          <span className={avatarClass} id="mobileHeaderAvatar" style={avatarStyle}>
            {user ? avatarText : <GuestIcon />}
          </span>
        </Link>
      </div>

      <NotificationCenter open={notificationsOpen} anchor={bellRef} onClose={() => setNotificationsOpen(false)} />
    </header>
  )
}
