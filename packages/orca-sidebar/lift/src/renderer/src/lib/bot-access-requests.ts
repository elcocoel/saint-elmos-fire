// Fire shim at the boundary of: orca src/renderer/src/lib/bot-access-requests.ts
// Mode: shim
// Modifications: Orca's file lists and answers connector access requests over the runtime RPC layer, with toasts. The
// carried inbox reads its HostAccessRequest type only; the shim declares it as Orca's file does (line 23).
import type { ConnectorAccessRequest } from '../../../shared/connector-bot-access-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

export type HostAccessRequest = ConnectorAccessRequest & { hostId: ExecutionHostId }
