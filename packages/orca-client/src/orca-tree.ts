// Fire host file. The panel's data: Orca's projects › workspaces ›
// chats from GET /api/tree, one chat's model / effort / context from
// GET /api/chats/{id}/options, and the panel's pure rules (relative time, the Now
// section, folding done chats older than a day, the filter). Read-only: nothing
// here writes to Orca.

import { answered } from './request-error.ts';
import type { ChatTabFacts } from './live-chat-controls';
import { scopedTree } from './tree-scope';

export type ChatState = 'working' | 'blocked' | 'waiting' | 'done' | 'idle';

export type TreeChat = Readonly<{
  sessionId: string;
  title: string;
  agent: string;
  state: ChatState;
  /** Working only because a background task runs (Orca's workingMode "monitoring"). */
  background: boolean;
  outcome: string | null;
  lastActiveAt: number | null;
  /** False for chats outside FIRE_ALLOWED_CHATS: shown, never selectable. */
  selectable: boolean;
  /** Orca's sidebar does not show this chat's workspace (archived, hidden, or no longer listed). */
  hiddenInOrca?: boolean;
  /** This writable chat offers a native slash prompt list. */
  composerPrompts?: boolean;
  /** Audio replay R2: a reply finished, while a voice session was open, that nobody heard (Fire's queued-audio dot). */
  unheard?: boolean;
  liveActivityDetail?: string;
  /** Orca's unread completion or prompt, independent of Fire's audio queue. */
  attention?: Readonly<{
    id: string;
    kind: 'turnCompleted' | 'prompt';
    at: number;
    outcome?: 'success' | 'failure' | 'cancellation' | 'superseded';
    prompt?: string;
  }>;
  /** Where another app's chat runs (its working folder), when the app names one; Orca's run in their workspace's. */
  folder?: string;
  /** The git branch it is on, when its app tells it: the filter finds it by this. */
  branch?: string;
  /** Read-only chats carry on here: a live copy names the chat it continues (another app's, the panel's id). */
  continues?: string;
  /** One of the app's helpers: the chat it works for, by the panel's id. It shows under that chat and never by itself. */
  under?: string;
  tab?: ChatTabFacts;
  /** Orca Bots: this chat is its bot's Home Chat (listed first under the bot). */
  botHome?: boolean;
  /** Orca Bots: the chat's place in Orca's tab list for its bot (the bot's pane keeps that order). */
  tabIndex?: number;
  /** An agent Orca runs in a terminal ("Open agents as: Terminal"), id `agent:orca:<handle>`: one session with two
   *  views, its terminal (`handle`) and its own transcript (engine: terminal_agents.py). `viewMode` is Orca's. */
  terminalAgent?: Readonly<{ home: string; handle: string; viewMode: 'chat' | 'terminal'; transcript: boolean;
    /** The agent's own session id (the provider session its hooks reported), for Copy Session ID. */
    sessionId?: string | null }>;
}>;

/** One of Orca's bots (1.4.301), carried on its home workspace in the tree's Bots group (engine: orca_bots.py). */
export type TreeBot = Readonly<{
  id: string;
  name: string;
  agent: string | null;
  paused: boolean;
  homeChat: string | null;
  /** Its folder's name in ~/.orca/bots (the Files tab's title, as Orca's explorer names it). */
  folder?: string | null;
  /** Its picture: a mascot on the color's tile (a light rim on a dark one), an uploaded one, an emoji, or the initial. */
  avatar: Readonly<
    | { kind: 'mascot'; color: string; mascot: string; rim: boolean }
    | { kind: 'upload'; color: string; version: string }
    | { kind: 'emoji'; color: string; emoji: string }
    | { kind: 'initial'; color: string }
  >;
  /** Its dot, as Orca folds it: needs you, working, available or paused. */
  status: 'permission' | 'working' | 'active' | 'inactive';
  /** Its second line, as Orca's bot row says it; null when nothing says anything. */
  line: string | null;
}>;

