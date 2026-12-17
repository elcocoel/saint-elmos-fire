// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications (was the original's generated copy; lift/voice-web/ itself stays as it was):
//   1. Per-message Replay: a listed phrase's `messageId` (the
//      assistant message it is from; an Orca turn can hold several) is copied into its identity with `sequence`,
//      `speechId` and `turnId`. A phrase heard live already has it from its media frame. An entry without one
//      reads as before.
//   2. Replay plays the whole message: `bindFetcher` also binds the authority's lister, which
//      reads the speech list from the start of a phrase's turn (`listSpeech` after the sequence before its phrase 0), so
//      Replay hears every phrase of the message the engine has, whatever the recovery cursor or the live run reached.
//   3. A failure is never silent (9 Dec): `bindFetcher` also binds the authority's failure reporter to the
//      transport's `reportFailure` (Fire's: the engine's log), with the phrase's session, speech id and key.
//   4. Play and Resume wait for the user to finish: `bindFetcher` also binds the authority's floor asker to the
//      transport's `awaitFloor` (Fire's: the engine's rule for live phrases).
//   5. `bindFetcher` also binds the authority's Pause and Resume notes to the transport's `notePlayback` (Fire's: one
//      line in the engine's log).
'use client';

/**
 * Cursor recovery for speech — the durable half of the fast path.
 *
 * A voice websocket is a LATENCY OPTIMISATION. It carries speech quickly and it
 * carries it once; it owns no order, no cursor and no truth. When it is replaced
 * — a navigation, a session rebind, a refresh, or any of the 73 teardowns the
 * live door performed on 2026-08-16 — whatever it was carrying is recovered from
 * here instead, because the engine committed every segment to the durable
 * session-event log before putting a byte on the wire.
 *
 * WHAT RIDES WHERE (ADR-0106 §5). The manifest read carries facts only:
 * `{speechId, turnId, sequence, mime, bytes}`. The bytes are fetched per segment
 * and only when the authority actually needs them. Nothing here inlines media
 * into an event, a frame, or a list.
 *
 * DEDUPE. `sequence` is the durable authority's own session-unique order, and it
 * is the same number the live media frame carried. `admitSpeech` is idempotent
 * on it, so a segment already heard live is skipped here without a comparison
 * this module has to get right.
 *
 * AUTOPLAY. Recovery admits; it never demands sound. Items land `ready` and the
 * one scheduler decides — and declines while the document's AudioContext is
 * suspended, because a browser will not let a reloaded page speak without a
 * gesture. Reconstructing playback TRUTH and resuming AUDIBLE playback are
 * different guarantees and only the first survives a refresh.
 */

import {
  admitSpeech,
  hasAdmitted,
  setFloorAsker,
  setPlaybackNoter,
  setSpeechFailureReporter,
  setSpeechFetcher,
  setSpeechLister,
  type SpeechFailureReport,
  type SpeechIdentity,
  type SpeechItem,
} from "./playback-authority";

export type SpeechManifestEntry = {
  speechId: string;
  turnId: string;
  sequence: number;
  mime: string;
  bytes: number;
  /** Fire (modification 1): the assistant message the phrase is from, within its turn. */
  messageId?: string | null;
};

/** Reads the door's own speech routes. Injected so this package holds no URL,
 *  no credential and no door vocabulary. */
export type SpeechTransport = {
  /** `GET .../sessions/{session}/speech?after_sequence=N` */
  listSpeech: (sessionId: string, afterSequence: number) => Promise<SpeechManifestEntry[]>;
  /** `GET .../sessions/{session}/speech/{speechId}` */
  fetchSpeech: (sessionId: string, speechId: string, signal?: AbortSignal) => Promise<ArrayBuffer | null>;
  /** Fire (modification 3): `POST .../sessions/{session}/speech-failure`, a phrase the page could not play. */
  reportFailure?: (sessionId: string, failure: SpeechFailureReport & { speechId?: string; key: string }) => void;
  /** Fire (modification 4): `GET .../sessions/{session}/speech-floor`, answered when the user is not speaking. */
  awaitFloor?: (sessionId: string, signal: AbortSignal) => Promise<void>;
  /** Fire (modification 5): `POST .../sessions/{session}/speech-playback`, a reply was paused or resumed. */
  notePlayback?: (sessionId: string, note: { event: 'paused' | 'resumed'; speechId?: string }) => void;
};

/** Where a conversation's recovery has read up to. Monotonic; never rewound by
 *  a failed read, so a transient error re-reads rather than skipping. */
const cursors = new Map<string, number>();

/** Told when recovery could not run at all. Injected by the door so this
 *  package carries no reporting surface of its own. */
export type RecoveryFailure = {
  conversationKey: string;
  sessionId: string;
  cursor: number;
  error: unknown;
};
let onRecoveryFailure: ((failure: RecoveryFailure) => void) | undefined;

export function setRecoveryFailureReporter(
  report: ((failure: RecoveryFailure) => void) | undefined,
): void {
  onRecoveryFailure = report;
}
/** conversationKey → the durable session it recovers from. */
const sessions = new Map<string, string>();
const transports = new Map<string, SpeechTransport>();
let defaultTransport: SpeechTransport | null = null;

export function speechCursor(conversationKey: string): number {
  return cursors.get(conversationKey) ?? 0;
}

