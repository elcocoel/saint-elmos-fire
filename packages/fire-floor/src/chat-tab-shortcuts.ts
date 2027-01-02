import { useEffect, useRef } from 'react';
import { shortcutsEnabled } from '@elmo/ui/shortcuts';
import { runCommandFor } from '@elmo/surface/commands';
import { requestChatRename } from '@elmo/chat-lifecycle/orca/components/tab-bar/use-sortable-tab-rename';
import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { pickHome, pickedHome } from '@elmo/orca-client/homes';
import { activateChatTab } from '@elmo/orca-client/live-chat-controls';
import { homeOfId } from '@elmo/orca-client/offers';
import { isAgentTab, isBrowserTab, isChatTab, isFileTab, isTerminalTab, type SplitState } from '@elmo/transcript/orca/store/split-model';
import { lastClosedTerminalAt, reopenClosedTerminal, requestTerminalClose } from './terminal-tabs';
import { closeBrowserTab } from './browser/browser-tabs';
import { useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { surfaceActions } from '@elmo/surface/actions';
import { beginChange } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import type { CallContext } from '@elmo/surface/actions';

type Group = SplitState['groups'][string];

const tabKind = (id: string | null | undefined) => (isFileTab(id) ? 'file' : isTerminalTab(id) ? 'terminal' : isBrowserTab(id) ? 'browser' : 'chat');

/** The strip's × and a terminal agent's dismiss. Hide a chat in the tree too, or bot sync puts it back. */
export function closePaneTab(id: string, life: ChatLifecycle | null) {
  if (isTerminalTab(id)) void requestTerminalClose(id, life);
  else if (isBrowserTab(id)) closeBrowserTab(id);
  else if (isFileTab(id) || !life) useSplitStore.getState().closeTab(id);
  else if (life.hide) life.hide(id, true);
  else life.requestClose(id);
}

export function nextChatTab(group: Group, direction: number, sameType: boolean, recent: boolean): string | undefined {
  const ids = recent
    ? [...(group.recentTabIds ?? [])].reverse().filter((id) => group.tabOrder.includes(id))
    : group.tabOrder.filter((id) => !sameType || tabKind(id) === tabKind(group.activeTabId));
  if (ids.length < 2) return undefined;
  const active = group.activeTabId ? ids.indexOf(group.activeTabId) : -1;
  return ids[(active + direction + ids.length) % ids.length];
}

/** Shows a tab of the focused pane (the tab keys and the tab.* commands); false when there is none to show. */
export function showTab(lifecycle: ChatLifecycle, pick: (group: Group) => string | undefined): boolean {
  const split = useSplitStore.getState();
  const group = split.focusedGroupId ? split.groups[split.focusedGroupId] : undefined;
  const id = group?.activeTabId ? pick(group) : undefined;
  if (!group || !id) return false;
  split.activateTab(group.id, id);
  if (lifecycle.liveTabs && isChatTab(id)) void activateChatTab(id).catch(() => {});
  return true;
}

const allTabs = () => new Set(Object.values(useSplitStore.getState().groups).flatMap((group) => group.tabOrder));

/** A reopened chat's tab arrives a moment later, at the end of a pane: once it is there, the panes go back as they were
 *  before it closed, and are held there until they stay put (a tidy-up can still move it). */
async function keepPlace(tab: string, panes: Pick<SplitState, 'groups' | 'layout' | 'focusedGroupId'>) {
  const want = JSON.stringify(panes);
  for (let waited = 0, steady = 0; waited < 8_000 && steady < 10; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const now = useSplitStore.getState();
    if (!Object.values(now.groups).some((group) => group.tabOrder.includes(tab))) { steady = 0; continue; }
    if (JSON.stringify({ groups: now.groups, layout: now.layout, focusedGroupId: now.focusedGroupId }) !== want) {
      useSplitStore.setState(panes);
      steady = 0;
    } else steady += 1;
  }
}

/** The tab keys as commands (the window as data): Herdr's tab.next, tab.prev, tab.select, tab.close and
 *  tab.rename, and ours. A key runs them only where the tab keys always worked (the live tabs, or shortcuts on). */
function tabCommands(lifecycle: () => ChatLifecycle | null) {
  const usable = (context: CallContext) => {
    const life = lifecycle();
    return life && (!context.key || shortcutsEnabled || life.liveTabs) ? life : null;
  };
  const move = (name: string, words: string, pick: (group: Group, args: Record<string, unknown>) => string | undefined,
    properties: Record<string, { type: string; description: string }> = {}, required: string[] = []) =>
    action(name, `${words} undo shows the tab before.`, properties, required, (args, context) => {
      const life = usable(context);
      if (!life) return fail('unavailable', 'The chats are not mounted in this window.');
      const done = beginChange(context, { panes: true });
      if (!showTab(life, (group) => pick(group, args))) return fail('unavailable', 'The focused pane has no such tab.');
      done(name);
      return ok({ said: 'Done: the tab is in front.', undo: 'undo' });
    });
  const sameType = { sameType: { type: 'boolean', description: 'Only tabs of the same kind as the shown one (chats or files).' } };
  return [
    move('tab.next', 'Show the next tab of the focused pane (Next Tab; with sameType, Next Tab of Same Type).',
      (group, args) => nextChatTab(group, 1, args.sameType === true, false), sameType),
    move('tab.prev', 'Show the previous tab of the focused pane (Previous Tab; with sameType, Previous Tab of Same Type).',
      (group, args) => nextChatTab(group, -1, args.sameType === true, false), sameType),
    move('tab.recent', 'Show the tab shown before this one in the focused pane (Switch Recent Tab).',
      (group) => nextChatTab(group, 1, false, lifecycle()?.liveTabs?.order === 'mru')),
    move('tab.select', 'Show a tab of the focused pane by its place (1 is the first), as Select Tab 1–9 does.',
      (group, args) => group.tabOrder[Number(args.index) - 1], { index: { type: 'number', description: 'The tab’s place in its pane, from 1.' } }, ['index']),
    action('tab.close', "Close the focused pane's tab in front, as its × and Close Tab do: a chat hides (it keeps running; with the live tabs, its close asks first while it works), a file closes, a terminal closes in its app (the user's own, asked first while a command runs). In a terminal, the key closes that terminal. undo puts the panes back.", {}, [], (_args, context) => {
      if (context.key?.target?.closest('.xterm, dialog[data-fire-terminal]')) return runCommandFor('terminal.close', {}, context);
      const life = usable(context);
      const split = useSplitStore.getState();
      const group = split.focusedGroupId ? split.groups[split.focusedGroupId] : undefined;
      const active = group?.activeTabId;
      if (!life || !group || !active) return fail('unavailable', 'No tab is in front.');
      if (isTerminalTab(active)) {
        // a terminal closes in its app, asking first while a command runs; nothing to undo (its shell is gone)
        if (!context.key) return fail('unavailable', 'Only the user closes a terminal.');
        void requestTerminalClose(active, life);
        return ok({ said: 'The terminal is closing.' });
      }
      const done = beginChange(context, { panes: true });
      // undo brings a chat back the way it went: a hidden chat is shown again (as chats.hide's undo), a chat the live
      // tabs closed is reopened (as tab.reopen); a file tab comes back with the panes.
      if (isFileTab(active) || isBrowserTab(active)) {
        split.closeTab(active);
        done('closing a tab');
      } else if (life.liveTabs && !isAgentTab(active)) {
        const panes = { groups: split.groups, layout: split.layout, focusedGroupId: split.focusedGroupId };
        life.requestClose(active);
        done('closing a tab', async () => {
          lifecycle()?.reopen(active);
          await keepPlace(active, panes);
        });
      } else if (life.hide) {
        life.hide(active, true);
        done('closing a tab', undefined, { hid: [active] });
      } else {
        split.closeTab(active);
        done('closing a tab');
      }
      return ok({ said: 'The tab is closed.', undo: 'undo' });
    }),
    action('tab.rename', "Open the name of the focused pane's tab in front for the user to type (Rename Tab): a chat's (chats.rename renames a chat by name) or a terminal's (its app keeps it, as Orca's tab.rename).", {}, [], (_args, context) => {
      const life = usable(context);
      const split = useSplitStore.getState();
      const group = split.focusedGroupId ? split.groups[split.focusedGroupId] : undefined;
      const active = group?.activeTabId;
      if (!active || !(isChatTab(active) ? life : isTerminalTab(active))) return fail('unavailable', 'No chat or terminal tab is in front.');
      const anchor = document.querySelector(`[data-tab-id="${CSS.escape(active)}"]`);
      if (!anchor) return fail('unavailable', 'The tab is not on screen.');
      requestChatRename(active, anchor);
      return ok({ said: isTerminalTab(active) ? 'The terminal’s name is open to type.' : 'The chat’s name is open to type.' });
    }),
    action('tab.reopen', 'Open the tab closed last again (Reopen Closed Tab): a chat (undo hides it again; it stays open in its app), or a terminal as a fresh shell in its workspace with its title, as Orca reopens one.', {}, [], (_args, context) => {
      const life = usable(context);
      const terminalAt = lastClosedTerminalAt();
      if (terminalAt !== null && terminalAt >= (life?.lastClosedAt?.() ?? 0)) {
        // A terminal runs what is typed in it: only the user brings one back (as terminal.new).
        if (context?.origin !== 'page' || (context.key && !context.key.event.isTrusted)) {
          return fail('unavailable', 'Only the user reopens a terminal.');
        }
        void reopenClosedTerminal(life?.notify);
        return ok({ said: 'The terminal closed last opens again as a new shell.' });
      }
      if (!life?.reopenLast) return fail('unavailable', 'Reopening closed chats needs the live tabs.');
      const before = allTabs();
      const app = pickedHome();
      const id = life.reopenLast();
      if (!id) return fail('unavailable', 'No chat was closed in this window.');
      // Without the live tabs a chat of another app comes back in that app's own panes: undo leaves them as they are.
      const elsewhere = !life.liveTabs && homeOfId(id) !== app;
      const done = beginChange(context, { panes: !elsewhere });
      done('reopening a chat', () => {
        const live = lifecycle();
        if (elsewhere) {
          useSplitStore.getState().closeTab(id);
          live?.hide?.(id);
          pickHome(app);
          return;
        }
        for (const id of allTabs()) if (!before.has(id) && isChatTab(id)) live?.hide?.(id);
      });
      return ok({ said: 'The chat closed last is open again.', undo: 'undo' });
    }),
  ];
}

export function useChatTabShortcuts(lifecycle: ChatLifecycle | null) {
  const latest = useRef(lifecycle);
  latest.current = lifecycle;
  useEffect(() => {
    const offs = tabCommands(() => latest.current).map((command) => surfaceActions.register(command));
    return () => { for (const off of offs) off(); };
  }, []);
}
