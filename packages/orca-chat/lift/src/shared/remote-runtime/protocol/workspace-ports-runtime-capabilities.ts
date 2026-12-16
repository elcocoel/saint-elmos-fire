// Lifted from: orca src/shared/remote-runtime/protocol/workspace-ports-runtime-capabilities.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
// Hosts without this capability have no workspacePorts.scanHost/killHost; their scan and Stop act
// only on the endpoint itself, never on a workspace's SSH host.
export const WORKSPACE_PORTS_HOST_SCOPED_RUNTIME_CAPABILITY =
  'workspace-ports.host-scoped.v1' as const

// Older hosts have no network.portForward, so desktops offer no Forward for their ports.
export const NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY = 'network.portForward.v1' as const

export const WORKSPACE_PORTS_RUNTIME_CAPABILITIES = [
  'workspace-ports.v1',
  WORKSPACE_PORTS_HOST_SCOPED_RUNTIME_CAPABILITY,
  NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
] as const
