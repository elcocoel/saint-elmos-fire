// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Door binding (ADR-0018 Highlander / ADR-0109): the neutral conversation
 * runtime — selection leases, the ownership-transfer rule, audio focus —
 * lives ONCE in the shared web VOICE package. Fire binds one runtime for its
 * workspace; every conversation surface in this door claims selection through
 * it, so exactly one selected conversation owns the microphone route and the
 * audible floor at any instant.
 */
export {
  acquireConversationRuntime,
  retireConversationRuntime,
} from '../../shared/voice-web/conversation-runtime';
export type {
  ConversationRuntime,
  SelectionLease,
  VoiceSource,
} from '../../shared/voice-web/conversation-runtime';

import { acquireConversationRuntime, type ConversationRuntime } from '../../shared/voice-web/conversation-runtime';

/** Fire's one runtime. Leases are owner-tokened, so realm/surface teardown is
 *  each claimant's own cleanup — the runtime itself is door-lifetime. */
export function fireConversationRuntime(): ConversationRuntime {
  return acquireConversationRuntime('fire-web');
}
