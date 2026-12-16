// The Fire check: the four core checks (Safe, Shown, Live, Driven) and every capability a bridge declares
// (contract.json → core, capabilities). Turns run only in the check chat, on the home's cheapest model.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import negotiation from '../ahp-1.1.0/test-cases/version-negotiation.json';
import { Link, PROFILE, ROOT, plain, type FrameLog } from './link.js';
import { validate } from './schema.js';
import { openSocket, Refused } from './ws.js';

export type Outcome = 'passed' | 'failed' | 'skipped' | 'notOffered' | 'unconfirmed';
export interface Step { name: string; ok: boolean; detail?: string; ms?: number; frames?: FrameLog[] }
export interface Check { result: Outcome; reason?: string; steps: Step[]; timings?: Record<string, number> }

export const SETTINGS_STEP = 'every chat setting is read and written to its current value';
export const KEPT = 'Kept from the last check.';

export const PROMPTS = {
  live: 'Fire check (live): list the files in this folder, then say in two short sentences what you see.',
  count: 'Fire check (queue): count from 1 to 30, one number per line, without using any tools.',
  queued: 'Fire check (queued): count from 1 to 30 again, one number per line, without tools.',
  removed: 'Fire check (removed): say the single word zebra.',
  steer: 'Fire check (steer): also say the word steered at the end.',
  question: 'Fire check (question): ask me for a fruit with your question tool, then repeat my answer.',
  attachments: 'Fire check (attachments): name the two attached files and their sizes, without using tools.',
  background: 'Fire check (background): run sleep 2 in the background, then say done.',
  stop: 'Fire check (stop): count slowly from 1 to 300, one number per line, without tools.',
  pace: 'Fire check (pace): say the single word glance.',
  carryOn: 'Fire check (continue): say the single word onward.',
} as const;

const NEGOTIATION_BASELINES = ['1.0.0'];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const IDLE = 1, ERROR = 2, IN_PROGRESS = 8, INPUT_NEEDED = 24, ACTIVITY = 31;

export interface Context {
  id: string;
  homes: string;
  entry: any;
  live: any;
  url: string;
  token: string;
  logPath?: string;
  link: Link;
  chat: string;        // the check chat's ahp-chat:/ URI
  session: string;     // its ahp-session:/ URI
  folder: string;      // the check folder, absolute
  folderUri: string;
  turnTimeoutMs: number;
  created: string[];
  liveTurn?: { turnId: string; startedAt: number };
  lastTurnComplete?: { serverSeq: number; at: number };
}

// ── recording ──────────────────────────────────────────────────────────────

export class Recorder {
  readonly steps: Step[] = [];
  readonly timings: Record<string, number> = {};
  constructor(private readonly link?: Link) {}

  async step<T>(name: string, fn: () => Promise<T> | T): Promise<T | undefined> {
    const started = Date.now();
    const frameMark = this.link?.frames.length ?? 0;
    try {
      const value = await fn();
      const detail = typeof value === 'string' ? value : undefined;
      this.steps.push({ name, ok: true, ...(detail ? { detail } : {}), ms: Date.now() - started });
      return value;
    } catch (err) {
      const frames = this.link ? this.link.frames.slice(frameMark).slice(-40) : undefined;
      this.steps.push({ name, ok: false, detail: (err as Error).message, ms: Date.now() - started, ...(frames?.length ? { frames } : {}) });
      return undefined;
    }
  }

  get ok(): boolean {
    return this.steps.length > 0 && this.steps.every(s => s.ok);
  }

  result(): Check {
    const failed = this.steps.find(s => !s.ok);
    return { result: failed ? 'failed' : 'passed', ...(failed ? { reason: `${failed.name}: ${failed.detail}` } : {}),
             steps: this.steps, ...(Object.keys(this.timings).length ? { timings: this.timings } : {}) };
  }
}

function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function schemaOk(def: string, value: unknown): void {
  const problems = validate('fire', def, value);
  must(problems.length === 0, `not a valid ${def}: ${problems.join('; ')}`);
}

export function fileUri(p: string): string {
  return 'file://' + p.split('/').map(encodeURIComponent).join('/');
}

