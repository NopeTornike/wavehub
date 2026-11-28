import { createApp, E2eApp, registerUser, TestUser } from './helpers';
import { ScanResult, VirusScanner } from '../src/storage/virus-scanner';

// ClamAV on every upload (src/storage/virus-scanner.ts, StorageService.save). The clamd round trip is
// stubbed on VirusScanner.prototype like EmailService; the protocol itself is unit-tested.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-but-sniffable')]);
const PDF = Buffer.from('%PDF-1.7 evidence');

describe('virus scanning of uploads (e2e)', () => {
  let ctx: E2eApp;
  let user: TestUser;
  let ticketId: string;
  const original = VirusScanner.prototype.scan;
  let verdict: ScanResult | null;
  let scanned = 0;

  beforeAll(async () => {
    ctx = await createApp();
    user = await registerUser(ctx, 'vscan');
    const ticket = await user.client.post('/tickets', { subject: 'Scan test', category: 'other', description: 'files' });
    ticketId = ticket.body.id;
    VirusScanner.prototype.scan = async () => {
      scanned++;
      return verdict;
    };
  });
  afterAll(async () => {
    VirusScanner.prototype.scan = original;
    await ctx.close();
  });

  const attach = (bytes: Buffer, name: string, mime: string) => user.client.upload(`/tickets/mine/${ticketId}/attachment`, bytes, name, mime);
  const fileCount = async () => (await user.client.get(`/tickets/mine/${ticketId}`)).body.messages.filter((m: { fileUrl?: string }) => m.fileUrl).length;

  it('clean files are stored (and every upload is scanned)', async () => {
    verdict = { status: 'clean' };
    const before = scanned;
    expect((await attach(PDF, 'a.pdf', 'application/pdf')).status).toBe(200);
    expect(scanned).toBe(before + 1);
  });

  it('an infected file is refused with 422 and never stored', async () => {
    verdict = { status: 'infected', signature: 'Eicar-Test-Signature' };
    const before = await fileCount();
    for (const [bytes, name, mime] of [[PDF, 'bad.pdf', 'application/pdf'], [PNG, 'bad.png', 'image/png']] as const) {
      const res = await attach(bytes, name, mime);
      expect(res.status).toBe(422);
      expect(res.body.message).toBe('This file was flagged by the virus scanner and was not uploaded');
    }
    expect(await fileCount()).toBe(before);
  });

  it('scanner down: documents wait (503), photos still go through', async () => {
    verdict = { status: 'unavailable', reason: 'ECONNREFUSED' };
    expect((await attach(PDF, 'later.pdf', 'application/pdf')).status).toBe(503);
    expect((await attach(PNG, 'photo.png', 'image/png')).status).toBe(200);
  });

  it('a disguised file is still refused by the type sniff before any scan', async () => {
    verdict = { status: 'clean' };
    const before = scanned;
    expect((await attach(Buffer.from('<html>x</html>'), 'x.pdf', 'application/pdf')).status).toBe(415);
    expect(scanned).toBe(before);
  });
});
