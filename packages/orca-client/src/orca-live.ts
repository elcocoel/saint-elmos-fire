// Fire host file (headless-Orca batch 1). The page's side of Orca's live streams
// (engine/fire_engine/orca_live.py), only while the engine holds a live connection (GET /api/tree says `live`):
//  - the panel's lights: each chat's record from `agentSession.subscribeStatus`, laid over the polled tree the moment
//    it arrives, so working / blocked / needs an answer / done change at once instead of on the 3 s tree poll;
//  - the chats on screen: named to the engine (GET /api/orca/live?chats=, then POST /api/orca/live/chats), which opens
//    their journals (`agentSession.subscribe`); the selected chat's transcript then arrives through the lane as Orca
//    writes it (engine/fire_engine/lane.py, on_live), and watched panes get the same journal through their watch feed.
//  - the tab census and unread attention refresh the tree. Viewing a journal acknowledges its observed cursor.
'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { openEventStream } from '@elmo/ui/event-streams';
import type { LiveRequest } from './chat-requests';
import type { LiveCrews, LiveCrewSnapshot } from './crew';
import { homeOfId } from './offers';
import { receiveUsageFrame } from './live-usage';
import type { ChatState, OrcaTree, TreeChat, TreeWorkspace } from './orca-tree';

/** One chat's record on Orca's status stream (AgentSessionStatusSummary), the fields the lights read. */
export type LiveStatus = Readonly<{
  sessionId: string;
  status?: 'idle' | 'working' | 'attention' | null;
  turnOutcome?: string | null;
  statusStartedAt?: number | null;
  toolName?: string;
  rewindBlockedReason?: string;
  usageLimitContinue?: Readonly<{ turnItemId: string; resetsAt: number; state: string }>;
  /** Orca 1.4.309: while another saved account may take this usage-limit turn over (heldStatusSummaries). */
  usageLimitSwitch?: Readonly<{ turnItemId: string }>;
  agent?: string;
  model?: string;
  effort?: string;
  hostExecutionOwned?: boolean;
  hostExecutionPhase?: 'starting' | 'ready';
  providerSession?: { id?: string };
  namingError?: { message: string; failedAt: number };
}>;

export type LiveStatuses = ReadonlyMap<string, LiveStatus>;

const LIVE_STATES: readonly ChatState[] = ['working', 'blocked', 'waiting'];

/**
 * A tree row with Orca's live status laid over it. Orca's status words are fewer than the tree's: `attention` is the
 * tree's blocked (needs permission) unless the tree already says waiting (needs an answer), which only the tab state
 * tells apart; `idle` after a turn is done, with the turn's outcome (a failure lights as failed).
 */
export function liveChat(chat: TreeChat, record: LiveStatus | undefined, requests?: readonly LiveRequest[]): TreeChat {
  if (!record || !record.status) return chat;
  let state: ChatState;
  let activityDetail: string | undefined;
  const request = requests?.[0];
  let outcome = chat.outcome;
  let background = chat.background;
  if (record.status === 'working') {
    state = 'working';
    activityDetail = record.toolName?.trim();
    if (chat.state !== 'working') background = false;
  } else if (record.status === 'attention') {
    const kind = request?.body.kind;
    state = kind === 'question' || (kind !== 'approval' && chat.state === 'waiting') ? 'waiting' : 'blocked';
    if (kind === 'question') activityDetail = 'Question';
    if (kind === 'approval') activityDetail = 'Approval';
    background = false;
  } else if (record.turnOutcome) {
    state = 'done';
    outcome = record.turnOutcome;
    background = false;
  } else {
    state = LIVE_STATES.includes(chat.state) ? 'idle' : chat.state;
    background = false;
  }
  const lastActiveAt = typeof record.statusStartedAt === 'number' ? record.statusStartedAt : chat.lastActiveAt;
  if (state === chat.state && outcome === chat.outcome && background === chat.background && lastActiveAt === chat.lastActiveAt && activityDetail === chat.liveActivityDetail) return chat;
  return { ...chat, state, outcome, background, lastActiveAt, liveActivityDetail: activityDetail };
}

