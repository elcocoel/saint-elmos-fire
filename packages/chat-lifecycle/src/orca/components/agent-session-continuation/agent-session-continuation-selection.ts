// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/agent-session-continuation/agent-session-continuation-selection.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Agents are plain strings (Orca's TuiAgent union and isTuiAgent are not ported).
//   2. "Launch modes of the same CLI share its usage limit": Orca compares TUI_AGENT_CONFIG[...].expectedProcess;
//      that large table is not ported, so the families the hand-off can meet are named here.

import type { HandoffModels, HandoffOptions } from '@elmo/orca-client/handoff-api'

/** Orca displays configured defaults but delegates untouched choices to the host at launch. */
export function continuationModelSelection(catalog: HandoffModels, draft: HandoffOptions) {
  const defaultId = catalog.defaultModel === undefined
    ? catalog.models.find((row) => row.isDefault)?.id
    : catalog.defaultModel
  const currentId = draft.model ?? defaultId
  const model = catalog.models.find((row) => row.id === currentId)
  // Orca shows a saved model that the workspace no longer lists. It remains the host's default.
  const unlisted = !model && defaultId && currentId === defaultId ? defaultId : undefined
  const rows = unlisted ? [...catalog.models, { id: unlisted, label: unlisted }] : catalog.models
  const levels = model?.efforts ?? []
  const effort = [draft.effort, catalog.defaultEffort, model?.defaultEffort]
    .find((value) => value && levels.some((level) => level.value === value))
  const options: HandoffOptions = {
    ...(model && (draft.model || draft.effort) ? { model: model.id } : {}),
    ...(draft.effort && draft.effort === effort ? { effort } : {}),
  }
  return { rows, model, unlisted, effort, options }
}

/** Agents that run the same CLI (Orca: the same expectedProcess). */
const SAME_PROCESS: Readonly<Record<string, string>> = {
  'claude-agent-teams': 'claude',
  opencode2: 'opencode'
}

function expectedProcess(agent: string): string {
  return SAME_PROCESS[agent] ?? agent
}

export function isContinuationAgentAllowed(
  agent: string,
  sourceAgent: string | null | undefined,
  avoidSourceAgent = false
): boolean {
  // Launch modes of the same CLI still share its usage limit.
  return !avoidSourceAgent || !sourceAgent || expectedProcess(agent) !== expectedProcess(sourceAgent)
}

export function chooseInitialContinuationAgent(args: {
  availableAgents: string[]
  automaticAgents: readonly string[]
  sourceAgent: string | null
  defaultAgent: unknown
}): string | null {
  if (args.sourceAgent && args.availableAgents.includes(args.sourceAgent)) {
    return args.sourceAgent
  }
  if (typeof args.defaultAgent === 'string' && args.availableAgents.includes(args.defaultAgent)) {
    return args.defaultAgent
  }
  return args.automaticAgents[0] ?? null
}
