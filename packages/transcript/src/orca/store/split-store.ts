// Fire host file: the zustand store around the ported split model (Orca keeps its
// tab groups and layouts in zustand slices too). The layout is kept per browser. File tabs
// open beside their chat (openFile) and close with Orca's "Close Others"; the prune keeps a file while its chat is known.
// Terminal tabs open in the focused pane (openTerminal) and stay through the prune.
// Per-app memory (remember the chats that were open or closed when switching from one app on the rail to another):
// one snapshot per app on the rail, as Orca keeps one per worktree (session.tabs.listAll: tabGroups
// with tabOrder and activeTabId, the layout, the active group). Switching apps restores the picked app's snapshot
// exactly (so the voice follows its focused chat); each lasts across reloads under its own key, Orca's under the old one.
// Orca's own model: Orca keeps the tabs, tab groups and layout of each workspace apart
// (tabs-slice-contract.ts:30-35, unifiedTabsByWorktree, groupsByWorktree, layoutByWorktree, activeGroupIdByWorktree) and
// its main area shows only the selected workspace's (TerminalSplitWorkspaceSurfaces.tsx:55). So in Orca the panes keep one
// layout per workspace, each saved under its own key: the sidebar selecting a workspace shows that workspace's layout
// (worktree-activation.ts:192-197), and opening a chat first shows its workspace, then the chat in it, as Orca's agent row
// does (use-worktree-agent-activation.ts:31-66). A chat from another workspace never joins this workspace's panes. A
// workspace seen for the first time starts from the layout this browser kept before, keeping only that workspace's tabs.
// Workspace groups: Orca's windows drawn side by side in Fire's one window (window-groups.ts). Each group
// shows one workspace's layout (or a bot's, its home workspace's). The store's own panes (groups, layout, focus) are the
// focused group's, so everything that follows the focused pane (voice, typing, the keys, the window's commands) is as it
// was; the other groups' layouts wait in `others`, each saved under its own workspace's key as before. An action on a pane
// of another group changes that group's layout; one that moves focus (a chat's tab, a new chat in a pane, a chat dropped
// there) makes that group the focused one first.
import { create } from 'zustand'
import { onPickedHome, ORCA_HOME, pickedHome } from '@elmo/orca-client/homes'
import type { TabDragItemData } from '../components/tab-group/tab-drag-data'
import {
  activateTab,
  closeOtherFiles,
  closeTab,
  dropTab,
  EMPTY_SPLIT,
  openChat,
  openChatIn,
  openFileBeside,
  openPreview,
  makeFilePermanent,
  toggleFilePin,
  openFileInPane,
  openFileInView,
  openTerminal,
  prune,
  replaceTab,
  remapFileTabs,
  type FileTabPathResolver,
  setRatio,
  validSplit,
  type SplitState,
  type TabDropTarget,
} from './split-model'
import { openBot, syncBotPanes, type BotLookup, type BotOfTab } from './bot-space'
import { closeTab as closeTabIn, connectedTab, groupOfTab, isChatTab, leafIds, newGroupId, removeTabOf } from './split-model'
import {
  MAIN_GROUP,
  ONE_GROUP,
  closeEmpty,
  dropGone,
  focusGroup as focusGroupIn,
  groupKeys,
  groupOf,
  moveBack as moveBackIn,
  moveGroup as moveGroupIn,
  openBeside as openBesideIn,
  pressIn,
  openIn,
  reclaimBots,
  reclaimGroup,
  setGroupsRatio,
  validWindowGroups,
  workspaceIn,
  type GroupClaim,
  type WindowGroups,
} from './window-groups'

/** What a workspace is as a group's claim (a bot's home is the bot's), from the tree the window shows (set by the host);
 *  without it a workspace is claimed by its id. */
let claimLookup: ((workspace: string) => GroupClaim | null) | undefined;
export function setClaimLookup(lookup: ((workspace: string) => GroupClaim | null) | undefined): void {
  claimLookup = lookup;
}
const claimFor = (workspace: string): GroupClaim => claimLookup?.(workspace) ?? { kind: 'workspace', workspaceKey: workspace };

