// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Fire's binding of the shared speech-recovery transport (ADR-0018 Highlander).
 *
 * The one shared package holds the recovery LOGIC — cursor, dedupe, idempotent
 * admission — and knows no URL, no credential and no door vocabulary. This file
 * is the door's half: two reads against Fire's own API routes, which proxy to
 * the engine that owns the durable pool.
 */

import type { SpeechManifestEntry, SpeechTransport } from '@/lib/voice/floor-arbiter';

function manifestEntry(raw: unknown): SpeechManifestEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const speechId = typeof value.speechId === 'string' ? value.speechId : '';
  const sequence = typeof value.sequence === 'number' ? value.sequence : NaN;
  if (!speechId || !Number.isFinite(sequence)) return null;
  return {
    speechId,
    turnId: typeof value.turnId === 'string' ? value.turnId : '',
    sequence,
    mime: typeof value.mime === 'string' ? value.mime : 'audio/ogg',
    bytes: typeof value.bytes === 'number' ? value.bytes : 0,
    // The assistant message the phrase is from. Dropped here, a phrase known only from the list belonged to its
    // turn, and Replay under a reply played only the phrases heard live (9 Dec: it stopped at a list's first item).
    ...(typeof value.messageId === 'string' && value.messageId ? { messageId: value.messageId } : {}),
  };
}

/**
 * How long a speech read may run before it is a failure rather than a wait.
 *
 * A browser `fetch` has no default timeout. Without this, one hung connection
 * leaves a segment `fetching` forever and holds the queue's line behind it.
 */
const SPEECH_READ_TIMEOUT_MS = 12_000;

/**
 * Build the transport for one agent endpoint.
 *
 * NEITHER READ FAILS SOFT. A failed manifest read THROWS, so recovery's own
 * catch fires and its cursor stays where it was; an empty array means the
 * authority genuinely answered "no speech". Collapsing those two into `[]` is
 * how a 503 from the wrong lane became an authoritative "there is none" that
 * nothing anywhere reported — an absent witness read as a verdict, one layer
 * above a module that refuses to commit that error itself.
 */
function createRouteSpeechTransport(
  routeFor: (sessionId: string, speechId?: string) => string,
  failureRouteFor?: (sessionId: string) => string,
  floorRouteFor?: (sessionId: string) => string,
  noteRouteFor?: (sessionId: string) => string,
): SpeechTransport {
  return {
    // Answered when the user is not speaking, so Play and Resume wait as live phrases do. No read timeout: the
    // engine ends the wait by its own limits, and Stop or Pause ends it through `signal`.
    ...(floorRouteFor ? {
      async awaitFloor(sessionId: string, signal: AbortSignal) {
        await fetch(floorRouteFor(sessionId), { cache: 'no-store', signal });
      },
    } : {}),
    // A phrase the page could not play goes to the engine's log (9 Dec: a Replay stopped and nothing said why).
    // Sent and forgotten: a report that can't be sent is no second failure.
    ...(failureRouteFor ? {
      reportFailure(sessionId: string, failure: object) {
        void fetch(failureRouteFor(sessionId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(failure),
          keepalive: true,
        }).catch(() => {});
      },
    } : {}),
    // Pause and Resume, one line each in the engine's log. Sent and forgotten, like a failure report.
    ...(noteRouteFor ? {
      notePlayback(sessionId: string, note: object) {
        void fetch(noteRouteFor(sessionId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(note),
          keepalive: true,
        }).catch(() => {});
      },
    } : {}),
    async listSpeech(sessionId, afterSequence) {
      const route = routeFor(sessionId);
      const separator = route.includes('?') ? '&' : '?';
      const res = await fetch(
        `${route}${separator}after_sequence=${afterSequence}`,
        { cache: 'no-store', signal: AbortSignal.timeout(SPEECH_READ_TIMEOUT_MS) },
      );
      if (!res.ok) {
        throw new Error(`speech manifest unavailable (${res.status})`);
      }
      const body = (await res.json()) as { speech?: unknown };
      if (!Array.isArray(body.speech)) {
        throw new Error('speech manifest was not a list');
      }
      return body.speech
        .map(manifestEntry)
        .filter((entry): entry is SpeechManifestEntry => entry !== null);
    },
    async fetchSpeech(sessionId, speechId, signal) {
      const timeout = AbortSignal.timeout(SPEECH_READ_TIMEOUT_MS);
      const res = await fetch(routeFor(sessionId, speechId), {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`speech bytes unavailable (${res.status})`);
      }
      return res.arrayBuffer();
    },
  };
}

export function createSpeechTransport(endpoint: string): SpeechTransport {
  const query = `endpoint=${encodeURIComponent(endpoint)}`;
  return createRouteSpeechTransport(
    (sessionId, speechId) =>
      `/api/sessions/${encodeURIComponent(sessionId)}/speech`
        + (speechId ? `/${encodeURIComponent(speechId)}` : '')
        + `?${query}`,
    (sessionId) => `/api/sessions/${encodeURIComponent(sessionId)}/speech-failure?${query}`,
    (sessionId) => `/api/sessions/${encodeURIComponent(sessionId)}/speech-floor?${query}`,
    (sessionId) => `/api/sessions/${encodeURIComponent(sessionId)}/speech-playback?${query}`,
  );
}

/** The same recovery contract, authorized by a room's membership gate. */
export function createRoomSpeechTransport(): SpeechTransport {
  return createRouteSpeechTransport((sessionId, speechId) =>
    `/api/project-rooms/${encodeURIComponent(sessionId)}/speech`
      + (speechId ? `/${encodeURIComponent(speechId)}` : ''),
  );
}
