// Lifted from: orca src/shared/worktree/display-name-order.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { Worktree } from './types'

// Persisted/discovered rows can lack required displayName (crash 99657ab1).
export function compareDisplayName(
  a: string | null | undefined,
  b: string | null | undefined
): number {
  return (a ?? '').localeCompare(b ?? '')
}

export function compareWorktreeDisplayName(a: Worktree, b: Worktree): number {
  return compareDisplayName(a.displayName, b.displayName)
}
