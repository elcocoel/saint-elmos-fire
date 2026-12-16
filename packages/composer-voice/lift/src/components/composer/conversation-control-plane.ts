// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
/**
 * THE conversation control plane — one contract, every surface.
 *
 * A group room is not a second conversation implementation that imitates the
 * normal conversation. It IS the normal conversation implementation, with
 * group capabilities added and only genuinely necessary differences
 * overridden. This module is where that law becomes structure:
 *
 *   * `ConversationControlPlane` enumerates EVERY capability the canonical
 *     1:1 control plane owns — text submission, steering, drafts, the
 *     submission gate, attachments, voice input, voice output, interruption,
 *     muting, device preferences, voice identity, and the singular target
 *     facts. Every field is REQUIRED. A surface cannot select a subset by
 *     leaving props off, because there are no props to leave off — only a
 *     contract to satisfy.
 *   * A capability a surface genuinely cannot inherit is not omitted — it is
 *     `overridden(reason)`, an explicit, typed, greppable statement carrying
 *     its multi-agent reason. An accidental omission is a compile error; a
 *     deliberate difference is a documented override; there is no third state.
 *   * When a capability is ADDED to this contract, every adapter stops
 *     compiling until it either wires the capability or overrides it with a
 *     reason. That is the inheritance gate: structural, not a hand-picked
 *     prop list a persuasive comment can argue past.
 *
 * The one component allowed to mount the production `Composer` is
 * `ConversationControlPlaneDock` (`../ConversationControlPlane.tsx`), which
 * consumes this contract. `conversation-control-plane.test.mts` holds the
 * mount fence.
 */

import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type { ComposerTarget } from '@/shared/control-dock-widgets';
import type { AgentView } from '@/lib/domain/types';
import type {
  AgentLiveState,
  SpeechPipeline,
  VoiceIdStatus,
  VoiceMode,
} from '@/lib/voice/audio-session';
import {
  conversationVoiceModes,
  FULL_VOICE_WIRE_CAPABILITIES,
  wireCapabilities,
} from '@/lib/voice/conversation-voice-controls';
import { transcribeWireAdapter } from '@/shared/voice-web/destinations/transcribe-ws';
import type { VoiceIdGatePort, VoiceSignalPort } from '@/lib/voice/voice-signal';
import type { FireComposerDraft } from '@/lib/workspace/fire-workspace-cache';
import type { WorkspaceRealm } from '@/viewmodels/workspace-generation';
import type { ComposerAttachmentUploader } from '@/viewmodels/useComposerController';
import type { ProjectRoomVM } from '@/viewmodels/useProjectRoomVM';
import { INACTIVE_VOICE_SIGNAL_PORT } from '@/lib/voice/voice-signal';
import { roomComposerTarget } from './composer-target-bindings';

/**
 * A base capability this surface deliberately does not inherit, with the
 * reason it cannot. The reason is load-bearing: it is what distinguishes a
 * genuine multi-agent difference from an unfinished door wearing a confident
 * comment — the exact drift that muted the room once already.
 */
export type OverriddenCapability = Readonly<{ overridden: true; reason: string }>;

export function overridden(reason: string): OverriddenCapability {
  return Object.freeze({ overridden: true as const, reason });
}

export function isOverridden(value: unknown): value is OverriddenCapability {
  return (
    typeof value === 'object'
    && value !== null
    && (value as { overridden?: unknown }).overridden === true
  );
}

/** A capability slot: the base wiring, or an explicit documented override. */
export type Inheritable<T> = T | OverriddenCapability;

/** The base wiring where inherited, `undefined` where overridden. */
export function inherit<T>(capability: Inheritable<T>): T | undefined {
  return isOverridden(capability) ? undefined : capability;
}

