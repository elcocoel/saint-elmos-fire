// The AHP host core of a Fire bridge, on AHP's own reducers (@microsoft/agent-host-protocol 1.1.0, MIT).
// Keep it as it is; your app's mapping lives in bridge.ts.
//
// What it does, the same way for every bridge:
// - the handshake: `ping` before anything, `initialize` with AHP's version negotiation (the profile's 1.0.0
//   baseline) and the saint-elmo/1.0 profile in the result's _meta;
// - state: every channel's state is the reduction of the host's own actions through AHP's reducers, so a snapshot
//   always equals what a client builds from the actions; serverSeq rises by one per action;
// - a replay buffer for `reconnect`, and fresh snapshots past it;
// - the session catalogue: `listSessions` and the root/session* notifications;
// - the registry: a fresh token at every start, the live file (0600) written on start and removed on stop.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chatReducer, rootReducer, sessionReducer } from '@microsoft/agent-host-protocol';
import { serve, type Peer } from './ws-server.ts';

export const ROOT = 'ahp-root://';
export const Errors = {
  invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603,
  unsupportedVersion: -32005, notFound: -32008,
} as const;
const SPEAKS = ['1.1.0'];
const BASELINES = ['1.0.0'];
const REPLAY_LIMIT = 4096;

export class RpcError extends Error {
  code: number;
  data: unknown;
  constructor(code: number, message: string, data?: unknown) { super(message); this.code = code; this.data = data; }
}

export interface Conn {
  peer: Peer;
  clientId: string;
  initialized: boolean;
  subscriptions: Set<string>;
}

type Json = any;
export type DispatchHandler = (conn: Conn, channel: string, action: Json, clientSeq: number) => void | Promise<void>;
export type RequestHandler = (conn: Conn, params: Json) => Json | Promise<Json>;

