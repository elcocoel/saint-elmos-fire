// Lifted from: orca src/shared/agent-session/view/agent-session-goal-control-copy.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
export const AGENT_SESSION_GOAL_CONTROL_COPY = {
  settingsRejected:
    'Codex could not apply the selected model and effort. This goal change was not sent. Check the selection and try again.',
  settingsUnconfirmed:
    'Codex did not confirm the selected model and effort. This goal change was not sent. Check the chat and try again.',
  pauseUnconfirmed:
    'Codex stopped running, but its goal pause was not confirmed. Check the goal before continuing.',
  stopUnconfirmed: 'Codex could not confirm Stop. Check the chat before continuing.',
  workloadUnconfirmed:
    'Codex accepted Stop. Orca could not verify that all background work ended. Check for running commands before continuing.',
  noGoal: 'Codex has no goal to change in this chat. Set one with /goal followed by the objective.'
} as const
