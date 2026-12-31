// Fire's bridge to Orca's worker chip. What the chip, its panel and the workers' approval cards say and in which
// order is Orca's own code, copied in lift/ (Orca 1.4.309); this file only feeds it what the engine hands the page
// (the chat's worker dock snapshot, its workers' approvals, its background tasks) and gathers what Fire draws.
// Where Orca keeps the composing step inside a React component, it is ported here, line for line:
//   src/renderer/src/components/native-chat/tools/tasks/NativeChatStructuredSessionStatus.tsx
//     (workerDockRowSettled :41-47, withCurrentLifecycle :287-311, approvalLabels :315-317, the needs-you and
//      unavailable rows :91-132, the owner gate :133-152)
//   src/renderer/src/components/native-chat/tools/tasks/NativeChatBackgroundTasksStatus.tsx
//     (providerRowState :24-43, workerChildren :45-47, countIdentities, providerRows, rows, identities :124-200)
//   src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRoster.tsx (the chip :92-112, :218-224, :260-274)
//   src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockElsewhereRows.tsx (:11-81)
//   src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRow.tsx (workerDockRowTitle :42-44, the
//     row's words :108-145, workerDockBadge :46-61)
//   src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRowAction.tsx (which action a row offers, :66-74;
//     its names :93-111)
//   src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockHeadActions.tsx (labels :20-30, :78-123)
//   src/renderer/src/components/native-chat/subagents/use-structured-native-chat-subagents.tsx (hasWork :41-46)
//   src/renderer/src/components/native-chat/worker-approvals/native-chat-worker-approval-feed.ts (pinned :53-54)
//   src/renderer/src/components/native-chat/worker-approvals/NativeChatWorkerApprovals.tsx (open order :118-124, the
//     stack's words :240-306, the owner's Deny reason :42, the answer :134-142)
// MIT License, Copyright (c) 2026 Lovecast Inc. (lift/LICENSE)
// Changes: Orca's components hold these steps in hooks; here they are plain functions of one input, so the page and
// the gate's parity test (tests/dock-parity.test.ts) run the same code. Orca's English only (lift's i18n shim).
import { translate } from '@/i18n/i18n'
import {
  compareWorkerDockEntries,
  workerDockClearable,
  type WorkerDockElsewhereEntry,
  type WorkerDockSnapshot
} from '../lift/src/shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from '@/components/native-chat/tools/tasks/dock/WorkerDockRow'
import { workerDockChip, workerDockSummary } from '@/components/native-chat/tools/tasks/dock/worker-dock-summary'
import {
  workerDockAgentGroupLabel,
  workerDockEmptyCopy,
  workerDockIsAgentKind,
  workerDockIsSubagentKind,
  workerDockKindLabel,
  workerDockRegionLabel,
  workerDockSpokenTitle,
  workerDockStateLabel,
  workerDockWorkerCount
} from '@/components/native-chat/tools/tasks/dock/worker-dock-labels'
import { compareWorkerDockCardRows, workerDockGlyph, type WorkerDockGlyph } from '@/components/native-chat/tools/tasks/dock/worker-dock-card-order'
import {
  workerDockClearNamesWorkers,
  workerDockStopAllScope,
  workerDockTopRow,
  type WorkerDockIdentity
} from '@/components/native-chat/tools/tasks/dock/worker-dock-groups'
import { workerDockCanStop } from '@/components/native-chat/tools/tasks/dock/worker-dock-stop-check'
import { structuredSessionBackgroundTaskGroups } from '@/components/native-chat/tools/tasks/background-task-roster'
import { agentChildRowDetailText, agentChildRowName } from '@/components/agent/status/agent-child-row-text'
import { workerApprovalCard, workerApprovalLapsesAt } from '@/components/native-chat/worker-approvals/worker-approval-card-model'
import { commandDetailTupleOf } from '../lift/src/shared/agent-session/background-tasks/agent-session-command-details'
import { backgroundTaskRowStopId } from '../lift/src/shared/agent-status/presentation/background-tasks/background-task-roster'
import type { AgentChildRowModel } from '../lift/src/shared/agent-status/presentation/agent-child-row-model'
import type { AgentSessionBackgroundTaskState } from '../lift/src/shared/agent-session/background-tasks/agent-session-background-task-wire'
import {
  structuredSessionBackgroundTasksView,
  type StructuredSessionBackgroundTasksView
} from '../lift/src/shared/agent-session/view/structured-session-background-tasks-view'
import { structuredSessionForegroundCommands } from '../lift/src/shared/agent-session/view/structured-session-foreground-commands'
import { runningStructuredAgentSessionTurnId } from '../lift/src/shared/agent-session/view/structured-agent-session-live-turn'
import type { AgentJournalRenderItem } from '../lift/src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../lift/src/shared/agent-session/agent-session-wire'
import { formatShortTimeAgo } from '../lift/src/shared/time-format/short-time-ago'
import { progressNoteClock, progressNoteTime } from '../lift/src/shared/orchestration/progress-note-age'
import type { OrchestrationWorkerApprovalEntry } from '../lift/src/shared/orchestration/orchestration-crew'
import { formatAgentTypeLabel } from '../lift/src/shared/agent-status/presentation/agent-type-label'
import { workerActivityBadgeLabel, workerDockActivityBadge } from '../lift/src/shared/orchestration/workers/worker-activity-badge'
import { workerApprovalTimeLeft } from '../lift/src/shared/orchestration/approvals/worker-approval-time-left'

