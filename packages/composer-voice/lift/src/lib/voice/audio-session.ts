// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Door binding (ADR-0018 Highlander / ADR-0109): the conversation voice
 * session — capture policy, barge-in, dispatch posture, playback handoff —
 * lives ONCE in the shared web VOICE package as `conversation-session`. Fire
 * re-binds it at its historical import path.
 *
 * What legitimately remains door-side is WIRE CONSTRUCTION: which URL reaches
 * the engine from this deployment (proxy vs direct edge) is Fire topology,
 * so `deriveWsUrl` stays here, built on the door's edge-WS posture.
 */
export {
  createAudioSession,
} from '../../shared/voice-web/conversation-session';
// Fire's historical name for the conversation live state.
export type { VoiceLiveState as AgentLiveState } from '../../shared/voice-web/conversation-session';
export type {
  AudioSession,
  AudioSessionCallbacks,
  AudioSessionOptions,
  AudioSessionStartOptions,
  SpeechPipeline,
  VoiceIdStatus,
  VoiceLiveState,
  VoiceMode,
  VoiceWireAdapter,
} from '../../shared/voice-web/conversation-session';

import { edgeWsBase } from './edge-ws';
import { priorIncarnation } from '../../shared/voice-web/incarnation-memory';
import type { SpeechPipeline } from '../../shared/voice-web/conversation-session';

/**
 * Derive the per-agent voice `/ws?instance=<id>&conversation_id=<id>` URL.
 *
 * Two postures:
 *  - **Direct (cloud/edge):** `<wss-origin>/switchboard/ws?…` — the browser
 *    dials the engine through the switchboard edge, which verifies the Clerk
 *    JWT (on the WebSocket subprotocol) and relays to the user's host. The
 *    ONLY working path on Vercel.
 *  - **Proxy (local dev):** same-origin `/api/ws`, where `server.mjs` owns the
 *    loopback hop and injects auth server-side.
 */
export function deriveWsUrl(
  httpEndpoint: string,
  conversationId: string,
  speechPipeline: SpeechPipeline = 'parakeet_kokoro',
  selectedNativeSessionId?: string,
): string {
  try {
    const endpoint = new URL(httpEndpoint);
    // The ONE address vocabulary, both forms (ADR-0120 §2): an Agent is
    // `{base}/agents/{instance}`, a runtime is `{base}/runtime-doors/{doorId}`.
    // The socket's `instance` slot carries whichever id the endpoint names —
    // decoded, because the path segment is percent-encoded (`door%3Acodex…`)
    // while the query param is re-encoded by URLSearchParams and decoded once
    // by the engine.
    const addressMatch = endpoint.pathname.match(
      /\/(?:agents|runtime-doors)\/([^/]+)/
    );
    const instance = addressMatch ? decodeURIComponent(addressMatch[1]) : 'default';
    const base = edgeWsBase();
    const url = base
      ? new URL(`${base}/ws`)
      : new URL(
          `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/api/ws`
        );
    url.searchParams.set('instance', instance);
    url.searchParams.set('conversation_id', conversationId);
    if (selectedNativeSessionId) url.searchParams.set('native_session_id', selectedNativeSessionId);
    url.searchParams.set('speech_pipeline', speechPipeline);
    // What runtime process this conversation last spoke to, when one has been
    // witnessed. The engine compares it with its own incarnation and, on a
    // difference, records one durable "runtime restarted" notice in the
    // transcript. Nothing witnessed ⇒ nothing claimed.
    const prior = priorIncarnation(conversationId);
    if (prior) url.searchParams.set('prior_incarnation', prior);
    return url.toString();
  } catch {
    return '';
  }
}
