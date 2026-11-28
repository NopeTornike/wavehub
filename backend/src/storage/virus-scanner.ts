import { Injectable, Logger } from '@nestjs/common';
import { createConnection } from 'net';

// ClamAV virus scanning of every upload (2026-11-28; the source spec asks for it on chat/dispute
// files). `StorageService.save()` streams each accepted file to the `clamav` compose service (clamd,
// TCP 3310) with clamd's INSTREAM command before writing it anywhere. Off when `CLAMAV_HOST` is unset
// (local dev, CI, the e2e suite). What happens on each verdict is decided in storage.service.ts.

export type ScanResult =
  | { status: 'clean' }
  | { status: 'infected'; signature: string }
  | { status: 'unavailable'; reason: string };

const CHUNK_BYTES = 64 * 1024;
const SCAN_TIMEOUT_MS = 30_000;

export function clamavTarget(): { host: string; port: number } | null {
  const host = process.env.CLAMAV_HOST?.trim();
  if (!host) return null;
  const port = Number(process.env.CLAMAV_PORT || 3310);
  return { host, port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 3310 };
}

/** clamd's one-line answer: `stream: OK`, `stream: <signature> FOUND`, or `<message> ERROR`. */
export function parseClamdReply(raw: string): ScanResult {
  const line = raw.replace(/\0/g, '').trim();
  if (line === 'stream: OK') return { status: 'clean' };
  const found = /^stream: (.+) FOUND$/.exec(line);
  if (found) return { status: 'infected', signature: found[1] };
  return { status: 'unavailable', reason: line ? line.slice(0, 160) : 'empty reply' };
}

/**
 * INSTREAM protocol: `zINSTREAM\0`, then chunks of <4-byte big-endian length><bytes>, then a zero
 * length. Never throws — a connection problem, a timeout or a clamd error is `unavailable`.
 */
export function clamdScan(buffer: Buffer, host: string, port: number, timeoutMs = SCAN_TIMEOUT_MS): Promise<ScanResult> {
  return new Promise((resolve) => {
    let reply = '';
    let settled = false;
    const socket = createConnection({ host, port });
    const finish = (result: ScanResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => finish({ status: 'unavailable', reason: 'timeout' }));
    socket.on('error', (err: NodeJS.ErrnoException) => finish({ status: 'unavailable', reason: err.code ?? err.name }));
    socket.on('data', (data: Buffer) => {
      reply += data.toString('utf8');
      if (reply.includes('\0')) finish(parseClamdReply(reply));
    });
    socket.on('end', () => finish(parseClamdReply(reply)));
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      for (let offset = 0; offset < buffer.length; offset += CHUNK_BYTES) {
        const chunk = buffer.subarray(offset, offset + CHUNK_BYTES);
        const length = Buffer.alloc(4);
        length.writeUInt32BE(chunk.length, 0);
        socket.write(length);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
  });
}

@Injectable()
export class VirusScanner {
  private readonly logger = new Logger('VirusScanner');

  /** null = scanning is switched off (no CLAMAV_HOST). */
  async scan(buffer: Buffer): Promise<ScanResult | null> {
    const target = clamavTarget();
    if (!target) return null;
    const result = await clamdScan(buffer, target.host, target.port);
    if (result.status === 'unavailable') this.logger.warn(`clamd unavailable: ${result.reason}`);
    return result;
  }
}
