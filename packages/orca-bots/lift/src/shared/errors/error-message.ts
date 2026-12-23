// Lifted from: orca src/shared/errors/error-message.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
