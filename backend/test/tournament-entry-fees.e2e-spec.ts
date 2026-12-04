import { balanceOf, createApp, credit, E2eApp, makeAdmin, registerUser, TestUser } from './helpers';
import { assertConserved } from './flows';

// Paid tournament entry (owner 2026-12-04): the registrant pays the entry from their WaveCoin
// balance; teams registered before a fee owe it (pending until paid); refunds on withdraw / reject /
// delete; an unpaid team can't be verified.
describe('tournament entry fees (e2e)', () => {
  let ctx: E2eApp;
  let admin: TestUser;
  let gameId: string;
  const startDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const CONSENT = { ageConsent: true, rulesConsent: true };
  const SOLO = { inGameName: 'Player', inGameId: '51234567', discord: 'player_disc', ...CONSENT };

  beforeAll(async () => {
    ctx = await createApp();
    admin = await registerUser(ctx, 'feeadmin');
    await makeAdmin(ctx, admin);
    gameId = (await admin.client.get('/games')).body[0].id;
  });
  afterAll(async () => {
    await assertConserved(ctx);
    await ctx.close();
  });

  async function tournament(extra: Record<string, unknown>) {
    const t = await admin.client.post('/admin/tournaments', {
      gameId, name: `Fee Cup ${Date.now() % 100000}${Math.random().toString(36).slice(2, 5)}`, description: 'An e2e tournament with an entry fee.',
      prize: '100 GEL', status: 'open', startDate, maxPlayers: 16, ...extra,
    });
    expect(t.status).toBeLessThan(300);
    return t.body.id as string;
  }
  const roster = (name: string, users: TestUser[]) => ({
    name, discord: 'https://discord.gg/feeteam', ...CONSENT,
    players: users.map((u, i) => ({ player: u.username, inGameName: `${name}${i}`, inGameId: `5${i}00000${i}` })),
  });

  it('solo: pays fee from balance, refused without enough, refunded on withdraw', async () => {
    const id = await tournament({ entryFeeGel: 12.5 });
    expect((await admin.client.get(`/tournaments/${id}`)).body).toMatchObject({ entryFeeGel: 12.5, entryFeePer: 'player' });
    const poor = await registerUser(ctx, 'feepoor');
    await credit(ctx, poor, 5);
    const r = await poor.client.post(`/tournaments/${id}/register`, SOLO);
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('Insufficient WaveCoin balance for the entry fee');
    expect(await balanceOf(ctx, poor)).toBe(5);
    expect((await admin.client.get(`/admin/tournaments/${id}/teams`)).body).toHaveLength(0);

    const rich = await registerUser(ctx, 'feerich');
    await credit(ctx, rich, 20);
    expect((await rich.client.post(`/tournaments/${id}/register`, SOLO)).status).toBe(200);
    expect(await balanceOf(ctx, rich)).toBe(7.5);
    const mine = (await rich.client.get('/me/tournaments')).body.find((e: any) => e.tournament.id === id);
    expect(mine.team).toMatchObject({ status: 'verified', paymentStatus: 'paid', entryFeePaid: 12.5 });
    // Public team lists never show payment details.
    expect((await poor.client.get(`/tournaments/${id}/teams`)).body[0].paymentStatus).toBeUndefined();

    expect((await rich.client.post(`/tournaments/${id}/withdraw`)).status).toBe(200);
    expect(await balanceOf(ctx, rich)).toBe(20);
  });

  it('squad: captain pays fee × players; staff reject refunds it; an unpaid team cannot be verified', async () => {
    const id = await tournament({ teamSize: 2, entryFeeGel: 10, entryFeePer: 'player' });
    const [cap, mate] = await Promise.all([registerUser(ctx, 'feecap'), registerUser(ctx, 'feemate')]);
    await credit(ctx, cap, 25);
    const reg = await cap.client.post(`/tournaments/${id}/teams`, roster('Payers', [cap, mate]));
    expect(reg.status).toBe(201);
    expect(reg.body).toMatchObject({ status: 'pending', paymentStatus: 'paid', entryFeePaid: 20 });
    expect(await balanceOf(ctx, cap)).toBe(5);
    expect(await balanceOf(ctx, mate)).toBe(0);
    // The fee is fixed once a team paid.
    expect((await admin.client.post(`/admin/tournaments/${id}`, { entryFeeGel: 15 })).status).toBe(409);

    const rejected = await admin.client.post(`/admin/tournaments/${id}/teams/${reg.body.id}/status`, { status: 'rejected' });
    expect(rejected.status).toBeLessThan(300);
    expect(rejected.body.paymentStatus).toBe('refunded');
    expect(await balanceOf(ctx, cap)).toBe(25);
    // Brought back: owes the fee again, so it can't be verified until the captain pays.
    const back = await admin.client.post(`/admin/tournaments/${id}/teams/${reg.body.id}/status`, { status: 'pending' });
    expect(back.body.paymentStatus).toBe('unpaid');
    expect((await admin.client.post(`/admin/tournaments/${id}/teams/${reg.body.id}/status`, { status: 'verified' })).status).toBe(409);
    expect((await cap.client.get('/me/tournament-payments')).body).toEqual([
      expect.objectContaining({ tournamentId: id, teamId: reg.body.id, amountGel: 20 }),
    ]);
    expect((await mate.client.post(`/tournaments/${id}/teams/mine/pay`)).status).toBe(404); // only the captain pays
    expect((await cap.client.post(`/tournaments/${id}/teams/mine/pay`)).status).toBe(200);
    expect(await balanceOf(ctx, cap)).toBe(5);
    expect((await cap.client.post(`/tournaments/${id}/teams/mine/pay`)).status).toBe(409);
    expect((await admin.client.post(`/admin/tournaments/${id}/teams/${reg.body.id}/status`, { status: 'verified' })).status).toBeLessThan(300);
  });

  it('a fee added later: registered teams owe it (pending), pay later, deleting the tournament refunds', async () => {
    const id = await tournament({ teamSize: 2 });
    const [cap, mate] = await Promise.all([registerUser(ctx, 'latecap'), registerUser(ctx, 'latemate')]);
    const reg = await cap.client.post(`/tournaments/${id}/teams`, roster('Early', [cap, mate]));
    expect(reg.status).toBe(201);
    expect(reg.body.paymentStatus).toBe('not_required');
    expect((await admin.client.post(`/admin/tournaments/${id}/teams/${reg.body.id}/status`, { status: 'verified' })).status).toBeLessThan(300);

    // Staff set a flat team fee: the verified team goes back to pending until it pays.
    expect((await admin.client.post(`/admin/tournaments/${id}`, { entryFeeGel: 30, entryFeePer: 'team' })).status).toBeLessThan(300);
    const owed = (await admin.client.get(`/admin/tournaments/${id}/teams`)).body[0];
    expect(owed).toMatchObject({ status: 'pending', paymentStatus: 'unpaid' });
    expect((await cap.client.get('/me/tournament-payments')).body[0]).toMatchObject({ amountGel: 30, entryFeePer: 'team' });
    expect((await cap.client.post(`/tournaments/${id}/teams/mine/pay`)).status).toBe(403); // no balance
    await credit(ctx, cap, 30);
    const paid = await cap.client.post(`/tournaments/${id}/teams/mine/pay`);
    expect(paid.status).toBe(200);
    // It was verified before the fee existed, so paying verifies it again.
    expect(paid.body).toMatchObject({ status: 'verified', paymentStatus: 'paid', entryFeePaid: 30 });
    expect((await cap.client.get('/me/tournament-payments')).body).toEqual([]);
    expect(await balanceOf(ctx, cap)).toBe(0);

    expect((await admin.client.del(`/admin/tournaments/${id}`)).status).toBeLessThan(300);
    expect(await balanceOf(ctx, cap)).toBe(30);
  });
});
