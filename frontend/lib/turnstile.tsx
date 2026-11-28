import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api'

// Cloudflare Turnstile (2026-11-28) — the bot check on register, login and the password-reset request
// (backend/src/auth/turnstile.ts). The site key comes from the API (`GET /auth/turnstile`), not a build
// variable, so the frontend asks for a token exactly when the backend enforces one. `null` = the check
// is off (local dev, e2e) and the forms send no token.
//
// The widget is "interaction-only": most visitors never see it (Cloudflare decides in the background);
// a suspicious browser gets a checkbox inside the form's `.turnstile-box`.

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string
  reset(widgetId: string): void
  remove(widgetId: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

export type TurnstileAction = 'login' | 'register' | 'password_reset'

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const TOKEN_WAIT_MS = 20_000

let siteKeyPromise: Promise<string | null> | null = null
function loadSiteKey(): Promise<string | null> {
  siteKeyPromise ??= api
    .turnstileConfig()
    .then((res) => res.siteKey ?? null)
    .catch(() => {
      siteKeyPromise = null // try again on the next form
      return null
    })
  return siteKeyPromise
}

let scriptPromise: Promise<TurnstileApi> | null = null
function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT_URL
    script.async = true
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile missing')))
    script.onerror = () => {
      scriptPromise = null
      script.remove()
      reject(new Error('turnstile script failed'))
    }
    document.head.appendChild(script)
  })
  return scriptPromise
}

/**
 * `turnstileBox` is a callback ref for an empty `<div className="turnstile-box" />` inside the form.
 * Before the request: `await getTurnstileToken()` (undefined = check off; waits for Cloudflare if
 * needed). After the request, success or not: `resetTurnstile()` — a token works once.
 */
export function useTurnstile(action: TurnstileAction) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const widgetId = useRef<string | null>(null)
  const token = useRef('')
  const failed = useRef(false)
  const waiters = useRef<Array<(value: string) => void>>([])

  useEffect(() => {
    let cancelled = false
    const settle = (value: string) => {
      for (const waiter of waiters.current.splice(0)) waiter(value)
    }
    if (!container) return
    void loadSiteKey().then(async (siteKey) => {
      if (!siteKey || cancelled) return
      const turnstile = await loadScript().catch(() => null)
      if (cancelled) return
      if (!turnstile) {
        failed.current = true
        settle('')
        return
      }
      failed.current = false
      widgetId.current = turnstile.render(container, {
        sitekey: siteKey,
        action,
        theme: 'dark',
        appearance: 'interaction-only',
        size: 'flexible',
        callback: (value: string) => {
          token.current = value
          settle(value)
        },
        // Cloudflare refreshes an expired token by itself and retries after an error; until then
        // there is no usable token.
        'expired-callback': () => {
          token.current = ''
        },
        'error-callback': () => {
          token.current = ''
        },
      })
    })
    return () => {
      cancelled = true
      const id = widgetId.current
      widgetId.current = null
      token.current = ''
      if (id) {
        try {
          window.turnstile?.remove(id)
        } catch {
          /* already gone */
        }
      }
    }
  }, [action, container])

  const getToken = useCallback(async (): Promise<string | undefined> => {
    const siteKey = await loadSiteKey()
    if (!siteKey) return undefined
    if (token.current) return token.current
    if (failed.current) return '' // the script couldn't load — the backend answers "security check failed"
    return new Promise<string>((resolve) => {
      const done = (value: string) => {
        clearTimeout(timer)
        resolve(value)
      }
      const timer = setTimeout(() => {
        waiters.current = waiters.current.filter((waiter) => waiter !== done)
        resolve('')
      }, TOKEN_WAIT_MS)
      waiters.current.push(done)
    })
  }, [])

  const reset = useCallback(() => {
    token.current = ''
    const id = widgetId.current
    if (!id) return
    try {
      window.turnstile?.reset(id)
    } catch {
      /* the widget was removed */
    }
  }, [])

  return { turnstileBox: setContainer, getTurnstileToken: getToken, resetTurnstile: reset }
}
