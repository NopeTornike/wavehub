import { createApp, E2eApp, registerUser, TestUser } from './helpers';
import { SiteverifyResult, TURNSTILE_FAILED, TurnstileService } from '../src/auth/turnstile';

// Cloudflare Turnstile on register / login / password-reset (src/auth/turnstile.ts). Cloudflare's
// siteverify call is stubbed like EmailService; the keys are switched on per test via process.env
// (read per request, no production seam needed).
describe('Turnstile bot check (e2e)', () => {
  let ctx: E2eApp;
  let user: TestUser;
  const originalSiteverify = TurnstileService.prototype.siteverify;
  let verdict: SiteverifyResult | null;
  let calls: { token: string; ip: string | undefined }[];
  let ipCounter = 1;

  const on = () => {
    process.env.TURNSTILE_SITE_KEY = '0x4AAAAAAAtestsitekey';
    process.env.TURNSTILE_SECRET_KEY = '0x4AAAAAAAtestsecret';
  };
  const off = () => {
    delete process.env.TURNSTILE_SITE_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
  };

  // A fresh IP per call so the 5/min auth throttle never interferes.
  const post = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`${ctx.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': `10.250.${ipCounter >> 8}.${ipCounter++ & 255}`,
        ...(token !== undefined ? { 'x-turnstile-token': token } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  beforeAll(async () => {
    ctx = await createApp();
    user = await registerUser(ctx, 'turnstile');
    TurnstileService.prototype.siteverify = async (token: string, ip: string | undefined) => {
      calls.push({ token, ip });
      return verdict;
    };
  });
  beforeEach(() => {
    verdict = { success: true, action: 'login' };
    calls = [];
    off();
  });
  afterAll(async () => {
    TurnstileService.prototype.siteverify = originalSiteverify;
    off();
    await ctx.close();
  });

  const login = (token?: string) => post('/auth/login', { username: user.username, password: 'E2ePassw0rd!' }, token);

  it('is off without keys: no site key published, forms work without a token', async () => {
    const res = await fetch(`${ctx.baseUrl}/auth/turnstile`);
    expect(await res.json()).toEqual({ siteKey: null });
    expect((await login()).status).toBe(200);
    // A secret alone (no site key for the browser) must not lock everyone out.
    process.env.TURNSTILE_SECRET_KEY = 'secret-only';
    expect((await login()).status).toBe(200);
    expect(calls).toHaveLength(0);
  });

  it('publishes the site key (edge-cacheable) once both keys are set', async () => {
    on();
    const res = await fetch(`${ctx.baseUrl}/auth/turnstile`);
    expect(await res.json()).toEqual({ siteKey: '0x4AAAAAAAtestsitekey' });
    expect(res.headers.get('cache-control')).toContain('s-maxage=60');
  });

  it('login: no token, an over-long token, a refused token or another form’s token → 403', async () => {
    on();
    const missing = await login();
    expect(missing.status).toBe(403);
    expect(missing.body.message).toBe(TURNSTILE_FAILED);
    expect((await login('x'.repeat(2049))).status).toBe(403);
    expect(calls).toHaveLength(0); // rejected without asking Cloudflare

    verdict = { success: false, 'error-codes': ['invalid-input-response'] };
    expect((await login('bad-token')).status).toBe(403);
    verdict = { success: true, action: 'register' };
    expect((await login('register-token')).status).toBe(403);
  });

  it('login: a valid token passes, Cloudflare gets the real visitor IP; unreachable Cloudflare fails open', async () => {
    on();
    const ok = await login('good-token');
    expect(ok.status).toBe(200);
    expect(calls[0].token).toBe('good-token');
    expect(calls[0].ip).toMatch(/^10\.250\./);
    // Wrong password still reaches the handler (guard passed) and gets its own 401.
    expect((await post('/auth/login', { username: user.username, password: 'nope-Wrong1' }, 'good-token')).status).toBe(401);

    verdict = null;
    expect((await login('any-token')).status).toBe(200);
  });

  it('register: refused without a token (no account created), works with one', async () => {
    on();
    const username = `ts${Date.now().toString(36)}`;
    const body = { username, email: `${username}@example.com`, firstName: 'Turn', lastName: 'Stile', password: 'E2ePassw0rd!', dateOfBirth: '1995-06-15', acceptTerms: true };
    expect((await post('/auth/register', body)).status).toBe(403);
    const [{ count }] = await ctx.dataSource.query(`SELECT count(*)::int AS count FROM users WHERE username = $1`, [username]);
    expect(count).toBe(0);
    verdict = { success: true, action: 'register' };
    expect((await post('/auth/register', body, 'reg-token')).status).toBe(201);
  });

  it('password-reset request: refused without a token, works with one', async () => {
    on();
    expect((await post('/auth/request-password-reset', { email: `${user.username}@example.com` })).status).toBe(403);
    verdict = { success: true, action: 'password_reset' };
    expect((await post('/auth/request-password-reset', { email: `${user.username}@example.com` }, 'reset-token')).status).toBe(200);
  });
});
