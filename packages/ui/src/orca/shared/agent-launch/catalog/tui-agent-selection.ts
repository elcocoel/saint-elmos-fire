// Ported from stablyai/orca @ ccd4592:
//   src/shared/agent-launch/catalog/tui-agent-selection.ts (TUI_AGENT_AUTO_PICK_ORDER, pickTuiAgent)
//   src/shared/agent-launch/picker/agent-launch-picker-rows.ts (orderAgentLaunchPickerAgents)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (the tab strip's "+"):
//   1. Orca's TuiAgent union is a plain string here (Fire takes agent ids from Orca's own lists).
//   2. The agents come already filtered: the engine's GET /api/workspaces/agents lists Orca's chat agents installed
//      for the workspace, and names Orca's default among them (the user's defaultTuiAgent, when enabled), so the
//      disabled list and the chat-usability probe (chosenUsable) are not ported.
//   3. orderAgentLaunchPickerAgents keeps an agent Orca's order doesn't name, after the named ones, where Orca's
//      filter would drop it: an agent Orca lists as installed and chat-capable stays offered.

/** Match desktop catalog order: this determines fallback priority without a selected default. */
export const TUI_AGENT_AUTO_PICK_ORDER: readonly string[] = [
  'claude',
  'claude-agent-teams',
  'openclaude',
  'codex',
  'grok',
  'copilot',
  'opencode2',
  'opencode',
  'mimo-code',
  'ante',
  'trae',
  'muse',
  'dsh',
  'qoder',
  'qoder-cn',
  'zcode',
  'pi',
  'omp',
  'prime-agent',
  'gemini',
  'antigravity',
  'aider',
  'goose',
  'amp',
  'kilo',
  'kiro',
  'crush',
  'aug',
  'autohand',
  'cline',
  'codebuff',
  'freebuff',
  'command-code',
  'continue',
  'cursor',
  'droid',
  'kimi',
  'mistral-vibe',
  'qwen-code',
  'rovo',
  'hermes',
  'devin',
  'openclaw',
  'codebuddy',
  'jcode'
]

const rank = (agent: string): number => {
  const index = TUI_AGENT_AUTO_PICK_ORDER.indexOf(agent)
  return index < 0 ? TUI_AGENT_AUTO_PICK_ORDER.length : index
}

/** The agent a new chat opens with: the preferred one when offered, else the first offered in Orca's order. */
export function pickTuiAgent(preferred: string | null | undefined, offered: readonly string[]): string | null {
  if (preferred && offered.includes(preferred)) {
    return preferred
  }
  return [...offered].sort((a, b) => rank(a) - rank(b))[0] ?? null
}

/** The "+" menu's rows: the default agent first, then Orca's catalog order. */
export function orderAgentLaunchPickerAgents(defaultAgent: string | null | undefined, offered: readonly string[]): string[] {
  const ordered = [...new Set(offered)].sort((a, b) => rank(a) - rank(b))
  return defaultAgent && ordered.includes(defaultAgent)
    ? [defaultAgent, ...ordered.filter((agent) => agent !== defaultAgent)]
    : ordered
}
