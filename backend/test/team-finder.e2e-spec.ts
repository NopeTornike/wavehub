import { FaceitService } from '../src/team-finder/faceit.service';
import { createApp, E2eApp, makeAdmin, registerUser, TestUser } from './helpers';

// CS2 Team Finder (owner 2026-11-22): profile + FACEIT check, auto-matching (1 AWP / 1 IGL / 3 RIFLE),
// teams, invites / requests, one team per account, Discord only for teammates, team chat, and
// registering a full team into a 5v5 tournament.
describe('team finder (e2e)', () => {
  let ctx: E2eApp;
  let admin: TestUser;
  const originalLookup = FaceitService.prototype.lookup;
  const steam = () => `7656119${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
  const profile = (role: string, level: number, nick: string, extra: Record<string, unknown> = {}) => ({
    role,
    hours: 1000 + level * 300,
    faceitUrl: `https://www.faceit.com/en/players/${nick}`,
    faceitLevel: level,
    steamId64: steam(),
    discord: nick.toLowerCase(),
    ...extra,
  });

  beforeAll(async () => {
    ctx = await createApp();
    admin = await registerUser(ctx, 'tfadmin');
    await makeAdmin(ctx, admin);
  });
  afterAll(async () => {
    FaceitService.prototype.lookup = originalLookup;
    delete process.env.FACEIT_API_KEY;
    await ctx.close();
  });

  it('profile: validation, no FACEIT key = chosen level, not verified', async () => {
    delete process.env.FACEIT_API_KEY;
    const u = await registerUser(ctx, 'tfp');
    expect((await u.client.post('/team-finder/profile', profile('sniper', 5, 'x'))).status).toBe(400);
    expect((await u.client.post('/team-finder/profile', { ...profile('awp', 5, 'Nick1'), faceitUrl: 'https://evil.com/players/x' })).status).toBe(400);
    expect((await u.client.post('/team-finder/profile', { ...profile('awp', 5, 'Nick1'), steamId64: '123' })).status).toBe(400);
    const res = await u.client.post('/team-finder/profile', profile('awp', 7, `Nick${u.username.slice(-5)}`));
    expect(res.status).toBe(200);
    expect(res.body.profile).toMatchObject({ role: 'awp', faceitLevel: 7, faceitElo: null, faceitVerified: false });
    expect(res.body.faceitAvailable).toBe(false);
    // The same Steam account can't be used twice.
    const other = await registerUser(ctx, 'tfp');
    expect((await other.client.post('/team-finder/profile', { ...profile('igl', 4, 'Other'), steamId64: res.body.profile.steamId64 })).status).toBe(409);
  });

  it('FACEIT check: real level + ELO, wrong Steam account or unknown nickname is a 400', async () => {
    process.env.FACEIT_API_KEY = 'test-key';
    const sid = steam();
    FaceitService.prototype.lookup = async (nickname: string) =>
      nickname === 'Ghost404'
        ? { status: 'not_found' as const }
        : { status: 'found' as const, player: { playerId: 'fp-1', nickname, steamId64: sid, level: 9, elo: 1988 } };
    const u = await registerUser(ctx, 'tff');
    expect((await u.client.post('/team-finder/profile', profile('rifle', 3, 'Ghost404'))).status).toBe(400);
    expect((await u.client.post('/team-finder/profile', profile('rifle', 3, 'RealOne'))).status).toBe(400); // other Steam id
    const ok = await u.client.post('/team-finder/profile', profile('rifle', 3, 'RealOne', { steamId64: sid }));
    expect(ok.status).toBe(200);
    expect(ok.body.profile).toMatchObject({ faceitLevel: 9, faceitElo: 1988, faceitVerified: true });
    expect(ok.body.faceitAvailable).toBe(true);
    FaceitService.prototype.lookup = originalLookup;
    delete process.env.FACEIT_API_KEY;
  });

  it('auto-match squad → invites → accept; roles capped; Discord only for teammates; one team per account', async () => {
    const stamp = Date.now().toString(36).slice(-4);
    const make = async (role: string, level: number, name: string) => {
      const u = await registerUser(ctx, 'tfm');
      expect((await u.client.post('/team-finder/profile', profile(role, level, `${name}${stamp}`))).status).toBe(200);
      return u;
    };
    const awp = await make('awp', 8, 'Awp');
    const igl = await make('igl', 8, 'Igl');
    const r1 = await make('rifle', 8, 'RifA');
    const r2 = await make('rifle', 9, 'RifB');
    const r3 = await make('rifle', 7, 'RifC');
    const farRifle = await make('rifle', 1, 'RifZ');

    // Public stats count them.
    const stats = (await awp.client.get('/team-finder/stats')).body;
    expect(stats.activePlayers).toBeGreaterThanOrEqual(6);

    const players = (await awp.client.get('/team-finder/players?role=rifle')).body as Array<{ userId: string; discord?: string }>;
    expect(players.some((p) => p.userId === r1.id)).toBe(true);
    expect(players.every((p) => p.discord === undefined)).toBe(true);
    expect(JSON.stringify(players)).not.toContain('steamId64');

    const s = await awp.client.post('/team-finder/match', {});
    expect(s.status).toBe(200);
    expect(s.body.kind).toBe('squad');
    const squad = s.body.players as Array<{ userId: string; role: string }>;
    expect(squad.map((p) => p.role).sort()).toEqual(['awp', 'igl', 'rifle', 'rifle', 'rifle']);
    expect(squad.some((p) => p.userId === farRifle.id)).toBe(false); // the closest riflers win

    const created = await awp.client.post('/team-finder/match/squad', { name: `Squad ${stamp}`, userIds: [igl.id, r1.id, r2.id, r3.id] });
    expect(created.status).toBe(200);
    expect(created.body.team).toMatchObject({ name: `Squad ${stamp}`, members: [{ userId: awp.id, isCaptain: true }] });
    expect(created.body.sent).toHaveLength(4);

    // The invited players accept; the 4th rifler can't (only 3 rifle slots exist).
    for (const u of [igl, r1, r2, r3]) {
      const me = (await u.client.get('/team-finder/me')).body;
      expect(me.invites).toHaveLength(1);
      expect((await u.client.post(`/team-finder/invites/${me.invites[0].id}/accept`)).status).toBe(200);
    }
    const team = (await awp.client.get('/team-finder/me')).body.team;
    expect(team.members).toHaveLength(5);
    expect(team.openRoles).toEqual([]);
    expect(team.members.every((m: { discord?: string }) => typeof m.discord === 'string')).toBe(true);
    // An outsider sees the team without Discord.
    const outside = (await farRifle.client.get(`/team-finder/teams/${team.id}`)).body;
    expect(outside.members.every((m: { discord?: string }) => m.discord === undefined)).toBe(true);
    // Full team: not listed as recruiting, invites refused.
    expect(((await farRifle.client.get('/team-finder/teams')).body as Array<{ id: string }>).some((t) => t.id === team.id)).toBe(false);
    expect((await awp.client.post('/team-finder/team/invite', { userId: farRifle.id })).status).toBe(409);
    // Someone already on a team can't create another.
    expect((await r1.client.post('/team-finder/team', { name: `Other ${stamp}` })).status).toBe(409);

    // Team chat: members only.
    expect((await r2.client.post('/team-finder/team/messages', { body: 'gl hf' })).status).toBe(200);
    expect(((await awp.client.get('/team-finder/team/messages')).body as Array<{ body: string }>).map((m) => m.body)).toContain('gl hf');
    expect((await farRifle.client.get('/team-finder/team/messages')).status).toBe(404);

    // Register the full team into a 5v5 CS2 tournament (captain only).
    const games = (await admin.client.get('/games')).body as Array<{ id: string; slug: string }>;
    const cs2 = games.find((g) => g.slug === 'cs2') ?? games[0];
    const t = await admin.client.post('/admin/tournaments', {
      gameId: cs2.id, name: `TF Cup ${stamp}`, description: 'Team Finder e2e.', prize: '10 GEL', status: 'open',
      startDate: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), maxPlayers: 20, teamSize: 5, format: 'versus',
    });
    expect(t.status).toBe(201);
    expect((await r1.client.post('/team-finder/team/register', { tournamentId: t.body.id })).status).toBe(403);
    const reg = await awp.client.post('/team-finder/team/register', { tournamentId: t.body.id });
    expect(reg.status).toBe(200);
    expect(reg.body.players).toHaveLength(5);
    expect(reg.body.name).toBe(`Squad ${stamp}`);

    // Leaving: the captain hands the team over to the longest-standing member.
    expect((await awp.client.post('/team-finder/team/leave')).status).toBe(200);
    const after = (await igl.client.get('/team-finder/me')).body.team;
    expect(after.members).toHaveLength(4);
    expect(after.captainUsername).toBe(igl.username);
    expect(after.openRoles).toEqual(['awp']);
  });

  it('join requests: a free slot for your role, captain accepts; a request + invite pair joins at once', async () => {
    const stamp = Date.now().toString(36).slice(-4);
    const cap = await registerUser(ctx, 'tfr');
    await cap.client.post('/team-finder/profile', profile('igl', 6, `Cap${stamp}`));
    const created = await cap.client.post('/team-finder/team', { name: `Req ${stamp}`, tag: 'REQ', levelMin: 5, levelMax: 8, trainingTime: '20:00 – 01:00' });
    expect(created.status).toBe(200);
    expect(created.body.team).toMatchObject({ tag: 'REQ', levelMin: 5, levelMax: 8, openRoles: ['awp', 'rifle', 'rifle', 'rifle'] });
    expect((await cap.client.post('/team-finder/team', { name: `Req ${stamp}` })).status).toBe(409); // already on a team

    const igl2 = await registerUser(ctx, 'tfr');
    await igl2.client.post('/team-finder/profile', profile('igl', 6, `Igl${stamp}`));
    expect((await igl2.client.post(`/team-finder/teams/${created.body.team.id}/request`)).status).toBe(409); // no IGL slot

    const awp = await registerUser(ctx, 'tfr');
    await awp.client.post('/team-finder/profile', profile('awp', 6, `Awp${stamp}`));
    const sug = (await awp.client.post('/team-finder/match', {})).body;
    expect(sug.kind).toBe('team');
    expect(sug.team.id).toBe(created.body.team.id);
    expect((await awp.client.post(`/team-finder/teams/${created.body.team.id}/request`)).status).toBe(200);
    const reqs = (await cap.client.get('/team-finder/me')).body.requests;
    expect(reqs).toHaveLength(1);
    expect((await awp.client.post(`/team-finder/invites/${reqs[0].id}/accept`)).status).toBe(403); // not the captain
    expect((await cap.client.post(`/team-finder/invites/${reqs[0].id}/accept`)).status).toBe(200);
    expect((await cap.client.get('/team-finder/me')).body.team.members).toHaveLength(2);

    // Rifler asks, captain invites the same rifler → joined without another step.
    const rif = await registerUser(ctx, 'tfr');
    await rif.client.post('/team-finder/profile', profile('rifle', 6, `Rif${stamp}`));
    await rif.client.post(`/team-finder/teams/${created.body.team.id}/request`);
    expect((await cap.client.post('/team-finder/team/invite', { userId: rif.id })).status).toBe(200);
    expect((await rif.client.get('/team-finder/me')).body.team?.id).toBe(created.body.team.id);

    // Kick, and a non-captain can't edit.
    expect((await rif.client.post('/team-finder/team/update', { name: 'Hijack' })).status).toBe(403);
    expect((await cap.client.post('/team-finder/team/kick', { userId: rif.id })).status).toBe(200);
    expect((await rif.client.get('/team-finder/me')).body.team).toBeNull();
  });
});
