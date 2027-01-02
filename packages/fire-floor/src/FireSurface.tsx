// fire host file: what Fire's page offers an agent.
// The original Fire mounted a generic controls walk for the whole window plus purpose-built actions where a component
// owns the state (the composer's readDraft/setDraft), and an agent discovered and invoked them through one tool.
// Here: the lifted walk (@elmo/surface/controls), every door's actions
// (@elmo/surface/door-actions: chats, roles, voice, undo, the read-back) on Fire's split panes, and Fire's own pane
// actions (panes.split, panes.arrange, panes.focus, panes.closeTab). Each runs through the owner a click uses, then answers what the
// page now shows. The user's answers (research, end):
//   1. "Hide these" hides chats: out of this door's panes and list, still running; undo brings them back.
//      "Stop and close" asks first while a chat works; that answer is the user's alone (by voice or on screen).
//   2. An action reaches the current door unless the user names another: the engine's relay picks the door.
//   3. Who is a coordinator is what the user named (roles.set), remembered; chats.showOnly keeps the coordinators.
//   4. Each change answers one short observed sentence (`said`) with what was seen, and `undo` reverses it.
import { useCallback, useEffect, useRef } from 'react';
import type { OrcaTree, PlacedChat } from '@elmo/orca-client/orca-tree';
import { useChatLifecycle } from '@elmo/chat-lifecycle/ChatLifecycle';
import { allLayouts, useSplitStore, workspaceOfTab } from '@elmo/transcript/orca/store/split-store';
import { groupKeys } from '@elmo/transcript/orca/store/window-groups';
import { connectedTab, groupOfTab, isBrowserTab, isChatTab, isFileTab, isTerminalTab, newGroupId, parseFileTab, type SplitState } from '@elmo/transcript/orca/store/split-model';
import { terminalTabFacts } from '@elmo/side-pane/terminal-tabs';
import { browserTabTitle } from './browser/browser-tabs';
import type { TabGroupLayoutNode } from '@elmo/transcript/orca/shared/tab-types';
import { setBrief, type CapabilityAnswer, type SurfaceAction, type SurfaceRequest } from '@elmo/surface/actions';
import { useSurfaceActions, useSurfaceBridge, useSurfaceControlActions } from '@elmo/surface/bridge';
import {
  action, chatArg, chatsArg, fail, isAnswer, makeDoorActions, ok, plural, until, type DoorHooks, type DoorKit, type DoorUndo, type Prop,
} from '@elmo/surface/door-actions';
import { paneCensus, paneLeaves, paneAgentId } from './pane-census';
import { arrangePanes, arrangeScope, gridSize, type PaneShape } from './pane-grid';
import { frameView, layoutActions } from '@elmo/layout/actions';
import type { FrameSnap, LayoutStore } from '@elmo/layout/store';


type Props = {
  tree: OrcaTree | null;
  treeHome: string | null;
  pickedHome: string;
  windowId: string;
  chatsById: ReadonlyMap<string, PlacedChat>;
  refreshTree: () => Promise<void>;
  /** The chat the lane (voice and typing) is on now. */
  voiceOn: string | null;
  /** The window's layouts: layout.read, layout.switch, layout.clone; undo puts the frame back. */
  layouts: LayoutStore;
  /** The door, as the engine knows it, and its name in a sentence: Fire's unless another door draws this window. */
  door?: string;
  label?: string;
  /** The door's own commands, made with the same kit, read once at mount. */
  own?: (kit: DoorKit<FireSnap>) => readonly SurfaceAction[];
  /** The door's brief for its agents (how to serve in it), read at each discover: the window tool gives it to every agent app. */
  brief?: () => string;
};

/** What undo puts back: the panes, the window's layout when a layout action changed it, and the group a chat of another
 *  workspace was opened in (panes.split), which undo closes. */
export type FireSnap = SplitState & { frame?: FrameSnap; workspace?: string | null; opened?: string };

/** The panes, and in Orca the workspace they belong to (split-store.ts: one layout per workspace), so undo puts them back
 *  in their own workspace. */
const pick = (s: SplitState & { workspace?: string | null }): SplitState & { workspace?: string | null } =>
  ({ groups: s.groups, layout: s.layout, focusedGroupId: s.focusedGroupId, ...(s.workspace ? { workspace: s.workspace } : {}) });

