// The Orca panel drawn from Orca's organizer (packages/orca-sidebar). The engine serves the shipped Orca reads
// (GET /api/orca/organizer); Orca's own code, bundled (@elmo/orca-sidebar/generated/organizer), turns them into the rows
// Orca's sidebar draws. The module loads only when this mode is on, so the earlier panel's page is the page it was.
// Which panel draws is the user's: Settings › "Sidebar" (Orca's organization, the default, or Fire's earlier one),
// kept like the other sidebar settings in this browser's storage and followed across tabs.
'use client';

import { useCallback, useEffect, useState } from 'react';
import type { OrganizerReads, OrganizerWindow } from '@elmo/orca-sidebar/generated/organizer';
import { TREE_POLL_MS, useVisiblePoll } from '@elmo/orca-client/useOrcaTree';

type OrganizerModule = typeof import('@elmo/orca-sidebar/generated/organizer');

export type SidebarOrganizer = 'orca' | 'fire';
export const SIDEBAR_ORGANIZER_STORAGE = 'fire.sidebar.organizer';

export function readSidebarOrganizer(): SidebarOrganizer {
  try { return window.localStorage.getItem(SIDEBAR_ORGANIZER_STORAGE) === 'fire' ? 'fire' : 'orca'; } catch { return 'orca'; }
}

/** The Settings switch: Orca's organization unless the user picked Fire's earlier one. A change shows at once, in
 *  every tab of this browser (a storage event), with no reload. */
export function useSidebarOrganizer(): [SidebarOrganizer, (value: SidebarOrganizer) => void] {
  const [value, setValue] = useState<SidebarOrganizer>(readSidebarOrganizer);
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === SIDEBAR_ORGANIZER_STORAGE || event.key === null) setValue(readSidebarOrganizer());
    };
    globalThis.addEventListener?.('storage', follow);
    return () => globalThis.removeEventListener?.('storage', follow);
  }, []);
  const choose = useCallback((next: SidebarOrganizer) => {
    setValue(next);
    try { window.localStorage.setItem(SIDEBAR_ORGANIZER_STORAGE, next); } catch { /* storage is optional */ }
  }, []);
  return [value, choose];
}

/** Fire's copy of the view fields each Orca client keeps for itself (Orca's pairing-local fields: the model on agent
 *  rows, the manual project order, the Agents list's options, …). Orca's host never serves or takes them from another
 *  client, so Fire keeps its own, in this browser, as Orca's web client keeps its (web-ui-state.ts); a field never set
 *  here is Orca's default for a new profile (the organizer's pairingLocalDefaults). */
export const ORCA_LOCAL_UI_STORAGE = 'fire.orca.ui-local';

export function readOrcaLocalUi(): Readonly<Record<string, unknown>> {
  try {
    const value = JSON.parse(window.localStorage.getItem(ORCA_LOCAL_UI_STORAGE) ?? 'null') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** The agent sessions this page has accepted (the organizer's rememberSessionStarts): each agent's first start, kept
 *  while its session is the same, so a card's agents keep the order Orca's own client gives them however their states
 *  change. Orca's paired client keeps the same in its store (agentStatusByPaneKey's firstStateStartedAt); Fire keeps it
 *  in this browser, written a moment after it changes. */
export const AGENT_SESSION_STARTS_STORAGE = 'fire.orca.agent-session-starts';
const SESSION_STARTS_WRITE_PAUSE_MS = 2_000;

function readAgentSessionStarts(): Readonly<Record<string, unknown>> {
  try {
    const value = JSON.parse(window.localStorage.getItem(AGENT_SESSION_STARTS_STORAGE) ?? 'null') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** The window reads with the sessions accepted before, and the sessions accepted from each new read. */
export function useAgentSessionStarts(organizer: OrganizerModule | null, window: OrganizerWindow | undefined):
  Readonly<Record<string, unknown>> {
  const [starts, setStarts] = useState(readAgentSessionStarts);
  useEffect(() => {
    if (!organizer || !window) return;
    const next = organizer.rememberSessionStarts({ ...window, now: Date.now(), sessionStarts: starts });
    if (next !== starts) setStarts(next);
  }, [organizer, window, starts]);
  useEffect(() => {
    const timer = setTimeout(() => {
      try { globalThis.localStorage?.setItem(AGENT_SESSION_STARTS_STORAGE, JSON.stringify(starts)); } catch { /* storage is optional */ }
    }, SESSION_STARTS_WRITE_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [starts]);
  return starts;
}

let loading: Promise<OrganizerModule> | null = null;
/** Orca's organizer, loaded once, on first use. */
export function loadOrganizer(): Promise<OrganizerModule> {
  loading ??= import('@elmo/orca-sidebar/generated/organizer').catch((error) => { loading = null; throw error; });
  return loading;
}

type Answer = OrganizerReads & { version?: string; same?: boolean; error?: string };

/** The engine's reads for Orca's organizer and the organizer itself, while `enabled`; read again every few seconds
 *  while the page is visible (an unchanged answer comes back as a version alone). */
export function useOrganizer(enabled: boolean): {
  reads: OrganizerReads | null; organizer: OrganizerModule | null; error: string | null;
  /** Read again now (after a write, so Orca's answer shows without waiting for the next poll). */
  refresh: () => Promise<void>;
} {
  const [reads, setReads] = useState<Answer | null>(null);
  const [organizer, setOrganizer] = useState<OrganizerModule | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || organizer) return;
    let live = true;
    loadOrganizer().then((module) => { if (live) setOrganizer(() => module); })
      .catch((reason: Error) => { if (live) setError(reason.message); });
    return () => { live = false; };
  }, [enabled, organizer]);
  const read = useCallback(async () => {
    const version = reads?.version;
    const response = await fetch(`/api/orca/organizer${version ? `?version=${encodeURIComponent(version)}` : ''}`);
    const answer = await response.json().catch(() => ({})) as Answer;
    if (!response.ok) { setError(answer.error || `Orca's sidebar could not be read (${response.status}).`); return; }
    setError(null);
    if (answer.same && answer.version === version) return;
    setReads(answer);
  }, [reads?.version]);
  useVisiblePoll(read, TREE_POLL_MS, 'orca-organizer', enabled);
  return { reads: enabled ? reads : null, organizer, error: enabled ? error : null, refresh: read };
}
