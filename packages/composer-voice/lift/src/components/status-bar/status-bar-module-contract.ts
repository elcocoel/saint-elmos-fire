// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { PushToTalkPresentationState } from '@/lib/voice/push-to-talk-presentation';

export type StatusBarPermissionPlacement = 'composer' | 'status';
export type StatusBarLayout = 'legacy' | 'operating-strip';
export type StatusBarDictationPreviewPlacement = 'status' | 'draft';
export type StatusBarVoiceIdentityPlacement = 'settings' | 'dock';
export type StatusBarTypography = 'legacy' | 'tracked-uppercase';
export type StatusBarInstructionAlignment = 'trailing' | 'voice-control';
export type StatusBarAnnouncementAlignment = 'dock' | 'composer';
export type StatusBarListeningPresence = 'none' | 'voice-bloom' | 'voice-thread' | 'voice-array' | 'voice-flow';

export type StatusBarCopy = Readonly<{
  idleLabel: string;
  listeningPrefix: string;
  listeningFallback: string;
  listeningTargetSeparator: string;
  pushToTalkUnsupported: string;
  pushToTalkReady: string;
  pushToTalkArming: string;
  pushToTalkTransmitting: string;
  pushToTalkSending: string;
  pushToTalkAborted: string;
  pushToTalkDetailSuffix: string;
  micMuted: string;
  dictationPreview: string;
  dictationReady: string;
  userSpeaking: string;
  finishingTurn: string;
  voiceIdentityOpen: string;
  micOpen: string;
  /** What a room is HOLDING — an obligation a PERSON owes it. */
  roomAwaiting: string;
  /** What the microphone is hearing from you at this instant. */
  liveTranscript: string;
  floorSpeaking: string;
  stopTalkingAction: string;
  conversationInstruction: string;
  conversationUnmuteInstruction: string;
  pushToTalkHoldInstruction: string;
  pushToTalkReleaseInstruction: string;
  dictationInstruction: string;
  dictationReviewInstruction: string;
  voiceIdentityDockLabel: string;
  /** Voice ID heard speech and refused it all; and the way to turn it off right there. */
  voiceIdentityRefused: string;
  voiceIdentityOffAction: string;
}>;

export type StatusBarCopyKey = keyof StatusBarCopy;

const STATUS_BAR_COPY_LABELS: Readonly<Record<StatusBarCopyKey, string>> = Object.freeze({
  idleLabel: 'Idle label',
  listeningPrefix: 'Listening prefix',
  listeningFallback: 'Listening fallback',
  listeningTargetSeparator: 'Listening target separator',
  pushToTalkUnsupported: 'Push to talk · unsupported',
  pushToTalkReady: 'Push to talk · ready',
  pushToTalkArming: 'Push to talk · arming',
  pushToTalkTransmitting: 'Push to talk · transmitting',
  pushToTalkSending: 'Push to talk · sending',
  pushToTalkAborted: 'Push to talk · aborted',
  pushToTalkDetailSuffix: 'Push to talk detail suffix',
  micMuted: 'Mic muted',
  dictationPreview: 'Dictation preview · {preview}',
  dictationReady: 'Dictation ready',
  userSpeaking: 'User speaking',
  finishingTurn: 'Finishing turn',
  voiceIdentityOpen: 'Voice identity open',
  micOpen: 'Mic open',
  roomAwaiting: 'Room awaiting · {who}',
  liveTranscript: 'Live transcript · {said}',
  floorSpeaking: 'Floor speaking · {target}',
  stopTalkingAction: 'Stop-talking action',
  conversationInstruction: 'Input instruction · conversation',
  conversationUnmuteInstruction: 'Input instruction · unmute',
  pushToTalkHoldInstruction: 'Input instruction · hold to talk',
  pushToTalkReleaseInstruction: 'Input instruction · release to send',
  dictationInstruction: 'Input instruction · dictation',
  dictationReviewInstruction: 'Input instruction · dictation review',
  voiceIdentityDockLabel: 'Voice identity · dock label',
  voiceIdentityRefused: 'Voice identity · refused',
  voiceIdentityOffAction: 'Voice identity · turn off action',
});