/** The tree's Bots group: Orca's bots, each on its home workspace (absent when Orca has none). */
export const BOTS_PROJECT = 'bots';

/** A chat Orca has closed (history kept), reopened with agentSession.reveal. */
export type TreeClosedChat = Readonly<{
  sessionId: string;
  title: string;
  agent: string;
  model: string | null;
  lastActiveAt: number | null;
  messageCount: number | null;
  selectable: boolean;
}>;

export type WorkspaceLocation = Readonly<{
  machine: string | null;
  worktreeId: string | null;
  checkout: string | null;
  kind: 'main' | 'worktree' | 'folder' | null;
  path: string | null;
  branch: string | null;
  head: string | null;
}>;

export type TreeWorkspace = Readonly<{
  id: string;
  name: string;
  status: string | null;
  lastActivityAt: number | null;
  unread: boolean;
  pinned: boolean;
  unregistered: boolean;
  chats: readonly TreeChat[];
  /** Workspaces Orca nests inside this one (parentWorktreeId), possibly from other projects. */
  children?: readonly TreeWorkspace[];
  /** This workspace's closed chats, newest first (the panel's quiet "closed" fold). */
  closed?: readonly TreeClosedChat[];
  /** Orca's sidebar does not show this workspace. */
  hiddenInOrca?: boolean;
  /** Chats this door hides, still running in Orca (the panel's "hidden" fold); absent when none. */
  hidden?: readonly TreeChat[];
  /** Listed although it holds no chat yet: one of an app's own agents (a Hermes profile), so its + can start the first. */
  keep?: boolean;
  repo?: string | null;
  machine?: string;
  location?: WorkspaceLocation;
  kind?: 'worktree' | 'folder';
  railSsh?: boolean;
  path?: string | null;
  branch?: string | null;
  comment?: string;
  defaultBranch?: boolean;
  detached?: boolean;
  sleeping?: boolean;
  archived?: boolean;
  removalFailed?: true;
  manualOrder?: number | null;
  cli?: boolean;
  automation?: boolean;
  otherClient?: boolean;
  activeChat?: string | null;
  /** Orca Bots: this workspace is a bot's home, in the tree's Bots group. */
  bot?: TreeBot;
}>;

export type TreeProject = Readonly<{
  id: string;
  name: string;
  lastActiveAt: number;
  workspaces: readonly TreeWorkspace[];
  repo?: string;
  group?: string | null;
}>;

/** Where an app's new chat starts when the person names no folder (GET /api/homes/<id>/tree's `start`: the Fire folder). */
export type TreeStart = Readonly<{ worktreeId: string; name: string; path: string }>;

export type SidebarPreferences = Readonly<{
  showWorkspaceLineage?: boolean;
  showSleepingWorkspaces?: boolean;
  showActiveOnly?: boolean;
  hideDefaultBranchWorkspace?: boolean;
  hideAutomationGeneratedWorkspaces?: boolean;
  hideCliCreatedWorkspaces?: boolean;
  hideDetachedHeadWorkspaces?: boolean;
  hideWorkspacesFromOtherDevices?: boolean;
  alwaysShowDefaultBranchWorkspace?: boolean;
  groupBy?: 'repo' | 'workspace-status' | 'none';
  sortBy?: 'recent' | 'smart' | 'manual' | 'name';
  filterRepoIds?: readonly string[];
  collapsedGroups?: readonly string[];
  worktreeCardProperties?: readonly string[];
}>;

export type WorkspaceSidebar = Readonly<{
  activeWorkspace: string | null;
  railSettings?: Readonly<Record<string, boolean>>;
  preferences: SidebarPreferences;
  statuses: readonly Readonly<{ id: string; label: string }>[];
}>;

