import { Client, createApp, E2eApp, makeAdmin, registerUser, TestUser } from './helpers';

// Home page CMS (owner 2026-12-04): service picture cards (texts, link, colour, image, wide, hide,
// order) and home section switches — content roles only, audited, safe links, byte-checked images.
describe('home page CMS (e2e)', () => {
  let ctx: E2eApp;
  let superAdmin: TestUser;
  let mainAdmin: TestUser;
  let ops: TestUser;
  let visitor: Client;
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

  beforeAll(async () => {
    ctx = await createApp();
    superAdmin = await registerUser(ctx, 'hcsuper');
    await makeAdmin(ctx, superAdmin);
    mainAdmin = await registerUser(ctx, 'hcmain');
    await makeAdmin(ctx, mainAdmin, 'main_administrator');
    ops = await registerUser(ctx, 'hcops');
    await makeAdmin(ctx, ops, 'marketplace_coaching_ops_manager');
    visitor = new Client(ctx.baseUrl);
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('the migration seeds today’s seven cards and every section visible', async () => {
    const res = await visitor.get('/home/layout');
    expect(res.status).toBe(200);
    const titles = res.body.cards.map((c: { title: string }) => c.title);
    expect(titles).toEqual(expect.arrayContaining(['Marketplace', 'Tournaments', 'Coaching', 'Rewards', 'Team Finder', 'CS2 SKINS', 'Individual Services']));
    const rewards = res.body.cards.find((c: { title: string }) => c.title === 'Rewards');
    expect(rewards).toMatchObject({ art: 'chest', imageUrl: null, requiresFeature: 'rewardsHub', tone: 'gold' });
    expect(res.body.cards.find((c: { title: string }) => c.title === 'CS2 SKINS')).toMatchObject({ wide: true, imageUrl: '/assets/sell/cs2-skins-card.jpg' });
    expect(res.body.hiddenSections).toEqual([]);
    // The public shape carries no admin-only fields.
    expect(res.body.cards[0]).not.toHaveProperty('visible');
    expect(res.body.cards[0]).not.toHaveProperty('sortOrder');
  });

  it('only content roles manage the cards; links and fields are validated', async () => {
    expect((await visitor.get('/admin/home')).status).toBe(401);
    expect((await ops.client.get('/admin/home')).status).toBe(403);
    expect((await ops.client.post('/admin/home/cards', { title: 'X', linkUrl: '/x' })).status).toBe(403);
    expect((await mainAdmin.client.get('/admin/home')).status).toBe(200);
    expect((await mainAdmin.client.post('/admin/home/cards', { title: 'Bad', linkUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await mainAdmin.client.post('/admin/home/cards', { title: 'Bad', linkUrl: '//evil.example' })).status).toBe(400);
    expect((await mainAdmin.client.post('/admin/home/cards', { title: '', linkUrl: '/x' })).status).toBe(400);
    expect((await mainAdmin.client.post('/admin/home/cards', { title: 'Bad', linkUrl: '/x', tone: 'red' })).status).toBe(400);
    expect((await mainAdmin.client.post('/admin/home/cards', { title: 'Bad', linkUrl: '/x', requiresFeature: 'nope' })).status).toBe(400);
  });

  it('create → edit → image → hide → reorder → delete, each audited', async () => {
    const created = await mainAdmin.client.post('/admin/home/cards', { title: ' Steam Keys ', subtitle: 'Games • Keys', linkUrl: '/steam-keys', tone: 'cyan' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ title: 'Steam Keys', subtitle: 'Games • Keys', tone: 'cyan', wide: false, visible: true, imageUrl: null });
    const id = created.body.id as string;
    expect((await visitor.get('/home/layout')).body.cards.map((c: { id: string }) => c.id)).toContain(id);

    const edited = await superAdmin.client.patch(`/admin/home/cards/${id}`, { title: 'Steam', wide: true, linkUrl: 'https://wavehubx.com/steam-keys' });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ title: 'Steam', wide: true, linkUrl: 'https://wavehubx.com/steam-keys' });

    // Not an image → refused; a real PNG is stored and served.
    expect((await mainAdmin.client.upload(`/admin/home/cards/${id}/image`, Buffer.from('<html>hi</html>'), 'x.png', 'image/png')).status).toBe(415);
    const withImage = await mainAdmin.client.upload(`/admin/home/cards/${id}/image`, PNG, 'card.png', 'image/png');
    expect(withImage.status).toBe(200);
    expect(withImage.body.imageUrl).toMatch(/\/uploads\/[0-9a-f-]{36}\.png$/);
    const cleared = await mainAdmin.client.request('DELETE', `/admin/home/cards/${id}/image`);
    expect(cleared.status).toBe(200);
    expect(cleared.body.imageUrl).toBeNull();

    expect((await mainAdmin.client.patch(`/admin/home/cards/${id}`, { visible: false })).body.visible).toBe(false);
    expect((await visitor.get('/home/layout')).body.cards.map((c: { id: string }) => c.id)).not.toContain(id);
    expect((await mainAdmin.client.get('/admin/home')).body.cards.map((c: { id: string }) => c.id)).toContain(id);

    // Reorder: every card once; our card first.
    const all = (await mainAdmin.client.get('/admin/home')).body.cards.map((c: { id: string }) => c.id) as string[];
    expect((await mainAdmin.client.post('/admin/home/cards/order', { ids: all.slice(1) })).status).toBe(400);
    expect((await mainAdmin.client.post('/admin/home/cards/order', { ids: [id, id, ...all.filter((x) => x !== id)].slice(0, all.length) })).status).toBe(400);
    const reordered = await mainAdmin.client.post('/admin/home/cards/order', { ids: [id, ...all.filter((x) => x !== id)] });
    expect(reordered.status).toBe(200);
    expect(reordered.body[0].id).toBe(id);
    // Restore the seeded order for other specs.
    expect((await mainAdmin.client.post('/admin/home/cards/order', { ids: all })).status).toBe(200);

    expect((await mainAdmin.client.request('DELETE', `/admin/home/cards/${id}`)).status).toBe(200);
    expect((await mainAdmin.client.request('DELETE', `/admin/home/cards/${id}`)).status).toBe(404);

    const actions = (await ctx.dataSource.query(`SELECT action FROM audit_logs WHERE "entityType" = 'home_card' AND "entityId" = $1`, [id])).map((r: { action: string }) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['home_card.create', 'home_card.update', 'home_card.set_image', 'home_card.clear_image', 'home_card.delete']));
  });

  it('sections can be hidden and shown again', async () => {
    expect((await ops.client.post('/admin/home/sections', { sections: [{ key: 'faq', visible: false }] })).status).toBe(403);
    expect((await mainAdmin.client.post('/admin/home/sections', { sections: [{ key: 'nope', visible: false }] })).status).toBe(400);
    const res = await mainAdmin.client.post('/admin/home/sections', { sections: [{ key: 'faq', visible: false }, { key: 'steam', visible: false }] });
    expect(res.status).toBe(200);
    expect(res.body.find((s: { key: string }) => s.key === 'faq').visible).toBe(false);
    expect((await visitor.get('/home/layout')).body.hiddenSections.sort()).toEqual(['faq', 'steam']);
    await mainAdmin.client.post('/admin/home/sections', { sections: [{ key: 'faq', visible: true }, { key: 'steam', visible: true }] });
    expect((await visitor.get('/home/layout')).body.hiddenSections).toEqual([]);
    expect(await ctx.dataSource.query(`SELECT 1 FROM audit_logs WHERE action = 'home_section.update'`)).not.toHaveLength(0);
  });
});
