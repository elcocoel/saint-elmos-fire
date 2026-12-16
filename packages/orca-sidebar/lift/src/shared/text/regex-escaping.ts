// Lifted from: orca src/shared/text/regex-escaping.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
/** Escape literal text for RegExp construction. */
export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
