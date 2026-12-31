// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Keep the input mode rail enabled while working and show the selection immediately. Drop the attach menu (no door passes an uploader, so it never showed). Its errors and notices go on the line above the message box, never in it.
'use client';

import { type CSSProperties, type ReactNode } from 'react';
import {
  ControlDockWidget,
  SemanticIcon,
  StatusBarWidget,
  TextComposerWidget,
  VoiceControlsWidget,
  type ListeningPresenceForm,
  type StatusBarListeningPresence,
  type VoiceModeOption,
} from '@/shared/control-dock-widgets';
import { ResizeHandle, useResizableHeight } from '@/shared/web-ui';
import { touchLayout } from '@elmo/ui/client-platform';
import { useComposerLine } from '@elmo/ui/ComposerLine';
import type { AgentView } from '@/lib/domain/types';
import type { VoiceMode } from '@/lib/voice/audio-session';
import {
  useComposerController,
  type ComposerControllerProps,
} from '@/viewmodels/useComposerController';
import { VoiceSettings } from './VoiceSettings';
import { voiceModePresentation } from './settings/VoiceSettingsSection';
import {
  getPushToTalkControlName,
  type PushToTalkPresentationState,
} from '@/lib/voice/push-to-talk-presentation';
import { classifyLostPointerCapture } from '@/lib/voice/push-to-talk-hold';
import { recordPushToTalkEvent } from '@/lib/voice/push-to-talk-telemetry';
import { resolveProductionModule } from '@/lib/sovereign-modules';
import type { ComposerModule } from './composer/composer-module-contract';
import { composerModuleFamily } from './composer/composer-module-family';
import { deriveComposerSendPresentation } from './composer/composer-surface-state';
import {
  formatStatusBarCopy,
  placeStatusBarPermission,
  resolveOperatingStatusCopy,
  shouldShowStatusBarListeningPresence,
  type StatusBarCopy,
  type StatusBarModule,
} from './status-bar/status-bar-module-contract';
import { statusBarModuleFamily } from './status-bar/status-bar-module-family';
import {
  INACTIVE_VOICE_ID_GATE_PORT,
  INACTIVE_VOICE_SIGNAL_PORT,
  type VoiceIdGatePort,
  type VoiceSignalPort,
} from '@/lib/voice/voice-signal';

/** Every mode a fully-wired voice surface offers. A surface may offer fewer. */
const ALL_VOICE_MODES = Object.freeze(
  ['conversation', 'push-to-talk', 'dictation'] as const,
) satisfies readonly VoiceMode[];

/**
 * Fire's words for the dock. These did not move when the markup did: the
 * widgets own the shape, this door owns what it says (Doctrine 11), so a second
 * door mounting the same dock names its own controls without inheriting Fire's
 * vocabulary. Anything that varies by session state stays on the status-bar
 * module's copy table, which already knows how to say it.
 */
const DOCK_COPY = Object.freeze({
  statusRegion: 'Session status',
  voiceRegion: 'Voice controls',
  listeningRegion: 'Microphone listening',
  listeningMeter: 'Live microphone energy',
  voiceSettings: 'Voice settings',
  voiceModeRail: 'Voice mode',
  voiceIdOn: 'Voice ID on',
  voiceIdOff: 'Voice ID off',
  voiceIdTurnOn: 'Turn Voice ID on',
  voiceIdTurnOff: 'Turn Voice ID off',
  composer: Object.freeze({
    targetPrefix: 'To',
    attachmentsLabel: 'Attachments',
    removeAttachmentPrefix: 'Remove',
    attachLabel: 'Attach an image',
  }),
  uploading: 'Uploading…',
  composerRegionPrefix: 'Message',
  queueingPlaceholder: 'Agent is working — type to queue a message into the turn…',
  queueSendTitle: 'Queue this message into the running turn',
  queueSendLabel: 'Queue message',
  sendingLabel: 'Sending',
  sendLabel: 'Send message',
});

