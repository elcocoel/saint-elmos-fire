// Lifted from: orca src/shared/agent-status/process/ante-headless-command.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import { optionName } from './print-mode-headless-command'

const ANTE_HEADLESS_PROMPT_FLAGS = new Set(['--prompt', '-p'])

function isAnteHeadlessPromptFlag(token: string): boolean {
  const name = optionName(token)
  return ANTE_HEADLESS_PROMPT_FLAGS.has(name) || /^-p[^-]/.test(name)
}

export function isAnteHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  for (let index = 1; index < tokens.length; index += 1) {
    if (isAnteHeadlessPromptFlag(tokens[index])) {
      return true
    }
  }
  return false
}
