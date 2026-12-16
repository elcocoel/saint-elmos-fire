// Lifted from: orca src/shared/errors/error-message.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
