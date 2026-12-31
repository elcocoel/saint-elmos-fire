// Fire (new): terminals as tabs in Fire's panes, as Orca opens one in the active group (tab.newTerminal).
//   - A terminal opens as a tab in the focused pane (or the pane whose "+" opened it): the layout stays, nothing takes the
//     whole window. Like a file it never takes the voice; it splits and moves with a drag as any tab does.
//   - Its ✕ (and ⌘W in it) closes the terminal in its app (terminals.closeTab, or the app's own command), the pane showing the tab before. While a
//     command runs in it, it asks first with Orca's CloseTerminalDialog words, unless "Closing an active chat or terminal"
//     is off. A terminal that ends (exit) closes its tab, as Orca's does.
//   - New Terminal (⌘T, the "+" menu's create row, Search's quick action) opens in the focused pane's workspace: its chat's,
//     or the terminal's in front.
import { lazy, Suspense, useEffect, useRef } from 'react';
import { TerminalWindow } from '@phosphor-icons/react';
import type { PaneTab } from '@elmo/transcript/orca/components/tab-bar/SortableTab';
import { groupOfTab, isChatTab, isTerminalTab, parseTerminalTab } from '@elmo/transcript/orca/store/split-model';
import { useSplitStore } from '@elmo/transcript/orca/store/split-store';
import {
  closeTerminal, createTerminalTab, forgetTerminalTab, liveHandles, ownStop, runningProcess, saveTerminalLive, saveTerminalSplit, terminalTabFacts,
  terminalTabOfHandle,
  useTerminalTabFacts, type TerminalTabFacts,
} from '@elmo/side-pane/terminal-tabs';
import { invokeViewCommand } from '@elmo/side-pane/view-command';
import type { TerminalPaneTarget } from '@elmo/side-pane/TerminalPane';
import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { surfaceActions } from '@elmo/surface/actions';
import { clickKey } from '@elmo/ui/shortcuts';
import { holdKeyboard } from '@elmo/ui/finger-focus';
import { action, fail, ok } from '@elmo/surface/command-kit';

const TerminalPane = lazy(() => import('@elmo/side-pane/TerminalPane'));

/** Orca's CloseTerminalDialog, for a running command. */
const ASK = { title: 'Stop the running command?', text: 'Its current work stops and won’t resume.', label: 'Stop and close' };

/** A terminal's tab as the strip draws it: its title (a pane title the user set first, then the live title Orca's host
 *  shows for the terminal in front, as Orca's tab follows its PTY), the terminal mark, and its agent's working light. */
export function terminalPaneTab(id: string): PaneTab {
  const facts = terminalTabFacts(id);
  const active = facts?.layout?.active ?? facts?.handle;
  const live = active ? facts?.live?.[active] : undefined;
  const title = (facts?.layout && facts.layout.paneTitles[facts.layout.active]) || live?.title || facts?.title || 'Terminal';
  return { id, title, agent: '', glyph: <TerminalWindow aria-hidden="true" />, closeVerb: 'Close', hint: title,
    working: live?.agentStatus === 'working' };
}

/** Asks first while a command runs (unless the user turned that off); then `close`. False when it didn't close. */
async function askThenClose(life: ChatLifecycle | null, home: string, handles: readonly string[],
  close: () => Promise<void>): Promise<boolean> {
  const running = (life?.liveTabs?.confirmActive ?? true) && handles.length ? await runningProcess(home, handles) : null;
  if (!running) { await close(); return true; }
  if (!life?.askConfirm) { life?.notify?.('A command is still running'); return false; }
  return new Promise((resolve) => life.askConfirm!(ASK.title, ASK.text, ASK.label, () => { void close().then(() => resolve(true)); }));
}

/** The tab leaves its pane (the pane shows the tab before) and its facts go. */
function dropTab(id: string) {
  useSplitStore.getState().closeTab(id);
  forgetTerminalTab(id);
}

/** A terminal the user closed, as Orca keeps it (recently-closed-terminal-tabs.ts): Reopen Closed Tab brings back a
 *  fresh shell in the workspace with the same title in the same pane, never the old shell, its screen or its agent. */
type ClosedTerminal = { home: string; workspace: string; canSplit: boolean; title?: string; groupId?: string; at: number };
const MAX_RECENT_CLOSED_TERMINAL_TABS = 10;
let closedTerminals: ClosedTerminal[] = [];

