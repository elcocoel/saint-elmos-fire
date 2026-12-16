// Lifted from: orca src/shared/errors/error-message.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
