// Fire host file (every layer for any app): which features a chat's app
// offers, so each control on the page shows only what that chat's app can do. Orca's chats (bare ids) offer every
// feature, as before; another app's chat or workspace (`<home>~<id>`) offers what its Fire check passed and its
// user granted: the home's `switchedOn` in GET /api/homes (capability names as contract.json's: start, closeReopen,
// handoff, files, attachments, attachmentUpload, accountUsage, rename, reveal, outline, olderHistory, queuePause, …).
// The homes poll (homes.ts useHomes) feeds this store; a component reads it with useOffers.
'use client';

import { orcaAgent } from '@elmo/ui/orca/components/agent/AgentIcon';
import { useSyncExternalStore } from 'react';

type Offered = Readonly<{ id: string; state: string; switchedOn?: readonly string[]; notOffered?: Readonly<Record<string, string>> }>;

let byHome: ReadonlyMap<string, ReadonlySet<string>> = new Map();
/** Each connected app's reasons for what it doesn't offer (GET /api/homes `notOffered`), in its bridge's words. */
let reasonsByHome: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map();
const listeners = new Set<() => void>();
let version = 0;

/** The app id of a home's chat or workspace id (`<home>~<id>`), or null for Orca's own ids. */
export function homeOfId(id: string | null | undefined): string | null {
  if (!id) return null;
  const at = id.indexOf('~');
  if (at <= 0) return null;
  const home = id.slice(0, at);
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(home) ? home : null;
}

/** The agent whose name a chat gets: Orca's own ids name its agents, and its Cursor is not Fire's (`orcaAgent`). */
export const agentOf = (id: string | null | undefined, agent: string) => homeOfId(id) ? agent : orcaAgent(agent);

/** The open chat, for one app's page: another app's chat says nothing about it. */
export function chatOfApp(app: string, id: string | null | undefined): string | null {
  return id && (homeOfId(id) ?? 'orca') === app ? id : null;
}

/** The homes' answer (GET /api/homes): what each connected one has switched on. */
export function setOffers(homes: readonly Offered[]): void {
  const next = new Map<string, ReadonlySet<string>>();
  const reasons = new Map<string, Readonly<Record<string, string>>>();
  for (const home of homes) {
    if (home.state !== 'connected') continue;
    next.set(home.id, new Set(home.switchedOn ?? []));
    reasons.set(home.id, { ...(home.notOffered ?? {}) });
  }
  const same = next.size === byHome.size && [...next].every(([id, on]) => {
    const was = byHome.get(id);
    return !!was && was.size === on.size && [...on].every((c) => was.has(c));
  }) && JSON.stringify([...reasons]) === JSON.stringify([...reasonsByHome]);
  if (same) return;
  byHome = next;
  reasonsByHome = reasons;
  version += 1;
  for (const listener of listeners) listener();
}

/** Does this chat's (or workspace's) app offer `capability`? Orca's own: yes. Another app's: what it switched on. */
export function offers(id: string | null | undefined, capability: string): boolean {
  const home = homeOfId(id);
  if (home === null) return true;
  return byHome.get(home)?.has(capability) ?? false;
}

/** Why this chat's (or workspace's) app doesn't offer `capability`, in its bridge's words; null when it does, or when
 *  it gave no reason (Orca's own: never). A core feature it can't do (a new chat) says this instead of failing. */
export function notOfferedReason(id: string | null | undefined, capability: string): string | null {
  const home = homeOfId(id);
  if (home === null || offers(id, capability)) return null;
  const reason = reasonsByHome.get(home)?.[capability];
  return typeof reason === 'string' && reason.trim() ? reason.trim() : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** notOfferedReason(), re-read whenever the homes' answer changes. */
export function useNotOffered(id: string | null | undefined, capability: string): string | null {
  useSyncExternalStore(subscribe, () => version, () => version);
  return notOfferedReason(id, capability);
}

/** offers(), re-read whenever the homes' answer changes. */
export function useOffers(id: string | null | undefined, capability: string): boolean {
  useSyncExternalStore(subscribe, () => version, () => version);
  return offers(id, capability);
}