function liveWorkspace(workspace: TreeWorkspace, statuses: LiveStatuses, journals: LiveJournals): TreeWorkspace {
  const map = (rows: readonly TreeChat[]) => {
    const next = rows.map((chat) => liveChat(chat, statuses.get(chat.sessionId), journals[chat.sessionId]?.requestItems));
    return next.every((row, i) => row === rows[i]) ? rows : next;
  };
  const chats = map(workspace.chats);
  const hidden = workspace.hidden ? map(workspace.hidden) : undefined;
  const children = workspace.children?.map((child) => liveWorkspace(child, statuses, journals));
  const sameChildren = !children || children.every((child, i) => child === workspace.children?.[i]);
  if (chats === workspace.chats && hidden === workspace.hidden && sameChildren) return workspace;
  return { ...workspace, chats, ...(hidden ? { hidden } : {}), ...(children ? { children } : {}) };
}

/** The polled tree with every chat's live light; the same object when no row changes. */
export function liveTree(tree: OrcaTree | null, statuses: LiveStatuses, journals: LiveJournals = {}): OrcaTree | null {
  if (!tree || statuses.size === 0) return tree;
  let changed = false;
  const projects = tree.projects.map((project) => {
    const workspaces = project.workspaces.map((workspace) => liveWorkspace(workspace, statuses, journals));
    if (workspaces.every((workspace, i) => workspace === project.workspaces[i])) return project;
    changed = true;
    return { ...project, workspaces };
  });
  return changed ? { ...tree, projects } : tree;
}

type Cursor = Readonly<{ epoch: string; sequence: number }>;
export type LiveJournal = Readonly<{
  cursor?: Cursor | null;
  requestItems?: readonly LiveRequest[];
  commands?: readonly LiveSlashCommand[] | null;
  latestTurn?: Readonly<{ itemId: string; turn: Readonly<{ state: string; outcome?: unknown }> }> | null;
}>;
export type LiveSlashCommand = Readonly<{ name: string; kind: 'command' | 'skill'; description?: string; argumentHint?: string; sourceTag?: string }>;
type JournalHead = LiveJournal & Readonly<{ sessionId: string; backgroundTasks?: LiveChildWork | null }>;
type LiveJournals = Readonly<Record<string, LiveJournal>>;
type Mark = Readonly<{ journalCursor?: Cursor }>;
type Observation = Readonly<{ cursors: ReadonlyMap<string, Cursor>; marks: ReadonlyMap<string, Mark> }>;

const EMPTY_OBSERVATION: Observation = { cursors: new Map(), marks: new Map() };

export function attentionObservation(cursor: Cursor | undefined, mark: Cursor | undefined, viewed: boolean): Cursor | null {
  if (!viewed || !cursor) return null;
  if (mark && (cursor.epoch !== mark.epoch || cursor.sequence < mark.sequence)) return null;
  return cursor;
}

function observe(was: Observation, frame: Frame): Observation {
  if (frame.type === 'state') {
    const cursors = new Map<string, Cursor>();
    for (const [id, chat] of Object.entries(frame.chats ?? {})) if (chat.cursor) cursors.set(id, chat.cursor);
    return { cursors, marks: new Map(Object.entries(frame.attention ?? {})) };
  }
  if (frame.type === 'runtime' && frame.restarted) return EMPTY_OBSERVATION;
  if (frame.type === 'attention' && frame.sessionId) {
    const marks = new Map(was.marks);
    if (frame.mark) marks.set(frame.sessionId, frame.mark);
    else marks.delete(frame.sessionId);
    return { ...was, marks };
  }
  if (frame.type === 'stream' && frame.key?.startsWith('chat:') && frame.state !== 'open') {
    const cursors = new Map(was.cursors);
    cursors.delete(frame.key.slice(5));
    return { ...was, cursors };
  }
  if (frame.type === 'chat') {
    const id = frame.chat?.sessionId ?? frame.sessionId;
    const cursor = frame.chat?.cursor ?? frame.cursor;
    if (id && cursor) {
      const cursors = new Map(was.cursors);
      cursors.set(id, cursor);
      return { ...was, cursors };
    }
  }
  return was;
}