const t = translate

export type { WorkerDockGlyph, WorkerDockRowView, WorkerDockSnapshot, WorkerDockElsewhereEntry, OrchestrationWorkerApprovalEntry }
export type WorkerApprovalEntry = OrchestrationWorkerApprovalEntry

/** What the engine hands the page for one chat. */
export type DockInput = Readonly<{
  sessionId: string
  /** The chat's worker dock, as `orchestration.workerDockSubscribe` last sent it (current only, with rows). */
  dock: WorkerDockSnapshot | null
  /** The dock stream is open: false once it dropped, until it opens again (Orca's feed.available). */
  dockLive: boolean
  /** The chat's workers' approvals, as `orchestration.workerApprovalsSubscribe` last completed them. */
  approvals: readonly WorkerApprovalEntry[]
  /** The chat's background tasks, from its journal. */
  backgroundTasks: AgentSessionBackgroundTaskState | null
  /** The chat's journal items (Orca's own, as the engine passes them) and its latest turn: which turn runs now, and
   *  which listed commands are that turn's foreground (use-structured-agent-session-transport-state.ts :36-82). */
  items: readonly AgentJournalRenderItem[]
  latestTurn?: AgentSessionLatestTurn | null
  now: number
}>

// ---- NativeChatStructuredSessionStatus.tsx ----------------------------------------------------------------------

/** An exited worker whose dispatch is still open is not settled: with the feed away it has no Stop. */
function workerDockRowSettled(row: { state: string; settlement: string | null }): boolean {
  return row.state === 'failed' || row.state === 'saving' || (row.state === 'unexpected' && Boolean(row.settlement))
}

/** The identity is the current lifecycle; a cached detail can lag it. */
function withCurrentLifecycle(
  detail: WorkerDockRowView,
  current: WorkerDockSnapshot['identities'][number] | undefined
): WorkerDockRowView {
  if (
    !current ||
    current.dispatchId !== detail.dispatchId ||
    (current.state === detail.state &&
      current.settlement === detail.settlement &&
      current.changedAt === detail.changedAt &&
      current.ownerActionsAvailable === detail.ownerActionsAvailable)
  ) {
    return detail
  }
  return {
    ...detail,
    state: current.state,
    changedAt: current.changedAt,
    settlement: current.settlement,
    ownerActionsAvailable: current.ownerActionsAvailable
  }
}

/** An open approval labels a worker as waiting on you only while it is unsettled and not already stopping. */
function approvalLabels(row: { state: WorkerDockRowView['state'] }, settled: boolean): boolean {
  return !settled && row.state !== 'stopping'
}

/** An answered prompt goes straight to its transcript place (native-chat-worker-approval-feed.ts pinned). */
export function pinnedApproval({ approval }: WorkerApprovalEntry): boolean {
  return approval.state === 'open' || approval.outcome?.by === 'terminal-only'
}

