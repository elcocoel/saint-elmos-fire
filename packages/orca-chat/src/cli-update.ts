// Fire's bridge to Orca's CLI update section: the quiet rows at the top of a model list naming models the user's own
// agent CLI is too old to offer, with Update, Copy or Open. The data and its rules are Orca's own code, copied in lift/
// (Orca 1.4.309: agentCliManualUpdate, compareAppVersions, the model search, agentCliProductName); where Orca keeps a
// step inside a component or a hook it is ported here, line for line:
//   src/renderer/src/components/native-chat/session/options/controls/NativeChatModelCliUpdatePrompt.tsx
//     (resolveModelCliUpdatePrompt :28-61; the section's action, heading and button words :76-138)
//   src/renderer/src/components/native-chat/host-access/native-chat-cli-update.ts (sessionOptionsCliUpdateFromView
//     :50-72)
//   src/renderer/src/components/agent-cli-update/AgentCliUpdateFailedDialog.tsx (the failure's words :38-87)
//   src/renderer/src/components/native-chat/pane/ownership/use-structured-agent-session-host-label.ts (this computer :34)
// MIT License, Copyright (c) 2026 Lovecast Inc. (lift/LICENSE)
// Changes: Orca's view carries start/openFailure closures; Fire's page owns the actions (the user's own window
// command), so the view here is data. The failure's rich text is given as plain parts. Orca's English only.
import { translate } from '@/i18n/i18n'
import { agentCliProductName } from '@/components/agent-cli-update/agent-cli-product-name'
import { compareAppVersions } from '../lift/src/shared/app-lifecycle/identity/app-version'
import {
  agentCliManualUpdate,
  isAgentCliUpdateAgent,
  type AgentCliChannelLag,
  type AgentCliManualUpdate,
  type AgentCliModelRequirement,
  type AgentCliUpdate,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult
} from '../lift/src/shared/agent-launch/installation/agent-cli-update'
import {
  nativeChatModelSearchMatcher,
  nativeChatModelSearchText
} from '../lift/src/shared/native-chat/input/session-options/native-chat-model-search'

export { agentCliManualUpdate, agentCliProductName, isAgentCliUpdateAgent }
export type {
  AgentCliChannelLag,
  AgentCliManualUpdate,
  AgentCliModelRequirement,
  AgentCliUpdate,
  AgentCliUpdateAgent,
  AgentCliUpdateCheckResult
}

/** Orca's run of an update on the host, as its store keeps it. */
export type CliUpdateRun = {
  phase: 'queued' | 'running' | 'failed' | 'done'
  output?: string
  command?: string
}

/** Orca's AgentCliUpdateView without its closures: one agent's check answer and its run. */
export type CliUpdateView = {
  update: AgentCliUpdate | null
  channelLag: AgentCliChannelLag | null
  run: CliUpdateRun | null
}

/** Orca's SessionOptionsCliUpdate without start/openFailure. */
export type SessionCliUpdate = {
  agent: AgentCliUpdateAgent
  models: readonly AgentCliModelRequirement[]
  runnable: boolean
  manual?: AgentCliManualUpdate | null
  channelLag?: AgentCliChannelLag | null
  phase: 'idle' | 'running' | 'failed'
}

export type ResolvedModelCliUpdatePrompt = {
  kind: 'update' | 'channel-lag'
  models: readonly AgentCliModelRequirement[]
  requiredVersion: string
  channelLatestVersion?: string
  switchCommand?: string
}

/** One agent's part of an agentCliUpdate.check answer. */
export function cliUpdateViewFor(
  answer: AgentCliUpdateCheckResult | null | undefined,
  agent: string,
  run: CliUpdateRun | null = null
): CliUpdateView | null {
  if (!isAgentCliUpdateAgent(agent)) {
    return null
  }
  return {
    update: answer?.updates.find((row) => row.agent === agent) ?? null,
    channelLag: answer?.channelLags?.find((row) => row.agent === agent) ?? null,
    run
  }
}

// sessionOptionsCliUpdateFromView (native-chat-cli-update.ts:50-72).
export function sessionCliUpdateFromView(cliUpdate: CliUpdateView | null): SessionCliUpdate | undefined {
  if (!cliUpdate) {
    return undefined
  }
  const { update, run } = cliUpdate
  const channelLag = cliUpdate.channelLag?.models.length ? cliUpdate.channelLag : null
  const models = update?.models ?? []
  const agent = (models.length ? update?.agent : undefined) ?? channelLag?.agent
  return agent
    ? {
        agent,
        models,
        runnable: update?.runnable === true,
        manual: update ? agentCliManualUpdate(update) : null,
        ...(channelLag ? { channelLag } : {}),
        phase: run?.phase === 'queued' ? 'running' : run?.phase === 'running' || run?.phase === 'failed' ? run.phase : 'idle'
      }
    : undefined
}

