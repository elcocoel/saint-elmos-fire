// One connection from the check to a bridge, on AHP's own TypeScript client: every action envelope and catalogue
// notification is recorded with its arrival time, every subscribed channel is mirrored through AHP's own reducers,
// and serverSeq is watched. Nothing here trusts the bridge's own code: it's an independent client.

import { AhpClient } from '@microsoft/agent-host-protocol/client';
import { chatReducer, rootReducer, sessionReducer } from '@microsoft/agent-host-protocol';
import { openSocket, type WsTransport } from './ws.js';

export const ROOT = 'ahp-root://';
export const PROFILE = 'saint-elmo/1.0';

export interface Seen {
  readonly at: number;
  readonly kind: string;
  readonly channel: string;
  readonly params: any;
}

export interface FrameLog {
  dir: 'out' | 'in';
  at: number;
  frame: unknown;
}

let linkCount = 0;

/** JSON as the wire carries it: no undefined members (AHP's reducers keep keys with undefined values). */
export function plain<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/** A page a server asked for that the user is through with: its request says when, in whichever turn it stands. */
function pageFinished(state: any, action: any): any {
  const marked = (turn: any) => ({ ...turn, responseParts: (turn.responseParts ?? []).map((part: any) =>
    (part.kind === 'inputRequest' && part.request.id === action.requestId
      ? { ...part, request: { ...part.request, _meta: { ...(part.request._meta ?? {}), 'saint-elmo/completedAt': action.completedAt } } }
      : part)) });
  return { ...state, turns: (state.turns ?? []).map(marked), ...(state.activeTurn ? { activeTurn: marked(state.activeTurn) } : {}) };
}

function reduceAny(channel: string, state: any, action: any): any {
  const type = String(action?.type ?? '');
  if (type === 'x-saint-elmo/queue') return { ...state, _meta: { ...(state._meta ?? {}), 'saint-elmo/queue': action.queue } };
  if (type === 'x-saint-elmo/pageFinished') return pageFinished(state, action);
  if (type.startsWith('x-')) return state;
  if (channel.startsWith('ahp-chat:')) return chatReducer(state, action, () => {});
  if (channel.startsWith('ahp-session:')) return sessionReducer(state, action, () => {});
  if (channel.startsWith('ahp-root:')) return rootReducer(state, action, () => {});
  return state;
}

export class Link {
  readonly clientId = `fire-check-${process.pid}-${++linkCount}`;
  client!: AhpClient;
  transport!: WsTransport;
  init: any;
  profile: any = null;
  readonly states = new Map<string, any>();
  readonly fromSeq = new Map<string, number>();
  readonly seen: Seen[] = [];
  readonly seqProblems: string[] = [];
  readonly frames: FrameLog[] = [];
  lastSeq = 0;
  private listeners = new Set<() => void>();
  private readonly t0 = Date.now();

  constructor(readonly url: string, private readonly token: string, readonly timeoutMs = 60_000) {}

  now(): number {
    return Date.now() - this.t0;
  }

  async open(): Promise<void> {
    this.transport = await openSocket(this.url, { token: this.token });
    const transport = this.transport;
    const log = this.frames;
    const t0 = this.t0;
    const wrapped = {
      send: (m: any) => { log.push({ dir: 'out', at: Date.now() - t0, frame: m }); return transport.send(m); },
      recv: async () => {
        const f = await transport.recv();
        if (f && f.kind === 'text') { try { log.push({ dir: 'in', at: Date.now() - t0, frame: JSON.parse(f.text) }); } catch { /* not JSON */ } }
        return f;
      },
      close: () => transport.close(),
    };
    this.client = new AhpClient(wrapped, { requestTimeoutMs: this.timeoutMs });
    this.client.connect();
    void this.pump();
  }