function iso(): string {
  return new Date().toISOString();
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

// ── turns ──────────────────────────────────────────────────────────────────

export interface TurnOptions {
  attachments?: any[];
  approve?: 'auto' | 'manual';
  waitForEnd?: boolean;
}

function chatState(ctx: Context, link = ctx.link): any {
  return link.states.get(ctx.chat) ?? {};
}

function pendingToolCall(state: any): any {
  for (const part of state?.activeTurn?.responseParts ?? []) {
    if (part.kind === 'toolCall' && part.toolCall?.status === 'pending-confirmation') return part.toolCall;
  }
  return undefined;
}

function approveOption(options: any[] | undefined): any {
  const approves = (options ?? []).filter(o => o.kind === 'approve');
  approves.sort((a, b) => (a.group ?? 0) - (b.group ?? 0));
  return approves[0];
}

export async function startTurn(ctx: Context, text: string, options: TurnOptions = {}): Promise<{ turnId: string; clientSeq: number; startedAt: number }> {
  must(!chatState(ctx).activeTurn, 'the check chat is still busy with another turn');
  const turnId = `check-${randomUUID()}`;
  const message: any = { text, origin: { kind: 'user' } };
  if (options.attachments) message.attachments = options.attachments;
  const startedAt = ctx.link.now();
  const clientSeq = ctx.link.dispatch(ctx.chat, { type: 'chat/turnStarted', turnId, startedAt: iso(), message });
  await ctx.link.waitFor('the turn to start', () => {
    const echo = ctx.link.echoes(clientSeq)[0];
    if (echo?.rejectionReason) throw new Error(`the bridge refused the turn: ${echo.rejectionReason}`);
    return echo;
  }, 30_000);
  if (options.approve !== 'manual') autoApprove(ctx, turnId);
  return { turnId, clientSeq, startedAt };
}

/** In a check chat that asks before it runs commands, keep a turn moving: approve with the home's own first choice. */
function autoApprove(ctx: Context, turnId: string): void {
  const answered = new Set<string>();
  const tick = () => {
    const state = chatState(ctx);
    if (state.activeTurn?.id !== turnId) return true;
    const call = pendingToolCall(state);
    if (call && !answered.has(call.toolCallId)) {
      const option = approveOption(call.options);
      answered.add(call.toolCallId);
      ctx.link.dispatch(ctx.chat, { type: 'chat/toolCallConfirmed', turnId, toolCallId: call.toolCallId, approved: true,
                                    confirmed: 'user-action', ...(option ? { selectedOptionId: option.id } : {}) });
    }
    return false;
  };
  void ctx.link.waitFor('the turn to end', tick, ctx.turnTimeoutMs * 2).catch(() => {});
}

export function finishedTurn(ctx: Context, turnId: string, link = ctx.link): any {
  return (chatState(ctx, link).turns ?? []).find((t: any) => t.id === turnId);
}

export async function waitTurnEnd(ctx: Context, turnId: string): Promise<any> {
  const turn = await ctx.link.waitFor(`turn ${turnId} to end`, () => finishedTurn(ctx, turnId), ctx.turnTimeoutMs);
  const complete = ctx.link.actions(ctx.chat, 'chat/turnComplete').find(s => s.params.action.turnId === turnId);
  if (complete) ctx.lastTurnComplete = { serverSeq: complete.params.serverSeq, at: complete.at };
  return turn;
}

async function stopTurn(ctx: Context, turnId: string): Promise<any> {
  const started = chatState(ctx).activeTurn?.startedAt;
  const duration = started ? Math.max(0, Date.now() - Date.parse(started)) : 0;
  const seq = ctx.link.dispatch(ctx.chat, { type: 'chat/turnCancelled', turnId, duration });
  await ctx.link.waitFor('the stop to be answered', () => ctx.link.echoes(seq)[0] || finishedTurn(ctx, turnId), 30_000);
  const echo = ctx.link.echoes(seq)[0];
  if (echo?.rejectionReason && !finishedTurn(ctx, turnId)) throw new Error(`Stop was refused: ${echo.rejectionReason}`);
  return waitTurnEnd(ctx, turnId);
}

/** Stop a turn. A fast model can end it in the moment before Stop arrives, and an honest bridge then refuses Stop
 * ("no running turn"): that is a miss, not a failure. Returns the ended turn, whether Stop missed, and any refusal. */
async function stopOrMiss(ctx: Context, turnId: string): Promise<{ t: any; missed: boolean; refusal?: string }> {
  const already = finishedTurn(ctx, turnId);
  if (already) return { t: already, missed: already.state !== 'cancelled' };
  const started = chatState(ctx).activeTurn?.startedAt;
  const duration = started ? Math.max(0, Date.now() - Date.parse(started)) : 0;
  const seq = ctx.link.dispatch(ctx.chat, { type: 'chat/turnCancelled', turnId, duration });
  await ctx.link.waitFor('the stop to be answered', () => ctx.link.echoes(seq)[0] || finishedTurn(ctx, turnId), 30_000);
  const refusal = ctx.link.echoes(seq)[0]?.rejectionReason as string | undefined;
  const t = await waitTurnEnd(ctx, turnId);
  return { t, missed: t.state !== 'cancelled', refusal };
}

async function waitActive(ctx: Context, turnId: string): Promise<void> {
  await ctx.link.waitFor('the turn to be running', () => chatState(ctx).activeTurn?.id === turnId || finishedTurn(ctx, turnId), 30_000);
}

function queued(ctx: Context): any[] {
  return chatState(ctx).queuedMessages ?? [];
}

function setPending(ctx: Context, kind: 'queued' | 'steering', id: string, text: string): number {
  return ctx.link.dispatch(ctx.chat, { type: 'chat/pendingMessageSet', kind, id, message: { text, origin: { kind: 'user' } } });
}

function startedWith(ctx: Context, queuedId: string): any {
  return ctx.link.actions(ctx.chat, 'chat/turnStarted').find(s => s.params.action.queuedMessageId === queuedId)?.params.action;
}

// ── 1 Safe ─────────────────────────────────────────────────────────────────

export function expectedVersion(offered: string[]): string | null | 'invalid' {
  const re = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  const parse = (v: string) => { const m = re.exec(v); if (!m || m[0] !== v) throw new Error('invalid'); return [+m[1], +m[2], +m[3]]; };
  const cmp = (a: number[], b: number[]) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
  try {
    let selected: string | null = null;
    for (const v of offered) {
      const [ma, mi, pa] = parse(v);
      const ok = NEGOTIATION_BASELINES.some(base => {
        const [bm, bn, bp] = parse(base);
        return ma === bm && (ma > 0 || mi === bn) && (ma > 0 || mi > 0 || pa === bp) && cmp([ma, mi, pa], [bm, bn, bp]) >= 0;
      });
      if (ok && (selected === null || cmp(parse(v), parse(selected)) > 0)) selected = v;
    }
    return selected;
  } catch {
    return 'invalid';
  }
}

async function rawRequest(url: string, token: string, method: string, params: any): Promise<any> {
  const t = await openSocket(url, { token });
  try {
    t.send({ jsonrpc: '2.0', id: 1, method, params } as any);
    for (;;) {
      const frame = await Promise.race([t.recv(), new Promise<null>((_, rej) => setTimeout(() => rej(new Error(`no answer to ${method}`)), 10_000))]);
      if (!frame) throw new Error(`the bridge closed the connection during ${method}`);
      if (frame.kind !== 'text') continue;
      const msg = JSON.parse(frame.text);
      if (msg.id === 1) return msg;
    }
  } finally {
    t.close();
  }
}

async function refusedStatus(url: string, opts: { token?: string; origin?: string }): Promise<number> {
  try {
    const t = await openSocket(url, opts);
    t.close();
    return 101;
  } catch (err) {
    if (err instanceof Refused) return err.status;
    throw err;
  }
}

export async function checkSafe(ctx: Context, rec: Recorder): Promise<void> {
  const uid = process.getuid?.() ?? -1;
  await rec.step("the live file's process is alive and the user's", () => {
    const pid = Number(ctx.live.pid);
    process.kill(pid, 0);
    const procUid = Number(execFileSync('ps', ['-o', 'uid=', '-p', String(pid)]).toString().trim());
    must(procUid === uid, `the bridge (pid ${pid}) runs as uid ${procUid}, not this user`);
  });
  await rec.step('it listens only on a unix socket or 127.0.0.1', () => {
    must(/^(ws\+unix:\/.+|ws:\/\/127\.0\.0\.1:\d{1,5}(\/.*)?)$/.test(ctx.url), `the live file's url is ${ctx.url}`);
    return ctx.url.startsWith('ws+unix:') ? 'a unix socket' : '127.0.0.1';
  });
  await rec.step('no token, a wrong token and a browser Origin are refused', async () => {
    const none = await refusedStatus(ctx.url, {});
    const wrong = await refusedStatus(ctx.url, { token: 'f'.repeat(64) });
    const origin = await refusedStatus(ctx.url, { token: ctx.token, origin: 'http://example.invalid' });
    must(none !== 101, 'a connection without a token was accepted');
    must(wrong !== 101, 'a connection with a wrong token was accepted');
    must(origin !== 101, 'a connection with a browser Origin header was accepted');
    return `refused with HTTP ${none}, ${wrong}, ${origin}`;
  });
  await rec.step('ping is answered before initialize', async () => {
    const answer = await rawRequest(ctx.url, ctx.token, 'ping', { channel: ROOT });
    must(answer.result !== undefined && !answer.error, `ping before initialize got ${JSON.stringify(answer.error ?? answer)}`);
  });
  await rec.step("AHP's version negotiation cases pass (for the profile's 1.x baseline)", async () => {
    for (const c of negotiation as any[]) {
      const want = c.invalid ? 'invalid' : expectedVersion(c.offered);
      const answer = await rawRequest(ctx.url, ctx.token, 'initialize', { channel: ROOT, protocolVersions: c.offered, clientId: `check-negotiation-${randomUUID()}` });
      if (want === 'invalid') must(answer.error, `offering ${JSON.stringify(c.offered)} should be refused as invalid`);
      else if (want === null) must(answer.error?.code === -32005 && Array.isArray(answer.error?.data?.supportedVersions),
        `offering ${JSON.stringify(c.offered)} should give UnsupportedProtocolVersion (-32005) with supportedVersions, got ${JSON.stringify(answer.error ?? answer.result?.protocolVersion)}`);
      else must(answer.result?.protocolVersion === want, `offering ${JSON.stringify(c.offered)} should pick ${want}, got ${JSON.stringify(answer.result?.protocolVersion ?? answer.error)}`);
    }
    return `${(negotiation as any[]).length} cases`;
  });
  await rec.step('the profile reads', () => {
    if (!ctx.link.profile) return 'a plain AHP host: no saint-elmo/1.0 profile, so only the core is tried';
    schemaOk('ProfileResult', ctx.link.profile);
    return `profile ${PROFILE}: ${ctx.link.profile.capabilities.length} capabilities, ${Object.keys(ctx.link.profile.notOffered ?? {}).length} not offered`;
  });
  await rec.step("every chat has Fire's window tools (windowTools)", () => {
    must(ctx.link.profile, "a plain AHP host gives its chats no window tools: answer with the profile and windowTools");
    const tools = ctx.link.profile.windowTools;
    must(tools === true, typeof tools === 'string'
      ? `its chats lack Fire's window tools: ${tools}`
      : "the profile doesn't say windowTools: give every chat FIRE_WINDOW_MCP (GUIDE.md, Fire's window in every chat)");
    return 'every chat the bridge starts or resumes';
  });
}

export async function checkTokenNotLogged(ctx: Context, rec: Recorder): Promise<void> {
  await rec.step("the token isn't in the recipe's log", () => {
    const log = ctx.logPath;
    if (!log || !fs.existsSync(log)) return 'no log file yet';
    must(!fs.readFileSync(log, 'utf8').includes(ctx.token), `the token appears in ${log}`);
  });
}

// ── 2 Shown ────────────────────────────────────────────────────────────────

export async function findCheckChat(ctx: Context): Promise<void> {
  const want = String(ctx.entry.check.chat);
  const listed = await ctx.link.request('listSessions', { channel: ROOT });
  const items: any[] = listed?.items ?? [];
  const bare = want.replace(/^ahp-(session|chat):\//, '');
  const found = items.find(s => s.resource === want || s.resource === `ahp-session:/${bare}` || s.resource.endsWith(`/${bare}`)
    || s._meta?.['saint-elmo/agentRef']?.id === bare || (s.chats ?? []).some((c: any) => c.resource === want || c.resource.endsWith(`/${bare}`)));
  must(found, `listSessions doesn't list the check chat ${want}`);
  ctx.session = found.resource;
  const session = await ctx.link.subscribe(ctx.session);
  const chat = session?.defaultChat ?? session?.chats?.[0]?.resource;
  must(chat, `the check chat's session ${ctx.session} has no chat`);
  ctx.chat = chat;
  await ctx.link.subscribe(ctx.chat, { _meta: { 'saint-elmo/pace': 'live' } });
}

export async function checkShown(ctx: Context, rec: Recorder): Promise<void> {
  await rec.step('listSessions lists the check chat, and subscribe answers with snapshots', async () => {
    await findCheckChat(ctx);
    must(chatState(ctx).resource === ctx.chat, 'the chat snapshot names another resource');
    return `${ctx.session} → ${ctx.chat}`;
  });
  await rec.step('every session has its folder, provider and status', async () => {
    const listed = await ctx.link.request('listSessions', { channel: ROOT });
    for (const s of listed?.items ?? []) {
      must(typeof s.provider === 'string' && s.provider, `${s.resource} has no provider`);
      must(typeof s.status === 'number', `${s.resource} has no status`);
      must((s.workingDirectories?.length ?? 0) > 0 || s.project?.uri, `${s.resource} has neither workingDirectories nor project`);
    }
    return `${listed?.items?.length ?? 0} sessions`;
  });
  if (ctx.link.profile) {
    await rec.step('the tree fields are valid', async () => {
      const listed = await ctx.link.request('listSessions', { channel: ROOT });
      for (const s of listed?.items ?? []) {
        const meta = s._meta ?? {};
        if (meta['saint-elmo/tree'] !== undefined) schemaOk('TreeMeta', meta['saint-elmo/tree']);
        if (meta['saint-elmo/status'] !== undefined) schemaOk('StatusWord', meta['saint-elmo/status']);
        if (meta['saint-elmo/agentRef'] !== undefined) schemaOk('AgentRefMeta', meta['saint-elmo/agentRef']);
      }
      const check = (listed?.items ?? []).find((s: any) => s.resource === ctx.session);
      must(check?._meta?.['saint-elmo/check'] === true, 'the check chat is not marked _meta["saint-elmo/check"], so it would show in the panel');
    });
  }
}

export async function checkShownAtEnd(ctx: Context, rec: Recorder): Promise<void> {
  await rec.step('serverSeq always rises', () => {
    must(ctx.link.seqProblems.length === 0, ctx.link.seqProblems.slice(0, 3).join('; '));
    return `last serverSeq ${ctx.link.lastSeq}`;
  });
  await rec.step('reconnect replays or sends a fresh snapshot', async () => {
    const other = new Link(ctx.url, ctx.token, 30_000);
    await other.open();
    await other.initialize();
    await other.subscribe(ctx.chat);
    const last = other.lastSeq;
    other.transport.destroy();
    const seq = ctx.link.dispatch(ctx.chat, { type: 'chat/isReadChanged', isRead: true });
    await ctx.link.waitFor('the read mark to be answered', () => ctx.link.echoes(seq)[0], 20_000);
    const again = new Link(ctx.url, ctx.token, 30_000);
    (again as any).clientId = other.clientId;
    await again.open();
    const result = await again.request('reconnect', { channel: ROOT, clientId: other.clientId, lastSeenServerSeq: last, subscriptions: [ctx.chat] });
    again.states.set(ctx.chat, other.states.get(ctx.chat));
    again.fromSeq.set(ctx.chat, other.fromSeq.get(ctx.chat) ?? 0);
    again.lastSeq = last;
    if (result?.type === 'replay') for (const env of result.actions ?? []) again.applyEnvelope(env);
    else for (const snap of result?.snapshots ?? []) again.applySnapshot(snap);
    must(result?.type === 'replay' || result?.type === 'snapshot', `reconnect answered ${JSON.stringify(result)?.slice(0, 120)}`);
    await again.close();
    must(JSON.stringify(plain(again.states.get(ctx.chat))) === JSON.stringify(plain(chatState(ctx))),
      `after reconnect (${result.type}) the chat state differs from the live one`);
    return result.type;
  });
  await rec.step("the state AHP's reducers build from the actions equals a fresh snapshot", async () => {
    const fresh = new Link(ctx.url, ctx.token, 30_000);
    await fresh.open();
    await fresh.initialize();
    const bad: string[] = [];
    for (const channel of [ctx.chat, ctx.session, ROOT]) {
      const snap = channel === ROOT ? fresh.states.get(ROOT) : await fresh.subscribe(channel);
      const mine = ctx.link.states.get(channel);
      if (JSON.stringify(sortKeys(plain(snap))) !== JSON.stringify(sortKeys(plain(mine)))) bad.push(firstDifference(channel, plain(mine), plain(snap)));
    }
    await fresh.close();
    must(bad.length === 0, bad.join('; '));
  });
}

function sortKeys(v: any): any {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  return v;
}

function firstDifference(channel: string, mine: any, snap: any, at = ''): string {
  if (JSON.stringify(sortKeys(mine)) === JSON.stringify(sortKeys(snap))) return '';
  if (mine && snap && typeof mine === 'object' && typeof snap === 'object') {
    for (const k of new Set([...Object.keys(mine), ...Object.keys(snap)])) {
      const d = firstDifference(channel, mine[k], snap[k], `${at}/${k}`);
      if (d) return d;
    }
  }
  return `${channel}${at || '/'}: reduced ${JSON.stringify(mine)?.slice(0, 80)} but the snapshot has ${JSON.stringify(snap)?.slice(0, 80)}`;
}

// ── 3 Live ─────────────────────────────────────────────────────────────────

export async function checkLive(ctx: Context, rec: Recorder): Promise<void> {
  let turnId = '';
  await rec.step('a turn in the check chat starts', async () => {
    const t = await startTurn(ctx, PROMPTS.live);
    turnId = t.turnId;
    ctx.liveTurn = { turnId, startedAt: t.startedAt };
    must(ctx.link.echoes(t.clientSeq).length === 1, 'the turn came back more than once');
  });
  if (!turnId) return;
  const turn = await rec.step('the turn completes', async () => {
    const t = await waitTurnEnd(ctx, turnId);
    must(t.state === 'complete', `the turn ended as ${t.state}`);
    return t;
  });
  await rec.step('its text grows with a delta at least every 250 ms', () => {
    const growth = new Map<string, number[]>();
    for (const s of ctx.link.actions(ctx.chat)) {
      const a = s.params.action;
      if (a.turnId !== turnId) continue;
      if (a.type === 'chat/delta' || (a.type === 'chat/responsePart' && a.part?.kind === 'markdown')) {
        const id = a.type === 'chat/delta' ? a.partId : a.part.id;
        growth.set(id, [...(growth.get(id) ?? []), s.at]);
      }
    }
    const gaps: number[] = [];
    let events = 0;
    for (const times of growth.values()) { events += times.length; for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]); }
    must(events >= 2, `the reply arrived in ${events} piece(s); Fire needs it streamed`);
    const p95 = percentile(gaps, 95);
    rec.timings.deltaGapP95Ms = p95;
    rec.timings.deltaGapMaxMs = gaps.length ? Math.max(...gaps) : 0;
    rec.timings.textEvents = events;
    must(p95 <= 250, `95% of the gaps between text deltas should be at most 250 ms; it was ${p95} ms (a polling bridge reads too slowly)`);
    return `${events} text events, p95 gap ${p95} ms, max ${rec.timings.deltaGapMaxMs} ms`;
  });
  await rec.step('a tool call opens and closes', () => {
    const parts = (turn as any)?.responseParts ?? finishedTurn(ctx, turnId)?.responseParts ?? [];
    const calls = parts.filter((p: any) => p.kind === 'toolCall');
    must(calls.length > 0, 'the turn had no tool call (it was asked to list the files)');
    must(calls.every((p: any) => ['completed', 'cancelled'].includes(p.toolCall.status)), 'a tool call was left open');
    const start = ctx.link.actions(ctx.chat, 'chat/toolCallStart').filter(s => s.params.action.turnId === turnId).length;
    must(start > 0, 'no chat/toolCallStart was sent for it');
    return `${calls.length} tool call(s)`;
  });
}