/** Which Orca bot a chat belongs to, from the tree the window shows (set by the host; none in a test or a door
 *  without bots). */
let botLookup: BotLookup | undefined;
export function setBotLookup(lookup: BotLookup | undefined): void {
  botLookup = lookup;
}

/** Whether the window shows one pane at a time, the focused one (a phone; set by the host). A file then opens in that
 *  pane, whoever asks and from wherever: beside it is out of sight (split-model's openFileInView). */
let onePane = false;
export function setOnePane(on: boolean): void {
  onePane = on;
}
export const showsOnePane = (): boolean => onePane;

/** Which Orca workspace a tab belongs to (a chat's, a file's chat's, a terminal's), from the tree the window shows (set
 *  by the host); null when it is not known (another app's chat, a test). */
let workspaceLookup: ((tabId: string) => string | null) | undefined;
export function setWorkspaceLookup(lookup: ((tabId: string) => string | null) | undefined): void {
  workspaceLookup = lookup;
}
/** The workspace a tab belongs to, or null when no lookup knows it. */
export function workspaceOfTab(tabId: string): string | null {
  return workspaceLookup?.(tabId) ?? null;
}

const KEPT = 'fire.split-layout';
const SHOWN = `${KEPT}.workspace`;
/** Orca's groups (window-groups.ts): which group shows what, their order and sizes, the focused one. */
const GROUPS = `${KEPT}.groups`;

/** Where an app's snapshot is kept: Orca's under the key the panes always used, every other app's beside it. In Orca,
 *  each workspace's layout under its own key (Orca's layoutByWorktree). */
export const splitKey = (home: string, workspace?: string | null): string =>
  home === ORCA_HOME ? (workspace ? `${KEPT}.ws:${workspace}` : KEPT) : `${KEPT}.${home}`;

/** The app whose snapshot the store holds now. */
let home: string = pickedHome();

function readShown(): string | null {
  try { return window.localStorage.getItem(SHOWN) || null; } catch { return null; }
}

/** The Orca workspace whose layout the panes show (Orca's activeWorktreeId); null until one is known. */
let workspace: string | null = readShown();

function readGroups(): WindowGroups {
  try {
    const raw = window.localStorage.getItem(GROUPS);
    const kept = raw ? validWindowGroups(JSON.parse(raw)) : null;
    if (kept) return kept;
  } catch { /* storage is optional */ }
  // A browser that kept no groups: one group, on the workspace it showed.
  return workspace ? { ...ONE_GROUP, main: { kind: 'workspace', workspaceKey: workspace } } : ONE_GROUP;
}

function read(key: string): SplitState | null {
  try {
    const raw = window.localStorage.getItem(key);
    return (raw && validSplit(JSON.parse(raw))) || null;
  } catch {
    return null;
  }
}

/** Only the tabs of one workspace, from a layout that held several (the layout kept before Orca's model). */
function onlyWorkspace(state: SplitState, id: string): SplitState {
  let next = state;
  for (const group of Object.values(state.groups)) {
    for (const tabId of group.tabOrder) if (workspaceLookup?.(tabId) !== id) next = closeTabIn(next, tabId);
  }
  return next;
}

function load(of: string = home, shown: string | null = workspace): SplitState {
  const kept = read(splitKey(of, shown));
  if (kept) return kept;
  if (of !== ORCA_HOME || !shown) return EMPTY_SPLIT;
  const before = workspaceLookup ? read(KEPT) : null;
  return before ? onlyWorkspace(before, shown) : EMPTY_SPLIT;
}

