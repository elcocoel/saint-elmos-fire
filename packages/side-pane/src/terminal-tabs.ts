// Fire (new): a terminal shown as a tab in a pane. The pane's tab id (`terminal:<home>:<handle>`,
// split-model.ts) names the terminal; what the tab shows besides it (its title, its workspace, its binding, its own split
// of terminals) is kept here, per browser, so a reload shows the same tab. New ones come from the app's terminals.create,
// as Orca's tab.newTerminal makes one in the active group; a tab's ✕ closes the app's terminal tab (terminals.closeTab),
// asking first when a process is running in it, as Orca asks.
import { useSyncExternalStore } from 'react';
import { terminalTabId } from '@elmo/transcript/orca/store/split-model';
import type { TerminalResultBinding } from './list-with-details';
import { invokeViewCommand } from './view-command';
import { readField } from './list-with-details';

export type TerminalSplit = {
  handles: string[];
  active: string;
  expanded?: string;
  paneTitles: Record<string, string>;
  direction: 'horizontal' | 'vertical';
  stopped: string[];
};

export type TerminalTabFacts = {
  home: string;
  handle: string;
  workspace?: string;
  title: string;
  binding: Pick<TerminalResultBinding, 'handle' | 'send' | 'stop'>;
  canSplit: boolean;
  layout?: TerminalSplit;
  /** What Orca's host shows for each terminal of the tab: its live title (the PTY's, terminal.show) and its agent's
   *  state (terminal.agentStatus: working, permission, idle). */
  live?: Record<string, TerminalLive>;
};

export type TerminalLive = { title?: string; agentStatus?: 'working' | 'permission' | 'idle' | null };

/** Orca's terminal commands, as Search's New Terminal Tab names them (homes/orca/search.json). */
export const ORCA_TERMINAL_BINDING: TerminalResultBinding = {
  handle: 'terminal.handle', read: 'terminals.readSurface', send: 'terminals.send',
};

const KEY = 'fire.terminal-tabs';
const LIMIT = 64;
const listeners = new Set<() => void>();
let memory: Record<string, TerminalTabFacts> | null = null;

function valid(row: unknown): row is TerminalTabFacts {
  const value = row as Partial<TerminalTabFacts> | null;
  return !!value && typeof value.home === 'string' && typeof value.handle === 'string' && typeof value.title === 'string'
    && !!value.binding && typeof value.binding.send === 'string';
}

function all(): Record<string, TerminalTabFacts> {
  if (memory) return memory;
  memory = {};
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    for (const [id, row] of Object.entries(raw ?? {})) if (valid(row)) memory[id] = row;
  } catch { /* a browser that keeps nothing starts with none */ }
  return memory;
}

function save(next: Record<string, TerminalTabFacts>) {
  const ids = Object.keys(next);
  memory = ids.length > LIMIT ? Object.fromEntries(ids.slice(-LIMIT).map(id => [id, next[id]!])) : next;
  try { localStorage.setItem(KEY, JSON.stringify(memory)); } catch { /* this window keeps them */ }
  for (const listener of listeners) listener();
}

/** Keep a terminal's facts; its tab id. */
export function rememberTerminalTab(facts: TerminalTabFacts): string {
  const id = terminalTabId(facts.home, facts.handle);
  const before = all()[id];
  save({ ...all(), [id]: { ...facts, layout: facts.layout ?? before?.layout } });
  return id;
}

export function terminalTabFacts(id: string): TerminalTabFacts | undefined {
  return all()[id];
}

/** Which of an app's terminals are tabs here: a list of its terminals is read again when one opens or closes. */
export function useTerminalTabsOf(home: string | null): string {
  const read = () => (home ? Object.values(all()).filter(facts => facts.home === home).map(facts => facts.handle).sort().join('\n') : '');
  return useSyncExternalStore(subscribe, read, () => '');
}

/** The tab that shows this terminal (its own or one of its split's), if Fire has one. */
export function terminalTabOfHandle(handle: string): string | undefined {
  return Object.entries(all()).find(([, facts]) => liveHandles(facts).includes(handle) || facts.handle === handle)?.[0];
}

export function forgetTerminalTab(id: string) {
  if (!all()[id]) return;
  const next = { ...all() };
  delete next[id];
  save(next);
}

