/// <reference path="../../hud/src/shell.ts" />
// (the reference above: window.fireShell, used by actOnHome, is declared there)
// Fire host file (Fire contract): the homes
// the engine has connected (GET /api/homes) and which one the side panel shows. Several homes are switched in the
// panel's rail, one at a time; the picked home's projects › workspaces › chats fill the panel. A "+" below
// the homes opens the setup card. Orca works like any other app: on the rail when it's on this Mac,
// disconnected and connected again the same way; the default pick and the fallback are the first connected app. A
// picked app that is reconnecting, starting or not open keeps the pick; one that left the rail gives it up.
'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { watchView } from '@elmo/ui/view-changes';
import { homeOfId, setOffers } from './offers';
import { engineFetch, engineJson, engineRequest, failedRequest, requestLine, unreadableAnswer } from './request-error';

export type HomeSection = Readonly<{
  id: string;
  label: string;
  icon: string;
  headerIcon?: string;
  view: string;
  /** The app's search: the chat panel, its filter ready to type in. */
  filter?: true;
  unavailable?: string;
  /** Where the page belongs: the left strip unless it says otherwise. */
  placement?: 'top' | 'left' | 'project-header' | 'project-footer' | 'right' | 'settings';
  scope?: 'folder' | 'source-control' | 'git' | 'ssh';
  setting?: Readonly<{ key: string; default: boolean }>;
  railVisible?: boolean;
}>;

export type Home = Readonly<{
  id: string;
  name: string;
  agent: string;
  /** waiting (no bridge to reach yet) · starting · connected (Fire can reach its bridge) · unreachable; Orca also
   * reconnecting (its live connection is coming back) and available (on this Mac, disconnected). */
  state: string;
  /** What's in the way, in a line, when it isn't connected. */
  reason?: string;
  /** The name of that reason (engine/fire_engine/homes/said.py), also while Fire tries again after it. */
  cause?: string;
  /** That reason for setup's tile, which has the app's name above it: two lines at most. */
  short?: string;
  /** The machine's own words behind that reason, with Fire's version: what Copy takes beside the sentence. */
  details?: string;
  action?: string;
  /** The app's own name for that action, where it isn't the usual one (Goose has a setup, not a sign-in). */
  step?: string;
  /** What that action adds to this machine, where it is known (an app's command-line tool). */
  bytes?: number;
  /** What it brings along because it is missing here (Pi's Node.js). */
  with?: readonly string[];
  secondaryAction?: string;
  account?: string;
  /** Connected, with one thing that didn't work, in one sentence (its settings didn't take Fire's window tools). */
  note?: string;
  /** That sentence for setup's tile: two lines at most. */
  noteShort?: string;
  /** What it offers: the core, and every capability its bridge declares. */
  switchedOn?: readonly string[];
  /** Each capability its bridge doesn't offer, in the bridge's own words. */
  notOffered?: Readonly<Record<string, string>>;
  /** What its bridge last sent back when something didn't work (a refused action, a failed request). */
  lastError?: Readonly<{ text: string; at?: string }>;
  /** True once its bridge lists the agent's own chat (GET /api/homes/<id>/setup shows it). */
  setupChat?: boolean;
  /** Built into Fire (Orca): its bridge comes with it, so the "+" card connects it again in one click. */
  builtIn?: boolean;
  /** The connected app’s feature rail, in the order its bridge declares. */
  sections?: readonly HomeSection[];
  /** App-specific controls offered in Fire's Settings. */
  settings?: Readonly<{ commandLine?: boolean; mcpRegistration?: boolean }>;
  /** A development read-only preview lists an app here only for its Settings pages (or to say it isn't installed). */
  settingsOnly?: boolean;
}>;

/** The agent's own chat, where it connected itself: read-only, its newest messages. */
export type SetupChat = Readonly<{
  title: string;
  readOnly: boolean;
  working?: boolean;
  messages: readonly Readonly<{ role: string; text: string }>[];
}>;

export async function fetchSetupChat(id: string, fetcher: Fetch = fetch): Promise<SetupChat | null> {
  const response = await fetcher(`/api/homes/${encodeURIComponent(id)}/setup`);
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as SetupChat | null;
  return body && Array.isArray(body.messages) ? body : null;
}

