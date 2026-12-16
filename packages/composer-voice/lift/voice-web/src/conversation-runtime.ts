'use client';

/**
 * The neutral web conversation runtime (ADR-0109) — ONE body of code deciding
 * who owns the operator's audio, for every selected conversation of every web
 * door, whatever shape of conversation is selected.
 *
 * It composes exactly two facts into every attach/detach decision:
 *
 *   1. the selection (generic priority leases — see selection-authority.ts);
 *   2. audio focus (whether this surface currently owns the one tab-audio
 *      grant AND is the visible workspace pane — composed by the door into a
 *      single boolean, because both flavors of "hidden" mean the same thing
 *      here: nobody may hear the operator).
 *
 * The transfer rule lives HERE and nowhere else: when ownership moves, the
 * departing source stops receiving before the arriving source starts; when
 * focus is lost, the owner detaches; when focus returns, the owner — and only
 * the owner — re-attaches. A conversation that is not the owner can never
 * reach the microphone, because attach flows only through this module.
 *
 * One instance per workspace realm, held module-scoped like the mic bus and
 * the floor arbiter. `retire` releases everything a realm held.
 */

import { setFocusedConversation } from './playback-authority.ts';
import {
  createSelectionAuthority,
  type SelectionLease,
  type SelectionOwner,
  type VoiceSource,
} from './selection-authority.ts';

export type { SelectionLease, VoiceSource } from './selection-authority.ts';

export type ConversationRuntime = Readonly<{
  /** The standing claim of the door's resting conversation surface. */
  claimBase: (key: string, source: VoiceSource) => SelectionLease;
  /** A mounted surface that takes precedence while it exists. */
  claimOverride: (key: string, source: VoiceSource) => SelectionLease;
  release: (lease: SelectionLease) => boolean;
  /** The one focus fact. False detaches the owner; true re-attaches it. */
  setAudioFocused: (focused: boolean) => void;
  audioFocused: () => boolean;
  ownerKey: () => string | null;
  /** Run an attach-path action only if `key` is the current owner and the
   *  surface is focused — the guard every caller-side attach goes through. */
  attachIfOwner: <T>(key: string, attach: () => T) => T | false;
  retire: () => void;
}>;

function createRuntime(): ConversationRuntime {
  let focused = true;

  const selection = createSelectionAuthority((next, prev) => {
    prev?.source.detach();
    if (next && focused) next.source.attach();
    // The transfer rule already lives here for CAPTURE. Audibility is the same
    // rule read the other way round: the conversation that just took the
    // selection is the one the operator is looking at, so the one playback
    // authority is told here — where the departing side is already being stood
    // down — rather than being left to discover it at the next chunk. `null`
    // (nobody holds a claim) UN-names focus: the playback authority falls back
    // to grants only. A surface whose conversation is still in view after a
    // release must restate its own answer.
    setFocusedConversation(next?.key ?? null);
  });

  function owner(): SelectionOwner | null {
    return selection.owner();
  }

  return {
    claimBase: (key, source) => selection.claim('base', key, source),
    claimOverride: (key, source) => selection.claim('override', key, source),
    release: (lease) => selection.release(lease),
    setAudioFocused(next) {
      if (focused === next) return;
      focused = next;
      const current = owner();
      if (!current) return;
      if (focused) current.source.attach();
      else current.source.detach();
    },
    audioFocused: () => focused,
    ownerKey: () => selection.ownerKey(),
    attachIfOwner(key, attach) {
      if (!focused) return false;
      if (selection.ownerKey() !== key) return false;
      return attach();
    },
    retire() {
      // Detach whoever holds the route; leases die with the realm, and a late
      // release from a stale surface is a no-op because its lease no longer
      // matches a held one.
      owner()?.source.detach();
    },
  };
}

const runtimes = new Map<string, ConversationRuntime>();

/** One runtime per workspace realm. Acquiring an existing realm returns the
 *  same instance; a new realm mints a fresh one. */
export function acquireConversationRuntime(realmKey: string): ConversationRuntime {
  const existing = runtimes.get(realmKey);
  if (existing) return existing;
  const runtime = createRuntime();
  runtimes.set(realmKey, runtime);
  return runtime;
}

/** Tear down a realm's runtime explicitly (realm departure). */
export function retireConversationRuntime(realmKey: string): void {
  const runtime = runtimes.get(realmKey);
  if (!runtime) return;
  runtimes.delete(realmKey);
  runtime.retire();
}
