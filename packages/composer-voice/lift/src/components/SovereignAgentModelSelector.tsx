// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications: 1. Fire's model slot opens Orca's chat settings. The trigger is Fire's: same classes, a
//   button again with Fire's disclosure chevron, showing the context wheel, the chat's model id and its effort rung,
//   read from Orca's agentSession.options (GET /api/chats/{id}/options). Fire's sheet (CompactSheet +
//   InferenceChoiceList) is not lifted: the button opens Orca's pickers instead, harvested from stablyai/orca
//   (packages/transcript/src/orca/components/native-chat/ChatSettingsPicker.tsx: permission mode, model + effort, plan / build),
//   which write through Orca's agentSession.setOption (POST /api/chats/{id}/options).
//   Then Orca's separate pickers instead of one merged panel (ChatComposerPickers): Orca's permission
//   picker on the slot's left; Fire's context wheel and model trigger stay in Fire's place, centred, and open
//   Orca's context card and Orca's model popover. No Plan control.
//   2. It also carries Orca's "where" line (machine · checkout · kind · branch) into Fire's composer target row
//   (packages/transcript/src/orca/components/native-chat/ChatWorkspaceLine.tsx), as the model slot is the composer's one
//   companion-owned part. The props stay Fire's, so AgentConversationComposer.tsx mounts it unchanged; the
//   Fire-catalog props are ignored.
//   3. Memoised on what it reads (the chat's id and label): the composer renders on every keystroke and its
//   other props are new each time, so the pickers and the where line rendered with each key. Their own hooks still bring their changes.
'use client';

import { memo } from 'react';

import { agentDisplayLabel, type AgentView } from '@/lib/domain/types';
import { ChatComposerPickers } from '@elmo/transcript/orca/components/native-chat/ChatSettingsPicker';
import { ComposerWhereLine } from '@elmo/transcript/orca/components/native-chat/ChatWorkspaceLine';

type Props = {
  agent: AgentView;
  // Fire's remaining props (modelId, onModelChange, onEffortChange, usage, lastTurn …) are
  // passed by AgentConversationComposer and not read here: Orca owns the choice.
  [fireProp: string]: unknown;
};

export const SovereignAgentModelSelector = memo(function SovereignAgentModelSelector({ agent }: Props) {
  return (
    <>
      <ChatComposerPickers sessionId={agent.agentId} agentLabel={agentDisplayLabel(agent)} />
      <ComposerWhereLine sessionId={agent.agentId} />
    </>
  );
}, (before, after) => before.agent.agentId === after.agent.agentId
  && agentDisplayLabel(before.agent) === agentDisplayLabel(after.agent));
