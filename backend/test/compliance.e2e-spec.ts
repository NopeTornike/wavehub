import { Client, createApp, registerUser, makeAdmin, credit, publishItemListing, type E2eApp, type TestUser } from './helpers';
import { assertConserved } from './flows';

// Round 10 (owner, 2026-11-28): stored consents, date of birth, 18+ paid tournaments, seller type.
describe('compliance (round 10)', () => {
  let ctx: E2eApp;
  let admin: TestUser;
  let seller: TestUser;
  let buyer: TestUser;

  beforeAll(async () => {
    ctx = await createApp();
    admin = await registerUser(ctx, 'cadmin');
    await makeAdmin(ctx, admin);
    seller = await registerUser(ctx, 'cseller');
    buyer = await registerUser(ctx, 'cbuyer');
  });
  afterAll(async () => {
    await assertConserved(ctx);
    await ctx.close();
  });

  const consents = async (user: TestUser, kind?: string) =>
    ctx.dataSource.query(`SELECT * FROM consent_records WHERE "userId" = $1 ${kind ? 'AND kind = $2' : ''} ORDER BY "createdAt"`, kind ? [user.id, kind] : [user.id]);

  it('registration with DOB + terms stores the profile and two consent rows', async () => {
    const status = (await buyer.client.get('/compliance/me')).body;
    expect(status).toMatchObject({ dateOfBirth: '1995-06-15', needsUpdate: false });
    const rows = await consents(buyer);
    expect(rows.map((r: any) => r.kind).sort()).toEqual(['profile_accuracy', 'terms']);
    expect(rows[0].version).toBeTruthy();
  });

  it('an existing user without a DOB must complete it; DOB can be set once only', async () => {
    const old = await registerUser(ctx, 'cold');
    await ctx.dataSource.query(`UPDATE users SET "dateOfBirth" = NULL, "termsVersion" = NULL WHERE id = $1`, [old.id]);
    expect((await old.client.get('/compliance/me')).body.needsUpdate).toBe(true);
    expect((await old.client.post('/compliance/me', { dateOfBirth: '1999-01-01', acceptTerms: true })).status).toBe(400);
    expect((await old.client.post('/compliance/me', { dateOfBirth: '2020-01-01', acceptTerms: true, confirmAccuracy: true })).status).toBe(400);
    expect((await old.client.post('/compliance/me', { dateOfBirth: '1999-01-01', acceptTerms: true, confirmAccuracy: true })).status).toBe(200);
    expect((await old.client.get('/compliance/me')).body.needsUpdate).toBe(false);
    expect((await old.client.post('/compliance/me', { dateOfBirth: '1990-01-01', acceptTerms: true, confirmAccuracy: true })).status).toBe(403);
    const history = (await old.client.get('/compliance/me/consents')).body;
    expect(history.length).toBeGreaterThanOrEqual(2);
    // Staff can read it; a regular user can't read someone else's.
    expect((await admin.client.get(`/admin/users/${old.id}/consents`)).status).toBe(200);
    expect((await buyer.client.get(`/admin/users/${old.id}/consents`)).status).toBe(403);
  });

  it('publishing needs the seller consent; purchase and receipt need theirs, each stored with the ids', async () => {
    const cats = await seller.client.get('/categories');
    const games = await seller.client.get('/games');
    const draft = {
      type: 'item', categoryId: cats.body[0].id, gameId: games.body[0].id, title: 'Consent test item',
      description: 'An end-to-end test item listing, long enough to satisfy the 50 character minimum.',
      priceWaveCoin: 10, stockQuantity: 5, isUnique: false, resaleRightsAttested: true,
    };
    expect((await seller.client.postRaw('/listings', draft)).status).toBe(400);
    const listingId = await publishItemListing(ctx, seller, admin, 10);
    const sellerRows = await consents(seller, 'seller_listing');
    expect(sellerRows.some((r: any) => r.listingId === listingId)).toBe(true);

    await credit(ctx, buyer, 100);
    expect((await buyer.client.postRaw('/orders', { listingId })).status).toBe(400);
    expect((await buyer.client.postRaw('/orders', { listingId, deliveryConsent: false })).status).toBe(400);
    const order = await buyer.client.post('/orders', { listingId });
    expect(order.status).toBe(201);
    expect((await consents(buyer, 'digital_delivery')).some((r: any) => r.orderId === order.body.id)).toBe(true);

    await seller.client.post(`/orders/${order.body.id}/start`);
    await seller.client.post(`/orders/${order.body.id}/deliver`);
    expect((await buyer.client.postRaw(`/orders/${order.body.id}/accept`)).status).toBe(400);
    expect((await buyer.client.post(`/orders/${order.body.id}/accept`)).status).toBeLessThan(300);
    expect((await consents(buyer, 'order_receipt')).some((r: any) => r.orderId === order.body.id)).toBe(true);
  });

  it('paid tournaments need both ticks and every player 18+; free ones need neither', async () => {
    const games = await admin.client.get('/games');
    const start = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const base = { gameId: games.body[0].id, description: 'A small compliance test tournament.', prize: '100 WC', status: 'open', startDate: start };
    const paid = await admin.client.post('/admin/tournaments', { ...base, name: 'Paid Solo', maxPlayers: 8, details: { entryFee: '10 GEL' } });
    const free = await admin.client.post('/admin/tournaments', { ...base, name: 'Free Solo', maxPlayers: 8, details: { entryFee: 'უფასო' } });
    expect(paid.status).toBeLessThan(300);
    const solo = { inGameName: 'Player', inGameId: '51234567', discord: 'player_disc' };

    const adult = await registerUser(ctx, 'tadult');
    const minor = await registerUser(ctx, 'tminor');
    await ctx.dataSource.query(`UPDATE users SET "dateOfBirth" = '2012-01-01' WHERE id = $1`, [minor.id]);

    expect((await minor.client.post(`/tournaments/${free.body.id}/register`, solo)).status).toBe(200);
    expect((await adult.client.post(`/tournaments/${paid.body.id}/register`, solo)).status).toBe(400);
    expect((await adult.client.post(`/tournaments/${paid.body.id}/register`, { ...solo, ageConsent: true })).status).toBe(400);
    expect((await minor.client.post(`/tournaments/${paid.body.id}/register`, { ...solo, ageConsent: true, rulesConsent: true })).status).toBe(403);
    expect((await adult.client.post(`/tournaments/${paid.body.id}/register`, { ...solo, ageConsent: true, rulesConsent: true })).status).toBe(200);
    const rows = await ctx.dataSource.query(`SELECT kind FROM consent_records WHERE "userId" = $1 AND "tournamentId" = $2`, [adult.id, paid.body.id]);
    expect(rows.map((r: any) => r.kind).sort()).toEqual(['tournament_age', 'tournament_rules']);

    // Team: one minor teammate blocks the whole team.
    const team = await admin.client.post('/admin/tournaments', { ...base, name: 'Paid Duo', maxPlayers: 8, teamSize: 2, details: { entryFee: '5₾' } });
    const captain = await registerUser(ctx, 'tcapt');
    const body = (mate: TestUser) => ({
      name: 'Consent Duo', discord: 'duo_disc', ageConsent: true, rulesConsent: true,
      players: [
        { player: captain.username, inGameName: 'Cap', inGameId: '1111111' },
        { player: mate.username, inGameName: 'Mate', inGameId: '2222222' },
      ],
    });
    expect((await captain.client.post(`/tournaments/${team.body.id}/teams`, body(minor))).status).toBe(403);
    expect((await captain.client.post(`/tournaments/${team.body.id}/teams`, body(adult))).status).toBeLessThan(300);
    const teamRows = await ctx.dataSource.query(`SELECT DISTINCT "userId" FROM consent_records WHERE "tournamentId" = $1`, [team.body.id]);
    expect(teamRows.length).toBe(2);
  });

  it('staff set the seller type; the product page shows it; the change is audited', async () => {
    const listingId = await publishItemListing(ctx, seller, admin, 12);
    expect((await new Client(ctx.baseUrl).get(`/listings/${listingId}`)).body.seller).toMatchObject({ sellerType: 'private', sellerTypeVerified: false });
    expect((await buyer.client.post(`/admin/users/${seller.id}/compliance`, { sellerType: 'business', reason: 'docs checked' })).status).toBe(403);
    expect((await admin.client.post(`/admin/users/${seller.id}/compliance`, { sellerType: 'business' })).status).toBe(400);
    const set = await admin.client.post(`/admin/users/${seller.id}/compliance`, { sellerType: 'business', sellerTypeVerified: true, identityStatus: 'verified', reason: 'company docs checked' });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ sellerType: 'business', sellerTypeVerified: true, identityStatus: 'verified' });
    expect((await new Client(ctx.baseUrl).get(`/listings/${listingId}`)).body.seller).toMatchObject({ sellerType: 'business', sellerTypeVerified: true });
    const audit = await ctx.dataSource.query(`SELECT metadata FROM audit_logs WHERE action = 'user.set_compliance' AND "entityId" = $1`, [seller.id]);
    expect(audit[0].metadata.reason).toBe('company docs checked');
  });
});
