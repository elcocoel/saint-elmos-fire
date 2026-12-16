// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
export type SessionScope = Readonly<{
  endpoint: string;
  sessionId: string;
}>;

/** Stable collision-free key for endpoint-owned runtime/session projections. */
export function sessionScopeKey(endpoint: string, sessionId: string): string {
  return JSON.stringify([endpoint, sessionId]);
}

export function sessionScopeFromKey(key: string): SessionScope | null {
  try {
    const value: unknown = JSON.parse(key);
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [endpoint, sessionId] = value;
    return typeof endpoint === 'string' && typeof sessionId === 'string'
      ? { endpoint, sessionId }
      : null;
  } catch {
    return null;
  }
}
