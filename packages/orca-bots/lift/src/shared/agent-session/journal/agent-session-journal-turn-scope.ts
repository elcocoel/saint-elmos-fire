// Lifted from: orca src/shared/agent-session/journal/agent-session-journal-turn-scope.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
// turn names its owning journal turn key; thread has no owning turn and includes turn records themselves.
export type AgentJournalTurnScope =
  | { kind: 'turn'; turnItemId: string }
  | { kind: 'thread' }
  /** The available source cannot identify the owning native turn. */
  | { kind: 'unknown' }