/** The pinned approvals still shown at `now`: an open one leaves once its countdown lapses (useNativeChatPinnedWorkerApprovals). */
export function shownApprovals(approvals: readonly WorkerApprovalEntry[], now: number): WorkerApprovalEntry[] {
  return approvals.filter(pinnedApproval).filter(({ approval }) => workerApprovalLapsesAt(approval) > now)
}

// ---- NativeChatBackgroundTasksStatus.tsx --------------------------------------------------------------------------

/** A provider row's dock state, one projection for its row and the chip's count alike. */
function providerRowState(row: AgentChildRowModel): WorkerDockRowView['state'] {
  switch (row.displayState) {
    case 'failed':
      return 'failed'
    case 'interrupted':
      return 'unexpected'
    case 'idle':
    case 'done':
      return 'idle'
    case 'unverifiable':
      return 'unavailable'
    case 'waiting':
    case 'blocked':
      return 'coordinator'
    case 'monitoring':
    case 'working':
      return 'running'
  }
}

/** Fire: a row's state in the words and lights every list of others' work shares (@elmo/transcript work-of-others.ts).
 *  Orca's dock states fold these together (a finished subagent and an idle one are both 'idle'). */
export type DockWork = 'working' | 'done' | 'failed' | 'waiting' | 'idle' | 'stopped' | 'coordinator' | 'unverifiable'

function providerWork(row: AgentChildRowModel, listed: boolean): DockWork {
  switch (row.displayState) {
    case 'working':
    case 'monitoring':
      return 'working'
    case 'interrupted':
      return 'stopped'
    case 'idle':
      return row.kind === 'agent' ? 'idle' : 'stopped'
    case 'blocked':
      // A listed child that is blocked needs the user; a background task's own 'blocked' is Orca's word for failed.
      return listed ? 'waiting' : 'failed'
    default:
      return row.displayState
  }
}

function workerWork(row: WorkerDockRowView): DockWork {
  if (row.retired) return 'done'
  switch (row.state) {
    case 'starting':
    case 'running':
    case 'saving':
    case 'stopping':
      return 'working'
    case 'failed':
    case 'unexpected':
      return 'failed'
    case 'needs-you':
      return 'waiting'
    case 'waiting':
    case 'coordinator':
      return 'coordinator'
    case 'idle':
      return 'idle'
    default:
      return 'unverifiable'
  }
}

type RowView = WorkerDockRowView & { work?: DockWork }

function workerChildren(row: AgentChildRowModel): AgentChildRowModel[] {
  return [row, ...row.owned.flatMap(workerChildren)]
}

/** The chat's whole roster, as Orca's chip and panel are given it. */
export type DockRoster = {
  /** The chip shows (use-structured-native-chat-subagents.tsx hasWork). */
  hasWork: boolean
  background: StructuredSessionBackgroundTasksView
  identities: WorkerDockIdentity[]
  countIdentities: { id: string; state: WorkerDockRowView['state']; kind?: string }[]
  rows: Map<string, RowView>
  incomplete: boolean
  unavailable: boolean
  elsewhere: readonly WorkerDockElsewhereEntry[]
  party: string
}

