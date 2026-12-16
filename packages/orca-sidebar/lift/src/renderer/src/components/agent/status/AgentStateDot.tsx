// Fire shim at the boundary of: orca src/renderer/src/components/agent/status/AgentStateDot.tsx
// Mode: shim
// Modifications: only the AgentDotState type, as Orca's file declares it (line 21). Orca's file is the dot's React component, whose imports reach the renderer's i18n (every locale json); the carried slot signal (worktree-card-slot-signal.ts) reads the type only.
import type { AgentListStatus } from '../../../../../shared/agent-status/presentation/agent-list-status'

export type AgentDotState = AgentListStatus