export const LEGACY_STATUS_BAR_COPY: StatusBarCopy = Object.freeze({
  idleLabel: 'Floor open',
  listeningPrefix: '● ',
  listeningFallback: 'Listening',
  listeningTargetSeparator: ' · ',
  pushToTalkUnsupported: 'This agent does not declare audio capability',
  pushToTalkReady: 'Hold to talk (or hold Space)',
  pushToTalkArming: 'Starting to talk…',
  pushToTalkTransmitting: 'Talking — release to send',
  pushToTalkSending: 'Sending…',
  pushToTalkAborted: 'Cancelled — ready to talk',
  pushToTalkDetailSuffix: '.',
  micMuted: 'Mic muted. The agent cannot hear you.',
  dictationPreview: '“{preview}”',
  dictationReady: 'Writing it down — edit & Send.',
  userSpeaking: 'You are speaking.',
  finishingTurn: 'Finishing your turn.',
  voiceIdentityOpen: 'Mic open. Only your voice opens turns.',
  micOpen: 'Mic open. Just talk.',
  roomAwaiting: 'The room is waiting on {who}.',
  liveTranscript: '“{said}”',
  floorSpeaking: '● Speaking · {target}',
  stopTalkingAction: 'Stop talking',
  conversationInstruction: 'Just talk',
  conversationUnmuteInstruction: 'Tap to unmute',
  pushToTalkHoldInstruction: 'Hold to talk',
  pushToTalkReleaseInstruction: 'Release to send',
  dictationInstruction: 'Speak to dictate',
  dictationReviewInstruction: 'Review and send',
  voiceIdentityDockLabel: 'ID',
  voiceIdentityRefused: 'Unknown voice',
  voiceIdentityOffAction: 'Turn off ID',
});

export const CANDIDATE_V2_STATUS_BAR_COPY: StatusBarCopy = Object.freeze({
  ...LEGACY_STATUS_BAR_COPY,
  idleLabel: '',
  listeningPrefix: '',
  listeningFallback: '',
  listeningTargetSeparator: '',
  pushToTalkUnsupported: 'Voice unavailable',
  pushToTalkReady: '',
  pushToTalkArming: 'Starting',
  pushToTalkTransmitting: '',
  pushToTalkSending: 'Sending',
  pushToTalkAborted: 'Cancelled',
  pushToTalkDetailSuffix: '',
  micMuted: 'Mic muted',
  dictationPreview: '',
  dictationReady: '',
  userSpeaking: '',
  // The quiet moment at the end of a turn has no word: the voice line recedes to its centre instead
  // (packages/composer-voice/src/turn-quiet.ts).
  finishingTurn: '',
  voiceIdentityOpen: '',
  micOpen: '',
  roomAwaiting: 'Waiting on {who}',
  liveTranscript: '{said}',
  floorSpeaking: '',
  stopTalkingAction: 'Stop audio',
  conversationInstruction: '',
  conversationUnmuteInstruction: 'Unmute',
  pushToTalkHoldInstruction: 'Hold to talk',
  pushToTalkReleaseInstruction: 'Release to send',
  dictationInstruction: 'Speak to type',
  dictationReviewInstruction: 'Review and send',
  voiceIdentityDockLabel: 'ID',
});

export type StatusBarModule = Readonly<{
  copy: StatusBarCopy;
  permissionPlacement: StatusBarPermissionPlacement;
  layout: StatusBarLayout;
  dictationPreviewPlacement: StatusBarDictationPreviewPlacement;
  voiceIdentityPlacement: StatusBarVoiceIdentityPlacement;
  typography: StatusBarTypography;
  instructionAlignment: StatusBarInstructionAlignment;
  announcementAlignment: StatusBarAnnouncementAlignment;
  listeningPresence: StatusBarListeningPresence;
}>;

export const incumbentStatusBarModule: StatusBarModule = Object.freeze({
  copy: LEGACY_STATUS_BAR_COPY,
  permissionPlacement: 'composer',
  layout: 'legacy',
  dictationPreviewPlacement: 'status',
  voiceIdentityPlacement: 'settings',
  typography: 'legacy',
  instructionAlignment: 'trailing',
  announcementAlignment: 'dock',
  listeningPresence: 'none',
});

export function createCandidateStatusBarModule(
  copy: Partial<StatusBarCopy> = {},
): StatusBarModule {
  return Object.freeze({
    copy: Object.freeze({ ...LEGACY_STATUS_BAR_COPY, ...copy }),
    permissionPlacement: 'status',
    layout: 'legacy',
    dictationPreviewPlacement: 'status',
    voiceIdentityPlacement: 'settings',
    typography: 'legacy',
    instructionAlignment: 'trailing',
    announcementAlignment: 'dock',
    listeningPresence: 'none',
  });
}