export function dockRoster(input: DockInput): DockRoster {
  const source = { items: input.items, latestTurn: input.latestTurn }
  const background = structuredSessionBackgroundTasksView(
    input.backgroundTasks,
    runningStructuredAgentSessionTurnId(source),
    structuredSessionForegroundCommands(input.backgroundTasks, source)
  )
  const party = `orca_session_id:${input.sessionId}`
  const available = input.dockLive && input.dock !== null && !input.dock.unavailable
  const approvals = shownApprovals(input.approvals, input.now)
  const openApprovals = new Map(
    approvals.filter((entry) => entry.approval.state === 'open').map((entry) => [entry.approval.worker.dispatchId, entry])
  )
  const identityById = new Map((input.dock?.identities ?? []).map((row) => [row.id, row]))
  const workerRows = new Map(
    (input.dock?.rows ?? []).map((detail): [string, WorkerDockRowView] => {
      const row = withCurrentLifecycle(detail, identityById.get(detail.id))
      const settled = workerDockRowSettled(row)
      const prompt = approvalLabels(row, settled) ? openApprovals.get(row.dispatchId) : undefined
      return [
        detail.id,
        !available && !settled
          ? { ...row, state: 'unavailable', changedAt: null, stoppable: false }
          : prompt
            ? { ...row, state: 'needs-you', changedAt: Date.parse(prompt.askedAt ?? prompt.at), question: prompt.approval.summary.title }
            : row
      ]
    })
  )
  const workerIdentities = (input.dock?.identities ?? []).map((row) => {
    const settled = workerDockRowSettled(row)
    const prompt = approvalLabels(row, settled) ? openApprovals.get(row.dispatchId) : undefined
    return !available && !settled
      ? { ...row, state: 'unavailable' as const, changedAt: null }
      : prompt
        ? { ...row, state: 'needs-you' as const, changedAt: Date.parse(prompt.askedAt ?? prompt.at) }
        : row
  })
  // Fire's engine is this machine's own Orca client (Orca's target 'local'): owner actions are as the host says.
  const groups = structuredSessionBackgroundTaskGroups(background.tasks, background.settledTasks, background.children, undefined)
  const countIdentities = [
    ...workerIdentities,
    ...groups.flatMap((group) =>
      group.tasks.flatMap(({ row }) => workerChildren(row)).map((row) => ({ id: `${row.kind}:${row.id}`, kind: row.kind, state: providerRowState(row) }))
    )
  ]
  const views = new Map(background.children?.map((view) => [view.id, view]))
  const providerRows = groups.flatMap((group) =>
    group.tasks
      .flatMap(({ row }) => workerChildren(row))
      .map((row): RowView => {
        const view = views.get(row.id)
        const state = providerRowState(row)
        return {
          id: JSON.stringify([
            input.sessionId,
            row.kind,
            view ? `${row.id}:${view.invocation.invocationId}:${view.invocation.generation}` : row.id
          ]),
          dispatchId: row.id,
          source: input.sessionId,
          kind: row.kind,
          name: view?.name ?? row.agentType ?? workerDockKindLabel(t, row.kind),
          title: view?.description ?? agentChildRowName(row) ?? agentChildRowDetailText(row, input.now),
          model: row.model ?? null,
          state,
          work: providerWork(row, view !== undefined),
          changedAt: view?.settledAt ?? row.firstObservedAt ?? null,
          startedAt: row.firstObservedAt || null,
          reason: state === 'failed' || state === 'unexpected' ? (view?.lastMessage ?? null) : null,
          settlement: null,
          resultId: null,
          stoppable: backgroundTaskRowStopId(row, background.supportsStop) !== null,
          providerId: row.providerId,
          ...(view && row.kind === 'command' ? { commandDetail: commandDetailTupleOf(view) } : {}),
          ownerActionsAvailable: true
        }
      })
  )
  const rows = new Map<string, RowView>([...workerRows, ...providerRows.map((row) => [row.id, row] as const)])
  const identities = [...workerIdentities, ...providerRows].sort(compareWorkerDockEntries)
  const hasWork = Boolean(
    background.workerDock?.open || background.tasks.length || background.children?.length || background.incomplete
  )
  return {
    hasWork,
    background,
    identities,
    countIdentities,
    rows,
    incomplete: background.incomplete,
    unavailable: !available,
    // Other chats rows are read-only counts; with the feed lost they could be stale, so none show.
    elsewhere: available ? (input.dock?.elsewhere ?? []) : [],
    party
  }
}

// ---- WorkerDockGroupedOrder (worker-dock-groups.ts, without the held order) --------------------------------------

function kindOf(row: WorkerDockIdentity, rows: ReadonlyMap<string, WorkerDockRowView>): string {
  return row.kind ?? rows.get(row.id)?.kind ?? 'worker'
}

/** useWorkerDockGroupedOrder's `sorted`: agents first, then background commands, each in the card's order. */
export function groupedOrder(identities: readonly WorkerDockIdentity[], rows: ReadonlyMap<string, WorkerDockRowView>) {
  const isCommand = (row: WorkerDockIdentity) => !workerDockIsAgentKind(kindOf(row, rows))
  const sorted = [...identities].sort(
    (a, b) =>
      Number(isCommand(a)) - Number(isCommand(b)) ||
      compareWorkerDockCardRows({ ...a, retired: rows.get(a.id)?.retired }, { ...b, retired: rows.get(b.id)?.retired })
  )
  let workers = 0
  let subagents = 0
  for (const row of sorted) {
    const kind = kindOf(row, rows)
    if (workerDockIsSubagentKind(kind)) subagents++
    else if (workerDockIsAgentKind(kind)) workers++
  }
  return { sorted, isCommand, counts: { workers, subagents, commands: sorted.length - workers - subagents } }
}