function rememberClosed(id: string, facts: TerminalTabFacts | undefined) {
  if (!facts?.workspace) return;
  const workspace = facts.workspace;
  const active = facts.layout?.active ?? facts.handle;
  const title = facts.layout?.paneTitles[active] || undefined;
  closedTerminals = [{ home: facts.home, workspace, canSplit: facts.canSplit, title,
    groupId: groupOfTab(useSplitStore.getState(), id) ?? undefined, at: Date.now() }, ...closedTerminals]
    .slice(0, MAX_RECENT_CLOSED_TERMINAL_TABS);
}

/** When the terminal Reopen Closed Tab would bring back was closed (ms), or null when none was. */
export function lastClosedTerminalAt(): number | null {
  return closedTerminals[0]?.at ?? null;
}

/** Terminals this window started (Orca's spawnedFreshPtyId), not ones it reattached to after a reload. */
const freshHandles = new Set<string>();
function markFresh(id: string) {
  const handle = terminalTabFacts(id)?.handle;
  if (handle) freshHandles.add(handle);
}

/** Reopen Closed Tab for a terminal: false when none was closed in this window. */
export async function reopenClosedTerminal(notify?: (text: string) => void): Promise<boolean> {
  const [closed, ...rest] = closedTerminals;
  if (!closed) return false;
  closedTerminals = rest;
  try {
    const id = await createTerminalTab(closed.home, closed.workspace, closed.canSplit);
    markFresh(id);
    const facts = terminalTabFacts(id);
    if (closed.title && facts) {
      saveTerminalSplit(id, { handles: [facts.handle], active: facts.handle, paneTitles: { [facts.handle]: closed.title },
        direction: 'vertical', stopped: [] });
    }
    const split = useSplitStore.getState();
    split.openTerminal(id, closed.groupId && split.groups[closed.groupId] ? closed.groupId : undefined);
    return true;
  } catch {
    notify?.('The terminal didn’t open');
    return false;
  }
}

/** A terminal tab's ✕, ⌘W in it, Close Tab: the terminal closes in its app, asking first while a command runs. */
export async function requestTerminalClose(id: string, life: ChatLifecycle | null): Promise<boolean> {
  const parsed = parseTerminalTab(id);
  if (!parsed) return false;
  const facts = terminalTabFacts(id);
  const live = facts ? liveHandles(facts) : [parsed.handle];
  if (!live.length) { dropTab(id); return true; }
  return askThenClose(life, parsed.home, live, async () => {
    const own = ownStop(facts?.binding);
    if (!own) rememberClosed(id, facts);
    await closeTerminal(parsed.home, parsed.handle, own);
    dropTab(id);
  });
}

/** One terminal of a tab's split: it closes in its app (terminals.close), asking first while a command runs in it. */
function requestPaneClose(home: string, handle: string, life: ChatLifecycle | null): Promise<boolean> {
  return askThenClose(life, home, [handle], async () => {
    try { await invokeViewCommand('terminals.close', { home, kind: 'terminal', id: handle }, {}); } catch { /* gone already */ }
  });
}

/** A pane's body while its terminal tab is in front. The terminal attaches again when its tab comes back (the app
 *  replays its screen). */
export function TerminalTabBody({ id }: { id: string }) {
  const facts = useTerminalTabFacts(id);
  const life = useChatLifecycle();
  const lifeRef = useRef(life);
  lifeRef.current = life;
  const parsed = parseTerminalTab(id);
  if (!parsed) return null;
  const known: TerminalTabFacts = facts ?? { home: parsed.home, handle: parsed.handle, title: 'Terminal',
    binding: { handle: 'terminal.handle', send: 'terminals.send' }, canSplit: false };
  const memory = {
    get layout() { return terminalTabFacts(id)?.layout; },
    set layout(next) { if (next) saveTerminalSplit(id, next); },
  };
  const target: TerminalPaneTarget = { ...known, memory, onLive: (handle, live) => saveTerminalLive(id, handle, live), onStopped: (handle, untouched) => {
    // every terminal of the tab has ended (exit): the tab closes, as Orca's does. Orca keeps a sole pane whose freshly
    // started shell ended before anything was typed in it, so its output shows why (pane-pty-exit.ts
    // keepsUntouchedFreshPane); its ✕ closes it.
    const now = terminalTabFacts(id);
    if (untouched && handle && freshHandles.has(handle) && now && (now.layout?.handles.length ?? 1) === 1) return;
    if (!now || !liveHandles(now).length) dropTab(id);
  } };
  return (
    <Suspense fallback={<p role="status" className="fm-terminal-status">Opening terminal…</p>}>
      <TerminalPane key={id} target={target} chrome="tab"
        dismiss={() => void requestTerminalClose(id, lifeRef.current)}
        closeOne={(handle) => requestPaneClose(known.home, handle, lifeRef.current)}
        leave={() => showInPane(id, isChatTab)} stepTab={(step) => stepTerminal(id, step)} />
    </Suspense>
  );
}

