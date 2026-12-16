// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Expose the selected input mode while a capture finishes in its original mode. Drop the permission sheet (its runtime gives it no modes here).
'use client';

import { useComposerSurfaceAction } from './composer/useComposerSurfaceAction';
import type { useSwitchBoardVM } from '@/viewmodels/useSwitchBoardVM';
import type { ComposerAttachmentUploader } from '@/viewmodels/useComposerController';
import { ConversationControlPlaneDock } from './ConversationControlPlane';
import {
  CONVERSATION_VOICE_MODES,
  overridden,
  type ConversationControlPlane,
} from './composer/conversation-control-plane';
import { agentComposerTarget } from './composer/composer-target-bindings';
import { SovereignAgentModelSelector } from './SovereignAgentModelSelector';
import { DictationClaimsContext } from '../../../src/dictation-claims';

type AgentConversationVM = ReturnType<typeof useSwitchBoardVM>;

/**
 * The one Fire binding from a 1:1 conversation ViewModel into the production
 * composer. Surfaces may frame the conversation differently, but they may not
 * select a subset of its text, session, or voice contract.
 *
 * An admitted chat satisfies the full conversation control plane. A local
 * draft destination uses that same dock with explicit overrides for
 * agent-only controls.
 */
export function AgentConversationComposer({
  vm,
  layoutStorageKey,
  uploadAttachment,
}: {
  vm: AgentConversationVM;
  layoutStorageKey?: string | null;
  uploadAttachment?: ComposerAttachmentUploader;
}) {
  useComposerSurfaceAction(vm);
  const draftTarget = vm.draftTarget;
  const target = draftTarget ?? (vm.selectedView ? agentComposerTarget(vm.selectedView) : null);
  if (!target) return null;
  const noChat = overridden('The draft submits to mission intake and has no agent conversation.');

  const modelControl = vm.selectedView ? (
    <SovereignAgentModelSelector
      agent={vm.selectedView}
      modelId={vm.selectedModelId}
      onModelChange={vm.setModelForSelected}
      onEffortChange={vm.setEffortForSelected}
      inferenceSource={vm.selectedInferenceSource}
      onInferenceSourceChange={vm.setInferenceSourceForSelected}
      disabled={vm.sending}
      substitution={vm.selectedModelSubstitution}
      lastTurn={vm.selectedTurnReceipt}
      usage={vm.runtime.usage}
      // WHY THE PICKER IS EMPTY, when it is empty because the runtime did not
      // open. Without this the composer rendered "no choice authored" for an
      // Agent whose Hermes never started — an absence read as a verdict.
      runtimeRefusal={vm.runtimeOpenRefusal}
      onRetryRuntimeOpen={vm.retryRuntimeOpen}
    />
  ) : noChat;
  const permissionControl = noChat;

  const plane = {
    surface: 'floor',
    target,
    layoutStorageKey,

    // ── text submission ──
    sending: vm.sending,
    voiceCommitSettledAt: vm.voiceCommitSettledAt,
    onSend: vm.sendMessage,
    steering: draftTarget ? noChat : vm.steerMessage,
    steerTarget: !draftTarget && vm.steerTarget,
    turnStop: draftTarget ? noChat : {
      available: vm.stopTarget,
      stopping: vm.stoppingTurn,
      onStop: vm.stopSelectedTurn,
    },
    drafts: { draft: vm.selectedDraft, onDraftChange: vm.setSelectedDraft },
    submissionGate: { realm: vm.submissionRealm, session: vm.submissionSession },
    attachmentUpload: uploadAttachment ?? null,
    awaiting: [],
    // The SAME acquisition the conversational card runs. One flow, two
    // ignitions — there is no menu-specific grant path.
    workspaceAcquisition: draftTarget ? noChat : {
      onAdd: vm.addWorkspaceFromComposer,
      available: vm.workspacePickerAvailable,
    },

    // ── voice input ──
    voiceSupported: vm.selectedSupportsVoice,
    isListening: vm.isListening,
    onStartListening: vm.startListening,
    onStopListening: vm.stopListening,
    micMuted: vm.micMuted,
    onToggleMicMuted: vm.toggleMicMuted,
    voiceSignal: vm.voiceSignal,
    voiceMode: vm.voiceMode,
    voiceModes: draftTarget ? ["dictation"] : CONVERSATION_VOICE_MODES,
    voiceModeChange: draftTarget ? overridden("Mission voice writes to the draft.") : vm.setVoiceMode,
    speechPipeline: { pipeline: vm.speechPipeline, onChange: vm.setSpeechPipeline },
    pushToTalk: draftTarget ? overridden("Mission voice writes to the draft.") : {
      holdStart: vm.pushToTalkHoldStart,
      commit: vm.pushToTalkCommit,
      abort: vm.pushToTalkAbort,
    },
    dictation: { preview: vm.dictationPreview, final: vm.dictationFinal },
    voiceId: { status: vm.voiceIdStatus, gate: vm.voiceIdGate, onToggle: vm.toggleVoiceId },

    // ── voice output ──
    agentLiveState: vm.agentLiveState,
    voiceAgent: vm.speakTarget
      ? vm.agentViews.find((agent) => agent.endpoint === vm.speakTarget) ?? null
      : null,
    floorAgent: vm.floorHolder
      ? vm.agentViews.find((agent) => agent.endpoint === vm.floorHolder) ?? null
      : null,
    audioInterruptAgent: vm.audioInterruptEndpoint
      ? vm.agentViews.find((agent) => agent.endpoint === vm.audioInterruptEndpoint) ?? null
      : null,
    outputMuted: vm.outputMuted,
    onToggleOutputMuted: vm.toggleOutputMuted,
    onInterruptFloor: vm.interruptFloor,

    // ── singular target facts & controls ──
    modelFact: vm.selectedView?.profile ?? null,
    modelId: vm.selectedModelId ?? null,
    modelControl,
    permissionControl,
  } satisfies ConversationControlPlane;

  return (
    <DictationClaimsContext.Provider value={vm.dictationClaims}>
      <ConversationControlPlaneDock plane={plane} selectedVoiceMode={vm.selectedVoiceMode} />
    </DictationClaimsContext.Provider>
  );
}
