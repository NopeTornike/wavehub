import { assertConserved, buyItem, clearHold } from './flows';
import { balanceOf, createApp, credit, E2eApp, makeAdmin, registerUser, TestUser } from './helpers';

describe('withdrawals + wallet balance (e2e)', () => {
  let ctx: E2eApp;
  let admin: TestUser;
  let seller: TestUser;
  let buyer: TestUser;
  const payout = { amountWaveCoin: 0, method: 'bank_transfer', accountHolderName: 'Test User', iban: 'GE29 NB00 0000 0101 9049 17', bankName: 'Bank of Georgia' };
  const withdraw = (u: TestUser, amount: number) => u.client.post('/withdrawals', { ...payout, amountWaveCoin: amount });

  beforeAll(async () => {
    ctx = await createApp();
    admin = await registerUser(ctx, 'wadmin');
    await makeAdmin(ctx, admin);
    seller = await registerUser(ctx, 'wseller');
    buyer = await registerUser(ctx, 'wbuyer');
    await credit(ctx, buyer, 10000);
    // Two completed 100-coin orders → 200 earned (the full price each — buyers pay the fee on top),
    // still inside the 7-day hold.
    await buyItem(ctx, seller, buyer, admin, 100, 'completed');
    await buyItem(ctx, seller, buyer, admin, 100, 'completed');
  });
  afterAll(async () => {
    await assertConserved(ctx);
    await ctx.close();
  });

  it('shows earnings as pending clearance and blocks withdrawal during the 7-day hold', async () => {
    const w = (await seller.client.get('/wallet/balance')).body;
    expect(w).toMatchObject({ walletBalance: 200, totalEarned: 200, pendingClearance: 200, availableToWithdraw: 0, pendingWithdrawal: 0, totalWithdrawn: 0 });
    expect((await withdraw(seller, 50)).status).toBe(403);
    expect(await balanceOf(ctx, seller)).toBe(200);
  });

  it('enforces the minimum (default 20, admin-configurable) and the available ceiling', async () => {
    await clearHold(ctx, seller);
    expect((await seller.client.get('/wallet/balance')).body.availableToWithdraw).toBe(200);
    expect((await withdraw(seller, 19)).status).toBe(403);
    expect((await withdraw(seller, 201)).status).toBe(403);
    expect((await withdraw(seller, 0)).status).toBe(400);
    expect((await withdraw(seller, -5)).status).toBe(400);

    // Only Super Admin may change the minimum; a raised minimum applies immediately.
    expect((await seller.client.post('/admin/platform-settings', { minWithdrawalWaveCoin: 100 })).status).toBe(403);
    expect((await admin.client.post('/admin/platform-settings', { minWithdrawalWaveCoin: 100 })).status).toBe(200);
    expect((await withdraw(seller, 50)).status).toBe(403);
    await admin.client.post('/admin/platform-settings', { minWithdrawalWaveCoin: 20 });
    expect(await balanceOf(ctx, seller)).toBe(200);
  });

  it('a request holds funds immediately, updates every balance figure, and cannot be re-spent', async () => {
    const res = await withdraw(seller, 60);
    expect(res.status).toBeLessThan(300);
    expect(res.body.status).toBe('pending');
    const w = (await seller.client.get('/wallet/balance')).body;
    expect(w.walletBalance).toBe(140);
    expect(w.pendingWithdrawal).toBe(60);
    expect(w.totalWithdrawn).toBe(0);
    // The 60 already left; only 140 of the 200 cleared earnings remain withdrawable.
    expect(w.availableToWithdraw).toBe(140);
    const tx = (await seller.client.get('/wallet/transactions')).body;
    expect(tx.find((t: any) => t.type === 'withdrawal' && t.amountWaveCoin === -60)).toBeDefined();
    await assertConserved(ctx);
  });

  it('cannot withdraw the same cleared earnings twice using unrelated balance (topped-up coins)', async () => {
    const rich = await registerUser(ctx, 'wrich');
    await credit(ctx, rich, 1000); // spendable top-up money, not earnings
    // Sell to `buyer` so `rich` has exactly 100 cleared earnings on top of 1000 top-up.
    await buyItem(ctx, rich, buyer, admin, 100, 'completed');
    await clearHold(ctx, rich);
    expect((await rich.client.get('/wallet/balance')).body.availableToWithdraw).toBe(100);

    expect((await withdraw(rich, 100)).status).toBeLessThan(300);
    // Earnings are exhausted: nothing more may be withdrawn even though balance is still 1000.
    expect((await rich.client.get('/wallet/balance')).body.availableToWithdraw).toBe(0);
    expect((await withdraw(rich, 100)).status).toBe(403);
    expect(await balanceOf(ctx, rich)).toBe(1000);
  });

  it('admin queue and processing are Super-Admin-only; rejecting needs a note and returns the funds', async () => {
    const pending = (await admin.client.get('/withdrawals/pending')).body;
    const mine = pending.find((p: any) => p.sellerId === seller.id);
    expect(mine.iban).toBe('GE29NB0000000101904917');
    expect((await seller.client.get('/withdrawals/pending')).status).toBe(403);
    const lead = await registerUser(ctx, 'wlead');
    await makeAdmin(ctx, lead, 'operation_lead');
    expect((await lead.client.get('/withdrawals/pending')).status).toBe(403);
    expect((await lead.client.post(`/withdrawals/${mine.id}/process`, { status: 'completed' })).status).toBe(403);

    expect((await admin.client.post(`/withdrawals/${mine.id}/process`, { status: 'rejected' })).status).toBe(400); // note required
    const before = await balanceOf(ctx, seller);
    const rejected = await admin.client.post(`/withdrawals/${mine.id}/process`, { status: 'rejected', note: 'IBAN invalid' });
    expect(rejected.status).toBe(200);
    expect(await balanceOf(ctx, seller)).toBe(before + 60);
    const w = (await seller.client.get('/wallet/balance')).body;
    expect(w.pendingWithdrawal).toBe(0);
    expect(w.availableToWithdraw).toBe(200);
    // Terminal: cannot be processed or re-rejected (which would credit twice).
    expect((await admin.client.post(`/withdrawals/${mine.id}/process`, { status: 'rejected', note: 'again' })).status).toBe(409);
    expect(await balanceOf(ctx, seller)).toBe(before + 60);
    expect(JSON.stringify((await seller.client.get('/notifications')).body)).toContain('withdrawal_status_changed');
  });

  it('pending → processing → completed counts as withdrawn and never returns funds', async () => {
    const req = (await withdraw(seller, 40)).body;
    const before = await balanceOf(ctx, seller);
    expect((await admin.client.post(`/withdrawals/${req.id}/process`, { status: 'processing' })).status).toBe(200);
    expect((await seller.client.post(`/withdrawals/${req.id}/cancel`)).status).toBe(409); // too late to cancel
    // Round 10: a bank transfer can't be completed without the bank's transaction number.
    expect((await admin.client.post(`/withdrawals/${req.id}/process`, { status: 'completed' })).status).toBe(400);
    expect((await admin.client.post(`/withdrawals/${req.id}/process`, { status: 'completed', bankTransactionRef: 'BOG-TX-4411' })).status).toBe(200);
    const history = (await admin.client.get('/withdrawals/history')).body;
    const row = history.find((h: any) => h.id === req.id);
    expect(row).toMatchObject({ status: 'completed', bankTransactionRef: 'BOG-TX-4411', iban: 'GE29NB0000000101904917', bankName: 'Bank of Georgia', accountHolderName: 'Test User', identityStatusAtRequest: 'unverified' });
    expect(row.processedByUsername).toBe(admin.username);
    expect((await seller.client.get('/withdrawals/history')).status).toBe(403);
    // The seller's own list masks the IBAN.
    const mineRow = (await seller.client.get('/withdrawals/mine')).body.find((m: any) => m.id === req.id);
    expect(mineRow.iban).toBe('GE29 •••• 4917');
    expect(await balanceOf(ctx, seller)).toBe(before);
    const w = (await seller.client.get('/wallet/balance')).body;
    expect(w.totalWithdrawn).toBe(40);
    expect(w.pendingWithdrawal).toBe(0);
    expect((await admin.client.post(`/withdrawals/${req.id}/process`, { status: 'rejected', note: 'too late' })).status).toBe(409);
    const audit = await ctx.dataSource.query(`SELECT 1 FROM audit_logs WHERE action = 'withdrawal.process'`);
    expect(audit.length).toBeGreaterThanOrEqual(3);
  });

  it('pending → completed directly (paid by hand from the list, owner 2026-11-22)', async () => {
    const req = (await withdraw(seller, 20)).body;
    const before = await balanceOf(ctx, seller);
    expect((await admin.client.post(`/withdrawals/${req.id}/process`, { status: 'completed', bankTransactionRef: 'BOG-TX-4412' })).status).toBe(200);
    expect(await balanceOf(ctx, seller)).toBe(before);
    expect((await admin.client.post(`/withdrawals/${req.id}/process`, { status: 'completed' })).status).toBe(409);
  });

  it('round 10: bank transfers need holder name, a valid IBAN and the bank name', async () => {
    const base = { amountWaveCoin: 20, method: 'bank_transfer' };
    expect((await seller.client.post('/withdrawals', { ...base, iban: 'GE29NB0000000101904917', bankName: 'BOG' })).status).toBe(400);
    expect((await seller.client.post('/withdrawals', { ...base, accountHolderName: 'Test User', iban: 'GE29NB0000000101904918', bankName: 'BOG' })).status).toBe(400);
    expect((await seller.client.post('/withdrawals', { ...base, accountHolderName: 'Test User', iban: 'GE29NB0000000101904917' })).status).toBe(400);
  });

  it('seller cancel of a pending request returns funds once, and only the owner may cancel', async () => {
    const req = (await withdraw(seller, 30)).body;
    const other = await registerUser(ctx, 'wother');
    expect((await other.client.post(`/withdrawals/${req.id}/cancel`)).status).toBe(403);
    const before = await balanceOf(ctx, seller);
    expect((await seller.client.post(`/withdrawals/${req.id}/cancel`)).status).toBe(200);
    expect(await balanceOf(ctx, seller)).toBe(before + 30);
    expect((await seller.client.post(`/withdrawals/${req.id}/cancel`)).status).toBe(409);
    expect(await balanceOf(ctx, seller)).toBe(before + 30);
  });
});