type LiveChild = Readonly<{
  id: string;
  kind: string;
  state?: string;
  name?: string;
  description?: string;
  startedAt?: number;
  totalTokens?: number;
  providerId?: string;
  firstObservedAt?: number;
  settledAt?: number;
  stoppable?: boolean;
  invocation?: Readonly<{ invocationId: string; generation: number }>;
}>;

export type LiveChildWork = Readonly<{
  state: 'monitoring';
  supportsTaskStop?: boolean;
  tasks?: readonly LiveChild[];
  settledTasks?: readonly LiveChild[];
  children?: readonly LiveChild[];
}>;

type LiveChildren = Readonly<Record<string, LiveChildWork>>;
/** A watched chat's worker dock, as Orca's worker chip reads it (orchestration.workerDockSubscribe): the snapshot Orca
 *  last sent, and whether its stream is open now (a dropped one keeps its rows, not live). Orca's shape is typed by
 *  @elmo/orca-chat. */
export type LiveWorkerDock = Readonly<{ dock: Readonly<Record<string, unknown>> & Readonly<{ revision: number }>; live: boolean }>;
/** A watched chat's workers' approvals (orchestration.workerApprovalsSubscribe), as its last complete list. */
export type LiveWorkerApproval = Readonly<Record<string, unknown>>;
type AgentAvailability = Readonly<{ agent: string; state: 'available' | 'refused' | 'unavailable' | 'missing' }>;
type LiveStreams = Readonly<{
  statuses: LiveStatuses; crew: LiveCrews; childWork: LiveChildren;
  journals?: LiveJournals;
  workerDocks?: Readonly<Record<string, LiveWorkerDock>>;
  workerApprovals?: Readonly<Record<string, readonly LiveWorkerApproval[]>>;
  availability?: readonly AgentAvailability[];
  connected?: boolean;
  runtimeId?: string | null;
  enabled?: true;
}>;
const NO_LIVE: LiveStreams = { statuses: new Map(), crew: {}, childWork: {}, journals: {} };
export const OrcaLiveContext = createContext<LiveStreams>(NO_LIVE);

// Orca's botsChanged, counted: a bot's settings view reads again on each (packages/side-pane bot-page/settings).
let botsChanges = 0;
const botsListeners = new Set<() => void>();
function botsChanged(): void {
  botsChanges += 1;
  botsListeners.forEach((listener) => listener());
}
/** How many times Orca has said its bots changed since the page opened. */
export function useBotsChanged(): number {
  return useSyncExternalStore((listener) => { botsListeners.add(listener); return () => botsListeners.delete(listener); },
    () => botsChanges, () => botsChanges);
}
export function useOrcaComposer(chat: string | null | undefined): boolean {
  return useContext(OrcaLiveContext).enabled === true && Boolean(chat) && homeOfId(chat) === null;
}

type Frame = LiveJournal & Readonly<{
  availability?: readonly AgentAvailability[];
  type?: string;
  status?: Record<string, LiveStatus>;
  sessions?: Record<string, LiveStatus>;
  replace?: boolean;
  restarted?: boolean;
  connected?: boolean;
  runtimeId?: string | null;
  streams?: Readonly<Record<string, string>>;
  key?: string;
  state?: string;
  sessionId?: string;
  chat?: JournalHead;
  chats?: Record<string, JournalHead>;
  cursor?: Cursor;
  attention?: Record<string, Mark>;
  mark?: Mark | null;
  backgroundTasks?: LiveChildWork | null;
  crew?: LiveCrews;
  snapshot?: LiveCrewSnapshot | null;
  docks?: Record<string, LiveWorkerDock>;
  dock?: LiveWorkerDock['dock'] | null;
  live?: boolean;
  workerApprovals?: Record<string, readonly LiveWorkerApproval[]>;
  approvals?: readonly LiveWorkerApproval[] | null;
}>;

