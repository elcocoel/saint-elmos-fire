// Fire's bridge to Orca's agent switch: picking another agent for a chat's next message. What a send puts on the wire
// and what the composer's trigger says while a pick waits is Orca's own code, copied in lift/ (Orca 1.4.309); where
// Orca keeps a step inside a React hook it is ported here, line for line:
//   src/renderer/src/components/native-chat/session/options/structured/use-native-chat-harness-switch.ts
//     (the pick a switch saves :125-133, the live pick :159-162, pickedSwitchSummary :200-211,
//      sendableTargetSelection :213-221, the stale-pick discard :101-111)
//   src/renderer/src/components/native-chat/session/options/controls/HarnessPendingSwitchNotice.tsx (the words :23-28)
//   src/renderer/src/components/native-chat/messages/notices/NativeChatHarnessSwitchedRow.tsx (the words :34-40)
// MIT License, Copyright (c) 2026 Lovecast Inc. (lift/LICENSE)
// Changes: Orca keeps the pick in the composer's draft; Fire's engine keeps it per chat (the engine sends), so the
// rules are plain functions of one input that the engine's port and the gate's parity table (tests/agent-switch-
// parity.test.ts, engine/tests/test_agent_pick.py) both run. Orca's English only (lift's i18n shim).
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import {
  harnessSwitchOptionsLabel,
  sessionOptionTriggerCopy,
  type NativeChatComposerPickedSwitch
} from '@/components/native-chat/session/options/controls/native-chat-harness-switcher-options'
import {
  structuredAgentSessionSendDelivery,
  structuredAgentSessionSendSwitchesAgent,
  structuredAgentSessionSendWire
} from '../lift/src/shared/agent-session/requests/structured-agent-session-send-delivery'
import type { StructuredAgentSessionTargetSelection } from '../lift/src/shared/agent-session/requests/structured-agent-session-send-mutation'

export {
  harnessSwitchOptionsLabel,
  sessionOptionTriggerCopy,
  structuredAgentLabel,
  structuredAgentSessionSendDelivery,
  structuredAgentSessionSendSwitchesAgent,
  structuredAgentSessionSendWire
}
export type { NativeChatComposerPickedSwitch, StructuredAgentSessionTargetSelection }

/** Orca's NativeChatComposerTargetSelection: the pick, stamped with the agent the chat ran when it was made. */
export type AgentPick = Readonly<{
  agent: string
  options?: Readonly<Record<string, string>>
  permissionMode?: string
  modelLabel?: string
  pickedFromAgent: string
}>

/** What a pick of `agent` saves (switchTo): nothing for the running agent, else the pick stamped against it. */
export function pickFor(
  agent: string,
  activeAgent: string,
  options?: Readonly<Record<string, string>>,
  modelLabel?: string
): AgentPick | undefined {
  // A pick of the running agent clears the stored pick; every send carries { agent: activeAgent } by default.
  return agent === activeAgent
    ? undefined
    : {
        agent,
        ...(options ? { options } : {}),
        ...(modelLabel ? { modelLabel } : {}),
        pickedFromAgent: activeAgent
      }
}

/** The pick that still applies: only one stamped against the current agent; once the chat moves, it stops applying. */
export function livePick(picked: AgentPick | undefined, activeAgent: string): AgentPick | undefined {
  return picked && picked.agent !== activeAgent && picked.pickedFromAgent === activeAgent ? picked : undefined
}

/** True when a stored pick is to be dropped (the hook's discard effect): it names the running agent, or another one. */
export function pickIsStale(picked: AgentPick | undefined, activeAgent: string): boolean {
  return Boolean(picked) && (picked!.agent === activeAgent || picked!.pickedFromAgent !== activeAgent)
}

export function pickedSwitchSummary(picked: AgentPick): NativeChatComposerPickedSwitch {
  const { model, effort, fastMode, serviceTier } = picked.options ?? {}
  return {
    agent: picked.agent,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(fastMode ? { fastMode } : {}),
    ...(serviceTier ? { serviceTier } : {})
  }
}

export function sendableTargetSelection(picked: AgentPick): StructuredAgentSessionTargetSelection {
  return {
    agent: picked.agent,
    ...(picked.options ? { options: picked.options } : {}),
    ...(picked.permissionMode ? { permissionMode: picked.permissionMode } : {})
  }
}

/** The switcher's footer while a pick waits (HarnessPendingSwitchNotice). */
export function pendingSwitchNotice(agent: string): string {
  return translate('components.native-chat.harnessSwitch.pendingNextTurn', 'Switches to {{agent}} for your next message', {
    agent: structuredAgentLabel(agent)
  })
}

/** The transcript's divider where the chat moved to another agent (NativeChatHarnessSwitchedRow). */
export function harnessSwitchedLabel(fromAgent: string, toAgent: string): string {
  return translate('components.native-chat.notices.harnessSwitched', 'Switched from {{from}} to {{to}}', {
    from: structuredAgentLabel(fromAgent),
    to: structuredAgentLabel(toAgent)
  })
}