type SplitStore = SplitState & {
  /** In Orca, the workspace whose layout the panes show; null elsewhere or until one is known. */
  workspace: string | null;
  /** In Orca, the groups side by side (window-groups.ts); one group elsewhere. */
  windowGroups: WindowGroups;
  /** The layouts of the groups that are not focused, by group key. */
  others: Readonly<Record<string, SplitState>>;
  /** Open Beside (Orca's Open in New Window): the workspace, or bot, in a new group on the right. */
  openBeside: (claim: GroupClaim) => void;
  /** A group's close (Orca's Move Back to Main Window). */
  moveBack: (key: string) => void;
  /** A group dragged by its name strip to a side of another (window-groups.ts moveGroup). */
  moveGroup: (key: string, beside: string, side: 'left' | 'right' | 'up' | 'down') => void;
  /** A press in a group: it becomes the focused group, its layout the panes'. */
  focusGroup: (key: string) => void;
  /** A divider between groups dragged. */
  setGroupsRatio: (nodePath: string, ratio: number) => void;
  /** A divider inside a group that is not focused. */
  setRatioIn: (key: string, nodePath: string, ratio: number) => void;
  /** The workspaces the tree lists: a group whose workspace is gone closes. */
  keepWorkspaces: (present: (workspace: string) => boolean) => void;
  /** The tree read: a group restored on a bot's home is claimed as its bot (window-groups.ts reclaimBots). */
  reclaimBots: () => void;
  /** The tree read: a chat in another workspace's panes moves to its own workspace's group (`separate`). */
  separateWorkspaces: () => void;
  /** The sidebar selected a workspace: its own layout comes back (Orca's setActiveWorktree). */
  showWorkspace: (id: string) => void;
  /** A press on a workspace in the sidebar: the group showing it takes focus, else it opens beside; no group is
   *  replaced (window-groups.ts pressIn). */
  pressWorkspace: (id: string) => void;
  openChat: (tabId: string) => void;
  /** An Orca bot's row: its pane takes focus, else the focused pane becomes its pane on its last chat (bot-space.ts). */
  openBot: (info: BotOfTab) => void;
  /** Orca's tab list for each bot: chats it opened for a bot join the bot's pane, Home first. */
  syncBots: (bots: ReadonlyMap<string, BotOfTab>) => void;
  /** A new chat from a pane's "+": it opens in that pane, which takes focus. */
  openChatIn: (groupId: string, tabId: string) => void;
  activateTab: (groupId: string, tabId: string) => void;
  closeTab: (tabId: string) => void;
  dropTab: (drag: TabDragItemData, target: TabDropTarget) => void;
  setRatio: (nodePath: string, ratio: number) => void;
  prune: (known: ReadonlySet<string>, owners?: ReadonlySet<string>) => void;
  /** A file beside the chat whose words name it (`fileTabId`), from that chat's pane; focus stays. */
  openFile: (tabId: string, sourceGroupId?: string | null) => void;
  openPreview: (tabId: string, groupId?: string | null, inPane?: boolean) => void;
  toggleFilePin: (tabId: string) => void;
  makeFilePermanent: (tabId: string) => void;
  closeOtherFiles: (tabId: string) => void;
  /** A file opened from inside a file pane: into that pane. */
  openFileInPane: (tabId: string, groupId: string) => void;
  /** A terminal (`terminalTabId`) as a tab in that pane, else the focused one; focus stays. */
  openTerminal: (tabId: string, groupId?: string | null) => void;
  /** A tab becomes another in its place (split-model replaceTab). */
  replaceTab: (tabId: string, nextId: string) => void;
  remapFileTabs: (resolve: FileTabPathResolver) => void;
};

const pick = (s: SplitState): SplitState => ({ groups: s.groups, layout: s.layout, focusedGroupId: s.focusedGroupId,
  ...(s.botMemory ? { botMemory: s.botMemory } : {}) });

const sameSplit = (a: SplitState, b: SplitState) => a.groups === b.groups && a.layout === b.layout
  && a.focusedGroupId === b.focusedGroupId && a.botMemory === b.botMemory;

/** A layout's pane ids made unique among the other groups' (two workspaces seeded from the layout kept before may
 *  share one). */