// ---- WorkerDockElsewhereRows.tsx ---------------------------------------------------------------------------------

export function workerDockElsewhereOpenable(entry: { workspaceId?: string }): boolean {
  return Boolean(entry.workspaceId)
}

export function workerDockElsewhereTitle(entry: { title?: string }): string {
  return entry.title?.trim() || t('components.native-chat.workerDock.untitledChat', 'Untitled chat')
}

export function workerDockElsewhereRunning(entries: readonly WorkerDockElsewhereEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.running, 0)
}

export function workerDockElsewhereChip<Chip extends { label: string; spoken: string }>(
  own: Chip,
  ownShown: boolean,
  running: number
): Chip & { elsewhereSpoken: string } {
  if (!running) return { ...own, elsewhereSpoken: '' }
  const elsewhereSpoken = t('components.native-chat.workerDock.elsewhereSpoken', '{{count}} workers running in other chats', {
    count: running,
    defaultValue_one: '{{count}} worker running in other chats'
  })
  if (ownShown) {
    return { ...own, label: `${own.label} · +${running}`, spoken: `${own.spoken}, ${elsewhereSpoken}`, elsewhereSpoken }
  }
  const label = t('components.native-chat.workerDock.runningCount', '{{count}} running', { count: running })
  return { ...own, label, spoken: elsewhereSpoken, elsewhereSpoken }
}

/** An Other chats row's words (WorkerDockElsewhereRow). */
export function workerDockElsewhereRowLabel(entry: WorkerDockElsewhereEntry): string {
  const chat = workerDockElsewhereTitle(entry)
  return workerDockElsewhereOpenable(entry)
    ? t('components.native-chat.workerDock.elsewhereRow', '{{chat}}, {{count}} workers running, opens chat', {
        chat,
        count: entry.running,
        defaultValue_one: '{{chat}}, {{count}} worker running, opens chat'
      })
    : t('components.native-chat.workerDock.elsewhereRowStatic', '{{chat}}, {{count}} workers running', {
        chat,
        count: entry.running,
        defaultValue_one: '{{chat}}, {{count}} worker running'
      })
}

// ---- WorkerDockRow.tsx -------------------------------------------------------------------------------------------

/** What a row and the pill call the worker: its question while it waits on you, else its title. */
export function workerDockRowTitle(row: WorkerDockRowView): string {
  return (row.state === 'needs-you' && row.question) || row.title || row.name
}

export type DockRowAction = Readonly<{ action: 'stop' | 'clear'; label: string; enabled: boolean }>

export type DockRow = Readonly<{
  id: string
  row: WorkerDockRowView
  kind: string
  title: string
  /** The worker's agent, for its icon and label (workers only). */
  agent: string | null
  agentLabel: string
  /** Line 2: a state other than plain running, else the progress note. */
  detail: string
  stateLabel: string
  /** Its state among all the work of others: one word and one light. */
  work: DockWork
  /** Under the row: what the state's one word leaves out ("Stopping…"), else a working row's progress note. */
  under: string
  /** The row's whole accessible label. */
  label: string
  glyph: WorkerDockGlyph
  remote: string
  action: DockRowAction | null
  /** What a press does (NativeChatBackgroundTasksStatus onOpen). */
  opens: 'worker' | 'details' | 'agent' | null
  command: boolean
}>

/** A row's Stop or Clear (WorkerDockRowAction.tsx): drawn only when one can run; Stop while one is pending is
 *  named unavailable. */
