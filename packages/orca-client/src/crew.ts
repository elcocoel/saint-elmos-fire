// fire host file: the coordinator relationship, from recorded facts, never a guess.
// Who runs whom, as the engine reads it (GET /api/crew, engine/fire_engine/crew.py): Orca's own orchestration records
// first (a Run's coordinator; the chat that started each worker), the user's words last. Every relationship says its
// source ('home': the app recorded it, here Orca; 'user': named in Fire). A door fetches it on its tree's beat and provides it; the side panel nests workers under
// their coordinator from it, and the agent's actions read the same.
import { answered } from './request-error.ts';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { homeOfId } from './offers';
import type { Fetch } from './orca-tree';

// The shape is Orca's crew model (orchestration-crew.js @ 1.4.255: managedBy / managing / talkingWith, roles manager |
// worker | peer), one snapshot per chat from its own point of view; Fire adds `source` per row and `role` per
// snapshot (manager when it manages anyone, worker when it is managed). The contract carries the same for other homes.
export type CrewRowRole = 'manager' | 'worker' | 'peer';
export type CrewRow = Readonly<{
  partyKey: string;
  role: CrewRowRole;
  label: string;
  agentKind: string;
  hostLabel?: string;
  status: string;
  task?: Readonly<{ title: string; state: string }>;
  progress?: string;
  latest?: Readonly<{ direction: 'from' | 'to'; preview?: string; at?: string | number; sequence?: number }>;
  pendingQuestion?: Readonly<{ preview?: string; at?: string | number }>;
  sendAddress?: string;
  openTarget?: Readonly<{ kind: 'chat'; sessionId: string; worktreeId?: string } | { kind: 'terminal'; handle: string } | { kind: 'dispatch'; address: string }>;
  /** The worker's dispatch in Orca's orchestration, when the row is one (the worker chip opens its chat by it). */
  dispatchId?: string;
  /** Who says so: the home (Orca's records) or the user (named in Fire). */
  source?: 'home' | 'user';
}>;
export type CrewSnapshot = Readonly<{
  status: 'ok' | 'unknown';
  role: 'manager' | 'worker' | null;
  sections: Readonly<{ managedBy: readonly CrewRow[]; managing: readonly CrewRow[]; talkingWith: readonly CrewRow[] }>;
}>;
export type Crew = Readonly<Record<string, CrewSnapshot>>;
export type LiveCrewSnapshot = Omit<CrewSnapshot, 'role'>;
export type LiveCrews = Readonly<Record<string, LiveCrewSnapshot>>;

const SECTIONS = ['managedBy', 'managing', 'talkingWith'] as const;

/** A completed home snapshot supplies all of its rows. Keep separately named relationships for unclaimed parties. */
export function mergeLiveCrew(polled: Crew | null, live: LiveCrews): Crew | null {
  const next = { ...polled };
  let changed = false;
  for (const [sessionId, snapshot] of Object.entries(live)) {
    if (snapshot.status !== 'ok') continue;
    const prior = polled?.[sessionId];
    const claimed = Object.values(snapshot.sections).flat();
    const userRows = (section: typeof SECTIONS[number]) => (prior?.sections[section] ?? []).filter((row) =>
      row.source === 'user' && !claimed.some((fact) =>
        fact.partyKey === row.partyKey || (rowChat(row) && rowChat(row) === rowChat(fact))));
    const sections = {
      managedBy: [...snapshot.sections.managedBy, ...userRows('managedBy')],
      managing: [...snapshot.sections.managing, ...userRows('managing')],
      talkingWith: [...snapshot.sections.talkingWith, ...userRows('talkingWith')],
    };
    const role = sections.managedBy.length ? 'worker' : sections.managing.length ? 'manager'
      : prior?.role === 'manager' && !prior.sections.managing.length ? 'manager' : null;
    next[sessionId] = { ...snapshot, sections, role };
    changed = true;
  }
  // A coordinator's stream may be the only one open. Its worker is visible in the tree before the next Crew poll.
  for (const [manager, snapshot] of Object.entries(live)) {
    if (snapshot.status !== 'ok') continue;
    for (const member of snapshot.sections.managing) {
      const worker = rowChat(member);
      if (!worker || worker === manager || live[worker]?.status === 'ok') continue;
      const workerSections = next[worker]?.sections;
      const existing = workerSections?.managedBy.find((row) => rowChat(row) === manager);
      const lead: CrewRow = existing ?? {
        partyKey: `orca_session_id:${manager}`, label: manager, agentKind: '', role: 'manager', status: 'unknown',
        openTarget: { kind: 'chat', sessionId: manager },
      };
      next[worker] = { status: 'ok', role: 'worker', sections: {
        managedBy: [{ ...lead, source: 'home', task: member.task }],
        managing: workerSections?.managing ?? [],
        talkingWith: workerSections?.talkingWith ?? [],
      } };
    }
  }
  return changed ? next : polled;
}

/** Chat rows draw the facts about that party. A manager's worker row carries its task, even when the worker is open. */
export function liveCrewRows(live: LiveCrews): ReadonlyMap<string, CrewRow> {
  const facts = new Map<string, CrewRow>();
  for (const snapshot of Object.values(live)) {
    if (snapshot.status !== 'ok') continue;
    for (const section of SECTIONS) {
      for (const row of snapshot.sections[section]) {
        const id = rowChat(row);
        if (id && (!facts.has(id) || section === 'managing')) facts.set(id, row);
      }
    }
  }
  return facts;
}