/** The setup message for the rail's "+" card (START.md's message, this door's address filled in); absent when the
 * engine has homes off. */
export type BridgeSuggestion = Readonly<{ id: string; name: string; agent: string }>;
export type HomesSetup = Readonly<{ message: string; guide?: string; suggestions?: readonly BridgeSuggestion[] }>;
/** An app with a built-in bridge that isn't on this machine: setup's page two offers to download it (its vendor's own
 *  installer), then it connects like a found one. `what` is what it is ("Command line"); `bytes` the space it takes, with what comes
 *  along because it is missing here (`with`, their names). */
export type AppDownload = Readonly<{ id: string; name: string; agent: string; what: string; bytes?: number; with?: readonly string[] }>;
export type HomesAnswer = Readonly<{ homes: readonly Home[]; setup: HomesSetup | null; downloads?: readonly AppDownload[];
  /** The one app setup puts forward (connection_setup.recommended), or null. */ recommended?: string | null;
  /** an answer has come */ loaded?: boolean }>;

export const ORCA_HOME = 'orca';
const KEY = 'fire.home';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function fetchHomes(fetcher: Fetch = fetch, rescan = false): Promise<HomesAnswer> {
  const label = 'Reading the connected apps';
  const init = rescan ? { headers: { 'X-Fire-Rescan': '1' } } : undefined;
  const response = await engineFetch(label, fetcher, '/api/homes', init);
  if (response.status === 404) return { homes: [], setup: null }; // an engine from before homes
  if (!response.ok) throw await failedRequest(label, requestLine(undefined, '/api/homes'), response);
  const body = await engineJson<{ homes?: unknown; downloads?: unknown; recommended?: unknown; setup?: { message?: unknown; guide?: unknown; suggestions?: unknown } }>(label, '/api/homes', init, response);
  if (!Array.isArray(body.homes)) throw unreadableAnswer(label, requestLine(undefined, '/api/homes'), response);
  const message = body.setup && typeof body.setup.message === 'string' ? body.setup.message : null;
  const suggestions = Array.isArray(body.setup?.suggestions) ? (body.setup.suggestions as BridgeSuggestion[])
    .filter((row) => row && typeof row.id === 'string' && typeof row.name === 'string' && typeof row.agent === 'string') : [];
  return {
    homes: (body.homes as Home[]).filter((h) => h && typeof h.id === 'string'),
    setup: message ? { message, suggestions, ...(typeof body.setup?.guide === 'string' ? { guide: body.setup.guide } : {}) } : null,
    downloads: Array.isArray(body.downloads) ? (body.downloads as AppDownload[])
      .filter((row) => row && typeof row.id === 'string' && typeof row.name === 'string' && typeof row.what === 'string') : [],
    recommended: typeof body.recommended === 'string' ? body.recommended : null,
  };
}

/** Install one of setup's other apps, then connect it (POST /api/homes/<id>/download): setup's Continue only, for the
 *  apps the user selected; the engine refuses any other caller. */
export async function downloadApp(id: string, fetcher: Fetch = fetch): Promise<void> {
  await engineRequest('Installing the app', fetcher, `/api/homes/${encodeURIComponent(id)}/download`,
    { method: 'POST', headers: { 'X-Fire-Action': '1' } }, { needsOk: true });
}

/** The homes the rail offers: connected ones, in the engine's order (Orca first when it's connected). */
export function connectedHomes(homes: readonly Home[]): Home[] {
  return homes.filter((h) => h.state === 'connected');
}

/** Built-in apps on this Mac that the user disconnected: the "+" card offers them back, one click each. */
export function availableHomes(homes: readonly Home[]): Home[] {
  return homes.filter((h) => h.state === 'available' || !!h.action);
}

/** Still on the rail: listed, and not waiting on the "+" card after the user disconnected it. */
export function onRail(homes: readonly Home[], id: string): boolean {
  return homes.some((h) => h.id === id && h.state !== 'available');
}