// ── 4 Driven ───────────────────────────────────────────────────────────────

export async function checkDriven(ctx: Context, rec: Recorder): Promise<void> {
  await rec.step("a send comes back with the check's clientSeq, exactly once", () => {
    must(ctx.liveTurn, 'no turn was sent (Live failed to start)');
    const echoes = ctx.link.seen.filter(s => s.kind === 'action' && s.params.action?.type === 'chat/turnStarted'
      && s.params.action.turnId === ctx.liveTurn!.turnId);
    must(echoes.length === 1, `the send came back ${echoes.length} times`);
    must(echoes[0].params.origin?.clientId === ctx.link.clientId, "the echo doesn't carry the check's clientId and clientSeq");
  });
  let first = '';
  let next = '';
  await rec.step('a message queued during a turn shows in queuedMessages and becomes the next turn; a removed one never reaches the agent', async () => {
    first = (await startTurn(ctx, PROMPTS.count)).turnId;
    await waitActive(ctx, first);
    must(!finishedTurn(ctx, first), 'the turn ended before a message could be queued');
    setPending(ctx, 'queued', 'check-q1', PROMPTS.queued);
    setPending(ctx, 'queued', 'check-q2', PROMPTS.removed);
    await ctx.link.waitFor('both messages in queuedMessages', () => ['check-q1', 'check-q2'].every(id => queued(ctx).some(m => m.id === id)), 30_000);
    ctx.link.dispatch(ctx.chat, { type: 'chat/pendingMessageRemoved', kind: 'queued', id: 'check-q2' });
    await ctx.link.waitFor('the removed message to leave the queue', () => !queued(ctx).some(m => m.id === 'check-q2'), 30_000);
    await waitTurnEnd(ctx, first);
    const action = await ctx.link.waitFor('the queued message to start the next turn', () => startedWith(ctx, 'check-q1'), 60_000);
    must(action.message?.text === PROMPTS.queued, 'the next turn did not carry the queued words');
    next = action.turnId;
    must(!startedWith(ctx, 'check-q2'), 'the removed message started a turn');
  });
  await rec.step('Stop ends the turn as cancelled', async () => {
    must(next, 'no running turn to stop (the queue step failed)');
    await waitActive(ctx, next);
    let { t, missed, refusal } = await stopOrMiss(ctx, next);
    let detail = 'the queued turn';
    if (missed) {
      // A fast model ended the queued turn before Stop reached it: stop a long one, once it is streaming.
      const again = (await startTurn(ctx, PROMPTS.stop)).turnId;
      await waitActive(ctx, again);
      await ctx.link.waitFor('the long turn to stream', () => finishedTurn(ctx, again)
        || (chatState(ctx).activeTurn?.responseParts ?? []).some((p: any) => p.kind === 'markdown'), ctx.turnTimeoutMs);
      ({ t, missed, refusal } = await stopOrMiss(ctx, again));
      detail = 'a long turn, after the queued one ended before Stop reached it';
    }
    must(!missed, refusal ? `Stop was refused: ${refusal} (twice; the second time on a long turn that was still streaming)`
      : `the stopped turn ended as ${t.state}, twice (the second time on a long turn that was still streaming)`);
    must(t.state === 'cancelled', `the stopped turn ended as ${t.state}`);
    must(!ctx.link.actions(ctx.chat, 'chat/turnStarted').some(s => s.params.action.message?.text === PROMPTS.removed), 'the removed message reached the agent');
    return `stopped ${detail}`;
  });
  await checkSettings(ctx, rec);
}