/** The statuses after one /api/orca/live frame (the engine's LiveState frames), or the same map when untouched. */
export function applyLiveFrame(statuses: LiveStatuses, frame: Frame): LiveStatuses {
  if (frame.type === 'state') return new Map(Object.entries(frame.status ?? {}));
  if (frame.type === 'runtime' && frame.restarted) return new Map();
  if (frame.type !== 'status') return statuses;
  const next = frame.replace ? new Map<string, LiveStatus>() : new Map(statuses);
  for (const [id, record] of Object.entries(frame.sessions ?? {})) next.set(id, record);
  return next;
}

function setLiveScope<T>(scopes: Readonly<Record<string, T>>, id: string, value: T | null): Readonly<Record<string, T>> {
  if (value !== null) return { ...scopes, [id]: value };
  if (!Object.hasOwn(scopes, id)) return scopes;
  const next = { ...scopes };
  delete next[id];
  return next;
}

/** Missing batch fields are unchanged. A replacement snapshot or an explicit null can clear a roster. */
export function applyLiveChildFrame(known: LiveChildren, frame: Frame): LiveChildren {
  if (frame.type === 'state') {
    return Object.fromEntries(Object.entries(frame.chats ?? {}).flatMap(([id, chat]) =>
      chat.backgroundTasks?.state === 'monitoring' ? [[id, chat.backgroundTasks]] : []));
  }
  if (frame.type === 'runtime' && frame.restarted) return NO_LIVE.childWork;
  if (frame.type === 'stream' && frame.key?.startsWith('chat:') && frame.state !== 'open') {
    return setLiveScope(known, frame.key.slice(5), null);
  }
  if (frame.type !== 'chat') return known;
  const chat = frame.replace ? frame.chat : frame;
  if (!chat?.sessionId || (!frame.replace && chat.backgroundTasks === undefined)) return known;
  const roster = chat.backgroundTasks?.state === 'monitoring' ? chat.backgroundTasks : null;
  return setLiveScope(known, chat.sessionId, roster);
}

function applyCrewFrame(known: LiveCrews, frame: Frame): LiveCrews {
  if (frame.type === 'state') return frame.crew ?? NO_LIVE.crew;
  if (frame.type === 'runtime' && frame.restarted) return NO_LIVE.crew;
  return frame.type === 'crew' && frame.sessionId ? setLiveScope(known, frame.sessionId, frame.snapshot ?? null) : known;
}

/** The worker chip's dock per watched chat: whole snapshots, `null` when the chat is no longer watched. */
export function applyWorkerDockFrame(known: Readonly<Record<string, LiveWorkerDock>> = {}, frame: Frame): Readonly<Record<string, LiveWorkerDock>> {
  if (frame.type === 'state') return frame.docks ?? {};
  if (frame.type === 'runtime' && frame.restarted) return {};
  if (frame.type !== 'workerDock' || !frame.sessionId) return known;
  return setLiveScope(known, frame.sessionId, frame.dock ? { dock: frame.dock, live: frame.live === true } : null);
}

/** The workers' approvals per watched chat, each a whole list. */
export function applyWorkerApprovalsFrame(
  known: Readonly<Record<string, readonly LiveWorkerApproval[]>> = {}, frame: Frame,
): Readonly<Record<string, readonly LiveWorkerApproval[]>> {
  if (frame.type === 'state') return frame.workerApprovals ?? {};
  if (frame.type === 'runtime' && frame.restarted) return {};
  if (frame.type !== 'workerApprovals' || !frame.sessionId) return known;
  return setLiveScope(known, frame.sessionId, frame.approvals ?? null);
}

function journalOf(frame: LiveJournal, previous: LiveJournal = {}): LiveJournal {
  const next = {
    cursor: frame.cursor ?? previous.cursor,
    requestItems: frame.requestItems ?? previous.requestItems,
    commands: frame.commands === undefined ? previous.commands : frame.commands,
    latestTurn: frame.latestTurn === undefined ? previous.latestTurn : frame.latestTurn,
  };
  return next.cursor === previous.cursor && next.requestItems === previous.requestItems &&
    next.commands === previous.commands && next.latestTurn === previous.latestTurn ? previous : next;
}