/** The engine's latest homes (the last answer useHomes read), for the fallback outside React. */
let lastHomes: readonly Home[] = [];

/** The pick moves to the first connected app other than ``leaving`` (the picked one, by default); with none connected the
 *  pick stays, so a per-app store never meets an empty home. Returns the new pick, or null. */
export function fallBackHome(leaving: string = picked): string | null {
  const next = connectedHomes(lastHomes).find((h) => h.id !== leaving);
  if (!next) return null;
  pickHome(next.id);
  return next.id;
}

// ── the picked home: one small store, shared by the rail and the tree's poll ──

function readPicked(): string {
  try {
    return window.localStorage.getItem(KEY) || ORCA_HOME;
  } catch {
    return ORCA_HOME;
  }
}

let picked: string = typeof window === 'undefined' ? ORCA_HOME : readPicked();
const listeners = new Set<() => void>();

export function pickedHome(): string {
  return picked;
}

export function pickHome(id: string): void {
  if (id === picked) return;
  picked = id;
  try {
    window.localStorage.setItem(KEY, id);
  } catch {
    /* private window: the pick lasts this page only */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The name of a chat's (or workspace's) app, for a place that has no name of its own for it yet: an id is never shown. */
export function appNameOf(id: string): string {
  const app = homeOfId(id) ?? ORCA_HOME;
  return lastHomes.find((home) => home.id === app)?.name
    ?? app.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

/** The agent whose icon a chat's app has on the rail, for a chat whose own agent isn't known yet. */
export function appAgentOf(id: string): string {
  const app = homeOfId(id) ?? ORCA_HOME;
  return lastHomes.find((home) => home.id === app)?.agent ?? app;
}

/** A chat's app and whether it is connected now; null until the engine has said where the apps stand. */
export function useAppOfChat(id: string | null): { name: string; connected: boolean } | null {
  const { homes, loaded } = useHomes(!!id);
  if (!id || !loaded) return null;
  const app = homeOfId(id) ?? ORCA_HOME;
  return { name: appNameOf(id), connected: homes.some((home) => home.id === app && home.state === 'connected') };
}

/** Why a chat can't "Continue in terminal", in one sentence; null when it can. Orca does it, and only for its own
 *  chats: another app's chat never can, and Orca's own not while Orca isn't there (the app row's own reason). */
export function noTerminalReason(id: string, homes: readonly Home[]): string | null {
  if ((homeOfId(id) ?? ORCA_HOME) !== ORCA_HOME) return 'Only for Orca’s own chats';
  const orca = homes.find((home) => home.id === ORCA_HOME);
  return !orca || orca.state === 'connected' ? null : orca.reason || 'Orca isn’t connected';
}

/** The same, as the apps stand now. */
export function useNoTerminalReason(id: string): string | null {
  return noTerminalReason(id, useHomes().homes);
}

let shownApps: readonly string[] = [];

/** The apps on screen, the active pane's first: the engine connects those first (POST /api/homes/front). Sent when it
 *  changes, never on a timer. An engine from before it answers 404, and nothing depends on the answer. */
export function appsOnScreen(apps: readonly string[], fetcher: Fetch = fetch): void {
  const next = [...new Set(apps)];
  if (!next.length || next.join() === shownApps.join()) return;
  shownApps = next;
  sendFront({ apps: next }, fetcher);
}

/** The user clicked an app that isn't connected yet: it goes before everything else, at once. */
export function connectNow(id: string, fetcher: Fetch = fetch): void {
  sendFront({ apps: [id, ...shownApps.filter((app) => app !== id)], clicked: true }, fetcher);
}

function sendFront(body: { apps: readonly string[]; clicked?: boolean }, fetcher: Fetch): void {
  void Promise.resolve(fetcher('/api/homes/front', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) })).catch(() => {});
}

export function usePickedHome(): string {
  return useSyncExternalStore(subscribe, pickedHome, () => ORCA_HOME);
}

/** Per-app memory: call `listener(home)` whenever the rail's pick changes, outside React (the split
 *  panes keep one snapshot per app, as Orca keeps one per worktree). Returns the unsubscribe. */