/** A terminal's live title and agent state, as Orca's host reports them; kept only when they change. */
export function saveTerminalLive(id: string, handle: string, live: TerminalLive) {
  const facts = all()[id];
  const before = facts?.live?.[handle];
  if (!facts || (before?.title === live.title && before?.agentStatus === live.agentStatus)) return;
  save({ ...all(), [id]: { ...facts, live: { ...facts.live, [handle]: live } } });
}

/** Rename Tab on a terminal (Orca's tab.rename): the name goes to the app (terminals.rename, Orca's terminal.rename,
 *  kept trimmed; blank gives the automatic title back) and the tab shows it at once, as the app's title then reads. An
 *  app with terminal commands of its own takes no name: the tab keeps it here. */
export async function renameTerminalTab(id: string, title: string) {
  const facts = all()[id];
  if (!facts) return;
  const handle = facts.layout?.active ?? facts.handle;
  const name = title.trim();
  if (!ownStop(facts.binding)) await invokeViewCommand('terminals.rename', { home: facts.home, kind: 'terminal', id: handle }, { title: name });
  const now = all()[id];
  if (now) saveTerminalLive(id, handle, { ...now.live?.[handle], title: name || undefined });
}

/** The tab's own split of terminals, kept as the pane changes it. */
export function saveTerminalSplit(id: string, layout: TerminalSplit) {
  const facts = all()[id];
  if (facts && facts.layout !== layout) save({ ...all(), [id]: { ...facts, layout } });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Every terminal tab's facts, so a tab strip draws again when a live title or agent state lands. */
export function useTerminalTabsFacts(): Readonly<Record<string, TerminalTabFacts>> {
  return useSyncExternalStore(subscribe, all, () => EMPTY);
}
const EMPTY: Readonly<Record<string, TerminalTabFacts>> = {};

export function useTerminalTabFacts(id: string | null | undefined): TerminalTabFacts | undefined {
  return useSyncExternalStore(subscribe, () => (id ? all()[id] : undefined), () => undefined);
}

/** A new terminal in a workspace of `home` (its app's terminals.create): its facts, kept; or why not. */
export async function createTerminalTab(home: string, workspace: string, canSplit: boolean): Promise<string> {
  const answer = await invokeViewCommand('terminals.create', { home, kind: 'workspace', id: workspace }, {});
  const handle = readField(answer, ORCA_TERMINAL_BINDING.handle);
  if (typeof handle !== 'string' || !handle) throw new Error('No terminal handle.');
  const title = readField(answer, 'terminal.title');
  return rememberTerminalTab({ home, handle, workspace, binding: ORCA_TERMINAL_BINDING, canSplit,
    title: typeof title === 'string' && title.trim() ? title.trim() : 'Terminal' });
}

/** The terminals of a tab that are still running (its split's, less the stopped). */
export function liveHandles(facts: TerminalTabFacts): string[] {
  const split = facts.layout;
  return split ? split.handles.filter(handle => !split.stopped.includes(handle)) : [facts.handle];
}

/** The name of a process running in any of these terminals (the app's terminals.inspectProcess), or null when each
 *  one is at its shell's prompt. A terminal that can't be asked counts as running. */
export async function runningProcess(home: string, handles: readonly string[]): Promise<string | null> {
  for (const handle of handles) {
    try {
      const answer = await invokeViewCommand('terminals.inspectProcess', { home, kind: 'terminal', id: handle }, {});
      const name = readField(answer, 'process.foregroundProcess');
      if (typeof name === 'string' && name) return name;
      if (readField(answer, 'process.hasChildProcesses') === true) return 'A process';
    } catch {
      return 'A process';
    }
  }
  return null;
}

/** The command an app closes its own terminals with, when it isn't Orca's: that app has no tabs, names or process list to
 *  ask for either. */
export function ownStop(binding: TerminalTabFacts['binding'] | undefined): string | undefined {
  return binding?.stop && binding.stop !== 'terminals.close' ? binding.stop : undefined;
}

/** Close the app's terminal tab (terminals.closeTab, every terminal of its split; or the app's `own` command). One already
 *  gone counts as closed. */
export async function closeTerminal(home: string, handle: string, own?: string): Promise<void> {
  try {
    await invokeViewCommand(own ?? 'terminals.closeTab', { home, kind: 'terminal', id: handle }, {});
  } catch {
    /* a stale handle: the terminal has gone already */
  }
}
