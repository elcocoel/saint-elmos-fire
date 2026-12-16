// Lifted from: orca src/shared/agent-status/process/reasonix-headless-command.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import { isPrintModeHeadlessOneShotCommand } from './print-mode-headless-command'

// Reasonix runs headless via `-p`/`--print` or the `run` subcommand; neither hosts the interactive TUI.
export function isReasonixHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  if (tokens.slice(1).some((token) => token === 'run')) {
    return true
  }
  return isPrintModeHeadlessOneShotCommand(tokens)
}
