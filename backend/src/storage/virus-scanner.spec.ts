import { AddressInfo, createServer, Server, Socket } from 'net';
import { clamdScan, parseClamdReply } from './virus-scanner';

// A fake clamd speaking the INSTREAM protocol: reassembles the chunks and answers FOUND when the
// bytes contain the EICAR marker, OK otherwise.
function fakeClamd(onFile?: (bytes: Buffer) => void, behaviour: 'answer' | 'silent' = 'answer'): Promise<Server> {
  const server = createServer((socket: Socket) => {
    let buf = Buffer.alloc(0);
    let commandSeen = false;
    const parts: Buffer[] = [];
    socket.on('data', (data: Buffer) => {
      buf = Buffer.concat([buf, data]);
      if (!commandSeen) {
        const end = buf.indexOf(0);
        if (end < 0) return;
        expect(buf.subarray(0, end).toString()).toBe('zINSTREAM');
        buf = buf.subarray(end + 1);
        commandSeen = true;
      }
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          const file = Buffer.concat(parts);
          onFile?.(file);
          if (behaviour === 'silent') return;
          socket.end(file.includes('EICAR-MARKER') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
          return;
        }
        if (buf.length < 4 + len) return;
        parts.push(buf.subarray(4, 4 + len));
        buf = buf.subarray(4 + len);
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;

describe('parseClamdReply', () => {
  it('reads clamd verdicts', () => {
    expect(parseClamdReply('stream: OK\0')).toEqual({ status: 'clean' });
    expect(parseClamdReply('stream: Win.Test.EICAR_HDB-1 FOUND\0')).toEqual({ status: 'infected', signature: 'Win.Test.EICAR_HDB-1' });
    expect(parseClamdReply('INSTREAM size limit exceeded. ERROR\0')).toEqual({ status: 'unavailable', reason: 'INSTREAM size limit exceeded. ERROR' });
    expect(parseClamdReply('')).toEqual({ status: 'unavailable', reason: 'empty reply' });
  });
});

describe('clamdScan (INSTREAM)', () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

  it('streams a multi-chunk file intact and returns clean', async () => {
    let received: Buffer | undefined;
    server = await fakeClamd((bytes) => (received = bytes));
    const file = Buffer.alloc(200 * 1024 + 7, 0xab); // 4 chunks of 64 KiB
    expect(await clamdScan(file, '127.0.0.1', portOf(server))).toEqual({ status: 'clean' });
    expect(received?.equals(file)).toBe(true);
  });

  it('reports the signature of an infected file', async () => {
    server = await fakeClamd();
    expect(await clamdScan(Buffer.from('%PDF-1.7 EICAR-MARKER'), '127.0.0.1', portOf(server))).toEqual({
      status: 'infected',
      signature: 'Eicar-Test-Signature',
    });
  });

  it('is unavailable (never throws) when clamd is down or silent', async () => {
    server = await fakeClamd(undefined, 'silent');
    expect(await clamdScan(Buffer.from('x'), '127.0.0.1', portOf(server), 200)).toEqual({ status: 'unavailable', reason: 'timeout' });
    const closed = await fakeClamd();
    const port = portOf(closed);
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    expect(await clamdScan(Buffer.from('x'), '127.0.0.1', port)).toEqual({ status: 'unavailable', reason: 'ECONNREFUSED' });
  });
});
