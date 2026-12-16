// Lifted from: orca src/renderer/src/store/slices/ui/ui-slice-hydration-array-identity.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export function preserveStringArrayIdentity<T extends readonly string[] | null>(
  current: T,
  next: T
): T {
  if (!current || !next) {
    return next
  }
  return current.length === next.length && current.every((value, index) => value === next[index])
    ? current
    : next
}