function applyJournals(known: LiveJournals = {}, frame: Frame): LiveJournals {
  if (frame.type === 'state') {
    return Object.fromEntries(Object.entries(frame.chats ?? {}).map(([id, chat]) => [id, journalOf(chat)]));
  }
  if (frame.type === 'runtime' && frame.restarted) return {};
  if (frame.type === 'stream' && frame.key?.startsWith('chat:') && frame.state !== 'open') {
    return setLiveScope(known, frame.key.slice(5), null);
  }
  if (frame.type !== 'chat') return known;
  const chat = frame.replace ? frame.chat : frame;
  if (!chat?.sessionId) return known;
  const previous = known[chat.sessionId];
  const journal = journalOf(chat, frame.replace ? undefined : previous);
  return journal === previous ? known : setLiveScope(known, chat.sessionId, journal);
}

/** Orca's verified connection, as the engine reads it (fire_engine/orca_connection.py): up from a status snapshot, down
 *  from a closed or failed status stream or a new runtime until the next snapshot. */
export function liveConnection(known: boolean | undefined, frame: Frame): boolean | undefined {
  if (frame.type === 'state') return frame.connected === true && frame.streams?.status === 'open';
  if (frame.type === 'stream' && frame.key === 'status' && frame.state !== 'open') return false;
  if (frame.type === 'runtime' && frame.restarted) return false;
  if (frame.type === 'status' && frame.replace) return true;
  return known;
}

function applyStreams(known: LiveStreams, frame: Frame): LiveStreams {
  const statuses = applyLiveFrame(known.statuses, frame);
  const crew = applyCrewFrame(known.crew, frame);
  const childWork = applyLiveChildFrame(known.childWork, frame);
  const journals = applyJournals(known.journals, frame);
  const workerDocks = applyWorkerDockFrame(known.workerDocks, frame);
  const workerApprovals = applyWorkerApprovalsFrame(known.workerApprovals, frame);
  const resetAvailability = (frame.type === 'runtime' && frame.restarted)
    || (frame.type === 'stream' && frame.key === 'availability' && frame.state !== 'open');
  const availability = resetAvailability ? undefined
    : frame.type === 'state' || frame.type === 'availability' ? frame.availability : known.availability;
  const connected = liveConnection(known.connected, frame);
  const runtimeId = frame.type === 'state' || frame.type === 'runtime' ? frame.runtimeId : known.runtimeId;
  return statuses === known.statuses && crew === known.crew && childWork === known.childWork &&
    availability === known.availability && journals === known.journals && connected === known.connected && runtimeId === known.runtimeId
    && workerDocks === known.workerDocks && workerApprovals === known.workerApprovals
    ? known : { statuses, crew, childWork, availability, journals, connected, runtimeId, workerDocks, workerApprovals };
}

/** A page's own name to the engine: its chats on screen are kept apart from other pages'. */
function clientId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Math.random()).slice(2);
  return `page-${random}`;
}

/**
 * Orca's live statuses while `enabled` (the tree said `live`), and the chats on screen named to the engine. Off: no
 * request at all, and empty scopes.
 */
