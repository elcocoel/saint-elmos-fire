// Lifted from: orca src/shared/agent-status/process/codebuddy-headless-command.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import { agentArgOptionTokens } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { isPrintModeHeadlessOneShotCommand, optionName } from './print-mode-headless-command'

const NON_INTERACTIVE_FLAGS = new Set(['--serve', '--acp', '--bg', '--background'])

export function isCodebuddyNonInteractiveCommand(tokens: readonly string[]): boolean {
  return (
    isPrintModeHeadlessOneShotCommand(tokens) ||
    agentArgOptionTokens(tokens)
      .slice(1)
      .some((token) => NON_INTERACTIVE_FLAGS.has(optionName(token)))
  )
}
