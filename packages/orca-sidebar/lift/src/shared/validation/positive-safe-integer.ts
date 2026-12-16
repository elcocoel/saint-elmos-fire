// Lifted from: orca src/shared/validation/positive-safe-integer.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
