// Lifted from: orca src/shared/agent-session/identity/agent-session-id.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/

export const isAgentSessionId = (value: unknown): value is string =>
  typeof value === 'string' && SESSION_ID_PATTERN.test(value)