// AHP's version negotiation (types/version/registry.ts): the highest offered version caret-compatible with a baseline.
function parse(v: unknown): [number, number, number] {
  const m = typeof v === 'string' ? /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(v) : null;
  if (!m) throw new RpcError(Errors.invalidParams, `Invalid protocol version: ${JSON.stringify(v)}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function cmp(a: number[], b: number[]): number { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; }
export function negotiate(offered: unknown[]): string | null {
  const bases = BASELINES.map(parse);
  let best: string | null = null;
  for (const v of offered) {
    const p = parse(v);
    const ok = bases.some(b => p[0] === b[0] && (p[0] > 0 || p[1] === b[1]) && (p[0] > 0 || p[1] > 0 || p[2] === b[2]) && cmp(p, b) >= 0);
    if (ok && (best === null || cmp(p, parse(best)) > 0)) best = v as string;
  }
  return best;
}

/** A page a server asked for that the user is through with: its request says when, in whichever turn it stands. */
function pageFinished(state: Json, action: Json): Json {
  const marked = (turn: Json) => ({ ...turn, responseParts: (turn.responseParts ?? []).map((part: Json) =>
    (part.kind === 'inputRequest' && part.request.id === action.requestId
      ? { ...part, request: { ...part.request, _meta: { ...(part.request._meta ?? {}), 'saint-elmo/completedAt': action.completedAt } } }
      : part)) });
  return { ...state, turns: (state.turns ?? []).map(marked), ...(state.activeTurn ? { activeTurn: marked(state.activeTurn) } : {}) };
}

function reduce(channel: string, state: Json, action: Json): Json {
  const type = String(action?.type ?? '');
  if (type === 'x-saint-elmo/queue') return { ...state, _meta: { ...(state._meta ?? {}), 'saint-elmo/queue': action.queue } };
  if (type === 'x-saint-elmo/pageFinished') return pageFinished(state, action);
  if (type.startsWith('x-')) return state;
  const noLog = () => {};
  if (channel === ROOT) return rootReducer(state, action, noLog);
  if (channel.startsWith('ahp-session:')) return sessionReducer(state, action, noLog);
  if (channel.startsWith('ahp-chat:')) return chatReducer(state, action, noLog);
  return state;
}

export class Host {
  states = new Map<string, Json>([[ROOT, { agents: [] }]]);
  sessions = new Map<string, Json>();
  requests = new Map<string, RequestHandler>();
  onDispatch: DispatchHandler | null = null;
  serverSeq = 0;
  private replay: Json[] = [];
  private conns = new Set<Conn>();
  private token: string;
  private serverInfo: Json;
  private profile: Json;

  constructor(options: { token: string; serverInfo: Json; profile: Json }) {
    this.token = options.token;
    this.serverInfo = options.serverInfo;
    this.profile = options.profile;
  }

  serve(where: { socketPath: string } | { port: number }) {
    return serve(where, this.token, {
      open: peer => { this.conns.add({ peer, clientId: '', initialized: false, subscriptions: new Set() }); },
      close: peer => { for (const c of this.conns) if (c.peer === peer) this.conns.delete(c); },
      message: (peer, text) => {
        const conn = [...this.conns].find(c => c.peer === peer);
        if (conn) void this.receive(conn, text);
      },
    });
  }

  // ── messages ─────────────────────────────────────────────────────────────

  private async receive(conn: Conn, text: string): Promise<void> {
    let message: Json;
    try { message = JSON.parse(text); } catch {
      return conn.peer.send(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
    }
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      if (message && 'id' in message && ('result' in message || 'error' in message)) return;
      return conn.peer.send(JSON.stringify({ jsonrpc: '2.0', id: message?.id ?? null, error: { code: Errors.invalidRequest, message: 'Invalid Request' } }));
    }
    const params = message.params && typeof message.params === 'object' ? message.params : {};
    if (!('id' in message)) return this.notification(conn, message.method, params);
    try {
      if (!conn.initialized && !['ping', 'initialize', 'reconnect'].includes(message.method)) throw new RpcError(Errors.invalidRequest, 'Send initialize first.');
      const result = await this.request(conn, message.method, params);
      conn.peer.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: result ?? {} }));
    } catch (err) {
      const e = err instanceof RpcError ? err : new RpcError(Errors.internal, 'Internal error');
      if (!(err instanceof RpcError)) console.error(`request ${message.method} failed:`, err);
      conn.peer.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) } }));
    }
  }

  private async request(conn: Conn, method: string, params: Json): Promise<Json> {
    if (method === 'ping') return {};
    if (method === 'initialize') return this.initialize(conn, params);
    if (method === 'reconnect') return this.reconnect(conn, params);
    if (method === 'subscribe') {
      if (!this.states.has(params.channel)) throw new RpcError(Errors.notFound, `No such channel: ${params.channel}`);
      conn.subscriptions.add(params.channel);
      return { snapshot: this.snapshot(params.channel) };
    }
    if (method === 'listSessions' && !this.requests.has('listSessions')) return { items: [...this.sessions.values()] };
    const handler = this.requests.get(method);
    if (!handler) {
      if (method.startsWith('x-saint-elmo/')) throw new RpcError(Errors.methodNotFound, `${method} is not offered`, { kind: 'saint-elmo/notOffered' });
      throw new RpcError(Errors.methodNotFound, `Method not found: ${method}`);
    }
    return handler(conn, params);
  }

  private async notification(conn: Conn, method: string, params: Json): Promise<void> {
    if (!conn.initialized) return;
    if (method === 'unsubscribe') { conn.subscriptions.delete(params.channel); return; }
    if (method !== 'dispatchAction') return;
    const { channel, action, clientSeq } = params;
    if (!this.states.has(channel) || !action || typeof action !== 'object') return; // AHP: silently ignored
    if (!this.onDispatch) return this.reject(conn, channel, action, clientSeq, 'This host takes no client actions.');
    try { await this.onDispatch(conn, channel, action, clientSeq); } catch (err) {
      console.error(`client action ${action.type} failed:`, err);
      this.reject(conn, channel, action, clientSeq, 'The host could not apply this action.');
    }
  }

  private initialize(conn: Conn, params: Json): Json {
    if (!Array.isArray(params.protocolVersions) || typeof params.clientId !== 'string') throw new RpcError(Errors.invalidParams, 'initialize needs protocolVersions and clientId.');
    const version = negotiate(params.protocolVersions);
    if (version === null) throw new RpcError(Errors.unsupportedVersion, 'Unsupported protocol version', { supportedVersions: SPEAKS });
    conn.clientId = params.clientId;
    conn.initialized = true;
    const snapshots = [];
    for (const channel of params.initialSubscriptions ?? []) {
      if (this.states.has(channel)) { conn.subscriptions.add(channel); snapshots.push(this.snapshot(channel)); }
    }
    return { protocolVersion: version, serverSeq: this.serverSeq, serverInfo: this.serverInfo, environment: { pathStyle: 'posix' },
      snapshots, _meta: { 'saint-elmo/profile': this.profile } };
  }

  private reconnect(conn: Conn, params: Json): Json {
    const last = params.lastSeenServerSeq;
    if (!Number.isInteger(last) || !Array.isArray(params.subscriptions) || typeof params.clientId !== 'string') {
      throw new RpcError(Errors.invalidParams, 'reconnect needs clientId, lastSeenServerSeq and subscriptions.');
    }
    conn.clientId = params.clientId;
    conn.initialized = true;
    const known = params.subscriptions.filter((c: string) => this.states.has(c));
    const missing = params.subscriptions.filter((c: string) => !this.states.has(c));
    conn.subscriptions = new Set(known);
    const oldest = this.replay.length ? this.replay[0].serverSeq : this.serverSeq + 1;
    if (last >= this.serverSeq || oldest <= last + 1) {
      return { type: 'replay', actions: this.replay.filter(e => e.serverSeq > last && conn.subscriptions.has(e.channel)), missing };
    }
    return { type: 'snapshot', snapshots: known.map((c: string) => this.snapshot(c)), missing };
  }

  private snapshot(channel: string): Json {
    return { resource: channel, state: this.states.get(channel), fromSeq: this.serverSeq };
  }

  // ── what a bridge calls ─────────────────────────────────────────────────

  addChannel(channel: string, state: Json): void { this.states.set(channel, state); }

  /** One action: reduced into the channel's state, given the next serverSeq, kept for replay, sent to subscribers. */
  emit(channel: string, action: Json, origin?: Json): Json {
    this.states.set(channel, reduce(channel, this.states.get(channel), action));
    const envelope: Json = { channel, action, serverSeq: ++this.serverSeq, ...(origin ? { origin } : {}) };
    this.keep(envelope);
    return envelope;
  }

  /** A client action the bridge took: echoed with its origin, exactly once. */
  accept(conn: Conn, channel: string, action: Json, clientSeq: number): Json {
    return this.emit(channel, action, { clientId: conn.clientId, clientSeq });
  }

  /** A client action the bridge refused: echoed with a rejectionReason, state unchanged. */
  reject(conn: Conn, channel: string, action: Json, clientSeq: number, reason: string): void {
    this.keep({ channel, action, serverSeq: ++this.serverSeq, origin: { clientId: conn.clientId, clientSeq }, rejectionReason: reason });
  }

  private keep(envelope: Json): void {
    this.replay.push(envelope);
    if (this.replay.length > REPLAY_LIMIT) this.replay.shift();
    this.broadcast(envelope.channel, { jsonrpc: '2.0', method: 'action', params: envelope });
  }

  private broadcast(channel: string, message: Json): void {
    const text = JSON.stringify(message);
    for (const conn of this.conns) if (conn.subscriptions.has(channel)) conn.peer.send(text);
  }

  addSession(summary: Json): void {
    this.sessions.set(summary.resource, summary);
    this.emit(ROOT, { type: 'root/activeSessionsChanged', activeSessions: this.sessions.size });
    this.broadcast(ROOT, { jsonrpc: '2.0', method: 'root/sessionAdded', params: { channel: ROOT, summary } });
  }

  removeChannel(channel: string): void {
    this.states.delete(channel);
    for (const conn of this.conns) conn.subscriptions.delete(channel);
  }

  removeSession(resource: string): void {
    if (!this.sessions.delete(resource)) return;
    this.emit(ROOT, { type: 'root/activeSessionsChanged', activeSessions: this.sessions.size });
    this.broadcast(ROOT, { jsonrpc: '2.0', method: 'root/sessionRemoved', params: { channel: ROOT, session: resource } });
  }

  updateSession(resource: string, changes: Json): void {
    const summary = this.sessions.get(resource);
    if (!summary) return;
    const merged = { ...summary, ...changes, ...(changes._meta ? { _meta: { ...(summary._meta ?? {}), ...changes._meta } } : {}) };
    if (JSON.stringify(merged) === JSON.stringify(summary)) return;
    this.sessions.set(resource, merged);
    this.broadcast(ROOT, { jsonrpc: '2.0', method: 'root/sessionSummaryChanged', params: { channel: ROOT, session: resource, changes } });
  }
}

// ── the registry, from the bridge's side ─────────────────────────────────────

/** SAINT_ELMO_HOMES (Fire and the check set it); run by hand from <Fire folder>/bridges/<id>/, the homes folder
 * beside it; else ~/.fire/homes. */
export function homesDir(): string {
  if (process.env.SAINT_ELMO_HOMES) return process.env.SAINT_ELMO_HOMES;
  const beside = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'homes');
  return fs.existsSync(beside) ? beside : path.join(os.homedir(), '.fire', 'homes');
}

export function newToken(): string { return randomBytes(32).toString('hex'); }

function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; } }

export function liveFile(homes: string, id: string): string { return path.join(homes, `${id}.live.json`); }

/** A bridge removes its own stale live file (from a crash) when it starts. */
export function clearStaleLive(homes: string, id: string): void {
  try {
    const live = JSON.parse(fs.readFileSync(liveFile(homes, id), 'utf8'));
    if (!alive(Number(live.pid)) || live.pid === process.pid) fs.rmSync(liveFile(homes, id), { force: true });
  } catch { fs.rmSync(liveFile(homes, id), { force: true }); }
}

/** The socket: in the registry folder, or in a short owner-only folder when that path is too long (macOS: 103 bytes). */
export function socketPath(homes: string, id: string): string {
  const candidate = path.join(homes, `${id}.sock`);
  if (Buffer.byteLength(candidate) <= 103) return candidate;
  for (const base of [process.env.TMPDIR || '/tmp', '/tmp']) {
    const folder = path.join(base, `fire-${process.getuid?.() ?? 0}-${id}`);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.chmodSync(folder, 0o700);
    const p = path.join(folder, `${id}.sock`);
    if (Buffer.byteLength(p) <= 103) return p;
  }
  throw new Error('no socket path short enough');
}

export function writeLive(homes: string, id: string, live: { url: string; token: string; homeVersion: string | null }): void {
  fs.mkdirSync(homes, { recursive: true, mode: 0o700 });
  const file = liveFile(homes, id);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...live, pid: process.pid, startedAt: new Date().toISOString(), bridgeVersion: '0.1.0' }, null, 1) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function removeLive(homes: string, id: string): void {
  try { if (JSON.parse(fs.readFileSync(liveFile(homes, id), 'utf8')).pid === process.pid) fs.rmSync(liveFile(homes, id)); } catch { /* gone */ }
}