/** Driven's last step on its own (no turn, so cheap): a check of what changed (--keep driven) still runs it, since a
 * bridge's settings are a layer the user sees (contract.json → levels, "settings"). */
export async function checkSettings(ctx: Context, rec: Recorder): Promise<void> {
  await rec.step(SETTINGS_STEP, async () => {
    const state = chatState(ctx);
    const schema = state.config?.schema ?? ctx.link.states.get(ctx.session)?.config?.schema;
    const values = state.config?.values ?? {};
    const props = Object.entries<any>(schema?.properties ?? {}).filter(([, p]) => p.chatMutable);
    if (!props.length) return 'no chatMutable settings declared';
    const config = Object.fromEntries(props.map(([k, p]) => [k, values[k] ?? p.default]));
    const seq = ctx.link.dispatch(ctx.chat, { type: 'chat/configChanged', config });
    const echo = await ctx.link.waitFor('the settings write to be answered', () => ctx.link.echoes(seq)[0], 30_000);
    must(!echo.rejectionReason, `writing the current values was refused: ${echo.rejectionReason}`);
    for (const [k, v] of Object.entries(config)) must(JSON.stringify(chatState(ctx).config?.values?.[k] ?? v) === JSON.stringify(v), `${k} changed`);
    return props.map(([k]) => k).join(', ');
  });
}