function distinct(state: SplitState, taken: Set<string>): SplitState {
  const clash = Object.keys(state.groups).filter((id) => taken.has(id));
  let next = state;
  for (const id of clash) {
    const fresh = newGroupId();
    const rename = (node: SplitState['layout']): SplitState['layout'] => !node ? node
      : node.type === 'leaf' ? (node.groupId === id ? { ...node, groupId: fresh } : node)
      : { ...node, first: rename(node.first)!, second: rename(node.second)! };
    const groups = { ...next.groups, [fresh]: { ...next.groups[id]!, id: fresh } };
    delete groups[id];
    next = { ...next, groups, layout: rename(next.layout), focusedGroupId: next.focusedGroupId === id ? fresh : next.focusedGroupId };
  }
  for (const id of Object.keys(next.groups)) taken.add(id);
  return next;
}

/** The store's state for these groups: each group keeps its layout while it shows the same workspace, else its new
 *  workspace's comes back from storage; the focused group's is the panes'. */
function arrange(s: SplitStore, next: WindowGroups, starting = false): Partial<SplitStore> {
  const before = s.windowGroups;
  const layouts: Record<string, SplitState> = { ...s.others, [before.focused]: pick(s) };
  const taken = new Set<string>();
  const out: Record<string, SplitState> = {};
  // The groups that keep their layout first, so a layout loaded fresh is the one renamed on a clash.
  const keys = groupKeys(next);
  const kept = starting ? [] : keys.filter((key) => layouts[key] && workspaceIn(before, key) === workspaceIn(next, key));
  for (const key of kept) out[key] = distinct(layouts[key]!, taken);
  // The main group closed: its neighbour's workspace shows in it now, with the very panes it had.
  if (!starting && !out[MAIN_GROUP]) {
    const from = groupKeys(before).find((key) => layouts[key] && !!workspaceIn(next, MAIN_GROUP) && workspaceIn(before, key) === workspaceIn(next, MAIN_GROUP));
    if (from) out[MAIN_GROUP] = distinct(layouts[from]!, taken);
  }
  for (const key of keys) {
    if (out[key]) continue;
    const id = workspaceIn(next, key);
    // Before any workspace is known (a first start, or a browser from before Orca's model), the main group shows the
    // layout kept before, as the panes always did.
    out[key] = id ? distinct(load(ORCA_HOME, id), taken) : starting ? distinct(load(ORCA_HOME, null), taken) : EMPTY_SPLIT;
  }
  const focused = out[next.focused]!;
  delete out[next.focused];
  workspace = workspaceIn(next, next.focused);
  return { ...EMPTY_SPLIT, botMemory: undefined, ...focused, others: out, windowGroups: next, workspace };
}

/** Every tab of a group's layout that the tree names as another workspace's, in pane order: a layout kept by a build
 *  before groups held the chats of every workspace in one floor, and a chat dragged in from another workspace's rows
 *  joined the pane it was dropped on. */
function strays(layout: SplitState, own: string | null): string[] {
  const out: string[] = [];
  for (const pane of leafIds(layout.layout)) {
    for (const tabId of layout.groups[pane]?.tabOrder ?? []) {
      const at = workspaceLookup?.(tabId);
      if (at && at !== own) out.push(tabId);
    }
  }
  return out;
}

/** One group per workspace (Orca's model: a chat from another workspace never joins this workspace's panes, and each
 *  workspace or bot shows in its own group, named): every tab the tree names as another workspace's leaves the layout it
 *  is in for its own workspace's group, the one showing it, else a new group beside (Open Beside), on that workspace's
 *  kept layout. A main group that shows no workspace yet (the floor kept before groups) takes the workspace of the chat
 *  the voice is on. The chat the voice is on stays the voice's, in whichever group it lands. Null: nothing to move. */
