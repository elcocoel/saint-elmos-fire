// Lifted from: orca src/shared/agent-status/identity/terminal-agent.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'

// Why: recognizing a manually started agent must not register an Orca launcher.
export type TerminalAgent = TuiAgent | 'dsb'