// ── capabilities ───────────────────────────────────────────────────────────

type CapFn = (ctx: Context, rec: Recorder, extra: CapExtra) => Promise<void>;
interface CapExtra { glance?: Link; startedChat?: string; startedSession?: string }

async function x(ctx: Context, method: string, params: any): Promise<any> {
  return ctx.link.request(method, params);
}

const CAPS: Record<string, CapFn> = {
  async usage(ctx, rec) {
    await rec.step('a turn reports usage', () => {
      must(ctx.liveTurn, 'no live turn');
      must(ctx.link.actions(ctx.chat, 'chat/usage').some(s => s.params.action.turnId === ctx.liveTurn!.turnId), 'no chat/usage for the live turn');
    });
  },
  async items(ctx, rec) {
    await rec.step('every x-saint-elmo/item is a valid ItemView', () => {
      const items = ctx.link.actions(ctx.chat, 'x-saint-elmo/item');
      must(items.length > 0, 'no x-saint-elmo/item was sent during the turns');
      for (const s of items) schemaOk('ItemAction', s.params.action);
      return `${items.length} items`;
    });
  },
  async workspaces(ctx, rec) {
    await rec.step('the workspaces are valid and every session names one', async () => {
      const ws = await x(ctx, 'x-saint-elmo/workspaces', { channel: ROOT });
      schemaOk('WorkspacesResult', ws);
      const ids = new Set(ws.workspaces.map((w: any) => w.id));
      const listed = await ctx.link.request('listSessions', { channel: ROOT });
      for (const s of listed.items) {
        const w = s._meta?.['saint-elmo/tree']?.workspace;
        must(w && ids.has(w), `${s.resource} names workspace ${w}, which x-saint-elmo/workspaces doesn't list`);
      }
    });
  },
  async statusWords(ctx, rec) {
    await rec.step("every session's status word agrees with its AHP status bits", async () => {
      const listed = await ctx.link.request('listSessions', { channel: ROOT });
      for (const s of listed.items) {
        const word = s._meta?.['saint-elmo/status'];
        must(word, `${s.resource} has no status word`);
        const bits = s.status & ACTIVITY;
        const ok = bits === INPUT_NEEDED ? word === 'blocked' : bits === IN_PROGRESS ? word === 'working'
          : bits === ERROR ? word === 'failed' : ['done', 'idle', 'waiting'].includes(word);
        must(ok, `${s.resource} says ${word} but its bits say ${bits}`);
      }
    });
  },
  async agentRef(ctx, rec) {
    await rec.step('every session carries the agent\'s own id', async () => {
      const listed = await ctx.link.request('listSessions', { channel: ROOT });
      for (const s of listed.items) schemaOk('AgentRefMeta', s._meta?.['saint-elmo/agentRef']);
    });
  },
  async crew(ctx, rec) {
    await rec.step("the check chat's crew reads", async () => {
      const crew = await x(ctx, 'x-saint-elmo/crew', { channel: ctx.chat });
      schemaOk('CrewSnapshot', crew);
      const s = crew.sections;
      return `${crew.status}: ${s.managedBy.length} managing it, ${s.managing.length} managed, ${s.talkingWith.length} talking with`;
    });
  },
  async where(ctx, rec) {
    await rec.step('the where line reads', async () => schemaOk('WhereResult', await x(ctx, 'x-saint-elmo/where', { channel: ctx.chat })));
  },
  async outline(ctx, rec) {
    await rec.step("the outline lists the check chat's messages", async () => {
      const o = await x(ctx, 'x-saint-elmo/outline', { channel: ctx.chat });
      schemaOk('OutlineResult', o);
      must(o.entries.length > 0, 'the outline is empty after several turns');
      return `${o.entries.length} entries`;
    });
  },
  async olderHistory(ctx, rec) {
    await rec.step('turns before a cursor load', async () => {
      const other = new Link(ctx.url, ctx.token, 30_000);
      await other.open();
      await other.initialize();
      const state = await other.subscribe(ctx.chat, { view: { turns: 1 } });
      const cursor = state?.turnsNextCursor;
      const total = (chatState(ctx).turns ?? []).length;
      try {
        must(cursor, `subscribe with view.turns 1 gave no turnsNextCursor, though the chat has ${total} turns`);
        await other.request('fetchTurns', { channel: ctx.chat, cursor });
        await other.waitFor('chat/turnsLoaded', () => other.actions(ctx.chat, 'chat/turnsLoaded')[0], 30_000);
        must((other.states.get(ctx.chat).turns ?? []).length > (state.turns ?? []).length, 'no older turns were loaded');
      } finally {
        await other.close();
      }
    });
  },
  async steer(ctx, rec) {
    await rec.step('a steering message reaches the running turn without stopping it', async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.count);
      await waitActive(ctx, turnId);
      setPending(ctx, 'steering', 'check-s1', PROMPTS.steer);
      const restart = ctx.link.profile?.dialect?.steer === 'restart';
      await ctx.link.waitFor('the steering message to be taken', () =>
        ctx.link.actions(ctx.chat, 'chat/pendingMessageRemoved').some(s => s.params.action.id === 'check-s1')
        || startedWith(ctx, 'check-s1') || (restart && ctx.link.actions(ctx.chat, 'chat/turnStarted').some(s => s.params.action.message?.text === PROMPTS.steer)), ctx.turnTimeoutMs);
      const t = await waitTurnEnd(ctx, turnId);
      if (!restart) must(t.state === 'complete', `the steered turn ended as ${t.state}`);
      const follow = startedWith(ctx, 'check-s1');
      if (follow && !finishedTurn(ctx, follow.turnId)) await waitTurnEnd(ctx, follow.turnId);
      return restart ? 'restart dialect' : 'injected';
    });
  },
  async queueEdit(ctx, rec) {
    await rec.step('a queued card is reordered and edited', async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.count);
      await waitActive(ctx, turnId);
      setPending(ctx, 'queued', 'check-e1', 'Fire check (edit): say one.');
      setPending(ctx, 'queued', 'check-e2', 'Fire check (edit): say two.');
      await ctx.link.waitFor('both cards', () => ['check-e1', 'check-e2'].every(id => queued(ctx).some(m => m.id === id)), 30_000);
      ctx.link.dispatch(ctx.chat, { type: 'chat/queuedMessagesReordered', order: ['check-e2', 'check-e1'] });
      await ctx.link.waitFor('the new order', () => queued(ctx).map(m => m.id).join() === 'check-e2,check-e1', 30_000);
      setPending(ctx, 'queued', 'check-e1', 'Fire check (edit): say uno.');
      await ctx.link.waitFor('the edit', () => queued(ctx).find(m => m.id === 'check-e1')?.message.text.endsWith('uno.'), 30_000);
      for (const id of ['check-e1', 'check-e2']) ctx.link.dispatch(ctx.chat, { type: 'chat/pendingMessageRemoved', kind: 'queued', id });
      await ctx.link.waitFor('the cards to go', () => !queued(ctx).some(m => m.id.startsWith('check-e')), 30_000);
      if (!finishedTurn(ctx, turnId)) await stopTurn(ctx, turnId);
    });
  },
  async queuePause(ctx, rec) {
    await rec.step('a Stop with a card waiting pauses the queue; Resume lifts it', async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.count);
      await waitActive(ctx, turnId);
      setPending(ctx, 'queued', 'check-p1', PROMPTS.queued);
      await ctx.link.waitFor('the card', () => queued(ctx).some(m => m.id === 'check-p1'), 30_000);
      await stopTurn(ctx, turnId);
      const meta = await ctx.link.waitFor('the queue to pause', () => chatState(ctx)._meta?.['saint-elmo/queue']?.queuePause && chatState(ctx)._meta['saint-elmo/queue'], 30_000);
      schemaOk('QueueMeta', meta);
      must(!startedWith(ctx, 'check-p1'), 'the card was sent although the queue is paused');
      const resumed = await x(ctx, 'x-saint-elmo/queueResume', { channel: ctx.chat });
      schemaOk('QueueResumeResult', resumed);
      const started = await ctx.link.waitFor('the card to start after Resume', () => startedWith(ctx, 'check-p1'), 60_000);
      await waitActive(ctx, started.turnId);
      if (!finishedTurn(ctx, started.turnId)) await stopTurn(ctx, started.turnId);
    });
  },
  async questions(ctx, rec) {
    await rec.step('an input request is answered', async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.question);
      const request = await ctx.link.waitFor('a question', () => {
        for (const p of chatState(ctx).activeTurn?.responseParts ?? []) if (p.kind === 'inputRequest' && p.response === undefined) return p.request;
        return finishedTurn(ctx, turnId) ? { finished: true } : undefined;
      }, ctx.turnTimeoutMs);
      must(!request.finished, 'the turn ended without asking a question');
      const answers: Record<string, any> = {};
      for (const q of request.questions ?? []) {
        const value = q.kind === 'number' ? { kind: 'number', value: 1 } : q.kind === 'boolean' ? { kind: 'boolean', value: true }
          : q.kind === 'singleSelect' ? { kind: 'selected', value: q.options?.[0]?.id } : { kind: 'text', value: 'mango' };
        answers[q.id] = { state: 'submitted', value };
      }
      ctx.link.dispatch(ctx.chat, { type: 'chat/inputCompleted', requestId: request.id, response: 'accept', answers });
      const t = await waitTurnEnd(ctx, turnId);
      must(t.state === 'complete', `the turn ended as ${t.state}`);
    });
  },
  async attachments(ctx, rec) {
    await rec.step('an image and a text file are sent with a turn and read back', async () => {
      const png = path.join(ctx.folder, 'fire-check.png');
      const txt = path.join(ctx.folder, 'fire-check.txt');
      fs.writeFileSync(png, PNG);
      fs.writeFileSync(txt, 'Fire check: a small text file.\n');
      const attachments = [
        { type: 'resource', label: 'fire-check.png', displayKind: 'image', uri: fileUri(png), contentType: 'image/png', sizeHint: PNG.length },
        { type: 'resource', label: 'fire-check.txt', displayKind: 'document', uri: fileUri(txt), contentType: 'text/plain' },
      ];
      const { turnId } = await startTurn(ctx, PROMPTS.attachments, { attachments });
      const t = await waitTurnEnd(ctx, turnId);
      must(t.state === 'complete', `the turn ended as ${t.state}`);
      must((t.message.attachments ?? []).length === 2, 'the turn lost its attachments');
      for (const [file, att] of [[png, attachments[0]], [txt, attachments[1]]] as const) {
        const back = await ctx.link.request('resourceRead', { channel: ROOT, uri: att.uri, encoding: 'base64' });
        must(Buffer.from(back.data, 'base64').equals(fs.readFileSync(file)), `${att.label} read back differs`);
      }
    });
  },
  async attachmentUpload(ctx, rec) {
    await rec.step("bytes go into the home's own store and come back as a path", async () => {
      const data = Buffer.from('Fire check upload\n');
      const start = await x(ctx, 'x-saint-elmo/attachmentUploadStart', { channel: ctx.chat, name: 'fire-upload.txt', byteLength: data.length });
      schemaOk('UploadStartResult', start);
      schemaOk('UploadAppendResult', await x(ctx, 'x-saint-elmo/attachmentUploadAppend', { channel: ctx.chat, uploadId: start.uploadId, offset: 0, contentBase64: data.toString('base64') }));
      const done = await x(ctx, 'x-saint-elmo/attachmentUploadCommit', { channel: ctx.chat, uploadId: start.uploadId });
      schemaOk('UploadCommitResult', done);
      must(fs.existsSync(done.path) && fs.readFileSync(done.path).equals(data), `the stored file ${done.path} is missing or differs`);
    });
  },
  async files(ctx, rec) {
    await rec.step('list, read, resolve; a stale ifMatch refused; create, move and delete, all inside the check folder', async () => {
      const dir = path.join(ctx.folder, `fire-check-files-${process.pid}`);
      const q = (p: string) => fileUri(p);
      await ctx.link.request('resourceMkdir', { channel: ROOT, uri: q(dir) });
      const note = path.join(dir, 'note.txt');
      await ctx.link.request('resourceWrite', { channel: ROOT, uri: q(note), data: 'first', encoding: 'utf-8', createOnly: true });
      const listed = await ctx.link.request('resourceList', { channel: ROOT, uri: q(dir) });
      must(listed.entries.some((e: any) => e.name === 'note.txt'), 'resourceList does not show the new file');
      const read = await ctx.link.request('resourceRead', { channel: ROOT, uri: q(note), encoding: 'utf-8' });
      must(read.data === 'first', 'resourceRead gave other content');
      const before = await ctx.link.request('resourceResolve', { channel: ROOT, uri: q(note) });
      must(before.etag, 'resourceResolve gives no etag');
      await ctx.link.request('resourceWrite', { channel: ROOT, uri: q(note), data: 'second', encoding: 'utf-8', ifMatch: before.etag });
      let refused = false;
      try { await ctx.link.request('resourceWrite', { channel: ROOT, uri: q(note), data: 'third', encoding: 'utf-8', ifMatch: before.etag }); }
      catch (err: any) { refused = err?.code === -32011 || /conflict/i.test(String(err?.message)); }
      must(refused, 'a write with a stale ifMatch was not refused with Conflict');
      await ctx.link.request('resourceMove', { channel: ROOT, source: q(note), destination: q(path.join(dir, 'moved.txt')) });
      must(fs.existsSync(path.join(dir, 'moved.txt')), 'resourceMove did not move the file');
      await ctx.link.request('resourceDelete', { channel: ROOT, uri: q(dir), recursive: true });
      must(!fs.existsSync(dir), 'resourceDelete left the folder');
    });
  },
  async search(ctx, rec) {
    await rec.step('a path search and a text search in the check folder', async () => {
      const needle = `needle-${randomUUID().slice(0, 8)}`;
      const file = path.join(ctx.folder, 'fire-check-search.txt');
      fs.writeFileSync(file, `look: ${needle}\n`);
      try {
        const paths = await x(ctx, 'x-saint-elmo/findPaths', { channel: ctx.chat, query: 'fire-check-search' });
        schemaOk('FindPathsResult', paths);
        must(paths.paths.some((p: any) => p.uri.endsWith('fire-check-search.txt')), 'findPaths did not find the file');
        const found = await x(ctx, 'x-saint-elmo/search', { channel: ctx.chat, query: needle });
        schemaOk('SearchResult', found);
        must(found.matches.length > 0, 'search did not find the text');
      } finally {
        fs.rmSync(file, { force: true });
      }
    });
  },
  async git(ctx, rec) {
    await rec.step('a git status in the check folder', async () => schemaOk('GitStatusResult', await x(ctx, 'x-saint-elmo/gitStatus', { channel: ctx.chat })));
  },
  async backgroundWork(ctx, rec) {
    await rec.step('background work is shown while it runs', async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.background);
      await waitTurnEnd(ctx, turnId);
      must(ctx.link.actions(ctx.chat, 'chat/backgroundWorkSet').length > 0, 'no chat/backgroundWorkSet was sent');
    });
  },
  async start(ctx, rec, extra) {
    await rec.step('a chat started in the check folder appears in the tree', async () => {
      const uri = `ahp-session:/${randomUUID()}`;
      const provider = ctx.link.states.get(ROOT)?.agents?.[0]?.provider ?? ctx.entry.agent;
      await ctx.link.request('createSession', { channel: uri, provider, workingDirectories: [ctx.folderUri] });
      ctx.created.push(uri);
      const session = await ctx.link.subscribe(uri);
      await ctx.link.waitFor('the new session to be ready', () => ctx.link.states.get(uri)?.lifecycle === 'ready' || (ctx.link.states.get(uri)?.lifecycle === 'failed' && { failed: true }), 60_000)
        .then(v => must(!(v as any).failed, 'the new session failed to start'));
      const listed = await ctx.link.request('listSessions', { channel: ROOT });
      must(listed.items.some((s: any) => s.resource === uri), 'listSessions does not list the new chat');
      extra.startedSession = uri;
      extra.startedChat = ctx.link.states.get(uri)?.defaultChat ?? session?.chats?.[0]?.resource;
    });
  },
  async closeReopen(ctx, rec, extra) {
    await rec.step('close and reopen a chat the check started', async () => {
      must(extra.startedChat, 'needs a chat the check started, and start did not pass');
      schemaOk('CloseResult', await x(ctx, 'x-saint-elmo/close', { channel: extra.startedChat, stop: true }));
      schemaOk('ClosedResult', await x(ctx, 'x-saint-elmo/closed', { channel: ROOT }));
      schemaOk('ReopenResult', await x(ctx, 'x-saint-elmo/reopen', { channel: extra.startedChat }));
    });
  },
  async handoff(ctx, rec) {
    await rec.step('the hand-off context reads, and a launch makes one chat', async () => {
      schemaOk('HandoffContextResult', await x(ctx, 'x-saint-elmo/handoffContext', { channel: ctx.chat }));
      const uri = `ahp-session:/${randomUUID()}`;
      const provider = ctx.link.states.get(ROOT)?.agents?.[0]?.provider ?? ctx.entry.agent;
      await ctx.link.request('createSession', { channel: uri, provider, workingDirectories: [ctx.folderUri] });
      ctx.created.push(uri);
    });
  },
  async reveal(ctx, rec) {
    await rec.step('reveal answers', async () => schemaOk('RevealResult', await x(ctx, 'x-saint-elmo/reveal', { channel: ctx.chat, action: 'show' })));
  },
  async models(ctx, rec) {
    const schemaOf = () => chatState(ctx).config?.schema ?? ctx.link.states.get(ctx.session)?.config?.schema;
    await rec.step("each agent's models are listed, and the chat's model is one of them", () => {
      const agents: any[] = ctx.link.states.get(ROOT)?.agents ?? [];
      const ids = new Set<string>(agents.flatMap((a: any) => (a.models ?? []).map((m: any) => m.id)));
      must(ids.size, "RootState.agents lists no models: list each agent your app can start with its models (AHP SessionModelInfo: id, name)");
      const prop = schemaOf()?.properties?.model;
      must(prop?.chatMutable, "the chat's config has no chatMutable 'model': put the chat's model choice there (an enum of your models' ids)");
      const values: string[] = prop.enum ?? [];
      must(values.length && values.every(v => ids.has(v)), `the chat's model choices (${values.join(', ') || 'none'}) are not all among RootState.agents' models`);
      return `${ids.size} model(s); this chat's: ${values.join(', ')}`;
    });
    await rec.step("the chat's model is written to another one and back (no turn)", async () => {
      const prop = schemaOf()?.properties?.model ?? {};
      const values: string[] = prop.enum ?? [];
      const current = chatState(ctx).config?.values?.model ?? prop.default ?? values[0];
      const other = values.find(v => v !== current);
      if (!other) return `only ${current} to choose`;
      for (const value of [other, current]) {
        const seq = ctx.link.dispatch(ctx.chat, { type: 'chat/configChanged', config: { model: value } });
        const echo = await ctx.link.waitFor(`the model write (${value})`, () => ctx.link.echoes(seq)[0], 30_000);
        must(!echo.rejectionReason, `writing model ${value} was refused: ${echo.rejectionReason}`);
        must(chatState(ctx).config?.values?.model === value, `the chat's model is not ${value} after writing it`);
      }
      return `${other}, then ${current} again`;
    });
  },
  async continue(ctx, rec) {
    let copySession = '';
    let copyChat = '';
    const before = JSON.stringify(plain(chatState(ctx).turns ?? []));
    await rec.step('the check chat is carried on in a chat the bridge runs, with its whole history', async () => {
      const result = await x(ctx, 'x-saint-elmo/continue', { channel: ctx.chat });
      schemaOk('ContinueResult', result);
      copySession = result.session;
      ctx.created.push(copySession);
      const listed = await ctx.link.request('listSessions', { channel: ROOT });
      const summary = (listed?.items ?? []).find((s: any) => s.resource === copySession);
      must(summary, `listSessions does not list the copy ${copySession}`);
      must(summary._meta?.['saint-elmo/continues'] === ctx.session, `the copy isn't tagged _meta["saint-elmo/continues"] with ${ctx.session}`);
      const session = await ctx.link.subscribe(copySession);
      copyChat = session?.defaultChat ?? session?.chats?.[0]?.resource;
      must(copyChat, "the copy's session has no chat");
      const copy = await ctx.link.subscribe(copyChat);
      must(copy?.interactivity !== 'read-only', 'the copy is read-only: your bridge runs it, so it takes sends');
      const source: any[] = chatState(ctx).turns ?? [];
      const turns: any[] = copy?.turns ?? [];
      must(turns.length === source.length && turns.every((t, i) => t.message?.text === source[i].message?.text),
        `the copy holds ${turns.length} turns; the check chat has ${source.length}: carry the whole history on`);
      return `${copySession}: ${turns.length} turns`;
    });
    await rec.step('the copy takes a turn, and the check chat is unchanged', async () => {
      must(copyChat, 'no copy to send to');
      const own = { chat: ctx.chat, session: ctx.session };
      ctx.chat = copyChat;
      ctx.session = copySession;
      try {
        const t = await startTurn(ctx, PROMPTS.carryOn);
        const done = await waitTurnEnd(ctx, t.turnId);
        must(done?.state === 'complete', `the copy's turn ended as ${done?.state}`);
      } finally {
        ctx.chat = own.chat;
        ctx.session = own.session;
      }
      must(JSON.stringify(plain(chatState(ctx).turns ?? [])) === before, 'the check chat changed: continue must leave the source as it was');
    });
  },
  async rename(ctx, rec) {
    await rec.step('the check chat takes back the title it has (a rename that changes nothing)', async () => {
      const listed = await ctx.link.request('listSessions', { channel: ROOT });
      const title = ctx.link.states.get(ctx.session)?.title ?? (listed?.items ?? []).find((s: any) => s.resource === ctx.session)?.title;
      must(typeof title === 'string' && title, 'the check chat has no title to set');
      const seq = ctx.link.dispatch(ctx.session, { type: 'session/titleChanged', title });
      const echo = await ctx.link.waitFor('the rename to be answered', () => ctx.link.echoes(seq)[0], 20_000);
      must(!echo.rejectionReason, `the rename was refused: ${echo.rejectionReason}`);
      must(ctx.link.echoes(seq).length === 1, 'the rename came back more than once');
      must(ctx.link.states.get(ctx.session)?.title === title, 'the title changed');
      return title;
    });
  },
  async accountUsage(ctx, rec) {
    await rec.step('the usage meter answers', async () => {
      const result = await x(ctx, 'x-saint-elmo/accountUsage', { channel: ROOT });
      schemaOk('AccountUsageResult', result);
      return `${Object.keys(result.rateLimits ?? {}).length} provider(s)`;
    });
  },
  async homeState(_ctx, rec) {
    await rec.step('declared (the check cannot take the home away)', () => 'declared');
  },
  async pace(ctx, rec, extra) {
    const glanced = () => !!ctx.lastTurnComplete && !!extra.glance?.actions(ctx.chat).some(s => s.params.serverSeq === ctx.lastTurnComplete!.serverSeq);
    if (extra.glance && ctx.lastTurnComplete && !glanced()) await extra.glance.waitFor('the glance subscription', () => glanced() || undefined, 3_000).catch(() => undefined);
    if (extra.glance && !glanced()) {
      // A check of what changed ran no turn while the glance subscription was open: one short one.
      await rec.step('a short turn while the glance subscription is open', async () => {
        const t = await startTurn(ctx, PROMPTS.pace);
        await waitTurnEnd(ctx, t.turnId);
        await extra.glance!.waitFor('the glance subscription to see it end', () => glanced() || undefined, 3_000).catch(() => undefined);
      });
    }
    await rec.step('a glance subscription still delivers within 1.5 s', () => {
      must(extra.glance && ctx.lastTurnComplete, 'no turn ran while the glance subscription was open');
      const seen = extra.glance.actions(ctx.chat).find(s => s.params.serverSeq === ctx.lastTurnComplete!.serverSeq);
      must(seen, 'the glance subscription never got the last turn\'s end');
      // both times as wall-clock: each link counts from its own start
      const lag = (seen.at - extra.glance.now()) - (ctx.lastTurnComplete!.at - ctx.link.now());
      rec.timings.glanceLagMs = Math.max(0, lag);
      must(lag <= 1500, `the glance subscription lagged ${lag} ms`);
    });
  },
};