/** The newest other tab of `id`'s pane that `kind` takes, shown; false when there is none. */
function showInPane(id: string, kind: (tab: string) => boolean): boolean {
  const state = useSplitStore.getState();
  const groupId = groupOfTab(state, id);
  const group = groupId ? state.groups[groupId] : undefined;
  if (!group) return false;
  const tab = [...(group.recentTabIds ?? [])].reverse().find((other) => other !== id && kind(other) && group.tabOrder.includes(other));
  if (!tab) return false;
  state.activateTab(group.id, tab);
  return true;
}

/** Shows the tab of an Orca terminal (Manage sessions' row, as Orca's goes to its terminal); false when Fire has none. */
export function goToTerminal(handle: string): boolean {
  const id = terminalTabOfHandle(handle);
  const state = useSplitStore.getState();
  const groupId = id ? groupOfTab(state, id) : null;
  if (!id || !groupId) return false;
  state.activateTab(groupId, id);
  return true;
}

/** Next or previous terminal tab, in strip order, of `id`'s pane (Next terminal tab, Previous terminal tab). */
function stepTerminal(id: string, step: number): boolean {
  const state = useSplitStore.getState();
  const groupId = groupOfTab(state, id);
  const terminals = groupId ? state.groups[groupId]!.tabOrder.filter((tab) => isTerminalTab(tab)) : [];
  if (!groupId || terminals.length < 2) return false;
  state.activateTab(groupId, terminals[(terminals.indexOf(id) + step + terminals.length) % terminals.length]!);
  return true;
}

/** Where a new terminal goes: a workspace of an app, and the pane it opens in. */
export type TerminalPlace = { home: string; workspace: string; groupId: string | null };

/** Open a new terminal as a tab (terminals.create); the pane (or the focused one) shows it. Says why when it can't. */
export async function openNewTerminal(place: TerminalPlace, notify?: (text: string) => void): Promise<string | null> {
  const letGo = holdKeyboard(); // a finger's tap brings the keyboard now; the terminal takes it when it is there
  try {
    const id = await createTerminalTab(place.home, place.workspace, place.home === 'orca');
    markFresh(id);
    useSplitStore.getState().openTerminal(id, place.groupId);
    return id;
  } catch {
    letGo();
    notify?.('The terminal didn’t open');
    return null;
  }
}

/** New Terminal for the focused pane (⌘T, Orca's tab.newTerminal): the window's command `terminal.new`. */
export function useNewTerminalCommand(place: () => TerminalPlace | null, notify: (text: string) => void) {
  const latest = useRef({ place, notify });
  latest.current = { place, notify };
  useEffect(() => surfaceActions.register(action('terminal.new',
    `Open a new terminal as a tab in the focused pane, in its workspace (New Terminal Tab, ${clickKey() === '⌘' ? '⌘T' : 'Ctrl+T'}, as Orca’s tab.newTerminal). The user’s own: a terminal runs what is typed in it.`, {}, [],
    (_args, context) => {
      if (context.key && !context.key.event.isTrusted) return fail('unavailable', 'Only the user’s own key opens a terminal.');
      const where = latest.current.place();
      if (!where) return fail('unavailable', 'Pick a workspace first.');
      void openNewTerminal(where, latest.current.notify);
      return ok({ said: 'A terminal is opening in the focused pane.' });
    }, { userOnly: 'Only the user opens a terminal: it runs what is typed in it.' })), []);
}
