// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Forward the selected mode separately from the mode handling the current capture.
'use client';

import { Composer } from './Composer';
import {
  inherit,
  type ConversationControlPlane,
} from './composer/conversation-control-plane';

/**
 * The ONE production mount of the sovereign `Composer`. Every conversation
 * surface — the 1:1 floor, the birth ceremony, a Project Room — reaches the
 * dock through this component and a `ConversationControlPlane` it satisfied
 * in full. No surface chooses props here: the contract chose them, and an
 * overridden capability arrives as `undefined` exactly once, in this mapping.
 *
 * Deliberately NOT passed: `liveTranscript`. No conversation surface streams
 * its own words into the status bar — a non-empty transcript outranks the
 * listening presence and turns the control plane into a caption feed, which is
 * the drift that made a room look like a different instrument. A surface
 * cannot reach that branch through this binding, which is the point.
 *
 * (Legacy Council's `BoardMeetingView` still mounts `Composer` directly —
 * quarantined but alive, ADR-0101 §6 / operator ruling 2026-08-07. The mount
 * fence in `conversation-control-plane.test.mts` names it as the only
 * exception and stops a third wiring from ever appearing.)
 */
export function ConversationControlPlaneDock({
  plane,
  selectedVoiceMode,
}: {
  plane: ConversationControlPlane;
  selectedVoiceMode?: ConversationControlPlane['voiceMode'];
}) {
  const drafts = inherit(plane.drafts);
  const submissionGate = inherit(plane.submissionGate);
  const speechPipeline = inherit(plane.speechPipeline);
  const pushToTalk = inherit(plane.pushToTalk);
  const dictation = inherit(plane.dictation);
  const voiceId = inherit(plane.voiceId);
  const workspaceAcquisition = inherit(plane.workspaceAcquisition);
  return (
    <Composer
      surface={plane.surface}
      target={plane.target}
      layoutStorageKey={plane.layoutStorageKey}
      sending={plane.sending}
      voiceCommitSettledAt={inherit(plane.voiceCommitSettledAt)}
      onSend={plane.onSend}
      onSteer={inherit(plane.steering)}
      steerTarget={plane.steerTarget}
      turnStop={inherit(plane.turnStop)}
      draft={drafts?.draft}
      onDraftChange={drafts?.onDraftChange}
      submissionRealm={submissionGate?.realm}
      submissionSession={submissionGate?.session}
      uploadAttachment={inherit(plane.attachmentUpload) ?? undefined}
      onAddWorkspace={workspaceAcquisition?.onAdd}
      workspacePickerAvailable={workspaceAcquisition?.available ?? false}
      awaiting={plane.awaiting.length > 0 ? plane.awaiting : undefined}
      voiceSupported={plane.voiceSupported}
      isListening={plane.isListening}
      onStartListening={plane.onStartListening}
      onStopListening={plane.onStopListening}
      micMuted={plane.micMuted}
      onToggleMicMuted={plane.onToggleMicMuted}
      voiceSignal={plane.voiceSignal}
      voiceMode={plane.voiceMode}
      selectedVoiceMode={selectedVoiceMode}
      voiceModes={plane.voiceModes}
      onVoiceModeChange={inherit(plane.voiceModeChange)}
      speechPipeline={speechPipeline?.pipeline}
      onSpeechPipelineChange={speechPipeline?.onChange}
      onPushToTalkHoldStart={pushToTalk?.holdStart}
      onPushToTalkCommit={pushToTalk?.commit}
      onPushToTalkAbort={pushToTalk?.abort}
      dictationPreview={dictation?.preview ?? null}
      dictationFinal={dictation?.final ?? null}
      voiceIdStatus={voiceId?.status ?? null}
      voiceIdGate={voiceId?.gate}
      onVoiceIdToggle={voiceId?.onToggle}
      agentLiveState={plane.agentLiveState}
      voiceAgent={plane.voiceAgent}
      floorAgent={plane.floorAgent}
      audioInterruptAgent={plane.audioInterruptAgent}
      outputMuted={plane.outputMuted}
      onToggleOutputMuted={plane.onToggleOutputMuted}
      onInterruptFloor={plane.onInterruptFloor}
      modelFact={inherit(plane.modelFact)}
      modelId={inherit(plane.modelId)}
      modelControl={inherit(plane.modelControl)}
      permissionControl={inherit(plane.permissionControl)}
    />
  );
}