  private async pump(): Promise<void> {
    try {
      for await (const { channel, event } of this.client.events()) {
        const params: any = event.params;
        this.seen.push({ at: this.now(), kind: event.type, channel, params });
        if (event.type === 'action') this.applyEnvelope(params);
        for (const fn of [...this.listeners]) fn();
      }
    } catch { /* the connection ended */ }
    for (const fn of [...this.listeners]) fn();
  }

  applyEnvelope(env: any): void {
    const seq = env?.serverSeq;
    if (typeof seq !== 'number') { this.seqProblems.push(`an action without a serverSeq (${env?.action?.type})`); return; }
    if (seq <= this.lastSeq) this.seqProblems.push(`serverSeq went from ${this.lastSeq} to ${seq} (${env?.action?.type})`);
    this.lastSeq = Math.max(this.lastSeq, seq);
    const ch = env.channel;
    if (this.states.has(ch) && seq > (this.fromSeq.get(ch) ?? 0) && !env.rejectionReason) {
      this.states.set(ch, reduceAny(ch, this.states.get(ch), env.action));
    }
  }

  applySnapshot(snap: any): void {
    if (snap && typeof snap.resource === 'string' && snap.state && typeof snap.state === 'object') {
      this.states.set(snap.resource, snap.state);
      this.fromSeq.set(snap.resource, Number(snap.fromSeq ?? 0));
    }
  }

  async initialize(versions: string[] = ['1.1.0', '1.0.0'], subscriptions: string[] = [ROOT]): Promise<any> {
    this.init = await this.client.request('initialize' as any, {
      channel: ROOT, protocolVersions: versions, clientId: this.clientId,
      clientInfo: { name: 'fire-check', version: '1.0.0' }, initialSubscriptions: subscriptions,
      _meta: { 'saint-elmo/profile': { profile: PROFILE, accepts: [PROFILE], client: 'check' } },
    } as any);
    const p = this.init?._meta?.['saint-elmo/profile'];
    this.profile = p && p.profile === PROFILE ? p : null;
    this.lastSeq = Math.max(this.lastSeq, Number(this.init?.serverSeq ?? 0));
    for (const snap of this.init?.snapshots ?? []) this.applySnapshot(snap);
    return this.init;
  }

  async request(method: string, params: Record<string, unknown>): Promise<any> {
    return this.client.request(method as any, params as any);
  }

  async subscribe(channel: string, extra: Record<string, unknown> = {}): Promise<any> {
    const result = await this.request('subscribe', { channel, ...extra });
    if (result?.snapshot) this.applySnapshot(result.snapshot);
    return this.states.get(channel);
  }

  dispatch(channel: string, action: any): number {
    return this.client.dispatch(channel, action).clientSeq;
  }

  /** Envelopes that echo this link's clientSeq. */
  echoes(clientSeq: number): any[] {
    return this.seen.filter(s => s.kind === 'action' && s.params?.origin?.clientId === this.clientId
      && s.params.origin.clientSeq === clientSeq).map(s => s.params);
  }

  actions(channel?: string, type?: string, since = 0): Seen[] {
    return this.seen.filter(s => s.kind === 'action' && s.at >= since && (!channel || s.channel === channel)
      && (!type || s.params?.action?.type === type));
  }

  waitFor<T>(what: string, predicate: () => T | undefined | null | false, timeoutMs = this.timeoutMs): Promise<T> {
    return new Promise((resolve, reject) => {
      const tryNow = () => {
        let value: any;
        try { value = predicate(); } catch (e) { done(); reject(e); return; }
        if (value) { done(); resolve(value); }
      };
      const timer = setTimeout(() => { done(); reject(new Error(`timed out waiting for ${what} (${Math.round(timeoutMs / 1000)} s)`)); }, timeoutMs);
      const done = () => { clearTimeout(timer); this.listeners.delete(tryNow); };
      this.listeners.add(tryNow);
      tryNow();
    });
  }

  async close(): Promise<void> {
    try { await this.client.shutdown(); } catch { /* gone already */ }
    try { this.transport.close(); } catch { /* gone already */ }
  }
}
