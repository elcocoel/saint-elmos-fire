// Fire shim at the boundary of: orca src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRow.tsx
// Mode: shim
// Modifications: the row's view type only (WorkerDockRowView, Orca's lines 32-40 as they are), which the copied summary and groups read as a type. Orca's row component (its React tree) is not carried: Fire draws its own row (packages/orca-chat/src/dock.ts names what it shows).
import type { AgentSessionCommandDetailTuple } from '../../../../../../../shared/agent-session/background-tasks/agent-session-command-details'
import type { WorkerDockEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'

export type WorkerDockRowView = WorkerDockEntry & {
  retired?: boolean
  providerId?: string
  /** A modern command row's exact child invocation, pinned when its dialog opens. */
  commandDetail?: AgentSessionCommandDetailTuple
  /** The open question a needs-you worker asked: the row's title while it waits. */
  question?: string
}
