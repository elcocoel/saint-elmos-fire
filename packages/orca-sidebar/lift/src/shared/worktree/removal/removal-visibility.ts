// Lifted from: orca src/shared/worktree/removal/removal-visibility.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { GitWorktreeInfo } from '../types'

/** Legacy removing markers do not prove the owner can resume cleanup after restart. */
export function isWorktreeRetiredByRemoval(
  row: Pick<GitWorktreeInfo, 'removing' | 'removalRecorded'>
): boolean {
  return row.removing === true && row.removalRecorded === true
}
