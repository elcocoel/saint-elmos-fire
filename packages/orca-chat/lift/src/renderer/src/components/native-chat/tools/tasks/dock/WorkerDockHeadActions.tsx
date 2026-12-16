// Fire shim at the boundary of: orca src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockHeadActions.tsx
// Mode: shim
// Modifications: the Stop all scope type only (Orca's line 6), which the copied groups read as a type. Orca's header buttons (React, its Button) are not carried: Fire draws its own.
export type WorkerDockStopAllScope = 'all' | 'subagents-and-commands'