export type ConversationControlPlane = Readonly<{
  // ── identity & dock binding ───────────────────────────────────────────────
  surface: string;
  target: ComposerTarget;
  /** `undefined` = the dock's own default key; `null` = deterministic fixtures. */
  layoutStorageKey: string | null | undefined;

  // ── text submission ───────────────────────────────────────────────────────
  sending: boolean;
  /**
   * Ticks when the engine answers a committed utterance — admitted or refused.
   * A push-to-talk hold settles on this, never on `detachMic()`.
   *
   * `overridden` where a surface cannot yet observe its own admissions. That is
   * a declared altitude, not a hole: such a surface settles a hold on the
   * transport receipt, exactly as every surface did before WO3-B, and the
   * override says so rather than leaving a hold waiting for a signal that will
   * never arrive.
   */
  voiceCommitSettledAt: Inheritable<number>;
  onSend: (content: string, attachments?: string[]) => boolean | Promise<boolean>;
  steering: Inheritable<(content: string) => boolean | Promise<boolean>>;
  /**
   * An ENGINE-ISSUED turn is live in this conversation, so steering has a real
   * target. NOT the same fact as `sending`, which is also true of this door's
   * own unanswered gesture — and a gesture authorizes no control facet
   * (ADR-0110). A surface that answered `sending` here would put the busy flag
   * back in charge of choosing a control target.
   */
  steerTarget: boolean;
  turnStop: Inheritable<Readonly<{
    available: boolean;
    stopping: boolean;
    onStop: () => void;
  }>>;
  drafts: Inheritable<
    Readonly<{
      draft: FireComposerDraft;
      onDraftChange: Dispatch<SetStateAction<FireComposerDraft>>;
    }>
  >;
  submissionGate: Inheritable<
    Readonly<{ realm: WorkspaceRealm | undefined; session: string | undefined }>
  >;
  /** `null` inherits the controller's default uploader. */
  attachmentUpload: Inheritable<ComposerAttachmentUploader | null>;
  /** Whom this surface openly waits on, already resolved to names. */
  awaiting: readonly string[];
  /**
   * Proactive workspace acquisition, offered from the composer's `+` menu.
   *
   * `Inheritable` like every other capability, and for the reason the whole
   * contract exists: this was briefly a nullable field, which quietly minted
   * the third state the law forbids. `null` reads identically whether a surface
   * deliberately cannot offer acquisition or simply never wired it, and no
   * compiler or gate can tell those apart — which is the drift ADR-0108 was
   * written to end. A room's difference is real, so it says so out loud.
   *
   * `onAdd` is invoked synchronously from the click — it opens the OS
   * directory picker, which needs that click's transient user activation.
   */
  workspaceAcquisition: Inheritable<Readonly<{
    onAdd: () => void;
    available: boolean;
  }>>;

  // ── voice input ───────────────────────────────────────────────────────────
  voiceSupported: boolean;
  isListening: boolean;
  onStartListening: () => void;
  onStopListening: () => void;
  micMuted: boolean;
  onToggleMicMuted: () => void;
  voiceSignal: VoiceSignalPort;
  voiceMode: VoiceMode;
  voiceModes: readonly VoiceMode[];
  voiceModeChange: Inheritable<(mode: VoiceMode) => void>;
  speechPipeline: Inheritable<
    Readonly<{
      pipeline: SpeechPipeline | undefined;
      onChange: (pipeline: SpeechPipeline) => void;
    }>
  >;
  pushToTalk: Inheritable<
    Readonly<{
      holdStart: () => boolean | Promise<boolean>;
      commit: () => boolean | Promise<boolean>;
      abort: () => void;
    }>
  >;
  dictation: Inheritable<
    Readonly<{
      preview: string | null;
      final: Readonly<{ id: number; text: string }> | null;
    }>
  >;
  voiceId: Inheritable<
    Readonly<{
      status: VoiceIdStatus | null;
      gate: VoiceIdGatePort;
      onToggle: () => void;
    }>
  >;

  // ── voice output ──────────────────────────────────────────────────────────
  agentLiveState: AgentLiveState | null;
  voiceAgent: AgentView | null;
  floorAgent: AgentView | null;
  audioInterruptAgent: AgentView | null;
  outputMuted: boolean;
  onToggleOutputMuted: () => void;
  onInterruptFloor: () => void;

  // ── singular target facts & controls ──────────────────────────────────────
  modelFact: Inheritable<
    Readonly<{ modelDefault?: string | null; effort?: string | null }> | null
  >;
  modelId: Inheritable<string | null>;
  modelControl: Inheritable<ReactNode>;
  permissionControl: Inheritable<ReactNode>;
}>;

/**
 * The contract, iterable. `_CapabilitiesCoverEveryKey` below fails to compile
 * if this list and the type ever disagree, so the structural gate can walk a
 * built plane at runtime and know it has seen every capability.
 */
