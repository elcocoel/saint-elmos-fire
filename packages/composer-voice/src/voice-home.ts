// fire host file: the voice shows in the pane it belongs to, and nowhere else.
//
// An utterance belongs to the pane it began in until it ends (useSwitchBoardVM, modification 20): a click on another
// pane while the user is still talking waits for that utterance's final, which goes to the first pane's chat, and only
// then does the voice move. Until then the voice session is still the first chat's (`speakTarget`), while the pane in
// front, which carries the control dock, shows another chat (`selectedEndpoint`). The dock's voice facts are the
// window's, so that dock drew the first chat's microphone: its orb listening, its wave following the words, its status
// line saying the user is speaking. The pane that was clicked must not react to the voice at all
// until the sentence lands where it began; then the voice moves and the dock shows it as always.
//
// So while the voice is another chat's, the dock gets the facts of a voice that is not here: not listening, no
// signal, no Voice ID reading, no detector state, no dictation words. Nothing is added to the screen. The voice itself
// is untouched (the window's view model keeps listening; the shell's voice state, the HUD and the mutes read it as
// before), and an orb click in that moment starts nothing (startListening answers that the voice is already on).
import { INACTIVE_VOICE_ID_GATE_PORT, INACTIVE_VOICE_SIGNAL_PORT } from '@/lib/voice/voice-signal';

type VoiceFacts = {
  isListening: boolean;
  speakTarget: string | null;
  selectedEndpoint: string;
  voiceSignal: unknown;
  voiceIdGate: unknown;
  agentLiveState: unknown;
  dictationPreview: string | null;
};

/** True while the voice session is another chat's than the one in front: an utterance that began there is still
 *  under way (or, for one render, the switch to this chat has not started yet). */
export function voiceIsElsewhere(vm: Pick<VoiceFacts, 'isListening' | 'speakTarget' | 'selectedEndpoint'>): boolean {
  return vm.isListening && !!vm.speakTarget && vm.speakTarget !== vm.selectedEndpoint;
}

/** The dock's view model: unchanged while the voice is this chat's (or off); a voice that is not here otherwise. */
export function withVoiceHome<T extends VoiceFacts>(vm: T): T {
  if (!voiceIsElsewhere(vm)) return vm;
  return {
    ...vm,
    isListening: false,
    voiceSignal: INACTIVE_VOICE_SIGNAL_PORT,
    voiceIdGate: INACTIVE_VOICE_ID_GATE_PORT,
    agentLiveState: null,
    dictationPreview: null,
  };
}
