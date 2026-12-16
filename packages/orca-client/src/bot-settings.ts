// An Orca bot's settings, for Fire's settings pages (packages/side-pane/src/bot-page/settings): read from Orca through
// the engine (GET /api/bots/{id}/settings, engine/fire_engine/orca_bot_settings.py) and changed with Orca's own methods
// (POST /api/bots/{id}/settings {method, params}; the engine sends them as the person over Orca's pairing).
//
// Which settings page is open is the window's own (Orca's bot-settings-place.ts keeps it the same way): one place per
// bot, null when the bot's panel shows its tabs.
//
// Every change is the user's own (the window command bots.change, userOnly): Orca takes a bot's owner changes only
// from a person, and Fire's window can be driven by an agent (surface controls, the relay), so a press an agent makes
// is refused here, in the command's words, and nothing is sent.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { surfaceActions } from '@elmo/surface/actions';
import { runCommand } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** One change: Orca's method and its params. */
export type BotSettingsWrite = Readonly<{ method: string; params: Record<string, unknown> }>;

/** Orca's refusal, in Orca's words; `byOrca` when Orca itself said no (not the engine or the connection). */
export class BotWriteRefused extends Error {
  constructor(message: string, readonly byOrca: boolean) { super(message); }
}

export async function readBotSettings<T = unknown>(botId: string, fetcher: Fetch = fetch): Promise<T> {
  const response = await fetcher(`/api/bots/${encodeURIComponent(botId)}/settings`);
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't read this bot's settings.");
  return body;
}

/** Settings › Bots as Orca has it (GET /api/bots-settings): Enable bots, Automatic cleanup's rules, which connectors
 *  any bot is on, and the owner's group rooms. */
export type BotsGlobal = Readonly<{
  botsEnabled: boolean;
  cleanup: unknown;
  sharingOffered: boolean;
  connected: Record<string, boolean>;
  bots: readonly Readonly<{ id: string; name: string }>[];
  groups: readonly Readonly<{ id: string; name: string | null; revision: number | null; botIds: readonly string[] }>[];
}>;

export async function readBotsGlobal(fetcher: Fetch = fetch): Promise<BotsGlobal> {
  const response = await fetcher('/api/bots-settings');
  const body = await response.json().catch(() => null) as (BotsGlobal & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't read Orca's bot settings.");
  return body;
}

/** What Orca's New bot reads before the bot exists (GET /api/bots-new): agents, projects, Default permission and the
 *  host's platform. The shape is @elmo/orca-bots' NewBotRead. */
export async function readNewBot<T = unknown>(fetcher: Fetch = fetch): Promise<T> {
  const response = await fetcher('/api/bots-new');
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't read what Orca offers a new bot.");
  return body;
}

/** One agent's models for a new bot (GET /api/bots-new/models), as Orca lists them. */
export async function readNewBotModels<T = unknown>(agent: string, fetcher: Fetch = fetch): Promise<T[]> {
  const response = await fetcher(`/api/bots-new/models?agent=${encodeURIComponent(agent)}`);
  const body = await response.json().catch(() => null) as { models?: T[]; error?: string } | null;
  if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't list this agent's models.");
  return body.models ?? [];
}

/** A home file's text (SOUL.md, MEMORY.md, memory/<topic>.md), read from Orca; null when the file isn't there. */
export async function readBotHomeFile(botId: string, path: string, fetcher: Fetch = fetch): Promise<string | null> {
  const response = await fetcher(`/api/bots/${encodeURIComponent(botId)}/home-file?path=${encodeURIComponent(path)}`);
  const body = await response.json().catch(() => null) as { content?: string | null; error?: string } | null;
  if (!response.ok || !body) throw new Error(body?.error ?? `Couldn't read ${path}.`);
  return typeof body.content === 'string' ? body.content : null;
}

/** What an agent is told when its press would change a bot. */
export const BOTS_CHANGE_USER_ONLY = "Only the user changes Orca's bots: Orca takes a bot's owner changes only from a person.";

async function send(botId: string | null, write: BotSettingsWrite, fetcher: Fetch): Promise<unknown> {
  const url = botId ? `/api/bots/${encodeURIComponent(botId)}/settings` : '/api/bots';
  const response = await fetcher(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(write),
  });
  const body = await response.json().catch(() => null) as { ok?: boolean; result?: unknown; error?: string; refusedBy?: string } | null;
  if (!response.ok || !body?.ok) throw new BotWriteRefused(body?.error ?? "Orca didn't take that change.", body?.refusedBy === 'orca');
  return body.result;
}

