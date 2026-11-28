import Router from 'next/router'

// Owner round 10: "sometimes it shows the new design, sometimes the old one". A tab opened before a
// deploy keeps running the old JavaScript for every in-app navigation until a full reload. Every
// few minutes (while the tab is visible) this reads the live build id from a tiny static page; once
// it differs, the next link click becomes a full page load, so the visitor gets the new version.
const CHECK_EVERY_MS = 5 * 60 * 1000
let stale = false
let lastCheck = 0

async function check(): Promise<void> {
  if (stale || document.visibilityState !== 'visible' || Date.now() - lastCheck < CHECK_EVERY_MS) return
  lastCheck = Date.now()
  const current = (window as unknown as { __NEXT_DATA__?: { buildId?: string } }).__NEXT_DATA__?.buildId
  if (!current || current === 'development') return
  try {
    const html = await fetch('/404', { cache: 'no-store', credentials: 'omit' }).then((r) => r.text())
    const live = /"buildId":"([^"]+)"/.exec(html)?.[1]
    if (live && live !== current) stale = true
  } catch {
    /* offline — try again later */
  }
}

if (typeof window !== 'undefined') {
  window.setTimeout(() => void check(), 30_000)
  window.setInterval(() => void check(), CHECK_EVERY_MS)
  document.addEventListener('visibilitychange', () => void check())
  Router.events.on('routeChangeStart', (url: string) => {
    if (!stale) return
    window.location.assign(url)
    // Stops Next's client-side navigation; the browser is already loading the page fresh.
    throw new Error('Reloading for the new site version')
  })
}

export {}
