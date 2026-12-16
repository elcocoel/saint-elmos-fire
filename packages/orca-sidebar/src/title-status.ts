// The card's title-row status slot, as Orca 1.4.310 rolls it up (worktree-card-title-status.tsx, the provider) and draws
// it (worktree-card-title-status-row.tsx): its loud pills, its time and that time's tone, the live-work mark and the
// moon (Minimal cards), and whether the card reads as unread. Orca's own slot code decides (lift/: the slot signal, the
// agent signals, the lineage summary record, the acknowledgement rule); this file is the glue Orca's window keeps in
// hooks over its store, fed from the shipped reads, each step citing the lines it stands for. Window state no read
// carries is named in TITLE_STATUS_GAPS and held at the value a fresh window starts with.
import type { Worktree } from '../lift/src/shared/worktree/types'
import type { DashboardAgentRow } from '../lift/src/renderer/src/components/dashboard/rows/dashboard-agent-row'
import { buildAgentRowLineageTree } from '../lift/src/renderer/src/components/dashboard/rows/agent-row-lineage-model'
import { buildSlotAgentSignals, type SlotAgentSignals } from '../lift/src/renderer/src/components/sidebar/workspace-card/slots/worktree-card-slot-agent-signals'
import {
  slotExceptionsFor,
  titleRowSlot,
  titleRowUnread,
  type SlotException,
  type SlotLineSignal
} from '../lift/src/renderer/src/components/sidebar/workspace-card/slots/worktree-card-slot-signal'
import {
  fromLineageSlotRecord,
  mergeRecord,
  toLineageSlotRecord
} from '../lift/src/renderer/src/components/sidebar/workspace-card/slots/worktree-card-slot-summary'
import { isAgentSubjectUnread } from '../lift/src/renderer/src/attention/agent-attention-acknowledgement'
import { lineageIdentities, type WorktreeLineageSource } from '../lift/src/shared/sidebar-list/worktree-lineage-range'
import { getWorktreeIdFromHostIdentity } from '../lift/src/shared/worktree/host-qualified-identity'
import { formatShortTimeAgo } from '../lift/src/shared/time-format/short-time-ago'

export const TITLE_STATUS_GAPS = [
  "card slot: live unread markers (terminal bells, chat completion panes) and the user's own unread marks are window state: a workspace's unread flag stands for itself",
  'card slot: held browser prompts, ephemeral VM state and sleeping mail (Minimal cards) are window state: none',
  "card slot: the window's live activity stamps are not read: a workspace's time is its worktree.list lastActivityAt"
] as const

/** What the window holds for every workspace, read once per plan. */
export type SlotWindow = {
  now: number
  /** ui.get acknowledgedAgentsByPaneKey: when each agent's turn was last read. */
  acks: Readonly<Record<string, number>>
  rows(worktreeId: string): readonly DashboardAgentRow[]
  worktree(worktreeId: string): Worktree | undefined
  /** worktree.ps sidebarStatus: the host's own sidebar dot for the workspace (runtime-worktree-contracts.ts:144-145). */
  sidebarStatus(worktreeId: string): string | undefined
  sleeping(worktreeId: string): boolean
}

/** The card controller's fields the provider reads (use-worktree-card-controller.ts, card-facts.ts builds them). */
export type SlotCard = {
  worktree: Worktree
  newCardStyle: boolean
  newCardStyleV2: boolean
  showStatus: boolean
  /** cardDetails.inlineAgents (use-worktree-card-secondary-details.ts:86). */
  showInlineAgentList: boolean
  agentActivityDisplayMode: string
  lineageCollapsed: boolean
  showLineageChildChip: boolean
  lineageDescendants: WorktreeLineageSource | undefined
  lineageChildIds: readonly string[]
}

/** The slot's facts: `items` in the order the row draws them, `time` the time text (null when the slot draws none). */
export type TitleStatusFacts = { items: string[]; time: string | null }

