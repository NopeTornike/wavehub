import { useEffect, useState } from 'react'
import type { HomeSectionKey, PublicHomeCard, PublicHomeLayout } from '@wavehub/shared-types'
import { api } from './api'

// Home page CMS (owner 2026-12-04, Admin → მთავარი გვერდი): the service picture cards and the
// hidden home sections, from GET home/layout — fetched once per page load and shared. The last
// answer is kept per browser so a hidden section doesn't flash on the next visit.

// What the home showed before the CMS existed (also the migration's seed) — used only if the API
// can't be reached, so the home never loses its service row.
export const DEFAULT_HOME_CARDS: PublicHomeCard[] = [
  { id: 'marketplace', title: 'Marketplace', subtitle: 'Accounts • Items', linkUrl: '/marketplace', imageUrl: '/assets/sell/account-card.jpg', art: null, tone: 'pink', wide: false, requiresFeature: null },
  { id: 'tournaments', title: 'Tournaments', subtitle: 'Compete • Win', linkUrl: '/tournaments', imageUrl: '/assets/pubg-mobile-marketplace-cover.webp', art: null, tone: 'violet', wide: false, requiresFeature: null },
  { id: 'coaching', title: 'Coaching', subtitle: 'Learn • Improve', linkUrl: '/coaching', imageUrl: '/assets/cs2-marketplace-photo.webp', art: null, tone: 'cyan', wide: false, requiresFeature: null },
  { id: 'rewards', title: 'Rewards', subtitle: 'Tasks • Earn', linkUrl: '/hub', imageUrl: null, art: 'chest', tone: 'gold', wide: false, requiresFeature: 'rewardsHub' },
  { id: 'team-finder', title: 'Team Finder', subtitle: 'CS2 • 5v5', linkUrl: '/team-finder', imageUrl: '/assets/cs2-marketplace-cover.webp', art: null, tone: 'violet', wide: false, requiresFeature: 'teamFinder' },
  { id: 'cs2-skins', title: 'CS2 SKINS', subtitle: 'Skins • Knives • Gloves', linkUrl: '/marketplace?type=skin&game=cs2', imageUrl: '/assets/sell/cs2-skins-card.jpg', art: null, tone: 'gold', wide: true, requiresFeature: null },
  { id: 'services', title: 'Individual Services', subtitle: 'Boosting • Custom', linkUrl: '/services', imageUrl: '/assets/sell/services-card.jpg', art: null, tone: 'pink', wide: true, requiresFeature: null },
]

const STORAGE_KEY = 'wavehub.homeLayout'
let cached: PublicHomeLayout | null = null
let pending: Promise<PublicHomeLayout> | null = null

function remembered(): PublicHomeLayout | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as PublicHomeLayout) : null
  } catch {
    return null
  }
}

export function loadHomeLayout(): Promise<PublicHomeLayout> {
  if (cached) return Promise.resolve(cached)
  pending ??= api
    .getHomeLayout()
    .then((layout) => {
      cached = layout
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(layout))
      } catch {
        /* storage unavailable */
      }
      return layout
    })
    .catch(() => {
      pending = null
      return remembered() ?? { cards: DEFAULT_HOME_CARDS, hiddenSections: [] }
    })
  return pending
}

/** null until known (the remembered copy, then the live one). */
export function useHomeLayout(): PublicHomeLayout | null {
  const [layout, setLayout] = useState<PublicHomeLayout | null>(cached)
  useEffect(() => {
    let alive = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!cached) setLayout(remembered())
    loadHomeLayout().then((l) => alive && setLayout(l))
    return () => {
      alive = false
    }
  }, [])
  return layout
}

export function sectionShown(layout: PublicHomeLayout | null, key: HomeSectionKey): boolean {
  return !layout?.hiddenSections.includes(key)
}
