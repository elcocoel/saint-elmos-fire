// What a workspace card shows, decided by Orca's own card template (default-workspace-card.json) compiled by Orca's own
// compiler (card-template-compiler.ts) over the fact model Orca's own builder makes (build-workspace-card-facts.ts).
// Orca draws the compiled template with React parts (card-element-registry.ts); here each part is named instead, with
// the fact it shows, so Fire's page draws the same parts in the same places in its own look, and the parity check
// compares them. Two pieces are Fire's: the card controller's fields, built from shipped reads where Orca's window keeps
// them in its store (use-worktree-card-controller.ts and the hooks it composes), and each part's own guard (a part that
// draws nothing for its card, as WorktreeCardRepoChip does without a repo), each citing the Orca 1.4.310 lines it
// stands for. A field no shipped read carries is left at the value Orca's window starts with, and named in `gaps`.
import type { Repo } from '../lift/src/shared/repository/repo-types'
import type { Worktree } from '../lift/src/shared/worktree/types'
import type { GlobalSettings } from '../lift/src/shared/settings/global-settings-types'
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import type { WorktreeCardProperty } from '../lift/src/shared/ui-chrome/ui-chrome-types'
import { buildWorkspaceCardFacts } from '../lift/src/renderer/src/components/sidebar/workspace-card/template/build-workspace-card-facts'
import {
  cardElement,
  compileCardTemplate,
  type CardElementRegistry
} from '../lift/src/renderer/src/components/sidebar/workspace-card/template/card-template-compiler'
import { DEFAULT_WORKSPACE_CARD_TEMPLATE } from '../lift/src/renderer/src/components/sidebar/workspace-card/template/default-workspace-card'
import { selectDrawnWorktreeCardStyle } from '../lift/src/renderer/src/store/appearance/worktree-card-style'
import {
  coerceWorktreeCardVisibleTitle,
  getWorktreeCardTitleDisplay
} from '../lift/src/renderer/src/components/sidebar/workspace-card/identity/worktree-card-title-display'
import { getWorktreeGitIdentityDisplay } from '../lift/src/shared/worktree/row-display/git-identity-display'
import { isFolderRepo } from '../lift/src/shared/repository/repo-kind'
import { getWorktreeCardDetails, normalizeWorktreeCardProperties } from '../lift/src/shared/worktree/row-display/card-properties'
import { getReadonlyWorkspaceAttachments, hasWorkspaceAttachments } from '../lift/src/shared/workspace-attachments/workspace-attachments'
import { parseExecutionHostId, toRuntimeExecutionHostId } from '../lift/src/shared/execution-host/execution-host'
import { DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE } from '../lift/src/shared/agent-status/presentation/agent-activity-display-mode'
import type { ReactNode } from 'react'
import type { CardPart, CardPartLine } from './panel-types'
import { titleStatusFacts, TITLE_STATUS_GAPS, type SlotWindow } from './title-status'
import type { WorktreeLineageSource } from '../lift/src/shared/sidebar-list/worktree-lineage-range'

/** Where Orca's list places one card (item-row.tsx:134-175, folder-row.tsx:166-201). */
export type CardPlace = {
  worktree: Worktree
  repo: Repo | undefined
  hostContextLabel?: string
  showProjectName?: boolean
  inPinnedSection: boolean
  groupBy: string | undefined
  lineageChildCount: number
  lineageCollapsed: boolean
  /** The row has a lineage group key, so Orca passes onLineageToggle (item-row.tsx:172-174). */
  lineageToggle: boolean
  /** How many agent rows the card has (useWorktreeAgentRows), whether or not it lists them. */
  agentCount: number
  /** The title-row slot's window and the card's lineage (row.lineageDescendantIdentities, lineageChildRefs); absent
   *  without the window reads, when the slot is not drawn. */
  slot?: { window: SlotWindow; descendants: WorktreeLineageSource | undefined; childIds: readonly string[] }
}

export type CardInputs = {
  ui: Partial<PersistedUIState>
  settings: Partial<GlobalSettings> | null | undefined
  hasProjectGroups: boolean
  /** The title-row slot's window (title-status.ts); absent where the plan has no window reads. */
  slotWindow?: SlotWindow
}