const unreadOf = (window: SlotWindow, agents: readonly DashboardAgentRow[]): boolean[] => {
  // worktree-card-agent-ack-inputs.ts selectAgentRowsUnread over readAgentRowTurnRecords (dashboard-row-bucket.ts:25-30).
  const liveTurns = new Map(agents.map((agent) => [agent.paneKey, agent.entry]))
  return agents.map((agent) => isAgentSubjectUnread({ liveTurns, acknowledgedTurnStartedAt: { ...window.acks } }, agent.paneKey))
}

const TARGET_KINDS = new Set(['needs', 'failed', 'unread', 'working']) // worktree-card-slot-targets.ts:48

/** One workspace's own slot (worktree-card-slot-rollup.ts ownSlot, :58-120): its agents' targets and its unread flag. */
function ownSlot(window: SlotWindow, worktreeId: string) {
  const worktree = window.worktree(worktreeId)
  const agents = window.rows(worktreeId)
  const signals = buildSlotAgentSignals(agents, unreadOf(window, agents))
  // slotTargetsFromAgentLines (worktree-card-slot-targets.ts:50-71): the signal of each line of a target kind.
  const targets: SlotLineSignal[] = signals.lines.flatMap((line) => (TARGET_KINDS.has(line.signal.kind) ? [line.signal] : []))
  if (worktree?.isUnread) targets.push({ kind: 'unread', at: worktree.lastActivityAt || null }) // workspaceUnreadTarget
  const at = Math.max(worktree?.lastActivityAt ?? 0, ...agents.map((agent) => agent.entry.stateStartedAt))
  return { record: toLineageSlotRecord(slotExceptionsFor(targets)), latestAt: at > 0 ? at : null }
}

/** useLineageSlotSummary (worktree-card-slot-rollup.ts:151-221): the collapsed descendants' exceptions and latest time. */
function lineageSummary(window: SlotWindow, source: WorktreeLineageSource | undefined, collapsed: boolean) {
  if (!source || source.length === 0) return { exceptions: [] as SlotException[], latestAt: null }
  const record = toLineageSlotRecord([])
  let latestAt = 0
  for (const identity of lineageIdentities(source)) {
    const slot = ownSlot(window, getWorktreeIdFromHostIdentity(identity))
    mergeRecord(record, slot.record)
    latestAt = Math.max(latestAt, slot.latestAt ?? 0)
  }
  return { exceptions: collapsed ? fromLineageSlotRecord(record) : [], latestAt: latestAt || null }
}

/** The slot for one card, or null where Orca draws none (no provider outside a new-style card:
 *  worktree-card-surface.tsx:74-79, useWorktreeCardTitleStatus returns null). */
