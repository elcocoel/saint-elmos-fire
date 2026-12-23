// Lifted from: orca src/shared/text/regex-escaping.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
/** Escape literal text for RegExp construction. */
export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