export const CONVERSATION_CONTROL_PLANE_CAPABILITIES = Object.freeze([
  'surface',
  'target',
  'layoutStorageKey',
  'sending',
  'voiceCommitSettledAt',
  'onSend',
  'steering',
  'steerTarget',
  'turnStop',
  'drafts',
  'submissionGate',
  'attachmentUpload',
  'workspaceAcquisition',
  'awaiting',
  'voiceSupported',
  'isListening',
  'onStartListening',
  'onStopListening',
  'micMuted',
  'onToggleMicMuted',
  'voiceSignal',
  'voiceMode',
  'voiceModes',
  'voiceModeChange',
  'speechPipeline',
  'pushToTalk',
  'dictation',
  'voiceId',
  'agentLiveState',
  'voiceAgent',
  'floorAgent',
  'audioInterruptAgent',
  'outputMuted',
  'onToggleOutputMuted',
  'onInterruptFloor',
  'modelFact',
  'modelId',
  'modelControl',
  'permissionControl',
] as const) satisfies readonly (keyof ConversationControlPlane)[];

type _CapabilitiesCoverEveryKey = Exclude<
  keyof ConversationControlPlane,
  (typeof CONVERSATION_CONTROL_PLANE_CAPABILITIES)[number]
> extends never
  ? true
  : never;
const _capabilitiesCoverEveryKey: _CapabilitiesCoverEveryKey = true;
void _capabilitiesCoverEveryKey;

/**
 * `workspaceAcquisition` may never become nullable again.
 *
 * It shipped once as `{…} | null`, which is the third state this contract
 * exists to forbid: `null` cannot distinguish "this surface deliberately
 * cannot offer acquisition, and here is why" from "nobody wired it yet". Both
 * render as an absent `+` action, so the difference is invisible at exactly
 * the moment it matters. `Inheritable` makes the second case a compile error
 * and the first case a reasoned, greppable `overridden(...)`.
 *
 * This is a TYPE-LEVEL gate on purpose: `test/*.mts` is not covered by
 * `tsc --noEmit`, so an `@ts-expect-error` over there would assert nothing.
 * `npm run typecheck` fails here the moment the slot admits `null`.
 */
type _WorkspaceAcquisitionIsNotNullable =
  null extends ConversationControlPlane['workspaceAcquisition'] ? never : true;
const _workspaceAcquisitionIsNotNullable: _WorkspaceAcquisitionIsNotNullable = true;
void _workspaceAcquisitionIsNotNullable;

/**
 * The modes a conversation offers are DERIVED, never listed: the shared
 * control plane answers them from the capability facts of the wire that
 * conversation speaks (ADR-0109 §2/§4). A hand-written list is exactly how
 * two surfaces come to disagree about what the same instrument can do.
 */
export const CONVERSATION_VOICE_MODES = conversationVoiceModes(FULL_VOICE_WIRE_CAPABILITIES);

/**
 * A room speaks the transcribe wire. Nothing on that wire answers back, so
 * what becomes a turn is decided above the session — which is precisely what
 * makes the withholding postures enforceable here, and why the same three
 * modes a 1:1 offers are the three a room offers. This is the same derivation
 * with a different wire, not a room-shaped list.
 */
export const ROOM_VOICE_MODES = conversationVoiceModes(
  wireCapabilities(transcribeWireAdapter()),
);

export type RoomControlPlaneSource = Pick<
  ProjectRoomVM,
  | 'sessionId'
  | 'beatActive'
  | 'liveBeat'
  | 'cancelTurn'
  | 'sendBeat'
  | 'awaiting'
  | 'labelFor'
  | 'micOn'
  | 'toggleMic'
  | 'micMuted'
  | 'toggleMicMuted'
  | 'voiceSignal'
  | 'voiceMode'
  | 'voiceModes'
  | 'setVoiceMode'
  | 'pushToTalk'
  | 'dictationPreview'
  | 'dictationFinal'
  | 'outputMuted'
  | 'toggleOutputMuted'
  | 'stopSpeaking'
  | 'voicingAgent'
>;

/**
 * A Project Room's control plane: the conversation's own, with group additions
 * fed through the SAME slots and every genuine difference an explicit,
 * reasoned override. A GROUP ROOM'S POWERS ARE ADDITIVE — nothing a 1:1 can do
 * is subtracted here; what is not wired yet says so, in one place, in a form
 * the compiler and the gate both read.
 */