/** The layout as words a person would use: "1", "1 | 2" (side by side), "1 / 2" (one above the other). */
function shape(node: TabGroupLayoutNode | null, numbers: Map<string, number>): string {
  if (!node) return 'no panes';
  if (node.type === 'leaf') return String(numbers.get(node.groupId) ?? '?');
  const joiner = node.direction === 'horizontal' ? ' | ' : ' / ';
  const part = (child: TabGroupLayoutNode) => (child.type === 'split' ? `(${shape(child, numbers)})` : shape(child, numbers));
  return `${part(node.first)}${joiner}${part(node.second)}`;
}

/** Fire's essentials for an agent, plus the lifted window controls; mounted once inside the lifecycle provider. */
export function FireSurface({ tree, treeHome, pickedHome, windowId, chatsById, refreshTree, voiceOn, layouts, door = 'fire', label = 'Fire', own, brief }: Props) {
  const lifecycle = useChatLifecycle();
  const latest = useRef({ tree, refreshTree, voiceOn, lifecycle });
  latest.current = { tree, refreshTree, voiceOn, lifecycle };
  const undos = useRef<DoorUndo<FireSnap>[]>([]);

  const windowState = useRef({ treeHome, pickedHome, chatsById, windowId });
  windowState.current = { treeHome, pickedHome, chatsById, windowId };
  // These messages are sent by the world routes to this window's socket.
  const receive = useCallback(({ operation, arguments: args }: SurfaceRequest) => {
    if (operation !== 'paneCensus' && operation !== 'focusPaneAgent') return;
    const { treeHome, pickedHome, chatsById, windowId } = windowState.current;
    const split = useSplitStore.getState();
    if (!treeHome || treeHome !== pickedHome) return fail('surface_unavailable', 'The window is changing homes.');
    if (operation === 'paneCensus') return ok({ entities: paneCensus(split, chatsById, treeHome, windowId, args?.everywhere === true) });
    if (args?.home !== treeHome) return fail('stale', 'That agent belongs to a different home.');
    for (const pane of paneLeaves(split.layout)) {
      const group = split.groups[pane];
      const tab = group?.tabOrder.find(chat => chatsById.get(chat)?.selectable && paneAgentId(windowId, pane, chat) === args.id);
      if (tab) {
        split.activateTab(pane, tab);
        return ok({ pane, chat: tab });
      }
    }
    const elsewhere = [...chatsById.keys()].find(chat => paneAgentId(windowId, '', chat) === args.id);
    if (elsewhere && chatsById.get(elsewhere)?.selectable) {
      split.openChat(elsewhere);
      return ok({ pane: useSplitStore.getState().focusedGroupId, chat: elsewhere });
    }
    return fail('stale', 'That agent is no longer open in this pane.');
  }, []);
  useSurfaceBridge(true, windowId, receive);
  useSurfaceControlActions(door);
  useSurfaceActions(() => makeActions(latest, undos, layouts, door, label, own));
  const briefNow = useRef(brief);
  briefNow.current = brief;
  const briefs = !!brief;
  useEffect(() => (briefs ? setBrief(() => briefNow.current?.() ?? '') : undefined), [briefs]);
  return null;
}

type Latest = { current: { tree: OrcaTree | null; refreshTree: () => Promise<void>; voiceOn: string | null; lifecycle: ReturnType<typeof useChatLifecycle> } };