// The facts Orca's window holds outside every shipped read, at the value a fresh window starts with (or none fetched yet).
export const CARD_WINDOW_GAPS = [
  'card: PR and issue details (hostedReviewCache, prCache, issueCache, linearIssueCache: fetched from GitHub, GitLab and Linear by the window): titles stay the stored name, PR slots show linked reviews only',
  "card: ports (workspacePortScan), git conflict operation, remote branch conflict, prompt-cache timer, delete state, runtime host probes: none",
  'card: the status lane (PR-focused cards): named, its contents not compared yet',
  ...TITLE_STATUS_GAPS
] as const

/** Orca's card controller (use-worktree-card-controller.ts:17-226), the fields the facts builder and the parts read. */
function cardController(place: CardPlace, inputs: CardInputs) {
  const { worktree, repo } = place
  const { ui, settings } = inputs
  // use-worktree-card-foundation.ts:46-61
  const cardProps: WorktreeCardProperty[] = normalizeWorktreeCardProperties(ui.worktreeCardProperties)
  const agentActivityDisplayMode = ui.agentActivityDisplayMode ?? DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE
  // worktreeCardsIntroChoice is window state that starts null (ui-slice-trust-actions.ts:188).
  const drawn = selectDrawnWorktreeCardStyle({ settings, worktreeCardsIntroChoice: null })
  const newCardStyle = drawn !== 'classic'
  const newCardStyleV2 = drawn === 'v2'
  const cardDetails = getWorktreeCardDetails(cardProps, {
    compactWorktreeCards: settings?.compactWorktreeCards === true,
    newCardStyle
  })
  // use-worktree-card-review-details.ts:33-51
  const git = getWorktreeGitIdentityDisplay(worktree)
  const detachedHeadDisplay = git?.kind === 'detached' ? git : null
  const branch = git?.kind === 'branch' ? git.branchName : ''
  const folderWorkspaceId = worktree.id.startsWith('folder:') ? worktree.id.slice('folder:'.length) : null
  const isFolder = repo ? isFolderRepo(repo) : folderWorkspaceId !== null
  const pathIdentity = cardProps.includes('branch')
  const branchIdentity = !isFolder && branch.length > 0 ? branch : undefined
  const folderIdentity =
    isFolder && (inputs.hasProjectGroups || pathIdentity) && worktree.path.trim().length > 0 ? worktree.path : undefined
  const identityDisplay = branchIdentity ?? folderIdentity
  // use-worktree-card-linked-details.ts:39-60, 105-122: a linked issue shows while its details load.
  const hoverIssue = worktree.linkedIssue ? { number: worktree.linkedIssue } : null
  const hoverLinearIssue = worktree.linkedLinearIssue ? { identifier: worktree.linkedLinearIssue } : null
  // worktree-card-jira-issue-display.ts:13-26
  const jira = worktree.linkedWorkItem
  const hoverJiraIssue = jira?.provider === 'jira' && jira.type === 'issue' ? { identifier: jira.jiraIdentifier ?? String(jira.number) } : null
  const visibleCardTitle = newCardStyle
    ? getWorktreeCardTitleDisplay({
        storedDisplayName: worktree.displayName,
        displayNameMode: worktree.displayNameMode,
        branchName: branch,
        // Fetched titles only (use-worktree-card-linked-details.ts:113-117); the window fetches them, Fire has none.
        linearIssueTitle: undefined,
        jiraIssueTitle: hoverJiraIssue ? jira?.title : undefined,
        issueTitle: undefined,
        reviewTitle: undefined
      })
    : coerceWorktreeCardVisibleTitle(worktree.displayName)
  // use-worktree-card-host-status.ts:115-131
  const parsedRepoHost = parseExecutionHostId(repo?.executionHostId)
  const runtimeOwner =
    worktree.runtimeOwnerEnvironmentId ?? (parsedRepoHost?.kind === 'runtime' ? parsedRepoHost.environmentId : null)
  const runtimeHostId = runtimeOwner ? toRuntimeExecutionHostId(runtimeOwner) : null
  // use-worktree-card-controller.ts:42-53 and use-worktree-card-secondary-details.ts:61-90, 232-250
  const showStatus = cardProps.includes('status')
  const showIssue = cardDetails.issue
  const showLinearIssue = cardDetails.linearIssue
  const showJiraIssue = cardDetails.jiraIssue
  const showPR = cardDetails.pr
  const metaAutomationProvenance = cardDetails.automation ? (worktree.automationProvenance ?? null) : null
  const metaCliProvenance = cardDetails.cli ? (worktree.cliProvenance ?? null) : null
  const metaComment = cardDetails.comment ? worktree.comment : null
  const metaIssue = showIssue ? hoverIssue : null
  const metaLinearIssue = showLinearIssue ? hoverLinearIssue : null
  const metaJiraIssue = showJiraIssue ? hoverJiraIssue : null
  const hasDetailAttachments = newCardStyleV2
    ? getReadonlyWorkspaceAttachments(worktree).some((item) => item.type === 'issue')
    : hasWorkspaceAttachments(worktree)
  // WorktreeCardMetaBadges.tsx:15-38 hasWorktreeCardDetails (the review is the fetched PR: none here).
  const hasDetails =
    hasDetailAttachments ||
    Boolean(metaIssue || metaLinearIssue || metaJiraIssue || (metaComment ?? '').trim().length > 0 || metaAutomationProvenance || metaCliProvenance)
  return {
    worktree,
    repo,
    settings,
    cardProps,
    agentActivityDisplayMode,
    hasProjectGroups: inputs.hasProjectGroups,
    newCardStyle,
    newCardStyleV2,
    compactCards: cardDetails.compactCards,
    cardDetails,
    branch,
    isFolder,
    identityDisplay,
    detachedHeadDisplay,
    visibleCardTitle,
    isDeleting: false,
    titleRenaming: false,
    parsedRepoHost,
    runtimeHostId,
    runtimeHostLabel: null,
    isRuntimeDisconnected: false,
    hostContextLabel: place.hostContextLabel,
    conflictOperation: undefined,
    remoteBranchConflict: undefined,
    cacheStartedAt: null,
    hoverReview: null,
    statusLaneReview: null,
    reviewChecks: { total: 0, passed: 0, failed: 0, pending: 0 },
    hoverIssue,
    hoverLinearIssue,
    hoverJiraIssue,
    metaIssue,
    metaLinearIssue,
    metaJiraIssue,
    metaComment,
    metaAutomationProvenance,
    metaCliProvenance,
    metaBot: null,
    showStatus,
    showIssue,
    showLinearIssue,
    showJiraIssue,
    showPR,
    hasDetails,
    hasPorts: false,
    workspacePorts: [],
    reviewInStatusLane: newCardStyle && !newCardStyleV2,
    inlineAgentRows: { length: newCardStyle || cardDetails.inlineAgents ? place.agentCount : 0 },
    lineageChildCount: place.lineageChildCount,
    lineageCollapsed: place.lineageCollapsed,
    // use-worktree-card-workspace-actions.ts:69
    showLineageChildChip: place.lineageChildCount > 0 && place.lineageToggle,
    isActive: false,
    inPinnedSection: place.inPinnedSection,
    hideRepoBadge: place.groupBy === 'repo' && !place.showProjectName,
    showProjectName: place.showProjectName,
    affiliateListMode: false,
    showDeleteQuickAction: false,
    compactLine: false,
    lineOwnerHostId: undefined,
    notificationsMuted: ui.notificationsMutedByWorktree?.[worktree.id] === true,
    titleStatus: place.slot
      ? titleStatusFacts(
          {
            worktree,
            newCardStyle,
            newCardStyleV2,
            showStatus,
            showInlineAgentList: cardDetails.inlineAgents,
            agentActivityDisplayMode,
            lineageCollapsed: place.lineageCollapsed,
            showLineageChildChip: place.lineageChildCount > 0 && place.lineageToggle,
            lineageDescendants: place.slot.descendants,
            lineageChildIds: place.slot.childIds
          },
          place.slot.window
        )
      : null
  }
}

