// Lifted from: orca src/shared/agent-session/journal/agent-session-journal-turn-scope.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
// turn names its owning journal turn key; thread has no owning turn and includes turn records themselves.
export type AgentJournalTurnScope =
  | { kind: 'turn'; turnItemId: string }
  | { kind: 'thread' }
  /** The available source cannot identify the owning native turn. */
  | { kind: 'unknown' }