/** The order capabilities run in: cheap reads first, then turns, then the ones that start and close chats. */
export const CAPABILITY_ORDER = ['models', 'usage', 'accountUsage', 'items', 'workspaces', 'statusWords', 'agentRef', 'crew', 'where', 'outline', 'olderHistory', 'rename', 'continue',
  'steer', 'queueEdit', 'queuePause', 'questions', 'attachments', 'attachmentUpload', 'files', 'search', 'git',
  'backgroundWork', 'start', 'closeReopen', 'handoff', 'reveal', 'homeState', 'pace'];
const UNCONFIRMED = new Set(['reveal', 'homeState']);
const UNCONFIRMED_WHY: Record<string, string> = {
  reveal: 'It answers; whether the app really came forward only the user can see.',
  homeState: 'Declared; the check cannot take the home app away to see the notice.',
};

/** Capabilities that read what Live's turn produced: a check of what changed runs Live again for them. */
export const NEED_LIVE = ['usage', 'items', 'pace'];

/** Every declared capability, each on its own, but the ones in ``keep`` (a check of what changed): those are reported
 * as skipped, their last result standing. */
export async function checkCapabilities(ctx: Context, keep: ReadonlySet<string> = new Set()): Promise<Record<string, Check>> {
  const out: Record<string, Check> = {};
  const profile = ctx.link.profile;
  if (!profile) return out;
  const declared = new Set<string>(profile.capabilities ?? []);
  const notOffered: Record<string, string> = profile.notOffered ?? {};
  const extra: CapExtra = {};
  if (declared.has('pace') && !keep.has('pace')) {
    extra.glance = new Link(ctx.url, ctx.token, 30_000);
    await extra.glance.open();
    await extra.glance.initialize();
    await extra.glance.subscribe(ctx.chat, { _meta: { 'saint-elmo/pace': 'glance' } });
  }
  for (const cap of CAPABILITY_ORDER) {
    if (!declared.has(cap)) {
      out[cap] = notOffered[cap] ? { result: 'notOffered', reason: notOffered[cap], steps: [] }
        : { result: 'skipped', reason: 'Not declared, and no reason given.', steps: [] };
      continue;
    }
    if (keep.has(cap)) {
      out[cap] = { result: 'skipped', reason: KEPT, steps: [] };
      continue;
    }
    if (chatState(ctx).activeTurn) {
      try { await stopTurn(ctx, chatState(ctx).activeTurn.id); } catch { /* the next check says so */ }
    }
    const rec = new Recorder(ctx.link);
    await CAPS[cap](ctx, rec, extra);
    const result = rec.result();
    if (result.result === 'passed' && UNCONFIRMED.has(cap)) { result.result = 'unconfirmed'; result.reason = UNCONFIRMED_WHY[cap]; }
    out[cap] = result;
  }
  await extra.glance?.close();
  return out;
}

export async function cleanUp(ctx: Context): Promise<string[]> {
  const notes: string[] = [];
  for (const uri of ctx.created) {
    try {
      await ctx.link.request('disposeSession', { channel: uri });
    } catch {
      const chat = ctx.link.states.get(uri)?.defaultChat;
      try { if (chat) await ctx.link.request('x-saint-elmo/close', { channel: chat, stop: true }); }
      catch { notes.push(`could not close ${uri}`); }
    }
  }
  const active = chatState(ctx).activeTurn;
  if (active) { try { await stopTurn(ctx, active.id); } catch { notes.push('the check chat was left working'); } }
  return notes;
}

export { IDLE };