function separate(s: SplitStore): Partial<SplitStore> | null {
  if (!workspaceLookup) return null;
  let groups = s.windowGroups;
  const layouts: Record<string, SplitState> = { ...s.others, [groups.focused]: pick(s) };
  const voice = connectedTab(pick(s));
  // A group holding none of its own workspace's tabs (the floor kept before groups, shown by a main group that claims
  // nothing yet; a bot's group whose bot chats were all closed) shows instead the workspace of the chat the voice is on
  // there, else of its first chat, unless another group shows that one: its name says what it holds.
  for (const key of groupKeys(groups)) {
    const layout = layouts[key];
    const known = layout ? strays(layout, null) : [];
    const own = workspaceIn(groups, key);
    if (!known.length || known.some((tabId) => workspaceLookup!(tabId) === own)) continue;
    const order = voice && known.includes(voice) ? [voice, ...known] : known;
    const next = order.map((tabId) => workspaceLookup!(tabId)!).find((id) => !groupOf(groups, claimFor(id)));
    if (next) groups = reclaimGroup(groups, key, claimFor(next));
  }
  const moving = new Map<string, string[]>();
  for (const key of groupKeys(groups)) {
    const layout = layouts[key];
    if (!layout) continue;
    const out = strays(layout, workspaceIn(groups, key));
    if (!out.length) continue;
    let left = layout;
    for (const tabId of out) {
      left = closeTabIn(left, tabId);
      const at = workspaceLookup(tabId)!;
      moving.set(at, [...(moving.get(at) ?? []), tabId]);
    }
    layouts[key] = left;
  }
  if (!moving.size && groups === s.windowGroups) return null;
  const taken = new Set(Object.values(layouts).flatMap((layout) => Object.keys(layout.groups)));
  let voiceGroup: string | null = null;
  for (const [id, tabs] of moving) {
    const claim = claimFor(id);
    let key = groupOf(groups, claim);
    if (!key) {
      groups = openBesideIn(groups, claim);
      key = groupOf(groups, claim);
      if (!key) continue;
      layouts[key] = distinct(load(ORCA_HOME, id), taken);
    }
    let layout = layouts[key] ?? EMPTY_SPLIT;
    for (const tabId of tabs) if (!groupOfTab(layout, tabId)) layout = openChat(layout, tabId, botLookup);
    layouts[key] = layout;
    if (voice && tabs.includes(voice)) voiceGroup = key;
  }
  // Focus stays where the voice is: the group its chat landed in, on that chat; else the group focused before.
  let focused = s.windowGroups.focused;
  if (voiceGroup && voice) {
    focused = voiceGroup;
    layouts[voiceGroup] = openChat(layouts[voiceGroup]!, voice, botLookup);
  }
  groups = { ...groups, focused };
  const shown = layouts[focused] ?? EMPTY_SPLIT;
  const others = { ...layouts };
  delete others[focused];
  workspace = workspaceIn(groups, focused);
  return { ...EMPTY_SPLIT, botMemory: undefined, ...shown, others, windowGroups: groups, workspace };
}

/** A layout with no tab left in any of its panes. */
const noTabs = (layout: SplitState): boolean => leafIds(layout.layout).every((pane) => !layout.groups[pane]?.tabOrder.length);

/** The groups with `key` closed because its last tab closed (window-groups.ts closeEmpty): every other group keeps its
 *  layout, the main group taking its heir's. Null: nothing closes (the last group, or a group that still has tabs). */
function withoutEmpty(s: SplitStore, key: string): Partial<SplitStore> | null {
  const before = s.windowGroups;
  const layouts: Record<string, SplitState> = { ...s.others, [before.focused]: pick(s) };
  const layout = layouts[key];
  if (!layout || !noTabs(layout)) return null;
  const { groups, heir } = closeEmpty(before, key);
  if (groups === before) return null;
  delete layouts[key];
  if (heir) {
    if (layouts[heir]) layouts[MAIN_GROUP] = layouts[heir]!;
    delete layouts[heir];
  }
  const shown = layouts[groups.focused] ?? EMPTY_SPLIT;
  const others = { ...layouts };
  delete others[groups.focused];
  workspace = workspaceIn(groups, groups.focused);
  return { ...EMPTY_SPLIT, botMemory: undefined, ...shown, others, windowGroups: groups, workspace };
}