export function onPickedHome(listener: (home: string) => void): () => void {
  return subscribe(() => listener(picked));
}

type HomeReader = (answer: HomesAnswer) => void;
type HomeReads = {
  readers: Set<HomeReader>;
  view?: HomesAnswer;
  rescan: boolean;
  feed?: ReturnType<typeof watchView<HomesAnswer>>;
};
const homeReads = new WeakMap<Fetch, HomeReads>();

/** Explicit rescans also find apps installed outside the engine. Those installers cannot publish here. */
export async function refreshHomes(fetcher: Fetch = fetch, rescan = false): Promise<void> {
  const store = homeReads.get(fetcher);
  if (!store?.feed) return;
  store.rescan ||= rescan;
  await store.feed.refresh();
}

/** Share the snapshot and fetches among the rail, setup chooser and handoff on this page. */
export function watchHomes(reader: HomeReader, fetcher: Fetch = fetch, rescan = false) {
  let reads = homeReads.get(fetcher);
  if (!reads) {
    reads = { readers: new Set(), rescan };
    homeReads.set(fetcher, reads);
  }
  const store = reads;
  store.readers.add(reader);
  if (!store.feed) {
    store.feed = watchView('homes', () => {
      const fresh = store.rescan;
      store.rescan = false;
      return fetchHomes(fetcher, fresh);
    }, (answer) => {
      store.view = { ...answer, loaded: true };
      if (fetcher === fetch) {
        lastHomes = answer.homes;
        setOffers(answer.homes); // every layer for any app: what each app's chats offer (offers.ts)
        if (!onRail(answer.homes, picked)) fallBackHome();
      }
      for (const notify of store.readers) notify(store.view);
    });
  } else {
    if (rescan) void refreshHomes(fetcher, true);
    else if (store.view) reader(store.view);
  }
  return () => {
    store.readers.delete(reader);
    if (!store.readers.size) {
      store.feed?.stop();
      homeReads.delete(fetcher);
    }
  };
}

/** The engine's homes and its setup message, as the engine publishes them (``homes`` on the view-changes feed; a page
 *  without the feed reads them again every half minute). A picked home that has left the rail falls back to the first
 *  connected app. Off (``enabled`` false) while something else supplies them. */
export function useHomes(enabled = true): HomesAnswer & { refresh: () => Promise<void> } {
  const [answer, setAnswer] = useState<HomesAnswer>({ homes: [], setup: null });
  useEffect(() => enabled ? watchHomes(setAnswer) : undefined, [enabled]);
  return { ...answer, refresh: () => refreshHomes() };
}

/** Disconnect an app: its entry goes, its bridge stops and it leaves the panel (POST /api/homes/<id>/disconnect). Its
 * agent can connect it again; Orca, built in, from the "+" card. */
export async function disconnectHome(id: string, fetcher: Fetch = fetch): Promise<{ id: string; name: string }> {
  const body = await engineRequest<{ name?: string }>('Disconnecting the app', fetcher, `/api/homes/${encodeURIComponent(id)}/disconnect`, { method: 'POST' }, { needsOk: true });
  if (picked === id) fallBackHome(id);
  return { id, name: body.name ?? id };
}

/** Connect a built-in app again (Orca, from the "+" card: no paste, its bridge comes with Fire), and pick it: the
 * user just asked for its chats. POST /api/homes/<id>/connect. */
export async function connectHome(id: string, fetcher: Fetch = fetch): Promise<{ id: string; name: string }> {
  const body = await engineRequest<{ name?: string }>('Connecting the app', fetcher, `/api/homes/${encodeURIComponent(id)}/connect`, { method: 'POST' }, { needsOk: true });
  pickHome(id);
  return { id, name: body.name ?? id };
}

