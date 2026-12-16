// Lifted from: orca src/shared/remote-runtime/protocol/activity-marks-runtime-capabilities.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
// Hosts with this capability keep every device's Activity read / clear / unread marks (agentActivity.marks and
// agentActivity.mark); older hosts get the window relay and whole-record ui.set as before.
export const AGENT_ACTIVITY_MARKS_RUNTIME_CAPABILITY = 'agent-activity.marks.v1' as const