export function titleStatusFacts(card: SlotCard, window: SlotWindow): TitleStatusFacts | null {
  if (!card.newCardStyle) return null
  const { worktree } = card
  const v2 = card.newCardStyleV2
  // :150 the card's inline rows are fetched for every new-style card (use-worktree-card-secondary-details.ts:87-91).
  const agents = window.rows(worktree.id)
  const signals: SlotAgentSignals = buildSlotAgentSignals(agents, unreadOf(window, agents), buildAgentRowLineageTree([...agents]))
  const offline = false // a local workspace on a connected host (isRuntimeDisconnected, isSshDisconnected)
  // :190-203 a fresh window: no compact list expanded, no send target being picked.
  const canFoldBehindSummary =
    card.showInlineAgentList && signals.rootCount > 0 && card.agentActivityDisplayMode === 'compact' && (signals.rootCount > 1 || v2)
  const linesShown = card.showInlineAgentList && signals.rootCount > 0 && !canFoldBehindSummary
  const lineage = lineageSummary(window, card.lineageDescendants, card.lineageCollapsed)
  // :210-213 selectWorkspaceLastActivityAt with no live stamps: the row's own lastActivityAt.
  const lastActivityAt = worktree.lastActivityAt > 0 ? worktree.lastActivityAt : null
  // :222-238 createWorkspaceUnreadSelector: with no live markers, an unread workspace is one workspace-level target.
  const workspaceUnread = worktree.isUnread === true
  const slot = titleRowSlot({
    offline,
    lines: signals.allSignals,
    collapsedLineage: lineage.exceptions,
    workspaceUnread: workspaceUnread ? { manual: false } : null,
    ownLinesShown: linesShown,
    lastActivityAt,
    lineageLatestAt: lineage.latestAt
  })
  const exceptions = slot.kind === 'status' ? slot.exceptions : []
  const at = slot.kind === 'status' ? slot.at : null
  const unread = titleRowUnread({ lines: signals.allSignals, collapsedLineage: lineage.exceptions, workspaceUnread })
  // :296-345 v2's own status and its live-work roll-up; ps's sidebarStatus is the host's selectWorktreeActivityStatus.
  const trackOwn = v2 && card.showStatus
  const rollUpLineage = trackOwn && card.lineageCollapsed
  const rollUpChildren = rollUpLineage && !card.showLineageChildChip
  const own = trackOwn ? (window.sidebarStatus(worktree.id) ?? 'inactive') : 'inactive'
  const childStatuses = rollUpChildren ? card.lineageChildIds.map((id) => window.sidebarStatus(id) ?? 'inactive') : []
  const childWorking = childStatuses.includes('working')
  const childMonitoring = !childWorking && childStatuses.includes('monitoring')
  const all = signals.allSignals
  const ownWorking = trackOwn && (own === 'working' || all.some((s) => s.kind === 'working' && !s.monitoring))
  const ownMonitoring = trackOwn && (own === 'monitoring' || all.some((s) => s.kind === 'working'))
  const liveWork =
    ownWorking || childWorking || (rollUpLineage && lineage.exceptions.some((s) => s.kind === 'working' && !s.monitoring))
      ? 'working'
      : ownMonitoring || childMonitoring || (rollUpLineage && lineage.exceptions.some((s) => s.kind === 'working'))
        ? 'monitoring'
        : null
  const ownAttention = !trackOwn
    ? null
    : own === 'permission' && !all.some((s) => s.kind === 'needs')
      ? 'needs'
      : own === 'failed' && !all.some((s) => s.kind === 'failed')
        ? 'failed'
        : null
  const pills = exceptions.flatMap((e) => (e.kind === 'needs' ? [`needs:${e.count}`] : e.kind === 'failed' ? ['failed'] : []))
  const tone = exceptions.some((e) => e.kind === 'unread') ? 'unread' : exceptions.some((e) => e.kind === 'working') ? 'working' : null
  const time = at === null ? '' : formatShortTimeAgo(at, window.now)
  const items: string[] = []
  if (unread) items.push('unread')
  // worktree-card-title-status-row.tsx:40-51 the classic and PR-focused cards: pills, then the time.
  if (!v2) {
    items.push(...pills)
    if (tone) items.push(`tone:${tone}`)
    return { items, time }
  }
  // :52-152 Minimal: the own pill around the pills, the moon when quiet, the live-work mark in the time slot.
  const ownPill = ownAttention === null || exceptions.some((e) => e.kind === ownAttention) ? null : ownAttention
  const loud = ownAttention !== null || exceptions.some((e) => e.kind === 'needs' || e.kind === 'failed')
  if (card.showStatus) {
    if (ownPill === 'needs') items.push('needs:1')
    items.push(...pills)
    if (ownPill === 'failed') items.push('failed')
    if (!loud && liveWork === null && window.sleeping(worktree.id)) items.push('sleeping')
  }
  if (card.showStatus && !loud && liveWork !== null) {
    items.push(liveWork)
    return { items, time: null }
  }
  if (tone) items.push(`tone:${tone}`)
  return { items, time }
}