// Beside an app's name, show only the step. The full label names the button for screen readers.
const AGAIN = 'Try again';
export const APP_STEPS: Readonly<Record<string, string>> = {
  connect: 'Connect', reconnect: 'Reconnect', install: 'Get', update: 'Update',
  'sign-in': 'Sign in', setup: 'Set up', access: 'View access', quota: 'View access',
  'finish-hermes': 'Finish setup', 'enable-hermes-acp': 'Enable', 'repair-hermes': 'Repair',
  'open-code': 'Open', 'waiting-code': 'Open', 'open-claude': 'Open', 'open-orca': 'Open',
  retry: AGAIN, 'retry-install': AGAIN, 'start-orca': AGAIN, opening: AGAIN, 'signing-in': AGAIN,
};

export function actionButton(action: string | undefined, name: string, step?: string) {
  if (!action) return;
  const full = actionLabel(action, name, step);
  // The engine can ask for setup instead of sign-in, or another download instead of a retry.
  const label = step === APP_STEPS.setup || step === APP_STEPS.install ? step : APP_STEPS[action];
  if (full && label) return { label, full };
}

export function actionLabel(action: string, name: string, step?: string): string | undefined {
  if (step) return `${step} ${name}`;
  switch (action) {
    case 'connect': return `Connect ${name}`;
    case 'reconnect': return `Reconnect ${name}`;
    case 'install': return `Install ${name}`;
    case 'finish-hermes': return 'Finish Hermes setup';
    case 'enable-hermes-acp': return 'Enable Hermes connection';
    case 'repair-hermes': return 'Repair Hermes';
    case 'update': return `Update ${name}`;
    case 'open-code': case 'waiting-code': return 'Open Code in Claude';
    case 'open-claude': return 'Open Claude';
    case 'open-orca': return 'Open Orca';
    case 'sign-in':
      return ({ Codex: 'Sign in with ChatGPT', 'Claude Code': 'Continue in Claude', Hermes: 'Set up Hermes',
        OpenCode: 'Connect your provider in OpenCode' } as Record<string, string>)[name]
        ?? `Sign in to ${name}`;
    case 'access': case 'quota': return `View access in ${name === 'Codex' ? 'ChatGPT' : name === 'Claude Code' ? 'Claude' : name}`;
    case 'opening': case 'signing-in': case 'retry': case 'retry-install': case 'start-orca': return APP_STEPS[action];
    default: return undefined;
  }
}

/** Only called by the action button. The engine owns the pending connection across renders and doors. */
export async function actOnHome(id: string, action: string, fetcher: Fetch = fetch) {
  const label = 'Setting up the app';
  const path = (step: string) => `/api/homes/${encodeURIComponent(id)}/action/${encodeURIComponent(step)}`;
  const post = (step: string) => engineFetch(label, fetcher, path(step),
    { method: 'POST', headers: { 'X-Fire-Action': '1' } });
  const response = await post(action);
  const body = await response.json().catch(() => null) as { ok?: boolean; url?: string } | null;
  if (!response.ok || !body?.ok) throw await failedRequest(label, requestLine('POST', path(action)), response, body);
  if (body.url) {
    const host = window.fireShell;
    if (host?.capabilities.includes('openExternal')) {
      try { await host.send({ type: 'openExternal', url: body.url }); }
      catch { await post('handoff-failed'); }
    } else {
      await post('handoff');
    }
  }
}

/** The rail's homes, in the engine's order: Orca first when it's on this Mac (its bridge comes with Fire), then every
 * other home from the moment its agent registers it, connected or on its way. A disconnected built-in app
 * waits on the "+" card. */
export function railHomes(homes: readonly Home[]): Home[] {
  return homes.filter((h) => h.state !== 'available' && !h.settingsOnly);
}

/** A home not connected yet: 'busy' (a loading ring) while there's no bridge to reach yet or it starts, 'stuck' when
 * Fire can't reach the bridge it has. */
export function progressState(home: Home): 'busy' | 'stuck' | undefined {
  if (home.state === 'connected') return undefined;
  return home.state === 'unreachable' ? 'stuck' : 'busy';
}

/** Where one home stands, in a few words a newcomer reads (no "bridge"; the app's name comes before). */
export function progressWords(home: Home): string {
  switch (home.state) {
    case 'connected': return 'connected';
    case 'waiting': return 'waiting to connect';
    case 'starting': return 'connecting';
    case 'unreachable': return 'not answering';
    default: return home.state;
  }
}