export type OrcaTree = Readonly<{
  capturedAt: number;
  selected: string | null;
  projects: readonly TreeProject[];
  /** The app's own helpers that are here for the chat they work for, in their own places, so one that is open in a pane keeps
   *  its name and place (allHelperChats). In `projects` they are only as rows under their chat (`under`). */
  helpers?: readonly TreeProject[];
  /** An app that can start chats: where a new one starts (an app with no chat yet has no workspace to start in). */
  start?: TreeStart;
  /** How many older chats the app has that this tree leaves out. */
  more?: number;
  /** Headless-Orca batch 1: the engine holds a live connection to Orca's streams (FIRE_ORCA_LIVE); absent when not. */
  live?: true;
  sidebar?: WorkspaceSidebar;
}>;

export type ChatContext = Readonly<{
  kind: string | null;
  usedTokens: number;
  windowTokens: number;
  percentage: number;
  /** True for Orca's estimate from the last response; a report carries the provider's breakdown. */
  estimated?: boolean;
  categories?: readonly Readonly<{ name: string; tokens: number; deferred?: boolean }>[];
}>;

export type ChatOptions = Readonly<{
  sessionId: string;
  model: string | null;
  effort: string | null;
  fastMode: boolean | null;
  models: readonly Readonly<{ id: string; label: string; isDefault: boolean; efforts: readonly string[] }>[];
  context: ChatContext | null;
  /** Orca 1.4.309: agentSession.options contextUsage as Orca sends it ({ current, contextFloor }), for Orca's selector. */
  contextUsage?: Readonly<Record<string, unknown>> | null;
}>;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const body = await response.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

function errorOf(body: Record<string, unknown>, status: number): string {
  return typeof body.error === 'string' && body.error.trim() ? body.error : answered(status);
}

/** A home currently has no tree. Keep its availability apart from a valid, empty snapshot. */
export class HomeGone extends Error {
  constructor(message: string, readonly state?: string, readonly live = false) {
    super(message);
  }
}

/** The panel's tree: Orca's (GET /api/tree), or a connected home's (GET /api/homes/<id>/tree, the same shape). */
export async function fetchTree(fetcher: Fetch = fetch, home?: string): Promise<OrcaTree> {
  const elsewhere = home !== undefined && home !== 'orca';
  const response = await fetcher(elsewhere ? `/api/homes/${encodeURIComponent(home)}/tree` : '/api/tree');
  if (elsewhere && response.status === 404) throw new HomeGone(`${home} is not connected`);
  const body = await readJson(response);
  if (!response.ok) throw new Error(errorOf(body, response.status));
  // Orca switched off, not on this Mac, or closed: GET /api/tree answers {connected: false} (no error on the console).
  if (body.connected === false) throw new HomeGone(
    typeof body.reason === 'string' ? body.reason : `${home ?? 'orca'} is not connected`,
    typeof body.homeState === 'string' ? body.homeState : undefined,
    !elsewhere && body.live === true,
  );
  const start = body.start as Partial<TreeStart> | undefined;
  // A door's own folder (tree-scope.ts) cuts the tree to it; Fire's window has none and keeps the tree as read.
  return scopedTree({
    capturedAt: typeof body.capturedAt === 'number' ? body.capturedAt : Date.now(),
    selected: typeof body.selected === 'string' ? body.selected : null,
    projects: Array.isArray(body.projects) ? (body.projects as TreeProject[]) : [],
    ...(Array.isArray(body.helpers) ? { helpers: body.helpers as TreeProject[] } : {}),
    ...(!elsewhere && body.live === true ? { live: true as const } : {}),
    ...(!elsewhere && body.live === true && body.sidebar && typeof body.sidebar === 'object'
      ? { sidebar: body.sidebar as WorkspaceSidebar } : {}),
    ...(elsewhere && start && typeof start.worktreeId === 'string' && start.worktreeId
      ? { start: { worktreeId: start.worktreeId, name: String(start.name ?? ''), path: String(start.path ?? '') } }
      : {}),
  }, home ?? 'orca');
}