export function resetSpeechRecovery(): void {
  cursors.clear();
  sessions.clear();
  transports.clear();
  defaultTransport = null;
  setSpeechFetcher(null);
  setSpeechLister(null);
  setSpeechFailureReporter(null);
  setFloorAsker(null);
  setPlaybackNoter(null);
  onRecoveryFailure = undefined;
}

function bindFetcher(): void {
  if (!defaultTransport && transports.size === 0) {
    setSpeechFetcher(null);
    setSpeechLister(null);
    setSpeechFailureReporter(null);
    setFloorAsker(null);
    setPlaybackNoter(null);
    return;
  }
  setPlaybackNoter((item, event) => {
    const sessionId = sessions.get(item.conversationKey);
    const transport = transports.get(item.conversationKey) ?? defaultTransport;
    if (sessionId) transport?.notePlayback?.(sessionId, { event, speechId: item.identity.speechId });
  });
  setFloorAsker(async (conversationKey, signal) => {
    const sessionId = sessions.get(conversationKey);
    const transport = transports.get(conversationKey) ?? defaultTransport;
    if (sessionId) await transport?.awaitFloor?.(sessionId, signal);
  });
  setSpeechFailureReporter((item, report) => {
    const sessionId = sessions.get(item.conversationKey);
    const transport = transports.get(item.conversationKey) ?? defaultTransport;
    if (!sessionId || !transport?.reportFailure) return;
    transport.reportFailure(sessionId, { ...report, key: item.key, ...(item.identity.speechId ? { speechId: item.identity.speechId } : {}) });
  });
  setSpeechFetcher(async (item: Readonly<SpeechItem>, signal?: AbortSignal) => {
    const sessionId = sessions.get(item.conversationKey);
    const speechId = item.identity.speechId;
    const transport = transports.get(item.conversationKey) ?? defaultTransport;
    if (!sessionId || !speechId || !transport) return null;
    return transport.fetchSpeech(sessionId, speechId, signal);
  });
  setSpeechLister(async (item: Readonly<SpeechItem>) => {
    const sessionId = sessions.get(item.conversationKey);
    const transport = transports.get(item.conversationKey) ?? defaultTransport;
    const { sequence, speechId, turnId } = item.identity;
    const index = /#(\d+)$/.exec(speechId ?? '')?.[1];
    if (!sessionId || !transport || !turnId || typeof sequence !== 'number' || index === undefined) return null;
    const entries = await transport.listSpeech(sessionId, sequence - Number(index) - 1);
    return entries.filter((entry) => entry.turnId === turnId).map(identityOf);
  });
}

function identityOf(entry: SpeechManifestEntry): SpeechIdentity {
  return {
    sequence: entry.sequence,
    speechId: entry.speechId,
    turnId: entry.turnId,
    ...(typeof entry.messageId === 'string' && entry.messageId ? { messageId: entry.messageId } : {}),
  };
}

/**
 * Bind the transport once, for the whole application.
 *
 * The authority fetches lazily through this: a recovered segment's bytes are
 * pulled when it is admitted, not when it is listed, so opening a long
 * conversation costs one small manifest read rather than its entire audio
 * history.
 */
export function bindSpeechTransport(transport: SpeechTransport | null): void {
  defaultTransport = transport;
  bindFetcher();
}

/** Bind one conversation's authorized reader without replacing another's. */
export function bindConversationSpeechTransport(
  conversationKey: string,
  transport: SpeechTransport | null,
): void {
  if (transport) transports.set(conversationKey, transport);
  else transports.delete(conversationKey);
  bindFetcher();
}

/**
 * Recover every speech segment this conversation has spoken since the cursor.
 *
 * Safe to call on every reconnect, every navigation back to a conversation and
 * every hydration: duplicates are impossible (idempotent admission on the
 * durable `sequence`) and gaps are impossible (the cursor only advances past
 * segments that were actually admitted).
 *
 * Returns how many NEW segments were admitted, so a caller can witness recovery
 * rather than assume it. THROWS if the manifest could not be read — "could not
 * ask" and "there was nothing" are different answers and this one says which.
 */
export async function recoverConversationSpeech(
  transport: SpeechTransport,
  conversationKey: string,
  sessionId: string,
): Promise<number> {
  if (!conversationKey || !sessionId) return 0;
  sessions.set(conversationKey, sessionId);
  const from = speechCursor(conversationKey);
  let entries: SpeechManifestEntry[];
  try {
    entries = await transport.listSpeech(sessionId, from);
  } catch (error) {
    // A failed read leaves the cursor where it was. "Could not ask" is not
    // "there was nothing", and advancing here would skip real speech forever.
    //
    // It is also SAID. A recovery that cannot run and reports zero is
    // indistinguishable from a conversation with no speech — which is how a
    // whole dead lane stayed invisible. The caller is told, and it re-raises so
    // a door can surface it rather than infer it.
    onRecoveryFailure?.({ conversationKey, sessionId, cursor: from, error });
    throw error;
  }
  let admitted = 0;
  let highest = from;
  for (const entry of entries.slice().sort((a, b) => a.sequence - b.sequence)) {
    const identity = identityOf(entry);
    if (!hasAdmitted(conversationKey, identity)) {
      await admitSpeech({
        conversationKey,
        identity,
        source: 'recovered',
        terminal: true,
      });
      admitted += 1;
    }
    if (entry.sequence > highest) highest = entry.sequence;
  }
  cursors.set(conversationKey, highest);
  return admitted;
}