type Card = ReturnType<typeof cardController>
/** What a part compiles to: a named part, or a layout element's children (with the line its marker names). */
type Node = CardPart | { line: CardPartLine | null; children: readonly unknown[] } | null
// The compiler carries what a part returns without reading it; Orca's parts return React nodes, these return data.
const asNode = (node: Node): ReactNode => node as unknown as ReactNode

const one = (part: string, extra: Partial<CardPart> = {}): CardPart => ({ part, line: 'title', ...extra })
const named = (part: string, props: readonly string[] = [], fact?: (card: Card, props: Readonly<Record<string, unknown>>) => Partial<CardPart> | null) =>
  cardElement<Card>(props, (p, _children, card) => {
    if (!fact) return asNode(one(part))
    const extra = fact(card, p)
    return asNode(extra ? one(part, extra) : null)
  })
const layout = (props: readonly string[]) =>
  cardElement<Card>(props, (p, children) =>
    asNode({
      // The template's markers name its lines: Line 2 (meta-row) and the identity block (hover-trigger).
      line: p.marker === 'meta-row' ? 'meta' : p.marker === 'hover-trigger' ? 'title' : null,
      children
    })
  )
const LAYOUT_PROPS = ['fill', 'grow', 'gap', 'align', 'justify', 'anchor', 'push', 'keep', 'inset', 'overflow', 'marker', 'hoverGroup']

