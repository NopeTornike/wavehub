# auth

## Purpose
Registration, login, real session management (httpOnly JWT cookie), email verification, and
password reset. Every other module that needs to know "who's making this request" depends on
`AuthGuard`/`CurrentUserId` from here.

## Key files
- `auth.controller.ts` — `POST /auth/register`, `/login`, `/logout`, `GET /me`,
  `GET /check-username`, `POST /verify-email`, `POST /resend-verification` (guarded),
  `POST /request-password-reset`, `POST /reset-password`
- `auth.service.ts` — registration/login logic, email-verification and password-reset token
  issuance/consumption, bcrypt hashing
- `session.service.ts` — signs/verifies the session JWT, sets/clears the httpOnly cookie
  (`SESSION_COOKIE_NAME = 'wavehub_session'`)
- `auth.guard.ts` — `AuthGuard`, verifies the session cookie and attaches `request.userId`
- `current-user.decorator.ts` — `@CurrentUserId()` param decorator, only valid on guarded routes
- `password-policy.ts` — the password strength rule (min length + letter/digit), exported so both
  the DTO validators and `password-policy.spec.ts` use the same source of truth
- `email-verification-token.entity.ts`, `password-reset-token.entity.ts` — single-use, hashed,
  expiring tokens (24h / 1h respectively)
- `auth.module.ts` — wires the above; also where `JWT_SECRET` is required/validated at boot

## Data model
Owns `email_verification_tokens` and `password_reset_tokens` (see
`backend/src/migrations/*-CreateAuthTokenTables.ts`). Reads/writes the `users` table via direct
repository injection here (registration/status updates) — for read-only lookups from *other*
modules, use `UsersService` (`backend/src/users/CLAUDE.md`) instead of injecting `Repository<User>`
directly, to keep one place owning "how do I fetch a user."

## Conventions & gotchas
- **`login` rejects a suspended/banned account with 403 (`ACCOUNT_SUSPENDED`)**, checked only after
  the password matches so it can't probe account status. Previously it issued a session cookie that
  `AuthGuard` then rejected everywhere.
- **Session is a stateless JWT in an httpOnly cookie — there is no `sessions` table.** There's no
  way to revoke a single session early (e.g. "log out this device") without waiting for the 7-day
  expiry. If that becomes a real requirement, that's the point to add a session table or a
  denylist — don't build around the gap by inventing something ad hoc in another module.