export function useOrcaLive(enabled: boolean, onScreen: readonly string[], refreshTree?: () => Promise<void>): LiveStreams {
  const [streams, setStreams] = useState<LiveStreams>(NO_LIVE);
  const [observation, setObservation] = useState<Observation>(EMPTY_OBSERVATION);
  const [viewed, setViewed] = useState(false);
  const refresh = useRef(refreshTree);
  refresh.current = refreshTree;
  const client = useRef<string>('');
  if (!client.current) client.current = clientId();
  const screen = [...new Set(onScreen)].sort().join(',');
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const named = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      setStreams(NO_LIVE);
      return;
    }
    const query = new URLSearchParams({ client: client.current, chats: screenRef.current });
    named.current = screenRef.current;
    const source = openEventStream(`/api/orca/live?${query}`);
    let closed = false;
    let dirty = false;
    let refreshing = false;
    const updateTree = async () => {
      dirty = true;
      if (refreshing) return;
      refreshing = true;
      try {
        while (dirty && !closed) {
          dirty = false;
          await refresh.current?.();
        }
      } finally {
        refreshing = false;
      }
    };
    source.onmessage = (message) => {
      let frame: Frame;
      try {
        frame = JSON.parse(message.data) as Frame;
      } catch {
        return;
      }
      receiveUsageFrame(frame);
      setStreams((was) => applyStreams(was, frame));
      setObservation((was) => observe(was, frame));
      // 'bots': Orca 1.4.301's botsChanged (a bot, its chats, status, waits or items): the tree's Bots group reads again,
      // and a bot's settings view reads its record again (useBotsChanged), since most settings never show in the tree;
      // 'orcaSettings' (Orca's settingsChanged): Settings › Bots and the bot views read again, the tree doesn't.
      if (frame.type === 'bots' || frame.type === 'orcaSettings') botsChanged();
      if (frame.type === 'state' || frame.type === 'tabs' || frame.type === 'attention' || frame.type === 'workspaces' || frame.type === 'bots'
          || (frame.type === 'status' && frame.replace)
          || (frame.type === 'stream' && frame.key === 'tabs' && frame.state !== 'open')
          || (frame.type === 'runtime' && frame.restarted)) {
        void updateTree();
      }
    };
    // A reconnect opens the first URL again (its chats may be old): its first frame is the whole state, and the chats
    // on screen now are named again.
    const resetUsage = () => receiveUsageFrame({ type: 'state' });
    let opened = false;
    source.onerror = () => {
      resetUsage();
      setStreams({ ...NO_LIVE, connected: false });
      setObservation(EMPTY_OBSERVATION);
    };
    source.onopen = () => {
      if (opened || named.current !== screenRef.current) void nameChats(client.current, screenRef.current, named);
      opened = true;
    };
    const checkViewed = () => setViewed(document.visibilityState === 'visible' && document.hasFocus());
    checkViewed();
    document.addEventListener('visibilitychange', checkViewed);
    window.addEventListener('focus', checkViewed);
    window.addEventListener('blur', checkViewed);
    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', checkViewed);
      window.removeEventListener('focus', checkViewed);
      window.removeEventListener('blur', checkViewed);
      source.close();
      resetUsage();
      named.current = null;
      setStreams(NO_LIVE);
      setObservation(EMPTY_OBSERVATION);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || named.current === null || named.current === screen) return;
    void nameChats(client.current, screen, named);
  }, [enabled, screen]);

  const acknowledged = useRef(new Map<string, Cursor>());
  useEffect(() => {
    const active = enabled && viewed && screen ? screen.split(',') : [];
    for (const id of acknowledged.current.keys()) {
      if (!active.includes(id) || !observation.cursors.has(id)) acknowledged.current.delete(id);
    }
    for (const id of active) {
      const mark = observation.marks.get(id)?.journalCursor;
      const read = attentionObservation(observation.cursors.get(id), mark, viewed);
      if (!read) continue;
      const previous = acknowledged.current.get(id);
      if (previous?.epoch === read.epoch && (!mark || previous.sequence >= mark.sequence)) continue;
      acknowledged.current.set(id, read);
      void acknowledgeAttention(id, read).catch(() => {
        if (acknowledged.current.get(id) === read) acknowledged.current.delete(id);
      });
    }
  }, [enabled, observation, screen, viewed]);

  return useMemo(() => enabled ? { ...streams, enabled: true as const } : NO_LIVE, [enabled, streams]);
}

async function nameChats(client: string, screen: string, named: { current: string | null }): Promise<void> {
  named.current = screen;
  try {
    await fetch('/api/orca/live/chats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client, chats: screen ? screen.split(',') : [] }),
    });
  } catch {
    named.current = null; // the next change, or the stream's reconnect, names them again
  }
}

async function acknowledgeAttention(id: string, observedCursor: Cursor): Promise<void> {
  const response = await fetch(`/api/chats/${encodeURIComponent(id)}/acknowledge-attention`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ observedCursor }),
  });
  if (!response.ok || (await response.json()).acknowledged !== true) throw new Error('Orca did not acknowledge attention');
}
