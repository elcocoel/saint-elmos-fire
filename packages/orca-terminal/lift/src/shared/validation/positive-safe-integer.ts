// Lifted from: orca src/shared/validation/positive-safe-integer.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
export function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
