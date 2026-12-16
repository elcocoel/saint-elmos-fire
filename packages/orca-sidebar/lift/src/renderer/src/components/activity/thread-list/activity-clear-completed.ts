// Fire shim at the boundary of: orca src/renderer/src/components/activity/thread-list/activity-clear-completed.ts
// Mode: shim
// Modifications: only isClearableActivityThread, as Orca's file has it (lines 16-24). Orca's file also plans and runs
// "Clear completed" against the window's store, with a toast (useAppStore, sonner); the carried Agents-list verdict
// tracker (agent-list-verdict-tracker.ts) reads this predicate only.
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'

/** Finished outcomes are clearable only without fresh live work/monitoring/attention. */
export function isClearableActivityThread(thread: AgentPaneThread): boolean {
  const id = activityThreadStatusId(thread)
  // A failed main agent can still own running subagents; retain that live thread.
  if (thread.currentAgentState) {
    return false
  }
  return id === 'done' || id === 'failed' || id === 'interrupted' || id === 'unconfirmed'
}