export function roomConversationControlPlane(
  vm: RoomControlPlaneSource,
  layoutStorageKey: string | null | undefined,
): ConversationControlPlane {
  return {
    surface: 'room',
    target: roomComposerTarget(vm.sessionId),
    layoutStorageKey,

    // ── text submission ── one operator message in, a whole beat out.
    sending: vm.beatActive,
    voiceCommitSettledAt: overridden(
      'the room view model does not yet publish an admission-settled signal, so a '
      + 'room hold settles on its transport receipt as every surface did before '
      + 'WO3-B — a declared altitude rather than a hold waiting on a tick that '
      + 'never comes. Closing it is the room half of this slice, not started here.',
    ),
    onSend: vm.sendBeat,
    steering: overridden(
      'Interjecting mid-beat is a floor-policy act among N seats (legacy Council carried it as /inject); the beat loop has no interjection lane yet, and a steer that silently became a queued message would misreport what the floor did with it.',
    ),
    // Stated truthfully even though this surface cannot steer yet: it is a FACT
    // about the conversation, not a capability, and `beatActive` is not it —
    // that one is also true of an unanswered gesture.
    steerTarget: vm.liveBeat,
    turnStop: {
      available: vm.liveBeat,
      stopping: false,
      onStop: () => void vm.cancelTurn(),
    },
    drafts: overridden(
      'The workspace draft cache is keyed by agent conversation; a room session has no draft slot in it yet. Arrives by keying the SAME cache by room session id, not by a room-local copy.',
    ),
    submissionGate: overridden(
      'The owner-claim rail is keyed by agent workspace realm; a room session has no realm in that registry yet, so there is no claim a beat send could check.',
    ),
    attachmentUpload: overridden(
      'A beat has no upload lane yet — roomComposerTarget names no attachmentEndpoint, so the dock draws no attach affordance. Arrives by the target binding naming one.',
    ),
    workspaceAcquisition: overridden(
      'A room has multiple agent lanes; proactive workspace acquisition requires an explicit seat target.',
    ),
    // Group ADDITION through a base slot: whom the room openly waits on.
    awaiting: vm.awaiting.map(vm.labelFor),

    // ── voice input ── the same mic bus, meter and prefs a 1:1 hears through.
    voiceSupported: true,
    isListening: vm.micOn,
    onStartListening: () => void vm.toggleMic(),
    onStopListening: () => void vm.toggleMic(),
    micMuted: vm.micMuted,
    onToggleMicMuted: vm.toggleMicMuted,
    voiceSignal: vm.voiceSignal,
    // The posture, the hold and the caption are the conversation's own — one
    // shared control plane, inherited by this surface exactly as the 1:1
    // inherits it. Nothing below is a room-shaped handler.
    voiceMode: vm.voiceMode,
    voiceModes: vm.voiceModes,
    voiceModeChange: vm.setVoiceMode,
    speechPipeline: overridden(
      'The room hears through the switchboard STT lane; the pipeline choice rides the 1:1 voice session and is not plumbed into that lane yet.',
    ),
    pushToTalk: vm.pushToTalk,
    dictation: { preview: vm.dictationPreview, final: vm.dictationFinal },
    voiceId: overridden(
      'Speaker identity rides the control lane, and the transcribe wire declares it carries none (controlFrames: false) — so the gate and enrollment verbs would be dropped, not answered. It arrives when that lane carries control frames, not by a room-local gate.',
    ),

    // ── voice output ── the room speaks; the FIFO's current voicer fills the
    // same slots a 1:1 fills with its one agent. Group plurality is expressed
    // THROUGH the base contract, not beside it.
    agentLiveState: vm.voicingAgent ? 'speaking' : null,
    voiceAgent: vm.voicingAgent,
    floorAgent: vm.voicingAgent,
    audioInterruptAgent: vm.voicingAgent,
    outputMuted: vm.outputMuted,
    onToggleOutputMuted: vm.toggleOutputMuted,
    onInterruptFloor: vm.stopSpeaking,

    // ── singular target facts & controls ── singular in a 1:1; their group
    // representation is per-seat, and per-seat controls are not built yet.
    modelFact: overridden(
      'N seats each run their own route — there is no single model fact to state (Doctrine 1). The group representation is a per-seat panel, not this selector.',
    ),
    modelId: overridden(
      'No single model identity exists across N seats; see modelFact.',
    ),
    modelControl: overridden(
      'Model choice is singular in a 1:1. The group representation is a per-seat control that is not built yet.',
    ),
    permissionControl: overridden(
      'Permission is singular in a 1:1. The group representation is a per-seat control that is not built yet.',
    ),
  } satisfies ConversationControlPlane;
}