// renderWorktreeCardIndicators (worktree-card-details-items.tsx:20-110) and WorktreeCardMetaBadges.tsx:128-280: the marks
// in the order they are drawn.
function indicatorItems(card: Card): string[] | null {
  const { worktree } = card
  if (!card.hasDetails && !card.hasPorts) return null
  const attachments = getReadonlyWorkspaceAttachments(worktree)
  let reviewCount = 0
  if (card.reviewInStatusLane) for (const item of attachments) if (item.type !== 'issue') reviewCount += 1
  const showReviewsInBadges = card.showPR && (!card.reviewInStatusLane || reviewCount > 1)
  let linkedItemCount = 0
  const refs: typeof attachments[number][] = []
  for (const item of attachments) {
    if (card.newCardStyleV2 && item.type !== 'issue') continue
    linkedItemCount += 1
    const show = item.type !== 'issue' ? showReviewsInBadges : item.provider === 'linear' ? card.showLinearIssue : item.provider === 'jira' ? card.showJiraIssue : card.showIssue
    if (show) refs.push(item)
  }
  const items: string[] = []
  if (card.hasPorts) items.push('ports')
  if (!card.hasDetails) return items
  const reviewItems = refs.filter((item) => item.type !== 'issue')
  const linearItems = refs.filter((item) => item.provider === 'linear')
  const jiraItems = refs.filter((item) => item.provider === 'jira')
  const issueItems = refs.filter((item) => item.type === 'issue' && item.provider !== 'linear' && item.provider !== 'jira')
  if (linkedItemCount > 0 && !refs.length && !card.metaIssue && !card.metaLinearIssue && !card.metaJiraIssue) items.push(`links:${linkedItemCount}`)
  if ((card.metaComment ?? '').trim().length > 0) items.push('comment')
  if (card.metaAutomationProvenance) items.push('automation')
  if (card.metaCliProvenance) items.push('cli')
  if (issueItems.length) items.push(`issues:${issueItems.length}`)
  else if (card.metaIssue) items.push('issue')
  if (jiraItems.length) items.push(`jira:${jiraItems.length}`)
  else if (card.metaJiraIssue) items.push('jira')
  // :226-254: the Linear stack and the review stack draw together; a lone Linear link without items draws its badge.
  if (linearItems.length || reviewItems.length) {
    if (linearItems.length) items.push(`linear:${linearItems.length}`)
    if (reviewItems.length) items.push(`reviews:${reviewItems.length}`)
  } else if (card.metaLinearIssue) items.push('linear')
  return items
}