const browserFetch: Fetch = (input, init) => fetch(input, init);
let sendWith: Fetch = browserFetch;

/** The window's one command for a bot's owner changes; the user's own (an agent's call or press is refused). */
surfaceActions.register(action('bots.change',
  "Change one of Orca's bots as its owner: a setting, a chat, an item, an automation, a group room, a new bot. The user's own.",
  { botId: { type: ['string', 'null'] }, method: { type: 'string' }, params: { type: 'object' } }, ['method'],
  async (args) => {
    try {
      return ok(await send((args.botId as string | null) ?? null, { method: String(args.method), params: (args.params ?? {}) as Record<string, unknown> }, sendWith));
    } catch (error) {
      return fail(error instanceof BotWriteRefused && error.byOrca ? 'refused_by_orca' : 'not_sent', (error as Error).message);
    }
  }, { userOnly: BOTS_CHANGE_USER_ONLY }));

/** Sends one change to Orca through bots.change; answers Orca's result, or throws its refusal (or the agent's).
 *  `botId` null: a new bot, a group room or a global switch. */
export async function writeBot(botId: string | null, write: BotSettingsWrite, fetcher?: Fetch): Promise<unknown> {
  sendWith = fetcher ?? browserFetch; // a test's fetch, else the page's
  const answer = await runCommand('bots.change', { botId, method: write.method, params: write.params });
  if (!answer.ok) throw new BotWriteRefused(answer.message, answer.code === 'refused_by_orca');
  return answer.result;
}

export type BotSettingsState<T> = Readonly<{
  read: T | null;
  failed: string | null;
  /** The last change Orca refused, in its words, until the next change. */
  refused: string | null;
  busy: boolean;
  send: (write: BotSettingsWrite) => Promise<unknown>;
  retry: () => void;
}>;

/** A bot's settings, read again whenever `revision` changes (the tree follows Orca's botsChanged) and after each change. */
export function useBotSettings<T>(botId: string | null, revision: unknown, fetcher: Fetch = fetch): BotSettingsState<T> {
  const [read, setRead] = useState<T | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!botId) return;
    if (shown.current !== botId) { setRead(null); setFailed(null); shown.current = botId; }
    let current = true;
    const timer = setTimeout(() => {
      readBotSettings<T>(botId, fetcher).then((next) => { if (current) { setRead(next); setFailed(null); } },
        (error: Error) => { if (current) setFailed(error.message); });
    }, 120); // a burst of live frames reads once
    return () => { current = false; clearTimeout(timer); };
  }, [botId, revision, attempt, fetcher]);
  const send = async (write: BotSettingsWrite) => {
    setBusy(true);
    setRefused(null);
    try {
      return await writeBot(write.method === 'settings.update' || write.method === 'bots.create' ? null : botId, write, fetcher);
    } catch (error) {
      setRefused((error as Error).message);
      throw error;
    } finally {
      setBusy(false);
      setAttempt((n) => n + 1); // Orca's answer is the record: read it back
    }
  };
  return { read, failed, refused, busy, send, retry: () => setAttempt((n) => n + 1) };
}

// ── which page is open, per bot (window only) ───────────────────────────────

/** 'root' is the settings view's first page; a page id is one of Orca's twelve (bot-settings-place.ts). */
export type BotSettingsPlace = Readonly<{
  page: string;
  memoryTab?: 'facts' | 'history';
  /** The row menu's Rename and Delete bot: the root opens with the name in focus, or Delete bot… asking. */
  focus?: 'name' | 'delete';
}>;

const places = new Map<string, BotSettingsPlace>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => { version += 1; listeners.forEach((listener) => listener()); };

/** Opens a bot's settings on `page` (the root when absent): the gear, the row menu's Bot settings…, the + menu's Agent
 *  settings…. The bot's panel shows it once the bot's pane is in front. */
export function openBotSettings(botId: string, page = 'root', memoryTab?: BotSettingsPlace['memoryTab'],
  focus?: BotSettingsPlace['focus']): void {
  places.set(botId, { page, ...(memoryTab ? { memoryTab } : {}), ...(focus ? { focus } : {}) });
  changed();
}

export function closeBotSettings(botId: string): void {
  if (places.delete(botId)) changed();
}

export function readBotSettingsPlace(botId: string): BotSettingsPlace | null {
  return places.get(botId) ?? null;
}

export function useBotSettingsPlace(botId: string | null): BotSettingsPlace | null {
  useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => version);
  return botId ? readBotSettingsPlace(botId) : null;
}