- `AuthGuard` verifies the JWT's signature/expiry, then does one lightweight `UsersService
  .findStatusById()` lookup (id + status columns only): 401 if the row no longer exists (a stale
  session, e.g. a deleted account — not a suspension, don't conflate the two error codes) and 403
  if the account is `suspended`/`banned` — added when admin suspend/ban became a real reachable action
  (`backend/src/users/admin-users.controller.ts`), since a ban is meaningless if the banned user's
  existing session cookie keeps working for up to 7 more days. This adds one small DB round-trip to
  every guarded request; that's accepted as the cost of a ban actually taking effect immediately.
  There is still no way to revoke one specific session early ("log out this device") short of a
  full account suspend — only the suspended/banned case is covered.
- **`AuthModule`'s `exports` includes `UsersModule`, not just `AuthGuard`/`SessionService` — this
  is load-bearing, not decorative.** When `AuthGuard` gained the `UsersService` dependency above,
  every module that only imports `AuthModule` (which is nearly every controller-owning module in
  this app) needs `UsersService` visible too, since Nest resolves a guard's own constructor
  dependencies through whatever module ends up instantiating it. Exporting `UsersModule` alongside
  `AuthGuard` here means any consumer of `AuthModule` transitively gets everything `AuthGuard`
  needs, without every single consumer separately importing `UsersModule` itself. This was a real,
  total-boot-failure bug (`UnknownDependenciesException` the instant Nest reached the first
  affected module) found only by actually booting the app against a real Postgres for the first
  time (2026-07-22) — unit tests construct services directly with fake dependencies and never
  exercise Nest's real DI graph, so this was invisible to the entire test suite. If `AuthGuard`
  ever gains another dependency from a different module, re-export that module here too, or
  every consumer of `AuthGuard` will break the same way.
- Both verification and reset tokens are stored as **SHA-256 hashes**, never the raw token — same
  reasoning as password hashing. Compare by hashing the incoming token and looking up the hash.
- `requestPasswordReset` always returns `{ ok: true }` regardless of whether the email matched an
  account — this is deliberate (prevents email enumeration), don't "fix" it to return a clearer
  error for unknown emails.
- Passwords are bcrypt-hashed (cost 10). Password strength floor lives in `password-policy.ts` —
  update both it and `frontend/pages/register.tsx`'s mirrored constants together if it changes.
- `JWT_SECRET` throws at boot if unset **and** `NODE_ENV=production`; otherwise falls back to a
  logged, insecure dev default. Never remove the production check.
- Registration auto-attaches a session cookie immediately (status starts at
  `pending_verification`) — being logged in and being email-verified are two different gates.
  Don't conflate them; features that require verification should check `status`, not "is there a
  session."
- No real email provider exists yet — `EmailService` (`backend/src/email/`) just logs. Verification
  and reset links are fully functional (tokens really work), you just won't get an email; check the
  server console for the link during local testing.
- `register`/`login`/`verify-email`/`resend-verification`/`request-password-reset`/`reset-password`
  are all rate-limited to 5 requests/60s (`AUTH_THROTTLE` in `auth.controller.ts`) — much stricter
  than the global default (see root `CLAUDE.md`'s Security section). `check-username` gets a looser
  20/60s limit since it's called on every keystroke-debounce during registration. Any new
  credential-adjacent endpoint added here should default to the strict limit, not the global one.

## Related modules
- `backend/src/users/` — the entity and `UsersService` this module builds on.
- `backend/src/email/` — the (stubbed) email sender used for verification/reset messages.
- `frontend/lib/api.ts` — the frontend's client for every endpoint here; keep them in sync if you
  change a request/response shape.
- Every future guarded module should import `AuthGuard`/`CurrentUserId` from here rather than
  reimplementing session verification.

## Launch-hardening notes
- `SessionService.verify()` pins `algorithms: ['HS256']`. In production `JWT_SECRET` must be >= 32
  chars and not a placeholder — enforced with every other production check by
  `backend/src/config/production-config.ts` (the module-level throw in `auth.module.ts` remains as
  a second line of defence).
- Session cookie: `httpOnly`, `sameSite: 'lax'`, `secure` when `NODE_ENV=production`, host-only,
  7-day expiry. Behind Caddy the browser sees one origin (`/api` is proxied), so no `Domain` is set.
- Email sending never throws into these flows (see `backend/src/email/CLAUDE.md`).
- `MaintenanceGuard` (settings module) exempts `/auth/login` and `/auth/logout` during maintenance so
  an admin can sign in; `/auth/register` etc. are blocked for non-staff.

## Status
Real session, guard, `/me`, email verification, password reset, rate limiting, Turnstile bot check, and
suspended/banned enforcement in `AuthGuard` are all implemented and functional end-to-end
(register → verify → login → me → reset), pending real Postgres/CI verification (no live DB was
available in the sandbox this was authored in — see the migration files' own notes). Not yet built:
OAuth ("Gmail-ით რეგისტრაცია" noted in the frontend copy as a future
addition), single-session revocation short of a full suspend/ban.

## VerifiedEmailGuard (email verification actually gates transacting)
Registration auto-logs-in a `pending_verification` account, and until the e2e suite exposed it,
nothing stopped such an account from buying, listing, withdrawing, etc. `AuthGuard` now also sets
`request.userStatus`, and `VerifiedEmailGuard` (listed AFTER `AuthGuard`) rejects with 403 unless
status is `active`. Applied to: `POST /orders`, `POST /listings`, `POST /coaches/:id/sessions`,
`POST /payments/bog/create-order`, `POST /tournaments/:id/register`, `POST /direct-messages/start`,
`POST /withdrawals`, `POST /subscriptions/checkout`. Reads, `/auth/me`, support tickets and
verification itself stay open. **Any new money-moving or marketplace-mutating route must add it.**

## 2026-10-02 6-digit email code (client: "the link in spam doesn't work")
Gmail disables every link in a message it files as spam, and Gmail rate-limits/spam-files mail from
the VPS's OVH IP range (`421-4.7.28 … unusual rate of unsolicited mail … from your IP Netblock`,
`/var/log/mail.log`) even though SPF, DKIM (selector `wh2026`), DMARC and PTR all pass. The lasting
fix is sending through a reputable provider (`EMAIL_PROVIDER=resend` + domain DNS) — an owner task.
In code: migration `1784370000000-EmailVerificationCode` adds `codeHash`/`codeAttempts` to
`email_verification_tokens`. `sendEmailVerification` also issues a 6-digit code (`randomInt`, stored
as SHA-256 of `userId:code`), shown in the email (and its subject) next to the button.
`POST auth/verify-email-code { code }` (AuthGuard — the pending user is signed in after registering;
`AUTH_THROTTLE`) checks the user's newest live token; `MAX_CODE_ATTEMPTS` (5) wrong codes consume
it (a fresh email is needed). Frontend: `components/EmailCodeForm.tsx` in the verify banner, after
registration, and on `/verify-email`. Test: `test/auth.e2e-spec.ts`.

## 2026-10-15 Login: email or username, "Remember me"
- `POST auth/login { username, password, remember? }`: `username` may also be the account's email
  (anything with "@" is looked up by email, lower-cased). Unknown accounts still cost one bcrypt
  comparison (`TIMING_DUMMY_HASH`), so timing doesn't reveal which usernames / emails exist; the
  error text is identical either way.
- `remember: false` → a browser-session cookie (no Max-Age) whose JWT expires in 24h; default /
  `true` → the 7-day cookie as before (`SessionService#attach(res, userId, remember)`).