function makeActions(latest: Latest, undos: { current: DoorUndo<FireSnap>[] }, layouts: LayoutStore, door: string, label: string,
  own: Props['own']): SurfaceAction[] {
  const split = () => useSplitStore.getState();
  const numbers = () => new Map(paneLeaves(split().layout).map((id, index) => [id, index + 1]));
  const fileTitle = (id: string) => {
    const file = parseFileTab(id);
    if (isTerminalTab(id)) return terminalTabFacts(id)?.title ?? 'Terminal';
    if (isBrowserTab(id)) return browserTabTitle(id);
    return file ? file.path.split('/').pop() || file.path : null;
  };

  /** A pane by its number in view.read ("1", 2), its id, or "focused". */
  const paneId = (value: unknown): string | null | CapabilityAnswer => {
    if (value === undefined || value === null || value === '') return null;
    const state = split();
    if (value === 'focused') return state.focusedGroupId;
    if (typeof value === 'string' && state.groups[value]) return value;
    const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
    const ids = paneLeaves(state.layout);
    if (Number.isInteger(n) && n >= 1 && n <= ids.length) return ids[n - 1]!;
    return fail('pane_unavailable', `There is no pane ${String(value)}; there ${ids.length === 1 ? 'is 1 pane' : `are ${ids.length} panes`}.`);
  };
  const paneArg: Prop = { type: ['string', 'number'], description: 'A pane number from view.read (1 is the first, left or top), or "focused".' };
  /** Whether a chat is in a pane of any group (the focused group's or another's). */
  const groupWithTabOf = (sessionId: string) => allLayouts(split()).some((layout) => !!groupOfTab(layout, sessionId));
  const paneOf = (sessionId: string) => {
    const group = groupOfTab(split(), sessionId);
    return group ? numbers().get(group) ?? null : null;
  };

  const hooks: DoorHooks<FireSnap> = {
    door,
    label,
    tree: () => latest.current.tree,
    refreshTree: () => latest.current.refreshTree(),
    lifecycle: () => latest.current.lifecycle,
    bringToFront: (sessionId, place) => {
      const where = groupOfTab(split(), sessionId);
      if (where) split().activateTab(where, sessionId);
      else if (place) split().openChatIn(place, sessionId);
      else split().openChat(sessionId);
    },
    inFront: (sessionId) => connectedTab(split()) === sessionId,
    whereIs: (sessionId) => (paneOf(sessionId) ? `in pane ${paneOf(sessionId)}` : ''),
    chatPlace: (sessionId) => ({ pane: paneOf(sessionId) }),
    layoutView: () => {
      const state = split();
      const nums = numbers();
      return {
        frame: frameView(layouts),
        layout: shape(state.layout, nums),
        panes: paneLeaves(state.layout).map((id) => {
          const group = state.groups[id]!;
          return {
            pane: nums.get(id),
            id,
            focused: id === state.focusedGroupId,
            active: group.activeTabId ? kit.titleOf(group.activeTabId) : null,
            tabs: group.tabOrder.map((tab) => {
              const file = parseFileTab(tab);
              const chat = file ? undefined : kit.byId(tab);
              if (isTerminalTab(tab)) return { kind: 'terminal', id: tab, title: fileTitle(tab), active: tab === group.activeTabId };
              if (isBrowserTab(tab)) return { kind: 'browser', id: tab, title: fileTitle(tab), active: tab === group.activeTabId };
              return file
                ? { kind: 'file', id: tab, title: fileTitle(tab), path: file.path, active: tab === group.activeTabId }
                : { kind: 'chat', id: tab, title: chat?.title ?? tab, agent: chat?.agent ?? null, state: chat ? kit.brief(chat).state : null, active: tab === group.activeTabId };
            }),
          };
        }),
      };
    },
    snapshot: () => pick(split()),
    restore: ({ frame, workspace, opened, ...panes }) => {
      if (opened && groupKeys(useSplitStore.getState().windowGroups).includes(opened)) useSplitStore.getState().moveBack(opened);
      if (workspace) useSplitStore.getState().showWorkspace(workspace);
      useSplitStore.setState(panes);
      if (frame) layouts.restore(frame);
    },
    voiceTarget: () => connectedTab(split()),
    laneOn: () => latest.current.voiceOn,
    place: { arg: paneArg, resolve: paneId },
    titleFallback: fileTitle,
  };
  const { actions, kit } = makeDoorActions(hooks, undos);
  const { resolve, reach, resolveMany, listed, view, remember, settleVoice, voiceLine, hiddenIds, showChats, hideChats, titleOf } = kit;

  return [
    ...actions,

    // The window's layout (connect/LAYOUTS.md).
    ...layoutActions({ store: layouts, label, view, remember: (label, frame) => remember(label, { ...pick(split()), frame }) }),

    action('panes.split', 'Open a chat in a new pane beside a pane (default: beside the focused pane, to the right). A chat of another workspace opens in a group of its own on that side of the pane\'s group (as dragging it there does), or in the group already showing its workspace; every other group stays as it was. The chat takes focus and the voice.', {
      chat: chatArg, pane: paneArg, side: { type: 'string', enum: ['right', 'down', 'left', 'up'], description: 'Where the new pane goes (default right).' },
    }, ['chat'], async (args) => {
      const chat = await reach(args.chat); // any connected app's chat: its app comes up on the rail first
      if (isAnswer(chat)) return chat;
      const pane = paneId(args.pane ?? 'focused');
      if (isAnswer(pane)) return pane;
      const side = (typeof args.side === 'string' ? args.side : 'right') as 'right' | 'down' | 'left' | 'up';
      if (!['right', 'down', 'left', 'up'].includes(side)) return fail('invalid_arguments', 'side is right, down, left or up.');
      const before = pick(split());
      const groupsBefore = groupKeys(split().windowGroups);
      const wasHidden = hiddenIds().has(chat.sessionId);
      if (wasHidden) await showChats([chat.sessionId]);
      // A chat of another workspace than the one the pane shows never joins its panes (one workspace per group).
      const own = workspaceOfTab(chat.sessionId);
      const elsewhere = !!pane && !!split().layout && !!own && !!split().workspace && own !== split().workspace;
      if (!pane || !split().layout) {
        split().openChat(chat.sessionId);
      } else if (elsewhere && groupWithTabOf(chat.sessionId)) {
        split().openChat(chat.sessionId); // already in its workspace's group: that group and the chat come to the front
      } else {
        const from = groupOfTab(split(), chat.sessionId);
        if (from === pane && split().groups[pane]!.tabOrder.length === 1) {
          return fail('split_needs_another_chat', `${chat.title} is the only tab in that pane; split another chat beside it.`, { view: view() });
        }
        split().dropTab({ kind: 'tab', groupId: from, unifiedTabId: chat.sessionId, label: chat.title, agent: chat.agent }, { groupId: pane, zone: side });
      }
      const placed = await until(() => connectedTab(split()) === chat.sessionId, 2_000);
      await settleVoice();
      const opened = groupKeys(split().windowGroups).find((key) => !groupsBefore.includes(key));
      remember(`split ${chat.title}`, opened ? { ...before, opened } : before, [], wasHidden ? [chat.sessionId] : []);
      if (!placed) return fail('not_applied', `${chat.title} did not open in a new pane.`, { view: view() });
      const where = side === 'down' ? 'below' : side === 'up' ? 'above' : `to the ${side}`;
      if (elsewhere) {
        const groups = groupKeys(split().windowGroups).length;
        return ok({ said: `${chat.title} opened ${opened ? `in a group of its own ${where}` : `in its workspace's group`} (${chat.workspace.name}); ${plural(groups, 'group')} now.${voiceLine()}`, undo: 'undo', view: view() });
      }
      const count = paneLeaves(split().layout).length;
      return ok({ said: `${chat.title} opened ${where}; ${plural(count, 'pane')} now.${voiceLine()}`, undo: 'undo', view: view() });
    }),

    // "Open a hundred panes" as one even grid (pane-grid.ts), not a hundred halvings.
    action('panes.arrange', 'Lay chats out, each in its own pane: a grid (default), side by side ("columns") or one above the other ("rows"), as even as the shape allows. "chats" names them from view.read, or "all" for every chat listed in the shown workspace. Panes hold the chats of one workspace: named chats in another workspace show it first, and chats from several workspaces are refused. Hidden ones are shown first. Tabs not named leave the panes (those chats stay listed and running). The first pane takes focus and the voice. One undo puts the panes back as they were.', {
      chats: { ...chatsArg, description: 'Chat titles or ids from view.read, or "all".' },
      shape: { type: 'string', enum: ['grid', 'columns', 'rows'], description: 'grid (default), columns or rows.' },
    }, ['chats'], async (args) => {
      const all = args.chats === 'all' || (Array.isArray(args.chats) && args.chats.length === 1 && args.chats[0] === 'all');
      // As in Orca, a pane holds only its workspace's tabs (pane-grid.ts arrangeScope).
      const shown = split().workspace;
      const picked = all ? listed().filter((chat) => chat.selectable) : resolveMany(args.chats, 'any');
      if (isAnswer(picked)) return picked;
      const scope = arrangeScope(picked, all, shown, workspaceOfTab);
      if (scope.kind === 'several') {
        return fail('chats_in_several_workspaces', `Those chats are in ${scope.byWorkspace.length} workspaces; panes hold one workspace's chats.`, {
          workspaces: scope.byWorkspace.map(({ workspace, chats }) => ({ workspace, chats: chats.map((chat) => chat.title) })),
        });
      }
      const chats = scope.chats;
      if (!chats.length) return fail('chat_unavailable', 'There are no chats to lay out.');
      const shape = (typeof args.shape === 'string' ? args.shape : 'grid') as PaneShape;
      if (!['grid', 'columns', 'rows'].includes(shape)) return fail('invalid_arguments', 'shape is grid, columns or rows.');
      const before = pick(split());
      const ids = chats.map((chat) => chat.sessionId);
      const wereHidden = ids.filter((id) => hiddenIds().has(id));
      if (wereHidden.length) await showChats(wereHidden);
      if (scope.workspace && scope.workspace !== shown) split().showWorkspace(scope.workspace);
      useSplitStore.setState(arrangePanes(ids, shape, newGroupId));
      const placed = await until(() => connectedTab(split()) === ids[0] && paneLeaves(split().layout).length === ids.length, 3_000);
      await settleVoice();
      remember(`laying out ${plural(ids.length, 'chat')}`, before, [], wereHidden);
      const { columns, rows } = gridSize(ids.length);
      const how = shape === 'grid' ? (ids.length > 2 ? `a grid of ${columns} by ${rows}` : 'side by side') : shape === 'columns' ? 'side by side' : 'one above the other';
      return placed
        ? ok({ said: `${plural(ids.length, 'pane')} now, ${how}.${voiceLine()}`, undo: 'undo', view: view() })
        : fail('not_applied', 'The panes did not take that layout.', { view: view() });
    }),

    action('panes.focus', 'Focus a pane: its front chat gets the voice and typing.', { pane: paneArg }, ['pane'], async (args) => {
      const pane = paneId(args.pane);
      if (isAnswer(pane)) return pane;
      if (!pane) return fail('pane_unavailable', 'There are no panes.');
      const group = split().groups[pane]!;
      const tab = isChatTab(group.activeTabId) ? group.activeTabId : group.tabOrder.find((id) => isChatTab(id));
      if (!tab) return fail('pane_has_no_chat', 'That pane shows only files and terminals; the voice never follows one.', { view: view() });
      const before = pick(split());
      split().activateTab(pane, tab);
      await settleVoice();
      remember(`focus pane ${numbers().get(pane)}`, before);
      return ok({ said: `Pane ${numbers().get(pane)} has focus.${voiceLine()}`, undo: 'undo', view: view() });
    }),

    action('panes.closeTab', 'Close a pane tab as its × does: a chat tab hides the chat (it keeps running), a file tab closes the file.', { tab: { type: 'string', description: 'The tab’s title or id, from view.read.' } }, ['tab'], async (args) => {
      const query = typeof args.tab === 'string' ? args.tab.trim().toLowerCase() : '';
      const tabs = Object.values(split().groups).flatMap((group) => group.tabOrder);
      const match = tabs.filter((id) => id.toLowerCase() === query || (titleOf(id) ?? '').toLowerCase() === query);
      const found = match.length ? match : tabs.filter((id) => (titleOf(id) ?? '').toLowerCase().includes(query));
      if (found.length !== 1) return fail(found.length ? 'tab_ambiguous' : 'tab_unavailable', found.length ? `“${args.tab}” names ${found.length} tabs.` : `No pane tab is called “${args.tab}”.`, { view: view() });
      const tab = found[0]!;
      if (isTerminalTab(tab)) return fail('unavailable', 'Only the user closes a terminal: its ✕ asks first while a command runs.', { view: view() });
      const before = pick(split());
      if (isFileTab(tab) || isBrowserTab(tab)) {
        split().closeTab(tab);
        remember(`close ${titleOf(tab)}`, before);
        return ok({ said: `${titleOf(tab)} closed.`, undo: 'undo', view: view() });
      }
      const seen = await hideChats([tab]);
      remember(`hide ${titleOf(tab)}`, before, [tab]);
      return seen
        ? ok({ said: `${titleOf(tab)} hidden; it keeps running.${voiceLine()}`, undo: 'undo', view: view() })
        : fail('not_applied', `${titleOf(tab)} is still in view.`, { view: view() });
    }),

    // The door's own, when another door draws this window.
    ...(own?.(kit) ?? []),
  ];
}