/** Every group left with no tab closes, but the last (a window kept by a build that left a group empty when its last
 *  chat closed heals on load). */
function closeAllEmpty(s: SplitStore): SplitStore {
  let next = s;
  for (;;) {
    const key = groupKeys(next.windowGroups).find((other) => {
      const layout = other === next.windowGroups.focused ? pick(next) : next.others[other];
      return !layout || noTabs(layout);
    });
    const change = key ? withoutEmpty(next, key) : null;
    if (!change) return next;
    next = { ...next, ...change } as SplitStore;
  }
}

/** The store's state with nothing shown yet, for `arrange` to fill from storage. */
const BLANK = { ...EMPTY_SPLIT, others: {}, windowGroups: ONE_GROUP } as unknown as SplitStore;

/** What the store starts with, or comes back to when an app is picked on the rail: Orca's groups as they were kept,
 *  each with its layout; any other app's one snapshot. */
function restore(of: string): Partial<SplitStore> {
  if (of !== ORCA_HOME) return { ...EMPTY_SPLIT, botMemory: undefined, ...load(of, null), workspace: null, windowGroups: ONE_GROUP, others: {} };
  return closeAllEmpty({ ...BLANK, ...arrange(BLANK, readGroups(), true) } as SplitStore);
}

export const useSplitStore = create<SplitStore>((set, get) => {
  // An action that changes nothing leaves the store as it was (no render, no save).
  const apply = (change: (state: SplitState) => SplitState) =>
    set((s) => {
      const before = pick(s);
      const after = change(before);
      return sameSplit(after, before) ? s : after;
    });
  /** New groups (Orca's windows), with each group's layout where it belongs. */
  const regroup = (change: (groups: WindowGroups) => WindowGroups) => {
    if (home !== ORCA_HOME) return;
    const s = get();
    const next = change(s.windowGroups);
    if (next === s.windowGroups) return;
    set(arrange(s, next));
  };
  /** Show one Orca workspace (Orca's setActiveWorktree): the group showing it takes focus, else the focused group shows
   *  it in place of what it showed. */
  const show = (id: string | null | undefined) => {
    if (home !== ORCA_HOME || !id) return;
    regroup((groups) => openIn(groups, claimFor(id)));
  };
  /** A tab opened from anywhere (the sidebar, an agent, a hand-off) shows its workspace first, as Orca's row does. */
  const showOwner = (tabId: string | null | undefined) => { if (tabId) show(workspaceLookup?.(tabId)); };
  /** The group whose layout holds this pane, or this tab. */
  const groupWithPane = (paneId: string | null | undefined): string | null => {
    const s = get();
    if (!paneId || s.groups[paneId]) return s.windowGroups.focused;
    return Object.entries(s.others).find(([, layout]) => layout.groups[paneId])?.[0] ?? null;
  };
  const groupWithTab = (tabId: string): string | null => {
    const s = get();
    if (groupOfTab(s, tabId)) return s.windowGroups.focused;
    return Object.entries(s.others).find(([, layout]) => groupOfTab(layout, tabId))?.[0] ?? null;
  };
  /** A change to one group's layout; `take`: the group becomes the focused one first (the change moves focus there). */
  const applyIn = (key: string | null, change: (state: SplitState) => SplitState, take = false) => {
    const s = get();
    if (!key || key === s.windowGroups.focused) { apply(change); return; }
    if (take) { regroup((groups) => focusGroupIn(groups, key)); apply(change); return; }
    const layout = s.others[key];
    if (!layout) return;
    const after = change(layout);
    if (!sameSplit(after, layout)) set({ others: { ...s.others, [key]: after } });
  };
  /** The same change in every group's layout (the prune, bots' tabs, moved files). */
  const applyAll = (change: (state: SplitState) => SplitState) => {
    apply(change);
    const s = get();
    let others: Record<string, SplitState> | null = null;
    for (const [key, layout] of Object.entries(s.others)) {
      const after = change(layout);
      if (!sameSplit(after, layout)) (others ??= { ...s.others })[key] = after;
    }
    if (others) set({ others });
  };
  const atTab = (tabId: string, change: (state: SplitState) => SplitState) => applyIn(groupWithTab(tabId), change);
  return {
    ...(restore(home) as SplitState & Pick<SplitStore, 'workspace' | 'windowGroups' | 'others'>),
    showWorkspace: (id) => show(id),
    pressWorkspace: (id) => { if (home === ORCA_HOME && id) regroup((groups) => pressIn(groups, claimFor(id))); },
    openBeside: (claim) => regroup((groups) => openBesideIn(groups, claim)),
    moveBack: (key) => regroup((groups) => moveBackIn(groups, key)),
    moveGroup: (key, beside, side) => regroup((groups) => moveGroupIn(groups, key, beside, side)),
    focusGroup: (key) => regroup((groups) => focusGroupIn(groups, key)),
    setGroupsRatio: (nodePath, ratio) => regroup((groups) => setGroupsRatio(groups, nodePath, ratio)),
    setRatioIn: (key, nodePath, ratio) => applyIn(key, (s) => setRatio(s, nodePath, ratio)),
    keepWorkspaces: (present) => regroup((groups) => dropGone(groups, present)),
    reclaimBots: () => regroup((groups) => (claimLookup ? reclaimBots(groups, claimLookup) : groups)),
    separateWorkspaces: () => {
      if (home !== ORCA_HOME) return;
      const next = separate(get());
      if (next) set(next);
    },
    openChat: (tabId) => { showOwner(tabId); apply((s) => openChat(s, tabId, botLookup)); },
    openBot: (info) => { showOwner(info.home ?? info.open[0]); apply((s) => openBot(s, info, removeTabOf, newGroupId)); },
    syncBots: (bots) => applyAll((s) => syncBotPanes(s, bots)),
    openChatIn: (groupId, tabId) => applyIn(groupWithPane(groupId), (s) => openChatIn(s, groupId, tabId, botLookup), true),
    activateTab: (groupId, tabId) => applyIn(groupWithPane(groupId), (s) => activateTab(s, groupId, tabId), isChatTab(tabId)),
    closeTab: (tabId) => {
      const key = groupWithTab(tabId);
      atTab(tabId, (s) => closeTab(s, tabId));
      // Its last tab closed: the group closes and its space goes to its neighbours (Orca's window with its last tab).
      if (key && home === ORCA_HOME) {
        const next = withoutEmpty(get(), key);
        if (next) set(next);
      }
    },
    dropTab: (drag, target) => {
      // A tab stays in its workspace's group: a drop on another group's pane moves nothing.
      const to = groupWithPane(target.groupId);
      const from = groupWithTab(drag.unifiedTabId);
      if (!to || (from && from !== to)) return;
      // A chat of another workspace dragged in from the rows (or put beside a pane by an agent) opens in its own
      // workspace's group, never in this workspace's panes: the group showing it, else a new one on the side of the
      // pane's group it was dropped on (right for its middle). Every other group stays as it was.
      const own = from ? null : workspaceLookup?.(drag.unifiedTabId);
      if (own && own !== workspaceIn(get().windowGroups, to)) {
        const claim = claimFor(own);
        const side = target.zone === 'center' ? 'right' : target.zone;
        regroup((groups) => {
          if (groupOf(groups, claim)) return openBesideIn(groups, claim);
          const opened = openBesideIn(groups, claim);
          const key = groupOf(opened, claim);
          return key && key !== to ? moveGroupIn(opened, key, to, side) : opened;
        });
        apply((s) => openChat(s, drag.unifiedTabId, botLookup));
        return;
      }
      applyIn(to, (s) => dropTab(s, drag, target), isChatTab(drag.unifiedTabId));
    },
    setRatio: (nodePath, ratio) => apply((s) => setRatio(s, nodePath, ratio)),
    prune: (known, owners) => applyAll((s) => prune(s, known, owners)),
    remapFileTabs: (resolve) => applyAll((s) => remapFileTabs(s, resolve)),
    openFile: (tabId, sourceGroupId) => (onePane ? apply((s) => openFileInView(s, tabId))
      : applyIn(groupWithPane(sourceGroupId), (s) => openFileBeside(s, tabId, sourceGroupId))),
    openPreview: (tabId, groupId, inPane) => (onePane ? apply((s) => openPreview(s, tabId, groupId, 'view'))
      : applyIn(groupWithPane(groupId), (s) => openPreview(s, tabId, groupId, inPane))),
    toggleFilePin: (tabId) => atTab(tabId, (s) => toggleFilePin(s, tabId)),
    makeFilePermanent: (tabId) => atTab(tabId, (s) => makeFilePermanent(s, tabId)),
    closeOtherFiles: (tabId) => atTab(tabId, (s) => closeOtherFiles(s, tabId)),
    openFileInPane: (tabId, groupId) => (onePane ? apply((s) => openFileInView(s, tabId))
      : applyIn(groupWithPane(groupId), (s) => openFileInPane(s, tabId, groupId))),
    openTerminal: (tabId, groupId) => applyIn(groupWithPane(groupId), (s) => openTerminal(s, tabId, groupId)),
    replaceTab: (tabId, nextId) => atTab(tabId, (s) => replaceTab(s, tabId, nextId)),
  };
});