- Frontend: one `LoginForm` for `/login`, the desktop side drawer and the phone card (see
  `frontend/CLAUDE.md`). Tests: `test/client-round-3.e2e-spec.ts`.

## 2026-11-01 Sliding session + expired-session prompt
- Production showed a seller unable to publish: their 7-day session expired at 06:22 with the tab
  open, the site kept showing them signed in, and ~25 "publish" presses got 401.
- `SessionService.renewIfAged` (called from `GET /auth/me`, which every page load makes): once a
  valid token has used a seventh of its life (1 day of 7 for "remember me", ~3.4h of 24h otherwise)
  it is re-issued with a full lifetime and the same remember choice (persistent `Max-Age` cookie vs
  browser-session cookie). Only a token `AuthGuard` already accepted is renewed; expired, forged
  and suspended/banned sessions are still 401/403 and get nothing.
- Frontend: any 401 outside `/auth/*` fires `SESSION_LOST_EVENT` (`lib/api.ts`); `lib/auth-modal.tsx`
  signs the user out locally and opens the sign-in window over the same page with a "session
  expired, your form is kept" note — no navigation, so a half-filled form survives.
- e2e: `test/auth.e2e-spec.ts` ("renews an aged session…").

## Session revocation (2026-11-28)
`users."sessionsValidAfter"` (migration `1784401000000-SessionRevocation`, `select: false`): `AuthGuard`
rejects (401) any token whose `iat` is before it. Set by a password reset (`resetPassword`,
`UsersService#setPasswordHash`) and by `POST /auth/logout-all` (Settings → "ყველა მოწყობილობიდან
გასვლა"), so a stolen session cookie stops working at once. Plain `POST /auth/logout` still only clears
this browser's cookie. E2E: `admin-auth` "password reset signs out every existing session" and
"log out on all devices".

## Turnstile bot check (2026-11-28)
`turnstile.ts`: `@RequireTurnstile(action)` (= `TurnstileGuard`) on `POST /auth/register` (`register`),
`/auth/login` (`login`) and `/auth/request-password-reset` (`password_reset`). The browser sends the
Cloudflare Turnstile token in the **`X-Turnstile-Token` header** (not the body — the DTOs stay as they
are); the guard asks Cloudflare's siteverify (5 s timeout, with the visitor's real IP) before the handler
runs. It runs after the global throttler, so a flood can't turn into a flood of siteverify calls.
- **On only when both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set** (read per request).
  `GET /auth/turnstile` → `{ siteKey }` (null when off; `@EdgeCache` LONG) is where the frontend gets the
  key, so the two sides can't disagree — a secret without a site key would lock everyone out.
  Dev, CI and the e2e suite run with it off.
- Refused (403 `Security check failed. Please try again.`): no header, a token over 2,048 chars, a
  token Cloudflare rejects (invalid / expired / already used), or one solved on another form (`action`
  mismatch). **Cloudflare unreachable (network error, timeout, 5xx) lets the request through, logged** —
  the site is served by Cloudflare anyway and the 5/min per-IP throttle still applies.
- Support tickets / live chat need an account, so they sit behind the registration check rather than
  their own widget.
- Frontend: `frontend/lib/turnstile.tsx` (`useTurnstile`). Test: `test/turnstile.e2e-spec.ts`
  (siteverify stubbed on `TurnstileService.prototype`, keys switched on through `process.env`).
- Widget: Cloudflare dashboard → Turnstile → "WaveHub" (hostnames `wavehubx.com`, `www.wavehubx.com`,
  mode Managed). Keys live only in the server's `.env`. Cloudflare's dummy keys
  (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`, always pass) work for a local try.