export function rowAction(row: WorkerDockRowView, pending = false): DockRowAction | null {
  const failed = row.state === 'failed' || row.state === 'unexpected'
  const owner = row.ownerActionsAvailable !== false && !row.retired
  const canClear = owner && failed && Boolean(row.settlement)
  const canStop = workerDockCanStop(row)
  if (!canClear && !canStop) return null
  const action = canClear ? 'clear' : 'stop'
  const title = workerDockSpokenTitle(row.kind, row.title)
  return {
    action,
    label:
      action === 'clear'
        ? t('components.native-chat.workerDock.clearName', 'Clear {{name}}', { name: row.name })
        : pending
          ? t('components.native-chat.workerDock.stopUnavailable', 'Stop {{name}} · {{title}} unavailable · {{reason}}', {
              name: row.name,
              title,
              reason: workerDockStateLabel(t, 'stopping')
            })
          : t('components.native-chat.workerDock.stopName', 'Stop {{name}} · {{title}}', { name: row.name, title }),
    enabled: action === 'stop' ? canStop && !pending : !pending
  }
}

export function dockRow(row: RowView, mixed: boolean, progressAge = '', pending = false): DockRow {
  const title = workerDockRowTitle(row)
  const activity = workerDockActivityBadge(row)
  const state = activity ? workerActivityBadgeLabel(activity, t) : workerDockStateLabel(t, row.state)
  const remote =
    row.kind === 'worker' && row.ownerActionsAvailable === false
      ? t('components.native-chat.workerDock.remoteOwner', 'Stop or clear this from the computer it runs on')
      : ''
  const progressNote =
    !row.retired && row.state !== 'failed' && row.state !== 'unexpected' && row.state !== 'stopping' && row.progressNote
      ? row.progressNote
      : ''
  const progress = progressNote ? `${progressNote} ${progressAge}`.trim() : ''
  const agentLabel = row.kind === 'worker' ? formatAgentTypeLabel(row.agent as never, t('components.native-chat.workerDock.unknownAgent', 'Agent')) : ''
  const label = [mixed ? workerDockKindLabel(t, row.kind) : '', workerDockSpokenTitle(row.kind, title), agentLabel, state, progress, remote]
    .filter(Boolean)
    .join(' · ')
  const work = row.work ?? workerWork(row)
  return {
    id: row.id,
    row,
    kind: row.kind,
    title,
    agent: row.kind === 'worker' ? (row.agent ?? null) : null,
    agentLabel,
    detail: row.state !== 'running' ? state : progressNote,
    stateLabel: state,
    work,
    under:
      row.state === 'starting' || row.state === 'saving' || row.state === 'stopping' || (row.state === 'unexpected' && work === 'failed')
        ? state
        : row.state === 'running'
          ? progressNote
          : '',
    label,
    glyph: workerDockGlyph(row),
    remote,
    action: rowAction(row, pending),
    opens: row.kind === 'worker' ? 'worker' : row.kind !== 'agent' || row.settlement ? 'details' : row.providerId ? 'agent' : null,
    command: row.kind === 'command'
  }
}

/** A row's age, as WorkerDockRow's Age draws it (:67-79) in Orca's English (formatUiShortTimeAgo with the default
 *  locale is formatShortTimeAgo). */
export function dockRowAge(at: number | null, now: number): string {
  return at === null ? '' : formatShortTimeAgo(at, now)
}

/** A progress note's suffix (lib/orchestration-progress-note-label.ts useProgressNoteAge :9-18), in English. */
export function progressNoteAge(updatedAt: number | null | undefined): string {
  const at = progressNoteTime(updatedAt)
  return at === null
    ? t('orchestration.progressNote.earlierSuffix', '(earlier note)')
    : t('orchestration.progressNote.fromSuffix', '(note from {{clock}})', { clock: progressNoteClock(at, null, 'en') })
}

// ---- WorkerDockRoster.tsx: the chip, the head, the groups ---------------------------------------------------------

export type DockPlan = Readonly<{
  shown: boolean
  chip: Readonly<{ label: string; spoken: string; glyph: WorkerDockGlyph | false; commandsOnly: boolean; latest: string; total: number }>
  /** The live region's words. */
  status: string
  note: string | null
  regionLabel: string
  head: Readonly<{
    clearAll: Readonly<{ label: string; name: string; count: number }> | null
    stopAll: Readonly<{ label: string; note: string | null }> | null
  }>
  /** Agents (workers and subagents), then Background commands, then Other chats. */
  agents: Readonly<{ label: string; rows: readonly DockRow[] }>
  commands: Readonly<{ label: string; rows: readonly DockRow[] }>
  elsewhere: readonly Readonly<{ id: string; entry: WorkerDockElsewhereEntry; label: string; title: string; openable: boolean }>[]
  /** Rows the panel names but whose details have not come (the identity is known, the row not yet). */
  loading: readonly string[]
  roster: DockRoster
}>

