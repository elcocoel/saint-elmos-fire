// A small WebSocket client (RFC 6455) on Node's own http module, for the Fire check.
//
// AHP's TypeScript client takes any transport with send/recv/close. Its own WebSocketTransport needs the global
// WebSocket, which in Node can't open a unix socket or set an Authorization header, and both are how a Fire
// bridge is reached (contract.json → transport). So the check brings this one: no dependency, text frames only
// out, every frame kind in, masking, fragmentation, ping/pong and close.

import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { Socket } from 'node:net';
import type { AhpTransport, JsonRpcMessage, TransportFrame } from '@microsoft/agent-host-protocol/client';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export interface Target {
  readonly socketPath?: string;
  readonly host?: string;
  readonly port?: number;
  readonly path: string;
}

export function parseUrl(url: string): Target {
  if (url.startsWith('ws+unix:')) {
    const rest = url.slice('ws+unix:'.length);
    const [socketPath, path] = rest.split(':', 2);
    if (!socketPath.startsWith('/')) throw new Error('a ws+unix: URL names an absolute socket path');
    return { socketPath, path: path || '/' };
  }
  const m = /^ws:\/\/127\.0\.0\.1:(\d{1,5})(\/.*)?$/.exec(url);
  if (!m) throw new Error(`only ws+unix: and ws://127.0.0.1 are allowed, not ${url}`);
  return { host: '127.0.0.1', port: Number(m[1]), path: m[2] || '/' };
}

export class Refused extends Error {
  constructor(readonly status: number) {
    super(`the bridge refused the connection (HTTP ${status})`);
  }
}

export interface ConnectOptions {
  readonly token?: string;
  readonly origin?: string;
  readonly timeoutMs?: number;
}

export function openSocket(url: string, options: ConnectOptions = {}): Promise<WsTransport> {
  const target = parseUrl(url);
  const key = randomBytes(16).toString('base64');
  const headers: Record<string, string> = {
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key,
    Host: target.socketPath ? 'localhost' : `127.0.0.1:${target.port}`,
  };
  if (options.token !== undefined) headers.Authorization = `Bearer ${options.token}`;
  if (options.origin !== undefined) headers.Origin = options.origin;
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: target.socketPath, host: target.host, port: target.port, path: target.path, headers,
      timeout: options.timeoutMs ?? 10_000,
    });
    req.on('upgrade', (res, socket, head) => {
      const accept = createHash('sha1').update(key + GUID).digest('base64');
      if (res.statusCode !== 101 || res.headers['sec-websocket-accept'] !== accept) {
        socket.destroy();
        reject(new Refused(res.statusCode ?? 0));
        return;
      }
      resolve(new WsTransport(socket as Socket, head));
    });
    req.on('response', res => {
      res.resume();
      reject(new Refused(res.statusCode ?? 0));
    });
    req.on('timeout', () => req.destroy(new Error('the bridge did not answer the upgrade in time')));
    req.on('error', reject);
    req.end();
  });
}

export class WsTransport implements AhpTransport {
  private buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode = 0;
  private readonly inbox: (TransportFrame | null)[] = [];
  private waiters: { resolve(v: TransportFrame | null): void; reject(e: Error): void }[] = [];
  private closed = false;
  private failure: Error | null = null;

  constructor(private readonly socket: Socket, head: Buffer) {
    socket.setNoDelay(true);
    socket.on('data', chunk => this.onData(chunk));
    socket.on('close', () => this.finish(null));
    socket.on('error', err => this.finish(err));
    if (head.length) this.onData(head);
  }

  send(message: JsonRpcMessage | string): void {
    if (this.closed) throw new Error('the connection is closed');
    const text = typeof message === 'string' ? message : JSON.stringify(message);
    this.writeFrame(0x1, Buffer.from(text, 'utf8'));
  }

  recv(): Promise<TransportFrame | null> {
    const next = this.inbox.shift();
    if (next !== undefined) return Promise.resolve(next);
    if (this.failure) return Promise.reject(this.failure);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  close(): void {
    if (this.closed) return;
    try {
      this.writeFrame(0x8, Buffer.from([0x03, 0xe8]));
    } catch { /* already gone */ }
    this.socket.end();
    this.finish(null);
  }

  /** Drop the connection without a close frame (the check's "connection lost"). */
  destroy(): void {
    this.socket.destroy();
    this.finish(null);
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    const mask = randomBytes(4);
    let header: Buffer;
    if (payload.length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode; header[1] = 0x80 | 126; header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const fin = (this.buffer[0] & 0x80) !== 0;
      const opcode = this.buffer[0] & 0x0f;
      const masked = (this.buffer[1] & 0x80) !== 0;
      let length = this.buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2); offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2)); offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + length) return;
      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + length);
      if (masked) {
        const key = this.buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ key[i & 3]));
      }
      this.buffer = this.buffer.subarray(offset + maskLen + length);
      this.onFrame(fin, opcode, Buffer.from(payload));
    }
  }

  private onFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 0x9) { this.writeFrame(0xa, payload); return; }
    if (opcode === 0xa) return;
    if (opcode === 0x8) { this.close(); return; }
    if (opcode === 0x1 || opcode === 0x2) { this.fragmentOpcode = opcode; this.fragments = [payload]; }
    else if (opcode === 0x0) this.fragments.push(payload);
    else return;
    if (!fin) return;
    const data = Buffer.concat(this.fragments);
    this.fragments = [];
    const frame: TransportFrame = this.fragmentOpcode === 0x1
      ? { kind: 'text', text: data.toString('utf8') }
      : { kind: 'binary', data: new Uint8Array(data) };
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(frame); else this.inbox.push(frame);
  }

  private finish(error: Error | null): void {
    if (this.closed) return;
    this.closed = true;
    if (error) this.failure = error;
    for (const w of this.waiters.splice(0)) error ? w.reject(error) : w.resolve(null);
    if (!error) this.inbox.push(null);
  }
}
