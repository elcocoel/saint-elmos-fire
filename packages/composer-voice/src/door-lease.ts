// fire host file: the mic lease across doors.
//
// Fire's lifted useTabAudioFocus elects one tab per origin over a BroadcastChannel. Two doors are two
// origins (two ports), so they can't see each other: the engine holds the lease between them
// (engine/fire_engine/lease.py). This hook claims it whenever this window becomes the focused, visible
// one, with the triggers Fire's election uses (loading visible, focus, becoming visible, a click), and
// answers whether this page holds it:
//   GET  /api/lease?tab=<id>   a stream: the lease as this page sees it ({event, door, tab, epoch, yours})
//   POST /api/lease {tab}      a claim; the latest claim wins
// Closing the tab ends its stream, and that releases the lease.
//
// It answers "you hold it" until the engine says otherwise, and on any error. So a lone door behaves
// exactly as before, a page served without the engine's lease (the visual gate's replay) draws the
// same pixels, and nothing flickers on load. The door's floor uses it as `audioFocused: tabFocused &&
// holdsLease`; the lifted code already detaches the mic and mutes output when that is false. A claim from another door
// while this one is in the middle of a message waits for it to end (engine/fire_engine/lease.py), so the answer stays
// true until then.
//
// The HUD keeps it: `useDoorLease(true, true)` claims with `keep` as soon as its stream is open, and the engine
// lets no other page take the lease until that stream drops (the HUD closed). The HUD floats over the user's other
// windows and is never the focused one, so a click on any of them used to take the reply away from it.
import { useEffect, useState } from 'react';
import { openEventStream } from '@elmo/ui/event-streams';

export const LEASE_URL = '/api/lease';

export type LeaseFrame = Readonly<{ event: 'lease'; door: string | null; tab: string | null; epoch: number; yours: boolean }>;

/** The parts of EventSource the lease uses. */
export type LeaseStream = {
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  close(): void;
};

export type DoorLeaseDeps = Readonly<{
  tab: string;
  open: (url: string) => LeaseStream;
  post: (url: string, body: string) => Promise<{ ok: boolean }>;
  onChange: (holds: boolean) => void;
  /** The page keeps the lease while it is open (the HUD): it claims with `keep` once its stream answers. */
  keep?: boolean;
}>;

export type DoorLease = Readonly<{ claim: () => void; close: () => void; holds: () => boolean }>;

export function readLeaseFrame(data: unknown): LeaseFrame | null {
  if (typeof data !== 'string') return null;
  try {
    const frame = JSON.parse(data) as Partial<LeaseFrame> | null;
    return frame && frame.event === 'lease' && typeof frame.yours === 'boolean' ? (frame as LeaseFrame) : null;
  } catch {
    return null;
  }
}

/** The lease for one page: its stream, its claims, and whether it holds the lease (true until told otherwise). */
export function createDoorLease(deps: DoorLeaseDeps): DoorLease {
  let holds = true;
  let closed = false;
  const set = (next: boolean) => {
    if (closed || next === holds) return;
    holds = next;
    deps.onChange(next);
  };
  let stream: LeaseStream | null = null;
  // A keeping page claims once the engine has its stream (the engine keeps the lease for an open stream only), and
  // again whenever the stream comes back (an engine that started again knows nobody).
  let kept = false;
  const claim = () => {
    if (closed) return;
    deps.post(LEASE_URL, JSON.stringify(deps.keep ? { tab: deps.tab, keep: true } : { tab: deps.tab }))
      .then((response) => { if (!response.ok) set(true); }, () => set(true));
  };
  try {
    stream = deps.open(`${LEASE_URL}?tab=${encodeURIComponent(deps.tab)}`);
    stream.onmessage = (event) => {
      const frame = readLeaseFrame(event.data);
      set(frame?.yours ?? true);
      if (deps.keep && frame && !kept) {
        kept = true;
        claim();
      }
    };
    stream.onerror = () => {
      kept = false;
      set(true);
    };
  } catch {
    stream = null;
  }
  return {
    claim,
    close: () => {
      closed = true;
      stream?.close();
    },
    holds: () => holds,
  };
}

function newLeaseTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** True while this page holds the engine's mic lease, or the engine hasn't said otherwise. `keep`: the page keeps it
 *  while it is open (the HUD). */
export function useDoorLease(enabled = true, keep = false): boolean {
  const [holds, setHolds] = useState(true);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof EventSource === 'undefined' || typeof fetch === 'undefined') return;
    setHolds(true);
    const lease = createDoorLease({
      tab: newLeaseTabId(),
      open: (url) => openEventStream(url),
      post: (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }),
      onChange: setHolds,
      keep,
    });
    const claimIfVisible = () => {
      if (document.visibilityState === 'visible') lease.claim();
    };
    const close = () => lease.close();
    claimIfVisible();
    window.addEventListener('focus', claimIfVisible);
    window.addEventListener('pointerdown', claimIfVisible, true);
    window.addEventListener('pagehide', close);
    document.addEventListener('visibilitychange', claimIfVisible);
    return () => {
      window.removeEventListener('focus', claimIfVisible);
      window.removeEventListener('pointerdown', claimIfVisible, true);
      window.removeEventListener('pagehide', close);
      document.removeEventListener('visibilitychange', claimIfVisible);
      lease.close();
    };
  }, [enabled, keep]);

  return enabled && holds;
}
