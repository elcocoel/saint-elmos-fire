// Fire shim at the boundary of: orca src/preload/api/terminal/pty-management-api.ts
// Mode: shim
// Modifications: only the PtyManagementSession type, as Orca's; the management API itself is the desktop's IPC, which
// Orca's RPC does not serve (Fire builds its rows from terminal.list).
export type PtyManagementSession = {
  sessionId: string
  state: 'created' | 'spawning' | 'running' | 'exiting' | 'exited'
  shellState: 'pending' | 'ready' | 'timed_out' | 'unsupported'
  isAlive: boolean
  pid: number | null
  cwd: string | null
  cols: number
  rows: number
  createdAt: number
  protocolVersion: number
}
