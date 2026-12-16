// Lifted from: orca src/shared/agent-session/background-tasks/agent-session-background-task-child-views-capability.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
// Only advertised clients receive host child-record views; older clients retain derived legacy task rows.
export const AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY =
  'agent-session.background-task-child-views.v1' as const