export function planDock(input: DockInput, progressAge?: (row: WorkerDockRowView) => string): DockPlan {
  const roster = dockRoster(input)
  const { identities, rows } = roster
  const { sorted, isCommand, counts } = groupedOrder(identities, rows)
  const summary = workerDockSummary(roster.countIdentities, rows, t)
  const unlisted = sorted.length === 0 && roster.incomplete
  const unread = sorted.length === 0 && !unlisted && roster.unavailable
  const ownShown = sorted.length > 0 || unlisted || unread
  const running = workerDockElsewhereRunning(roster.elsewhere)
  const shown = roster.hasWork && (ownShown || roster.elsewhere.length > 0)
  const top = workerDockTopRow(identities, rows)
  const topRow = top ? rows.get(top.id) : undefined
  const own = workerDockChip(t, { summary, rows: counts, empty: top ? null : workerDockEmptyCopy(t, unlisted).title })
  const chip = workerDockElsewhereChip(own, ownShown, running)
  const named = chip.named
  const clearable = identities.filter(workerDockClearable).length
  const stopAllScope = workerDockStopAllScope(sorted, rows)
  const make = (row: WorkerDockIdentity) => {
    const detail = rows.get(row.id)
    return detail ? dockRow(detail, summary.mixed, progressAge?.(detail)) : null
  }
  return {
    shown,
    chip: {
      label: chip.label,
      spoken: chip.spoken,
      glyph: top ? workerDockGlyph({ ...top, retired: topRow?.retired }) : (unlisted || !ownShown) && 'running',
      commandsOnly: named.commands > 0 && named.workers === 0 && named.subagents === 0,
      latest: topRow ? workerDockSpokenTitle(topRow.kind, workerDockRowTitle(topRow)) : summary.count,
      total: named.total
    },
    status: [summary.count, summary.count ? chip.elsewhereSpoken : ''].filter(Boolean).join(', ') || chip.spoken,
    note: unlisted || unread ? workerDockEmptyCopy(t, unlisted).note : null,
    regionLabel: workerDockRegionLabel(t, named.workers, named.subagents, named.commands),
    head: {
      clearAll:
        clearable >= 2
          ? {
              label: workerDockClearNamesWorkers(sorted, isCommand)
                ? t('components.native-chat.workerDock.clearFailedWorkers', 'Clear failed workers')
                : t('components.native-chat.workerDock.clearFailed', 'Clear failed'),
              name: t('components.native-chat.workerDock.clearAllLabel', 'Clear all {{count}} failed workers', {
                count: clearable,
                defaultValue_one: 'Clear failed worker'
              }),
              count: clearable
            }
          : null,
      stopAll: roster.background.offersStopAll
        ? {
            label:
              stopAllScope === 'subagents-and-commands'
                ? t('components.native-chat.workerDock.stopSubagentsAndCommands', 'Stop subagents and commands')
                : t('components.native-chat.workerDock.stopAll', 'Stop all'),
            note: stopAllScope === 'all' ? null : t('components.native-chat.workerDock.workersKeepRunning', 'Workers keep running')
          }
        : null
    },
    agents: {
      label: workerDockAgentGroupLabel(t, counts.workers, counts.subagents),
      rows: sorted.filter((row) => !isCommand(row)).flatMap((row) => make(row) ?? [])
    },
    commands: {
      label: t('components.native-chat.workerDock.commandsRegion', 'Background commands'),
      rows: sorted.filter(isCommand).flatMap((row) => make(row) ?? [])
    },
    elsewhere: roster.elsewhere.map((entry) => ({
      id: `elsewhere:${entry.source}`,
      entry,
      label: workerDockElsewhereRowLabel(entry),
      title: workerDockElsewhereTitle(entry),
      openable: workerDockElsewhereOpenable(entry)
    })),
    loading: sorted.filter((row) => !rows.has(row.id)).map((row) => row.id),
    roster
  }
}