/** The panes a group shows: the focused group's are the store's own, the others' wait in `others`. */
export function layoutOfGroup(state: SplitStore, key: string): SplitState | null {
  return key === state.windowGroups.focused ? state : state.others[key] ?? null;
}

/** Every pane id of every group, for pieces that look across the whole window (what is on screen). */
export function allLayouts(state: SplitStore): SplitState[] {
  return [state, ...Object.values(state.others)];
}

// Each change kept as it happens: the focused group's layout and every other group's that changed, each under its own
// workspace's key, and the groups themselves.
let savedOthers: Readonly<Record<string, SplitState>> = {};
let savedGroups: WindowGroups | null = null;
useSplitStore.subscribe((state) => {
  try {
    window.localStorage.setItem(splitKey(home, home === ORCA_HOME ? state.workspace : null), JSON.stringify(pick(state)));
    if (home !== ORCA_HOME) return;
    for (const [key, layout] of Object.entries(state.others)) {
      const id = workspaceIn(state.windowGroups, key);
      if (id && savedOthers[key] !== layout) window.localStorage.setItem(splitKey(ORCA_HOME, id), JSON.stringify(pick(layout)));
    }
    savedOthers = state.others;
    if (savedGroups !== state.windowGroups) {
      savedGroups = state.windowGroups;
      window.localStorage.setItem(GROUPS, JSON.stringify(state.windowGroups));
      if (state.workspace) window.localStorage.setItem(SHOWN, state.workspace);
    }
  } catch {
    // a browser that keeps nothing starts each load with one pane
  }
});

// Another app picked on the rail: its own snapshot comes back (the one just left is already kept, on every change).
// Only Orca has groups; coming back to Orca brings its groups back as they were kept.
onPickedHome((next) => {
  if (next === home) return;
  home = next;
  useSplitStore.setState(restore(next));
});

/** The panes as this page's storage keeps them now, shown (split-carry.ts: the Mac's arrangement just put in place). */
export function reloadKeptPanes(): void {
  workspace = readShown();
  savedOthers = {};
  savedGroups = null;
  useSplitStore.setState(restore(home));
}

/** Pane ids of the whole window, every group's, in order: the focused group's first. */
export function allPaneIds(state: SplitStore): string[] {
  return allLayouts(state).flatMap((layout) => leafIds(layout.layout));
}