export async function fetchChatOptions(sessionId: string, fetcher: Fetch = fetch, catalog = true): Promise<ChatOptions> {
  const response = await fetcher(`/api/chats/${encodeURIComponent(sessionId)}/options`,
    catalog ? undefined : { headers: { 'X-Fire-Chat-Options': 'summary' } });
  const body = await readJson(response);
  if (!response.ok) throw new Error(errorOf(body, response.status));
  return body as unknown as ChatOptions;
}

// ── the panel's rules ───────────────────────────────────────────────────────

export const DAY_MS = 86_400_000;
const LIVE: readonly ChatState[] = ['blocked', 'waiting', 'working'];

/** `now`, `12m`, `3h`, `2d`; empty when Orca never reported activity. */
export function relativeAge(at: number | null | undefined, now: number): string {
  if (!at) return '';
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

/** The state a row shows: a failed finish is its own mark. */
export type RowState = ChatState | 'failed';
export function rowState(chat: TreeChat): RowState {
  return chat.state === 'done' && chat.outcome === 'failure' ? 'failed' : chat.state;
}

export const STATE_WORDS: Record<RowState, string> = {
  working: 'Working',
  blocked: 'Blocked · needs permission',
  waiting: 'Waiting · needs an answer',
  done: 'Done',
  idle: 'Idle',
  failed: 'Done · failed',
};

/** A chat with where it lives: its top-level project, its own workspace and that workspace's parents. */
export type PlacedChat = TreeChat & Readonly<{
  project: TreeProject;
  workspace: TreeWorkspace;
  parents: readonly TreeWorkspace[];
  /** The chat sits in its workspace's "hidden" fold (allHiddenChats). */
  inHiddenFold?: boolean;
}>;

/** Every chat in the tree, nested workspaces included. */
export function allChats(tree: OrcaTree | null): PlacedChat[] {
  const out: PlacedChat[] = [];
  const visit = (project: TreeProject, workspace: TreeWorkspace, parents: readonly TreeWorkspace[]) => {
    for (const chat of workspace.chats) out.push({ ...chat, project, workspace, parents });
    for (const child of workspace.children ?? []) visit(project, child, [...parents, workspace]);
  };
  for (const project of tree?.projects ?? []) {
    for (const workspace of project.workspaces) visit(project, workspace, []);
  }
  return withTheirChat(out);
}

/** These without the helpers whose chat (`under`) isn't among them. The same list when there is none. */
export function withTheirChat<T extends TreeChat>(chats: T[]): T[] {
  if (!chats.some((chat) => chat.under)) return chats;
  const here = new Set(chats.map((chat) => chat.sessionId));
  const kept = chats.filter((chat) => !chat.under || here.has(chat.under));
  return kept.length === chats.length ? kept : withTheirChat(kept);
}

/** The app's own helpers that are here, placed as allChats places them. */
export function allHelperChats(tree: OrcaTree | null): PlacedChat[] {
  return tree?.helpers ? allChats({ ...tree, projects: tree.helpers }) : [];
}

/** Whether an app that isn't Orca lists this chat as closed: opening it opens it again, so it can be written in.
 * (Orca's closed chats keep their own preview.) */
export function closedInItsApp(tree: OrcaTree | null, sessionId: string): boolean {
  if (!sessionId.includes('~')) return false;
  const within = (workspace: TreeWorkspace): boolean => !!workspace.closed?.some((chat) => chat.sessionId === sessionId)
    || !!workspace.children?.some(within);
  return !!tree?.projects.some((project) => project.workspaces.some(within));
}

/** The chats this door hides, placed as allChats places them (they keep running in Orca). */
export function allHiddenChats(tree: OrcaTree | null): PlacedChat[] {
  const out: PlacedChat[] = [];
  const visit = (project: TreeProject, workspace: TreeWorkspace, parents: readonly TreeWorkspace[]) => {
    for (const chat of workspace.hidden ?? []) out.push({ ...chat, project, workspace, parents, inHiddenFold: true });
    for (const child of workspace.children ?? []) visit(project, child, [...parents, workspace]);
  };
  for (const project of tree?.projects ?? []) {
    for (const workspace of project.workspaces) visit(project, workspace, []);
  }
  return out;
}

/** A hidden chat that stops for a permission or a question comes back into view, in Now and the
 *  "needs you" count, until it is answered; it stays in its workspace's hidden fold. */
export function hiddenNeedingYou(tree: OrcaTree | null): PlacedChat[] {
  return allHiddenChats(tree).filter((chat) => chat.state === 'blocked' || chat.state === 'waiting');
}

/** A workspace's chats and those of every workspace nested in it. */
export function subtreeChats(workspace: TreeWorkspace): TreeChat[] {
  return [...workspace.chats, ...(workspace.children ?? []).flatMap(subtreeChats)];
}

/** The chats this door hides in a workspace and in every workspace nested in it (they keep running). */
export function subtreeHidden(workspace: TreeWorkspace): TreeChat[] {
  return [...(workspace.hidden ?? []), ...(workspace.children ?? []).flatMap(subtreeHidden)];
}

/** `Project › parent › workspace`, for a row's hover text. */
export function placeOf(chat: PlacedChat): string {
  return [chat.project.name, ...chat.parents.map((w) => w.name), chat.workspace.name].join(' › ');
}

export function matchesFilter(chat: PlacedChat, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${chat.title} ${placeOf(chat)} ${chat.branch ?? ''} ${chat.agent}`.toLowerCase().includes(q);
}

/** Now: every blocked, waiting or working chat; those that need you first, then newest. */
export function nowChats(chats: readonly PlacedChat[]): PlacedChat[] {
  const order = (c: TreeChat) => LIVE.indexOf(c.state);
  return withTheirChat(chats.filter((c) => LIVE.includes(c.state)))
    .sort((a, b) => order(a) - order(b) || (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
}

export function needsYou(chats: readonly TreeChat[]): number {
  return chats.filter((c) => c.state === 'blocked' || c.state === 'waiting').length;
}

/** Done chats older than a day fold into "N earlier"; everything else stays in view. A helper goes where its chat goes. */
export function splitEarlier<T extends TreeChat>(chats: readonly T[], now: number): { recent: T[]; earlier: T[] } {
  const recent: T[] = [];
  const earlier: T[] = [];
  const byId = new Map(chats.map((chat) => [chat.sessionId, chat]));
  for (const row of chats) {
    let chat = row;
    for (let up = byId.get(chat.under ?? ''), seen = 0; up && seen < chats.length; up = byId.get(chat.under ?? ''), seen += 1) chat = up;
    const old = chat.state === 'done' && now - (chat.lastActiveAt ?? 0) >= DAY_MS;
    (old ? earlier : recent).push(row);
  }
  return { recent, earlier };
}

/** A workspace starts open when one of its chats, or a nested workspace's, moved in the last day. Hidden chats
 *  count too, so hiding a chat never folds its workspace away (its "N hidden" head stays in view). */
export function openByDefault(workspace: TreeWorkspace, now: number): boolean {
  return [...subtreeChats(workspace), ...subtreeHidden(workspace)].some((c) => now - (c.lastActiveAt ?? 0) < DAY_MS);
}

/** The most urgent live chat in a workspace, for its folded row. */
export function liveMark(chats: readonly TreeChat[]): RowState | null {
  for (const state of LIVE) if (chats.some((c) => c.state === state)) return state;
  return null;
}

/** The agent's two-letter glyph, as the token preview draws it. */
export function agentGlyph(agent: string): string {
  const known: Record<string, string> = { claude: 'Cl', codex: 'Cx', opencode: 'Oc' };
  return known[agent] ?? (agent.slice(0, 2).replace(/^./, (c) => c.toUpperCase()) || '?');
}

export function agentName(agent: string): string {
  const known: Record<string, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', cursor: 'Grok Build', 'cursor-agent': 'Cursor' };
  return known[agent] ?? agent;
}