// resolveModelCliUpdatePrompt (NativeChatModelCliUpdatePrompt.tsx:28-61).
/** Resolves unlisted required model(s) matching `query` for the in-list section, or null when none match. */
export function resolveModelCliUpdatePrompt(
  cliUpdate: SessionCliUpdate | undefined,
  listedIds: ReadonlySet<string>,
  query: string
): ResolvedModelCliUpdatePrompt | null {
  if (!cliUpdate) {
    return null
  }
  const match = nativeChatModelSearchMatcher(query)
  const pick = (list: readonly AgentCliModelRequirement[]) =>
    list.filter(
      (m) => !listedIds.has(m.id) && (!match || match(nativeChatModelSearchText([m.id, m.name])))
    )
  const max = (list: readonly AgentCliModelRequirement[]) =>
    list.reduce(
      (a, b) => (compareAppVersions(b.minVersion, a) > 0 ? b.minVersion : a),
      list[0].minVersion
    )
  const reachable = pick(cliUpdate.models)
  if (reachable.length > 0) {
    return { kind: 'update', models: reachable, requiredVersion: max(reachable) }
  }
  const lag = cliUpdate.channelLag
  const lagged = lag ? pick(lag.models) : []
  return lag && lagged.length > 0
    ? {
        kind: 'channel-lag',
        models: lagged,
        requiredVersion: max(lagged),
        channelLatestVersion: lag.channelLatestVersion,
        ...(lag.switchCommand ? { switchCommand: lag.switchCommand } : {})
      }
    : null
}

/** What the section shows and what its one button does (NativeChatModelCliUpdatePrompt.tsx:76-138). */
export type CliUpdatePromptView = {
  agent: AgentCliUpdateAgent
  heading: string
  /** 'copy' copies `copy`; 'open' opens `url`; 'run' asks the host to run the update; null: no button. */
  action: 'copy' | 'open' | 'run' | null
  actionLabel: string
  copy: string | null
  url: string | null
  /** The run is under way: the button waits. */
  busy: boolean
  /** The run failed: the failure's own button sits after Retry. */
  failed: boolean
  failedLabel: string
  failedTooltip: string
  models: readonly AgentCliModelRequirement[]
}

export function cliUpdatePromptView(
  match: ResolvedModelCliUpdatePrompt,
  cliUpdate: SessionCliUpdate,
  copied = false
): CliUpdatePromptView {
  const t = translate
  const product = agentCliProductName(cliUpdate.agent, t, 'short')
  const lag = match.kind === 'channel-lag'
  const version = match.requiredVersion
  const manual = !lag && !cliUpdate.runnable ? cliUpdate.manual : null
  const copyCmd = lag ? match.switchCommand : manual && 'command' in manual ? manual.command : null
  const openUrl = manual && 'url' in manual ? manual.url : null
  const failed = cliUpdate.phase === 'failed'
  const running = cliUpdate.phase === 'running'
  const runnable = !copyCmd && !openUrl && !lag && cliUpdate.runnable
  const switchTarget = match.switchCommand?.trim().split(/\s+/).at(-1) ?? ''
  const heading = lag
    ? match.switchCommand
      ? t('agentCliUpdate.modelSectionSwitchTarget', 'Switch to {{target}}', {
          target: switchTarget
        })
      : t(
          'agentCliUpdate.modelSectionChannelLag',
          'Requires {{product}} {{version}}+ (channel v{{latest}})',
          { product, version, latest: match.channelLatestVersion ?? '' }
        )
    : t('agentCliUpdate.modelSectionRequires', 'Requires {{product}} {{version}}+', {
        product,
        version
      })
  const actionLabel = copyCmd
    ? copied
      ? t('agentCliUpdate.copied', 'Copied')
      : t('agentCliUpdate.copyCommand', 'Copy')
    : openUrl
      ? t('agentCliUpdate.open', 'Open')
      : failed
        ? t('agentCliUpdate.retry', 'Retry')
        : running
          ? t('agentCliUpdate.updating', 'Updating…')
          : t('agentCliUpdate.update', 'Update')
  return {
    agent: cliUpdate.agent,
    heading,
    action: copyCmd ? 'copy' : openUrl ? 'open' : runnable ? 'run' : null,
    actionLabel,
    copy: copyCmd ?? null,
    url: openUrl,
    busy: runnable && running,
    failed: runnable && failed,
    failedLabel: t('agentCliUpdate.failedChipLabel', 'Update failed: view error'),
    failedTooltip: t('agentCliUpdate.failedChipTooltip', 'Update failed. Click to see details.'),
    models: match.models
  }
}

/** The failure's words (AgentCliUpdateFailedDialog.tsx:38-87), its rich text as plain parts. */
export function cliUpdateFailure(
  agent: AgentCliUpdateAgent,
  run: CliUpdateRun,
  update: AgentCliUpdate | null
): { title: string; description: string; command: string | null; error: string; tryAgain: string } {
  const t = translate
  const product = agentCliProductName(agent, t)
  const host = t('components.native-chat.receipt.thisComputer', 'this computer')
  // Trans fills the template's <code>/<strong> with markup; Fire keeps the words: the tags go before the values
  // are filled, so a command is never cut.
  const words = (key: string, fallback: string, values: Record<string, string>) =>
    translate(key, fallback)
      .replace(/<\/?(code|strong)>/g, '')
      .replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (whole, name: string) => values[name] ?? whole)
  const description =
    run.command && update
      ? words(
          'agentCliUpdate.failedDescription',
          'Orca ran <code>{{command}}</code> on <strong>{{host}}</strong> to update your {{product}} from <strong>{{installedVersion}}</strong> to <strong>{{latestVersion}}</strong>, and it failed.',
          { command: run.command, host, product, installedVersion: update.installedVersion, latestVersion: update.latestVersion }
        )
      : words(
          'agentCliUpdate.failedDescriptionNoCommand',
          "Orca couldn't update your {{product}} on <strong>{{host}}</strong>.",
          { product, host }
        )
  return {
    title: t('agentCliUpdate.failedTitle', "Couldn't update {{product}}", { product }),
    description,
    command: run.command ?? null,
    error: run.output || t('agentCliUpdate.noOutput', 'The command printed nothing.'),
    tryAgain: t('agentCliUpdate.tryAgain', 'Try again')
  }
}