// Push-to-Talk copy follows the actual hold lifecycle one state at a time.
function pushToTalkLabel(
  state: PushToTalkPresentationState,
  copy: StatusBarCopy,
): string {
  return {
    unsupported: copy.pushToTalkUnsupported,
    ready: copy.pushToTalkReady,
    arming: copy.pushToTalkArming,
    transmitting: copy.pushToTalkTransmitting,
    sending: copy.pushToTalkSending,
    aborted: copy.pushToTalkAborted,
  }[state];
}

/**
 * Which meter a status-bar module asks for, resolved to the widget's own
 * vocabulary. The module names a presentation; the widget draws a form.
 */
function listeningPresenceForm(presence: string | undefined): ListeningPresenceForm {
  return presence === 'voice-flow'
    ? 'flow'
    : presence === 'voice-array'
      ? 'array'
      : presence === 'voice-thread'
        ? 'thread'
        : 'bloom';
}

type Props = ComposerControllerProps & {
  /**
   * Proactive workspace acquisition, offered from the `+` menu beside "Attach
   * file". Absent (a room, a surface with no agent lane) the `+` keeps its
   * direct attach behaviour, so nothing that has not opted in changes.
   *
   * Invoked SYNCHRONOUSLY from the click: it opens the OS directory picker,
   * which needs that click's transient user activation.
   */
  onAddWorkspace?: () => void;
  /** False on Safari/Firefox: the item is shown disabled rather than hidden,
   *  so the person learns the capability exists and why it is unavailable. */
  workspacePickerAvailable?: boolean;
  module?: ComposerModule;
  statusBarModule?: StatusBarModule;
  modelId?: string | null;
  modelControl?: ReactNode;
  permissionControl?: ReactNode;
  turnStop?: Readonly<{
    available: boolean;
    stopping: boolean;
    onStop: () => void;
  }>;
  onVoiceIdToggle?: () => void;
  voiceSignal?: VoiceSignalPort;
  voiceIdGate?: VoiceIdGatePort;
  /** Exact output-turn owner for Stop audio; independent of actual speaking. */
  audioInterruptAgent?: AgentView | null;
  /**
   * The model this dock's next send will run on, when that is ONE fact. A room
   * runs each seat on its own route, so it passes nothing and the fact is
   * absent rather than averaged into a lie (Doctrine 1).
   */
  modelFact?: { modelDefault?: string | null; effort?: string | null } | null;
  /**
   * The voice modes this surface has actually wired. A conversation has all
   * three. A room's mic is transcribe-only and auto-dispatches each final
   * transcript as a beat — which IS `conversation`; push-to-talk and dictation
   * are meaningful there and simply not wired yet, so they are absent rather
   * than offered. Widening this is how they arrive (Doctrine 26).
   */
  voiceModes?: readonly VoiceMode[];
  selectedVoiceMode?: VoiceMode;
  /**
   * Which surface this dock is mounted on, for the shared widget resolver. Not
   * cosmetic: a dock that reported "floor" from inside the boardroom would make
   * every surface-scoped decision downstream about the wrong room.
   */
  surface?: string;
  /** People this surface is openly waiting on, already resolved to names. */
  awaiting?: readonly string[];
  /** What the mic is hearing now, where that is dispatched rather than drafted. */
  liveTranscript?: string | null;
  /** Null only for deterministic fixtures that must not touch operator layout preferences. */
  layoutStorageKey?: string | null;
};