export function createCandidateV2StatusBarModule(
  copy: Partial<StatusBarCopy> = CANDIDATE_V2_STATUS_BAR_COPY,
): StatusBarModule {
  return Object.freeze({
    copy: copy === CANDIDATE_V2_STATUS_BAR_COPY
      ? CANDIDATE_V2_STATUS_BAR_COPY
      : Object.freeze({ ...CANDIDATE_V2_STATUS_BAR_COPY, ...copy }),
    permissionPlacement: 'status',
    layout: 'operating-strip',
    dictationPreviewPlacement: 'draft',
    voiceIdentityPlacement: 'dock',
    typography: 'tracked-uppercase',
    instructionAlignment: 'voice-control',
    announcementAlignment: 'composer',
    listeningPresence: 'none',
  });
}

export function createListeningPresenceStatusBarModule(
  copy: Partial<StatusBarCopy> = CANDIDATE_V2_STATUS_BAR_COPY,
): StatusBarModule {
  return Object.freeze({
    ...createCandidateV2StatusBarModule(copy),
    listeningPresence: 'voice-bloom',
  });
}

export function createListeningPresenceThreadStatusBarModule(
  copy: Partial<StatusBarCopy> = CANDIDATE_V2_STATUS_BAR_COPY,
): StatusBarModule {
  return Object.freeze({
    ...createCandidateV2StatusBarModule(copy),
    listeningPresence: 'voice-thread',
  });
}

export function createListeningPresenceArrayStatusBarModule(
  copy: Partial<StatusBarCopy> = CANDIDATE_V2_STATUS_BAR_COPY,
): StatusBarModule {
  return Object.freeze({
    ...createCandidateV2StatusBarModule(copy),
    listeningPresence: 'voice-array',
  });
}

export function createListeningPresenceFlowStatusBarModule(
  copy: Partial<StatusBarCopy> = CANDIDATE_V2_STATUS_BAR_COPY,
): StatusBarModule {
  return Object.freeze({
    ...createCandidateV2StatusBarModule(copy),
    listeningPresence: 'voice-flow',
  });
}

export type StatusBarListeningPresenceInput = Readonly<{
  isListening: boolean;
  voiceMode: 'conversation' | 'push-to-talk' | 'dictation';
  micMuted: boolean;
  floorActive: boolean;
  pushToTalkPresentation: PushToTalkPresentationState;
  hasPriorityContent: boolean;
}>;

export function shouldShowStatusBarListeningPresence(
  module: StatusBarModule,
  input: StatusBarListeningPresenceInput,
): boolean {
  if (module.listeningPresence === 'none'
    || !input.isListening
    || input.micMuted
    || input.floorActive
    || input.hasPriorityContent) {
    return false;
  }
  return input.voiceMode !== 'push-to-talk'
    || input.pushToTalkPresentation === 'transmitting';
}

export type OperatingStatusCopyInput = Readonly<{
  isListening: boolean;
  voiceMode: 'conversation' | 'push-to-talk' | 'dictation';
  agentLiveState: string | null;
  micMuted: boolean;
  dictationPreview: string | null;
  pushToTalkPresentation: PushToTalkPresentationState;
  voiceIdentityActive: boolean;
  voiceIdentityRefused?: boolean;
  /** Actual playback owns speaking presentation; this fact owns only Stop audio. */
  audioInterruptible?: boolean;
  floorActive: boolean;
  floorTargetLabel: string | null;
  /**
   * People this surface is openly waiting on, already resolved to names. A
   * ROOM state, not a voice state — an agent asked a person something and the
   * room stopped rather than answering for them. It therefore survives a closed
   * microphone, which is the case a voice-shaped early return would swallow.
   * A conversation passes none.
   */
  awaiting?: readonly string[];
  /**
   * What the mic is hearing right now, where that is dispatched rather than
   * drafted (a room beat). Distinct from `dictationPreview`, which is text on
   * its way into the composer for a person to edit.
   */
  liveTranscript?: string | null;
}>;