// card-identity-parts.tsx:225-320 and card-activity-parts.tsx:55-130: each part and what it shows; a part returns null
// where Orca's draws nothing.
const PARTS: CardElementRegistry<Card> = {
  Row: layout(LAYOUT_PROPS),
  Stack: layout(LAYOUT_PROPS),
  Title: named('Title', ['dimWhenRead', 'tooltip'], (card) => ({ text: card.visibleCardTitle })),
  // worktree-card-title-status-row.tsx: the slot's pills, marks and time (title-status.ts); nothing outside a new-style card.
  TitleStatus: named('TitleStatus', [], (card) =>
    card.titleStatus ? { items: card.titleStatus.items, ...(card.titleStatus.time !== null ? { text: card.titleStatus.time } : {}) } : null
  ),
  TitlePrSlot: named('TitlePrSlot', ['hasHoverDetails'], (card) => {
    const reviews = getReadonlyWorkspaceAttachments(card.worktree).filter((item) => item.type !== 'issue').length
    return reviews || card.statusLaneReview ? { count: reviews || 1 } : null
  }),
  RepoChip: named('RepoChip', ['hasHoverDetails'], (card) => (card.repo ? { text: card.repo.displayName } : null)),
  MetaRepoBadge: named('RepoChip', ['hasHoverDetails'], (card) => (card.repo ? { text: card.repo.displayName } : null)),
  SshControl: named('SshControl', ['iconOnly'], (card) => (card.repo?.connectionId ? {} : null)),
  RuntimeHostMark: named('RuntimeHostMark'),
  RenameError: named('RenameError', [], (card) => (card.worktree.firstAgentMessageRenameError ? {} : null)),
  PrimaryBadge: named('PrimaryBadge', ['hasHoverDetails']),
  PrimaryStar: named('PrimaryStar'),
  SparseBadge: named('SparseBadge', ['hasHoverDetails']),
  NotificationsMuted: named('NotificationsMuted', [], (card) => (card.notificationsMuted ? {} : null)),
  // card-identity-parts.tsx:233-237 (1.4.310): the badge of the window that owns a popped-out workspace. Which window
  // owns a workspace is window state Fire does not read (canHidePoppedOut is false outside Orca's windows), so no card
  // carries an owner and this part draws nothing.
  WindowMarkerIcon: named('WindowMarkerIcon', [], () => null),
  DeleteQuickAction: named('DeleteQuickAction'),
  HostBadge: named('HostBadge', ['label'], (_card, props) => ({ text: typeof props.label === 'string' ? props.label : '' })),
  Branch: named('Branch', ['tooltip'], (card) => ({ text: card.branch })),
  IdentityLabel: named('IdentityLabel', ['tooltip'], (card) => (card.identityDisplay ? { text: card.identityDisplay } : null)),
  FolderPath: named('FolderPath', [], (card) => ({ text: card.worktree.path })),
  DetachedHead: named('DetachedHead', ['hasHoverDetails'], (card) => (card.detachedHeadDisplay ? { text: card.detachedHeadDisplay.sidebarLabel } : null)),
  ConflictBadge: named('ConflictBadge', [], (card) => (card.conflictOperation ? {} : null)),
  CacheTimer: named('CacheTimer', [], (card) => (card.cacheStartedAt != null ? {} : null)),
  StatusLane: named('StatusLane', ['unreadAction']),
  Agents: named('Agents', ['tight']),
  AgentMarkStack: named('AgentMarkStack', ['hasHoverDetails'], (card) => ({ count: card.inlineAgentRows.length })),
  LineAgents: named('LineAgents'),
  LineAgentMore: named('LineAgentMore'),
  RemoteBranchConflict: named('RemoteBranchConflict', [], (card) => (card.remoteBranchConflict ? {} : null)),
  DeleteFailed: named('DeleteFailed', [], (card) => (card.worktree.removalError ? { text: card.worktree.removalError } : null)),
  LinearSetupPrompt: named('LinearSetupPrompt'),
  ChildToggle: named('ChildToggle', ['inline', 'hasHoverDetails'], (card) => ({ count: card.lineageChildCount, folded: card.lineageCollapsed })),
  Indicators: named('Indicators', ['hover', 'hasHoverDetails'], (card) => {
    const items = indicatorItems(card)
    return items && items.length ? { items } : null
  }),
  // A hover around the identity block: it adds nothing drawn (card-activity-parts.tsx:31-50).
  DetailsHover: cardElement<Card>(['branchName', 'workspaceTitle', 'closed'], (_p, children) => asNode({ line: null, children }))
}

let compiled: ReturnType<typeof compileCardTemplate<Card>> | null = null

function flatten(node: unknown, line: CardPartLine, out: CardPart[]): void {
  if (node == null || node === false) return
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, line, out)
    return
  }
  const value = node as Node
  if (value && 'part' in value) {
    // The status lane sits beside the card's lines; what follows the identity block sits below it.
    out.push({ ...value, line: value.part === 'StatusLane' ? 'lane' : line })
    return
  }
  if (value && 'children' in value) for (const child of value.children) flatten(child, value.line ?? line, out)
}

/** The parts Orca's default card template draws for one card, in its order, each with the line it sits on. */
export function cardParts(place: CardPlace, inputs: CardInputs): { parts: CardPart[]; singleLine: boolean } {
  compiled ??= compileCardTemplate(DEFAULT_WORKSPACE_CARD_TEMPLATE, PARTS)
  const card = cardController(place, inputs)
  const facts = buildWorkspaceCardFacts(card)
  const { content, frame } = compiled.render(facts, card)
  const parts: CardPart[] = []
  // The root's own children: the identity block's lines are marked; the rest sit below it.
  flatten(content, 'below', parts)
  return { parts, singleLine: frame.singleLine }
}