export function Composer({
  module: selectedModule,
  statusBarModule: selectedStatusBarModule,
  target,
  modelId,
  modelFact = null,
  voiceModes = ALL_VOICE_MODES,
  surface = 'floor',
  awaiting,
  liveTranscript = null,
  modelControl,
  permissionControl,
  turnStop,
  onVoiceIdToggle,
  voiceSignal = INACTIVE_VOICE_SIGNAL_PORT,
  voiceIdGate = INACTIVE_VOICE_ID_GATE_PORT,
  voiceAgent,
  floorAgent,
  audioInterruptAgent = floorAgent,
  layoutStorageKey = 'fire:controlDockComposerHeight:v2',
  sending,
  voiceCommitSettledAt,
  onSend,
  onSteer,
  steerTarget,
  onInterruptFloor,
  voiceSupported,
  isListening,
  agentLiveState,
  onStartListening,
  onStopListening,
  micMuted,
  outputMuted,
  onToggleMicMuted,
  onToggleOutputMuted,
  voiceMode: appliedVoiceMode,
  selectedVoiceMode = appliedVoiceMode,
  onVoiceModeChange,
  speechPipeline,
  onSpeechPipelineChange,
  onPushToTalkHoldStart,
  onPushToTalkCommit,
  onPushToTalkAbort,
  dictationPreview,
  dictationFinal,
  voiceIdStatus,
  draft,
  onDraftChange,
  submissionRealm,
  submissionSession,
  uploadAttachment,
  onAddWorkspace,
  workspacePickerAvailable = false,
}: Props) {
  const presentation = selectedModule ?? resolveProductionModule(composerModuleFamily);
  const statusPresentation = selectedStatusBarModule
    ?? resolveProductionModule(statusBarModuleFamily);
  const statusCopy = statusPresentation.copy;
  const placedPermission = placeStatusBarPermission(statusPresentation, permissionControl);
  const { height: composerHeight, onResize: onResizeComposer } = useResizableHeight({
    initial: 128,
    min: 128,
    max: 420,
    edge: 'top',
    storageKey: layoutStorageKey ?? undefined,
  });
  const {
    voiceTargetLabel,
    floorTargetLabel,
    value,
    textareaRef,
    handleValueChange,
    handleComposerSelection,
    canAttach,
    attachments,
    setAttachments,
    uploading,
    attachError,
    awaitingOutcome,
    outcomeNotice,
    fileInputRef,
    uploadFile,
    takeImageFiles,
    handlePaste,
    handleDrop,
    handleSubmit,
    handleKeyDown,
    stateLabel,
    MODE_LABEL,
    modeOpen,
    setModeOpen,
    pushToTalkHeld,
    pushToTalkPresentation,
    ringMode: voiceMode,
    mayHold,
    listening,
    beginPushToTalkPointer,
    commitPushToTalkPointer,
    abortPushToTalkPointer,
    handleOrbClick,
  } = useComposerController({
    target,
    voiceAgent,
    floorAgent,
    sending,
    voiceCommitSettledAt,
    onSend,
    onSteer,
    steerTarget,
    onInterruptFloor,
    voiceSupported,
    isListening,
    agentLiveState,
    onStartListening,
    onStopListening,
    micMuted,
    outputMuted,
    onToggleMicMuted,
    onToggleOutputMuted,
    voiceMode: appliedVoiceMode,
    onVoiceModeChange,
    speechPipeline,
    onSpeechPipelineChange,
    onPushToTalkHoldStart,
    onPushToTalkCommit,
    onPushToTalkAbort,
    dictationPreview,
    dictationFinal,
    voiceIdStatus,
    draft,
    onDraftChange,
    submissionRealm,
    submissionSession,
    uploadAttachment,
  });
  useComposerLine(uploading ? DOCK_COPY.uploading : null);
  useComposerLine(attachError ?? outcomeNotice, 'error');
  const sendPresentation = deriveComposerSendPresentation({
    uploading,
    sending,
    canSteer: Boolean(onSteer),
    steerTarget,
    value,
    attachmentCount: attachments.length,
    awaitingOutcome,
  });
  // THE one question the dock's steering copy may ask: is there an engine-issued
  // turn these words would be queued into? `sending` is not that question — it
  // is also true of this door's own unanswered gesture.
  const queueing = sending && Boolean(onSteer) && steerTarget;
  const operatingStrip = statusPresentation.layout === 'operating-strip';
  const microphoneControlName = voiceMode === 'push-to-talk'
    ? getPushToTalkControlName(pushToTalkPresentation)
    : !voiceSupported
      ? statusCopy.pushToTalkUnsupported
      : !listening
        ? `Start ${voiceModePresentation[voiceMode].label.toLowerCase()}`
        : micMuted
          ? 'Muted — tap to unmute'
          : 'Listening — tap to mute';
  const operatingCopy = resolveOperatingStatusCopy(statusCopy, {
    isListening,
    voiceMode,
    agentLiveState,
    micMuted,
    dictationPreview,
    pushToTalkPresentation,
    voiceIdentityActive: voiceIdStatus?.active === true,
    voiceIdentityRefused: voiceIdStatus?.active === true && voiceIdStatus.unrecognised === true,
    audioInterruptible: Boolean(audioInterruptAgent),
    floorActive: Boolean(floorAgent),
    floorTargetLabel: floorTargetLabel ?? null,
    awaiting,
    liveTranscript,
  });
  const showListeningPresence = shouldShowStatusBarListeningPresence(statusPresentation, {
    isListening,
    voiceMode,
    micMuted,
    floorActive: Boolean(floorAgent),
    pushToTalkPresentation,
    hasPriorityContent: Boolean(operatingCopy.announcement || operatingCopy.action),
  });

  // The listening row's detail line: one sentence about what the microphone is
  // doing right now, chosen by mode and then by what is overriding it.
  // Fire's voice muted says nothing here (the mute button shows it; a line beside the user's voice would read as the
  // user's own mute).
  const listeningDetail = voiceMode === 'push-to-talk'
    ? `${pushToTalkLabel(pushToTalkPresentation, statusCopy)}${statusCopy.pushToTalkDetailSuffix}`
    : micMuted
      ? statusCopy.micMuted
      : voiceMode === 'dictation'
        ? dictationPreview
          ? formatStatusBarCopy(statusCopy.dictationPreview, { preview: dictationPreview })
          : statusCopy.dictationReady
        : agentLiveState === 'speaking'
          ? statusCopy.userSpeaking
          : agentLiveState === 'stopping' || agentLiveState === 'stop'
            ? statusCopy.finishingTurn
            : voiceIdStatus?.active
              ? statusCopy.voiceIdentityOpen
              : statusCopy.micOpen;

  const listeningPresence: StatusBarListeningPresence | null = showListeningPresence
    ? {
        form: listeningPresenceForm(statusPresentation.listeningPresence),
        port: voiceSignal,
        voiceIdGate,
        regionLabel: DOCK_COPY.listeningRegion,
        meterLabel: DOCK_COPY.listeningMeter,
      }
    : null;

  // Every mode this surface has actually wired, in the widget's own shape. A
  // surface offering one wires one; the rail then draws nothing.
  const modeOptions: readonly VoiceModeOption[] = onVoiceModeChange
    ? voiceModes.map((mode) => ({
        id: mode,
        label: voiceModePresentation[mode].label,
        icon: voiceModePresentation[mode].icon,
        selected: selectedVoiceMode === mode,
        disabled: !voiceSupported,
        onSelect: () => onVoiceModeChange(mode),
      }))
    : [];

  return (
    <ControlDockWidget
      app="fire"
      surface={surface}
      className={presentation.className}
      style={{ '--control-dock-composer-height': `${composerHeight}px` } as CSSProperties}
      resizeHandle={
        <ResizeHandle
          axis="y"
          onResize={onResizeComposer}
          ariaLabel="Resize control dock"
          className="se-control-dock-resize-handle"
        />
      }
      status={
        <StatusBarWidget
          regionLabel={DOCK_COPY.statusRegion}
          permissionControl={placedPermission.status}
          operatingStrip={operatingStrip ? {
            typography: statusPresentation.typography,
            instructionAlignment: statusPresentation.instructionAlignment,
            announcementAlignment: statusPresentation.announcementAlignment,
            announcement: operatingCopy.announcement,
            instruction: operatingCopy.instruction,
            action: operatingCopy.action
              ? {
                  label: operatingCopy.action,
                  onPress: operatingCopy.action === statusCopy.voiceIdentityOffAction ? onVoiceIdToggle : onInterruptFloor,
                }
              : null,
            listeningPresence,
          } : null}
          rows={operatingStrip ? null : {
            listening: isListening,
            label: `${statusCopy.listeningPrefix}${stateLabel || statusCopy.listeningFallback}`
              + (voiceTargetLabel ? statusCopy.listeningTargetSeparator + voiceTargetLabel : ''),
            labelTone: agentLiveState === 'speaking' ? 'danger' : 'active',
            detail: listeningDetail,
            idleLabel: statusCopy.idleLabel,
            alertMessage: floorAgent
              ? formatStatusBarCopy(statusCopy.floorSpeaking, { target: floorTargetLabel ?? '' })
              : null,
            alertAction: audioInterruptAgent
              ? { label: statusCopy.stopTalkingAction, onPress: onInterruptFloor }
              : null,
          }}
        />
      }
      composer={
        <TextComposerWidget
          targetLabel={target.label}
          copy={DOCK_COPY.composer}
          regionLabel={`${DOCK_COPY.composerRegionPrefix} ${target.label}`}
          permissionControl={placedPermission.composer}
          attachments={attachments}
          onRemoveAttachment={(path) =>
            setAttachments((prev) => prev.filter((x) => x.path !== path))
          }
          value={value}
          placeholder={
            presentation.placeholder ?? (queueing
              ? DOCK_COPY.queueingPlaceholder
              : `${DOCK_COPY.composerRegionPrefix} ${target.label}`)
          }
          // Off, a field loses the cursor. A computer's stays on, so the next message can be typed while this one is on
          // its way (a send that fails puts its words in front); on a phone it puts the keyboard away.
          disabled={sending && !queueing && touchLayout()}
          textareaRef={textareaRef}
          onValueChange={handleValueChange}
          onSelect={handleComposerSelection}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onSubmit={handleSubmit}
          onDrop={handleDrop}
          canAttach={canAttach}
          // Attaching is refused only while an upload is in flight, or while
          // the door is busy with nothing addressable to send into. A live
          // turn is not a reason: every runtime Fire drives takes a payload
          // mid-turn in its own way, and refusing here made Fire's old
          // text-only carrier look like the runtime's answer.
          attachDisabled={uploading || (sending && !queueing)}
          onAttachClick={() => fileInputRef.current?.click()}
          fileInputRef={fileInputRef}
          onFilesPicked={(e) => {
            for (const f of takeImageFiles(e.target.files)) void uploadFile(f);
            e.target.value = '';
          }}
          modelControl={modelControl}
          modelFact={{
            label: modelId ?? modelFact?.modelDefault ?? null,
            effort: modelFact?.effort ?? null,
          }}
          turnStop={turnStop?.available ? {
            state: turnStop.stopping ? 'stopping' : 'available',
            label: turnStop.stopping ? 'Stopping…' : 'Stop',
            ariaLabel: turnStop.stopping ? 'Stopping current turn' : 'Stop current turn',
            onPress: turnStop.onStop,
          } : null}
          send={{
            state: sendPresentation.state,
            disabled: sendPresentation.disabled,
            title: queueing ? DOCK_COPY.queueSendTitle : undefined,
            ariaLabel: sending
              ? (queueing ? DOCK_COPY.queueSendLabel : DOCK_COPY.sendingLabel)
              : DOCK_COPY.sendLabel,
          }}
        />
      }
      voice={
        <VoiceControlsWidget
          regionLabel={DOCK_COPY.voiceRegion}
          settingsPanel={
            <VoiceSettings
              className="se-voice-settings-control-host"
              label={
                <>
                  <SemanticIcon name="settings" />
                  <span className="sr-only">{DOCK_COPY.voiceSettings}</span>
                </>
              }
              open={modeOpen}
              onOpenChange={setModeOpen}
              voiceEndpoint={target.voiceEndpoint ?? null}
              voiceSupported={voiceSupported}
              isListening={isListening}
              voiceMode={selectedVoiceMode}
              onVoiceModeChange={onVoiceModeChange}
              speechPipeline={speechPipeline}
              onSpeechPipelineChange={onSpeechPipelineChange}
              voiceIdStatus={voiceIdStatus}
              onPrepareEnrollment={onStopListening}
            />
          }
          voiceId={statusPresentation.voiceIdentityPlacement === 'dock' ? {
            label: statusCopy.voiceIdentityDockLabel,
            ariaLabel: voiceIdStatus?.active
              ? DOCK_COPY.voiceIdTurnOff
              : DOCK_COPY.voiceIdTurnOn,
            title: voiceIdStatus?.active
              ? DOCK_COPY.voiceIdOn
              : DOCK_COPY.voiceIdOff,
            active: voiceIdStatus?.active === true,
            disabled: !voiceIdStatus?.enrolled || !onVoiceIdToggle,
            onToggle: onVoiceIdToggle,
          } : null}
          orb={{
            icon: voiceModePresentation[voiceMode].icon,
            mode: voiceMode,
            label: microphoneControlName,
            pressed: voiceMode === 'push-to-talk' ? pushToTalkHeld : listening,
            disabled: !voiceSupported,
            muted: micMuted,
            transcribing: Boolean(dictationPreview),
            state: !voiceSupported
              ? 'unsupported'
              : voiceMode === 'push-to-talk'
                ? pushToTalkPresentation
                : !listening
                  ? 'idle'
                  : micMuted
                    ? 'muted'
                    : 'listening',
            onClick: handleOrbClick,
            onPointerDown: (e) => {
              // Push to Talk is hold-driven: press-and-hold talks, and holding
              // from a CLOSED session opens it in the same gesture (no separate
              // tap). A typed send in flight never blocks the sovereign
              // microphone — only an unsupported agent can.
              if (mayHold() && voiceSupported) {
                recordPushToTalkEvent('down', { source: 'pointer', sourceId: e.pointerId });
                if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
                // Capture the pointer so release ALWAYS lands on the orb. A
                // slight cursor/finger drift or a layout shift under the pointer
                // during the hold must not misroute pointerup and strand the mic
                // open.
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  recordPushToTalkEvent('capture', { source: 'pointer', sourceId: e.pointerId });
                } catch {
                  // Non-fatal: pointercancel and lifecycle fallbacks still end.
                }
                beginPushToTalkPointer(e.pointerId);
              }
            },
            onPointerUp: (e) => {
              recordPushToTalkEvent('up', { source: 'pointer', sourceId: e.pointerId });
              commitPushToTalkPointer(e.pointerId);
            },
            onPointerCancel: (e) => {
              recordPushToTalkEvent('cancel', { source: 'pointer', sourceId: e.pointerId });
              abortPushToTalkPointer(e.pointerId);
            },
            onLostPointerCapture: (e) => {
              const outcome = classifyLostPointerCapture(e.buttons);
              recordPushToTalkEvent(outcome === 'commit' ? 'up' : 'cancel', {
                source: 'pointer',
                sourceId: e.pointerId,
              });
              if (outcome === 'commit') commitPushToTalkPointer(e.pointerId);
              else abortPushToTalkPointer(e.pointerId);
            },
          }}
          modes={modeOptions}
          modeRail={{ label: DOCK_COPY.voiceModeRail, currentLabel: MODE_LABEL[selectedVoiceMode] }}
        />
      }
    />
  );
}