/** The words a state shows ("Waiting on you", "Stopped unexpectedly"), for tests and the live read. */
export { workerDockStateLabel, workerDockWorkerCount }
export const dockStateLabel = (state: WorkerDockRowView['state']) => workerDockStateLabel(t, state)

// ---- NativeChatWorkerApprovals.tsx --------------------------------------------------------------------------------

/** The owner's Deny carries Orca's fixed reason. */
export const OWNER_DENY_REASON = 'Denied by the owner.'

export type ApprovalStack = Readonly<{
  /** Newest asked first. */
  open: readonly WorkerApprovalEntry[]
  shown: WorkerApprovalEntry | null
  queued: readonly WorkerApprovalEntry[]
  heading: string | null
  queuedHeading: string | null
}>

export function approvalStack(
  approvals: readonly WorkerApprovalEntry[],
  now: number,
  folded: ReadonlySet<string> = new Set(),
  selected: string | null = null
): ApprovalStack {
  const open = shownApprovals(approvals, now)
    .filter(({ approval }) => approval.state === 'open')
    .toReversed()
    .sort((a, b) => Date.parse(b.askedAt ?? b.at) - Date.parse(a.askedAt ?? a.at))
  const selectedEntry = selected ? open.find((entry) => entry.approval.approvalId === selected) : undefined
  const shown = selectedEntry ?? open.find((entry) => !folded.has(entry.approval.approvalId)) ?? null
  const queued = open.filter((entry) => entry !== shown)
  return {
    open,
    shown,
    queued,
    heading: shown ? t('components.native-chat.workerDock.waitingOnYouName', '{{name}} · Waiting on you', { name: shown.worker.label }) : null,
    queuedHeading: queued.length
      ? shown
        ? t('components.native-chat.workerDock.moreQuestions', '{{count}} more waiting on you', { count: queued.length })
        : t('components.native-chat.workerDock.questions', '{{count}} waiting on you', { count: queued.length })
      : null
  }
}

/** The card one open approval shows: its words, its answers, and its countdown. */
export function approvalCard(entry: WorkerApprovalEntry, now: number) {
  const left = workerApprovalTimeLeft(entry.approval.expiresAt, now)
  return {
    ...workerApprovalCard(entry.approval, t),
    worker: entry.worker.label,
    countdown: left
      ? t('components.native-chat.approval.countdown', 'Claude denies it on its own in {{time}} if nobody answers.', { time: left })
      : null,
    showLabel: t('components.native-chat.workerDock.showQuestion', 'Show {{name}} question', { name: entry.worker.label }),
    show: t('components.native-chat.workerDock.show', 'Show'),
    queuedLine: `${entry.worker.label} · ${entry.approval.summary.title}`
  }
}

/** `orchestration.approvalAnswer`'s params for an answer (NativeChatWorkerApprovals.tsx answer). */
export function approvalAnswerParams(entry: WorkerApprovalEntry, decision: 'allow' | 'deny') {
  return {
    dispatch: entry.approval.worker.dispatchId,
    prompt: entry.approval.approvalId,
    decision,
    ...(decision === 'deny' ? { reason: OWNER_DENY_REASON } : {})
  }
}

/** Orca's toast for an answer that did not land. */
export function approvalAnswerFailure(entry: WorkerApprovalEntry, code: string | null, detail: string): string {
  const name = entry.worker.label
  return code === 'dispatch_inactive'
    ? t('components.native-chat.approval.answerWorkerEnded', '{{name}} has ended, so this prompt is closed', { name })
    : code === 'approval_not_open'
      ? t('components.native-chat.approval.answerNotApplied', '{{name}}: the answer did not reach this prompt', { name })
      : t('components.native-chat.approval.answerFailed', '{{name}}: {{detail}}', { name, detail })
}
export { workerDockClearable }
export * from './agent-switch'
export * from './cli-update'
export * from './notification-body'
export * from './account-switch'
export * from './automation-run-card'
export * from './interaction-command'
export * from './context-usage'
export * from './chat-history'
export * from './host-message'
export * from './task-list'
export {
  NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE, NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH,
  parseNativeChatVisualDirectiveLine, parseNativeChatWebhookDirectiveLine,
  withoutPendingNativeChatVisualDirectiveTail
} from '../lift/src/shared/native-chat/visuals/native-chat-visual-directive'