export function resolveOperatingStatusCopy(
  copy: StatusBarCopy,
  input: OperatingStatusCopyInput,
): Readonly<{ announcement: string; instruction: string; action: string }> {
  if (input.audioInterruptible ?? input.floorActive) {
    return Object.freeze({ announcement: '', instruction: '', action: copy.stopTalkingAction });
  }
  // What you are saying RIGHT NOW outranks everything below it, so the mic is
  // visibly hearing you rather than merely claiming to be open.
  if (input.liveTranscript) {
    return Object.freeze({
      announcement: formatStatusBarCopy(copy.liveTranscript, { said: input.liveTranscript }),
      instruction: '',
      action: '',
    });
  }
  const awaiting = input.awaiting?.filter(Boolean) ?? [];
  const awaitingAnnouncement = awaiting.length
    ? formatStatusBarCopy(copy.roomAwaiting, { who: awaiting.join(' and ') })
    : '';
  if (!input.isListening && input.voiceMode !== 'push-to-talk') {
    // A closed microphone is not silence about the ROOM. "Waiting on a person"
    // is the one thing a transcript structurally cannot say, and a voice-shaped
    // early return is exactly how it went missing the first time.
    return Object.freeze({ announcement: awaitingAnnouncement, instruction: '', action: '' });
  }
  if (input.micMuted && input.voiceMode !== 'push-to-talk') {
    // A muted-but-open mic is a lie in progress, so it still outranks waiting.
    return Object.freeze({
      announcement: copy.micMuted,
      instruction: copy.conversationUnmuteInstruction,
      action: '',
    });
  }
  if (awaitingAnnouncement) {
    return Object.freeze({ announcement: awaitingAnnouncement, instruction: '', action: '' });
  }
  if (input.voiceIdentityRefused && (input.voiceMode !== 'push-to-talk' || input.pushToTalkPresentation === 'ready')) {
    return Object.freeze({ announcement: copy.voiceIdentityRefused, instruction: '', action: copy.voiceIdentityOffAction });
  }
  if (input.voiceMode === 'push-to-talk') {
    switch (input.pushToTalkPresentation) {
      case 'unsupported':
        return Object.freeze({ announcement: copy.pushToTalkUnsupported, instruction: '', action: '' });
      case 'arming':
        return Object.freeze({ announcement: copy.pushToTalkArming, instruction: '', action: '' });
      case 'transmitting':
        return Object.freeze({ announcement: '', instruction: copy.pushToTalkReleaseInstruction, action: '' });
      case 'sending':
        return Object.freeze({ announcement: copy.pushToTalkSending, instruction: '', action: '' });
      case 'aborted':
        return Object.freeze({ announcement: copy.pushToTalkAborted, instruction: '', action: '' });
      case 'ready':
      default:
        return Object.freeze({ announcement: '', instruction: copy.pushToTalkHoldInstruction, action: '' });
    }
  }
  if (input.voiceMode === 'dictation') {
    return Object.freeze({
      announcement: '',
      instruction: input.dictationPreview ? copy.dictationReviewInstruction : copy.dictationInstruction,
      action: '',
    });
  }

  const announcement = input.agentLiveState === 'stopping' || input.agentLiveState === 'stop'
    ? copy.finishingTurn
    : input.voiceIdentityActive
      ? copy.voiceIdentityOpen
      : copy.micOpen;
  return Object.freeze({ announcement, instruction: copy.conversationInstruction, action: '' });
}

export function withStatusBarCopy(
  module: StatusBarModule,
  copy: Partial<StatusBarCopy>,
): StatusBarModule {
  return Object.freeze({
    ...module,
    copy: Object.freeze({ ...module.copy, ...copy }),
  });
}

export function getStatusBarCopyFields(copy: StatusBarCopy): readonly Readonly<{
  key: StatusBarCopyKey;
  label: string;
  value: string;
}>[] {
  return (Object.keys(STATUS_BAR_COPY_LABELS) as StatusBarCopyKey[]).map((key) => Object.freeze({
    key,
    label: STATUS_BAR_COPY_LABELS[key],
    value: copy[key],
  }));
}

export function coerceStatusBarCopy(
  input: unknown,
  fallback: StatusBarCopy = LEGACY_STATUS_BAR_COPY,
): StatusBarCopy {
  const source = input && typeof input === 'object'
    ? input as Readonly<Record<string, unknown>>
    : {};
  return Object.freeze(Object.fromEntries(
    getStatusBarCopyFields(fallback).map(({ key, value }) => [
      key,
      typeof source[key] === 'string' ? source[key] : value,
    ]),
  ) as StatusBarCopy);
}

export function formatStatusBarCopy(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{([^}]+)\}/g, (token, key: string) => values[key] ?? token);
}

export function placeStatusBarPermission<T>(
  module: StatusBarModule,
  permissionControl: T | undefined,
): Readonly<{ composer: T | undefined; status: T | undefined }> {
  return module.permissionPlacement === 'status'
    ? { composer: undefined, status: permissionControl }
    : { composer: permissionControl, status: undefined };
}