export function crewStatusLabel(status: string): string {
  if (status === 'permission') return 'Needs permission';
  const words = status.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function liveCrewLine(row: CrewRow): string {
  return [
    row.task ? `${row.task.title} · ${crewStatusLabel(row.task.state)}` : null,
    crewStatusLabel(row.status),
    row.progress,
    row.pendingQuestion?.preview ? `Asks you: ${row.pendingQuestion.preview}`
      : row.latest?.preview ? `${row.latest.direction === 'from' ? 'From' : 'To'} ${row.label}: ${row.latest.preview}` : null,
  ].filter(Boolean).join(' · ');
}


/** The chat a row names, when it is a chat. */
export const rowChat = (row: CrewRow): string | null => (row.openTarget?.kind === 'chat' ? row.openTarget.sessionId : null);
/** Whom this chat works for (its first manager), and its workers, by chat id. */
export const managerOf = (snap: CrewSnapshot | undefined): string | null => (snap ? snap.sections.managedBy.map(rowChat).find(Boolean) ?? null : null);
export const workersOf = (snap: CrewSnapshot | undefined): string[] => (snap ? snap.sections.managing.map(rowChat).filter((id): id is string => !!id) : []);

export const CREW_URL = '/api/crew';
/** Orca's records change when workers start or report; a few seconds behind the tree is soon enough. */
export const CREW_POLL_MS = 5_000;

export async function fetchCrew(fetcher: Fetch = fetch): Promise<Crew> {
  const response = await fetcher(CREW_URL);
  if (!response.ok) throw new Error(answered(response.status));
  const body = (await response.json()) as { chats?: Crew };
  return body.chats ?? {};
}

/** The door's crew, refreshed at most every CREW_POLL_MS as its tree refreshes. Null until the first read.
 *  A read lands even when the tree moved on meanwhile (the first read went out before the first
 *  tree, and was dropped when the tree arrived: the workers then showed flat and nested seconds later, or never on a
 *  quiet tree); a failed read is tried again on the next beat. */
export function useCrewPoll(beat: unknown, enabled = true): Crew | null {
  const [crew, setCrew] = useState<Crew | null>(null);
  const last = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!enabled || typeof fetch === 'undefined') return;
    const now = Date.now();
    if (now - last.current < CREW_POLL_MS) return;
    last.current = now;
    fetchCrew().then(
      (next) => {
        if (mounted.current) setCrew(next);
      },
      () => {
        last.current = 0;
      },
    );
  }, [beat, enabled]);
  return crew;
}

/** The crew a door provides to its panel; null where no door provides one (the panel then nests nothing). */
export const CrewContext = createContext<Crew | null>(null);
export const useCrew = () => useContext(CrewContext);

/** Words for a row's title: what this chat is, to whom, and who says so. */
export function crewLine(snap: CrewSnapshot | undefined, titleOf: (id: string) => string | null): string | null {
  if (!snap?.role) return null;
  const by = (rows: readonly CrewRow[]) => (rows.some((r) => r.source === 'user') && !rows.some((r) => r.source !== 'user') ? ' · named by you'
    : rows.some((r) => homeOfId(rowChat(r)) !== null) ? '' : ' · from Orca'); // another app's chats: its row's mark says whose
  if (snap.role === 'worker') {
    const lead = snap.sections.managedBy[0];
    const name = lead ? (rowChat(lead) ? titleOf(rowChat(lead)!) : null) ?? lead.label : 'a coordinator';
    const task = lead?.task?.title ?? null;
    return `Works for ${name}${task ? ` · ${task}` : ''}${by(snap.sections.managedBy)}`;
  }
  const count = snap.sections.managing.length;
  return `Coordinator${count ? ` · ${count} worker${count === 1 ? '' : 's'}` : ''}${count ? by(snap.sections.managing) : ' · named by you'}`;
}

/** Orca's crew tab groups, in its order (OrchestrationCrewPanel @ 1.4.255: needsYou, working, idle, failed), from a
 *  worker's status: a permission or a question needs you; done and idle are idle. */
export type CrewGroup = 'needsYou' | 'working' | 'idle' | 'failed';
export const CREW_GROUPS: readonly CrewGroup[] = ['needsYou', 'working', 'idle', 'failed'];
export function crewGroup(state: string): CrewGroup {
  if (state === 'blocked' || state === 'waiting') return 'needsYou';
  if (state === 'working') return 'working';
  if (state === 'failed') return 'failed';
  return 'idle';
}

/** Orca's words for a coordinator's workers: "{{count}} worker(s)", then each group present ("{{count}} need(s) you",
 *  "{{count}} working", "{{count}} idle", "{{count}} failed"), joined as its tab's summary joins them. */
export function crewSummary(states: readonly string[]): { workers: string; summary: string; groups: { group: CrewGroup; count: number }[] } | null {
  if (!states.length) return null;
  const counts = new Map<CrewGroup, number>();
  for (const state of states) counts.set(crewGroup(state), (counts.get(crewGroup(state)) ?? 0) + 1);
  const groups = CREW_GROUPS.filter((g) => counts.has(g)).map((group) => ({ group, count: counts.get(group)! }));
  const workers = `${states.length} ${states.length === 1 ? 'worker' : 'workers'}`;
  const words = groups.map(({ group, count }) => (group === 'needsYou' ? `${count} ${count === 1 ? 'needs you' : 'need you'}` : `${count} ${group}`));
  return { workers, summary: `Orchestration: ${[workers, ...words].join(', ')}`, groups };
}
