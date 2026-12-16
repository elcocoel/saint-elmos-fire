// A small WebSocket server (RFC 6455) on Node's own http module, for a Fire bridge. Keep it as it is.
//
// It listens on a unix socket (best) or on 127.0.0.1, never another address. On the upgrade it refuses any request
// with an Origin header (no browsers: 403) and any request without `Authorization: Bearer <token>` (401), comparing
// the token in constant time. Then it carries one JSON-RPC message per text frame: masking, fragmentation, ping/pong
// and close. No dependency.

import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { Socket } from 'node:net';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 16 * 1024 * 1024;

export interface Peer {
  send(text: string): void;
  close(): void;
}

export interface Handlers {
  open(peer: Peer): void;
  message(peer: Peer, text: string): void;
  close(peer: Peer): void;
}

function sameToken(offered: string, expected: string): boolean {
  const a = createHash('sha256').update(offered).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function refuse(socket: Socket, status: number, text: string): void {
  const reason = status === 403 ? 'Forbidden' : 'Unauthorized';
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
}

function frame(opcode: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n])
    : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, payload]);
}

function accept(socket: Socket, head: Buffer, handlers: Handlers): void {
  let buffer = head;
  let pieces: Buffer[] = [];
  let open = true;
  const peer: Peer = {
    send(text) { if (open) socket.write(frame(0x1, Buffer.from(text, 'utf8'))); },
    close() { if (open) { open = false; socket.end(frame(0x8, Buffer.alloc(0))); } },
  };
  const finish = () => { if (open) open = false; handlers.close(peer); };
  socket.on('close', finish);
  socket.on('error', () => socket.destroy());
  const read = () => {
    while (buffer.length >= 2) {
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let at = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); at = 4; }
      else if (length === 127) { if (buffer.length < 10) return; length = Number(buffer.readBigUInt64BE(2)); at = 10; }
      if (!masked || length > MAX_MESSAGE) { socket.destroy(); return; } // a client's frames are always masked
      if (buffer.length < at + 4 + length) return;
      const mask = buffer.subarray(at, at + 4);
      const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buffer = buffer.subarray(at + 4 + length);
      if (opcode === 0x8) { peer.close(); socket.destroy(); return; }
      if (opcode === 0x9) { socket.write(frame(0xa, payload)); continue; }
      if (opcode === 0xa) continue;
      pieces.push(payload);
      if (!fin) continue;
      const whole = Buffer.concat(pieces);
      pieces = [];
      handlers.message(peer, whole.toString('utf8'));
    }
  };
  socket.on('data', (chunk: Buffer) => { buffer = Buffer.concat([buffer, chunk]); read(); });
  handlers.open(peer);
  read();
}

/** Listen on a unix socket path (made 0600) or on 127.0.0.1:<port> (0: any free port). Returns the URL for the live
 * file: ws+unix:<path> or ws://127.0.0.1:<port>. */
export function serve(where: { socketPath: string } | { port: number }, token: string, handlers: Handlers): Promise<{ url: string; close(): void }> {
  const server = http.createServer((_req, res) => { res.writeHead(426); res.end(); });
  server.on('upgrade', (req, socket: Socket, head: Buffer) => {
    if (req.headers.origin !== undefined) return refuse(socket, 403, 'Browsers may not connect.\n');
    if (!sameToken(req.headers.authorization ?? '', `Bearer ${token}`)) return refuse(socket, 401, 'A valid token is required.\n');
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string' || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket') return refuse(socket, 403, 'Not a WebSocket.\n');
    const answer = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${answer}\r\n\r\n`);
    accept(socket, head, handlers);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    if ('socketPath' in where) {
      const socketPath = where.socketPath;
      fs.rmSync(socketPath, { force: true });
      server.listen(socketPath, () => {
        fs.chmodSync(socketPath, 0o600);
        const ino = fs.statSync(socketPath).ino;
        // On close, remove only our own socket: another bridge may have bound this path since.
        resolve({ url: `ws+unix:${socketPath}`, close: () => {
          server.close();
          try { if (fs.statSync(socketPath).ino === ino) fs.rmSync(socketPath); } catch { /* gone */ }
        } });
      });
    } else {
      server.listen(where.port, '127.0.0.1', () => {
        const address = server.address();
        resolve({ url: `ws://127.0.0.1:${typeof address === 'object' && address ? address.port : where.port}`, close: () => server.close() });
      });
    }
  });
}
