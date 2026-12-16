// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Door binding (ADR-0018 Highlander / ADR-0109): the neutral conversation
 * control plane — voice-mode authority, the Push-to-Talk hold, utterance
 * routing, the control values a wire can carry, and the enrollment
 * precondition — lives ONCE in the shared web VOICE package. Every
 * conversation surface in this door constructs one and binds product state
 * and UI callbacks to it; none of them re-implements the policy, and a
 * conversation with more than one voice in it differs only by the wire it
 * hands in.
 */
export {
  VOICE_MODES,
  commitMechanicFor,
  conversationVoiceModes,
  createConversationVoiceControls,
} from '../../shared/voice-web/conversation-voice-controls';
export type {
  CommitMechanic,
  CommittedUtterance,
  ConversationControlValues,
  ConversationVoiceControls,
  ConversationVoiceControlsOptions,
} from '../../shared/voice-web/conversation-voice-controls';
export {
  FULL_VOICE_WIRE_CAPABILITIES,
  wireCapabilities,
} from '../../shared/voice-web/wire-capabilities';
export type {
  VoiceWireCapabilities,
} from '../../shared/voice-web/wire-capabilities';
