// One of a bot's items as Orca 1.4.315's item view shows it, on Orca's own code (MIT, Copyright (c) 2026 Lovecast Inc.;
// THIRD-PARTY-NOTICES.md): the header's words (BotItemHeader: "#2", the status's name, "Item 2 · Home Chat"), each
// Activity line (BotItemEventCard: who, then "added this item", "moved this to In progress", …; a comment's words),
// the open question with its quick replies, the recommended one first (BotItemCommentCard, BotItemQuickReplyRows), and
// what an answer posts (shared/bots/bot-item-ask.ts: botItemQuickReplyText), the links under the header as chips
// (BotItemLinkChips, on shared/bots/bot-item-link-rows.ts and bot-item-link-order.ts) and the previous and next item
// (BotItemStepper, on shared/bots/bot-item-walk.ts).
// The item and its events come from GET /api/bots/{id}/items/{uid} (Orca's bots.items.show, read by the engine).
import { botItemPicksText, botItemQuestionShape, botItemQuickReplyText, botItemSplitMultiAnswer, type BotItemAsk, type BotItemDecision, type BotItemQuestionShape,
  type BotItemQuickReply } from '../lift/src/shared/bots/bot-item-ask'
import { botItemStatusName } from '../lift/src/shared/bots/bot-item-status-name'
import { botItemActorName } from '../lift/src/shared/bots/bot-item-actor-name'
import { botItemPickerStatuses, formatBotItemNumber, isOpenBotItemStatus, parseBotItemEventId, BOT_ITEM_LIMITS, type BotItem,
  type BotItemEvent, type BotItemLinkView, type BotItemStatus } from '../lift/src/shared/bots/bot-items'
import { botItemSnoozeAt, botItemSnoozeDayRange, botItemSnoozePresetName, botItemSnoozePresets, botItemSnoozeSlotOn, botItemSnoozeSlots,
  botItemSnoozeTimeFormat, BOT_ITEM_SNOOZE_DEFAULT_MINUTES } from '../lift/src/shared/bots/bot-item-snooze'
import { botItemLinkPage, botItemLinkRows, botItemWorkerState, BOT_ITEM_LINK_ROWS, type BotItemLinkRow } from '../lift/src/shared/bots/bot-item-link-rows'
import { botItemLinkChipOrder } from '../lift/src/shared/bots/bot-item-link-order'
import { botItemWalkIndex, botItemWalkOf, botItemWalkStep, type BotItemWalk } from '../lift/src/shared/bots/bot-item-walk'
import { BOT_ITEM_GROUP_IDS, type BotItemGroups } from '../lift/src/shared/bots/bot-item-groups'
import { itemAutomationRowLabel } from '../lift/src/shared/automations/automation-wait-label'
import { botItemWaitingAsk, botItemWaitingLine } from '../lift/src/shared/bots/bot-item-question-answers'
import { botItemAnswer, botItemAnswersText, botItemRideAlongText } from '../lift/src/shared/bots/bot-item-answer-lines'
import { botItemQuestionLine } from '../lift/src/shared/bots/bot-item-ask'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { translate } from '@/i18n/i18n'
import { label } from './settings'

export type { BotItemAsk, BotItemDecision, BotItemQuestionShape, BotItemQuickReply }

/** An item's open question (BotItem.question): the asking comment's event, which an answer names. */
export type ItemQuestion = { eventId: string; text: string; gist: string; decisions: BotItemDecision[] }

export type ItemEvent = {
  id: string
  kind: string
  at: number
  actor: { kind: 'owner' | 'orca' | 'bot'; botId?: string }
  data: Record<string, unknown>
  /** A Needs you comment's ask: its card shows its words and questions (botItemQuestionShape). */
  ask?: BotItemAsk
  /** A comment's images (botItemCommentImages): committed chat attachments on the bot's host. */
  images?: { path: string; name: string; bytes: number }[]
}

/** The engine's read of one item (orca_bot_page.item_view). */
export type ItemRead = {
  uid: string
  number: number | null
  title: string
  status: string | null
  description: string | null
  doneMeans: string | null
  /** `id`: the chat its Chat row opens; `gone`: that chat was deleted, so the row opens the Home Chat. */
  chat: { home: boolean; title: string | null; id?: string | null; gone?: boolean }
  createdAt: number
  question: ItemQuestion | null
  owner: { botId: string; name: string }
  madeBy: { botId: string; name: string } | null
  assignee?: ItemAssignee | null
  wait?: { text: string; at: number } | null
  closeNote?: string | null
  snoozedUntil?: number | null
  /** The ask the bot waits on now, when Orca names it (BotItem.waitingAsk). */
  waitingAsk?: string | null
  lastEventId?: string | null
  othersLastEventId?: string | null
  links?: ItemLink[]
  events: ItemEvent[]
}

/** An item's link as Orca hands it to its views (BotItemLinkView, field for field); a worker carries its own chat,
 *  which Fire's engine reads from Orca's orchestration store, so its chip opens it. */
export type ItemLink = BotItemLinkView & { chat?: string }

const t = (key: string, en: string, values?: Record<string, unknown>) => translate(key, en, values)

/** A status as people read it (botItemStatusName): Needs you, In progress, Planned, … */
export const itemStatusName = (status: string | null): string =>
  status ? botItemStatusName(status as BotItemStatus, t) ?? status : ''

/** The header's first line: the item's number, then its title (BotItemHeader). */
export const itemNumber = (item: Pick<ItemRead, 'number'>): string => (item.number === null ? '' : formatBotItemNumber(item.number))

/** The header's quiet line: "Item 2 · Home Chat" (bots.items.view.subWhere), the chat's own title for a side chat. */
export function itemWhere(item: Pick<ItemRead, 'number' | 'chat'>): string {
  const chat = item.chat.home ? label('bots.items.homeChat') : (item.chat.title ?? label('bots.items.chatFallback'))
  return item.number === null ? chat : label('bots.items.view.subWhere', { number: item.number, chat })
}

/** Who made an event, as Activity names them (botItemActorName): You, the bot, Orca, or another agent. */
export function itemActor(event: ItemEvent, item: ItemRead): string {
  const view = { owner: item.owner, madeBy: item.madeBy } as unknown as BotItem
  return botItemActorName(event as unknown as BotItemEvent, view, t)
}

/** An Activity line (BotItemEventCard's EventBody): the actor, then what they did; a comment is its words. Null for an
 *  event Fire doesn't draw yet (a link, a wait). */
export function itemEventLine(event: ItemEvent, item: ItemRead): { by: string; words: string; comment?: true } | null {
  const by = itemActor(event, item)
  const { data } = event
  const closed = (value: unknown) => value === 'done' || value === 'canceled'
  switch (event.kind) {
    case 'commented':
      return typeof data.text === 'string' ? { by, words: data.text, comment: true } : null
    case 'made':
      return { by, words: data.status === 'needs_you' ? label('bots.items.activity.madeNeedsYou') : label('bots.items.activity.made') }
    case 'status':
      return {
        by,
        words: data.to === 'done' ? label('bots.items.activity.closed')
          : data.to === 'canceled' ? label('bots.items.activity.canceled')
            : `${closed(data.from) ? label('bots.items.activity.reopenedTo') : label('bots.items.activity.moved')} ${itemStatusName(String(data.to))}`
      }
    case 'snoozed':
      return { by, words: label('bots.items.activity.snoozedBare') }
    case 'unsnoozed':
      return { by, words: label('bots.items.activity.unsnoozed') }
    case 'reassigned':
      return { by, words: label('bots.items.activity.reassignedTo') }
    case 'edited':
      return { by, words: label('bots.items.activity.changed', { field: label('bots.items.field.title') }) }
    default:
      return null
  }
}

/** A question's quick replies, the recommended one first, the others in the agent's order (orderedReplies). */
export const orderedReplies = (replies: readonly BotItemQuickReply[]): BotItemQuickReply[] =>
  [...replies.filter((reply) => reply.recommended), ...replies.filter((reply) => !reply.recommended)]

/** What a quick reply posts (botItemQuickReplyText): its label, or with several questions, the one it answers too. */
export const quickReplyText = (question: ItemQuestion, decision: BotItemDecision, reply: BotItemQuickReply): string =>
  botItemQuickReplyText({ body: question.gist, decisions: question.decisions }, decision, reply)

/** How a Needs you comment reads (botItemQuestionShape): its words, then each question with its quick replies. */
export const askShape = (event: ItemEvent): BotItemQuestionShape | null =>
  event.ask ? botItemQuestionShape({ ...event.data, ask: event.ask }) : null

/** A row's dot (Orca's isBotItemUnseen, shared/bots/bot-item-groups.ts): someone other than the user wrote on it after
 *  the seen mark the list opened with. */
export function itemUnseen(othersLastEventId: string | null | undefined, seenEventId: string | null | undefined): boolean {
  return (parseBotItemEventId(othersLastEventId ?? '') ?? 0) > (parseBotItemEventId(seenEventId ?? '') ?? 0)
}

// ── The header's controls (BotItemHeader, BotItemSnooze, BotItemStatusNoteDialog, BotItemAssigneeMenu) ─────────

/** The status menu's choices, in Orca's order (botItemPickerStatuses: the host has Waiting), each as the picker names
 *  it: Waiting ends in an ellipsis, as it asks what it waits on first (botItemPickName). */
export function itemStatusChoices(): { status: string; name: string }[] {
  return botItemPickerStatuses(true).map((status) => ({
    status,
    name: status === 'waiting' ? label('bots.items.menu.waiting') : botItemStatusName(status, translate),
  }))
}

export function itemIsOpen(status: string | null | undefined): boolean {
  return isOpenBotItemStatus((status ?? 'planned') as BotItemStatus)
}

/** A wake time as rows and menus say it: "6:00 PM", "Thu 9:00 AM" or "Nov 30, 9:00 AM" (formatBotItemSnoozeTime). */
export function snoozeTime(until: number, now: number): string {
  return uiDateTimeFormat(botItemSnoozeTimeFormat(until, now)).format(until)
}

/** The Snooze menu: Later today (or In 3 hours), Tomorrow, Monday (or Next week), each with its wake time. */
export function snoozeChoices(now: number): { id: string; name: string; at: number; when: string }[] {
  return botItemSnoozePresets(now).map((preset) => ({
    id: preset.id, at: preset.at, name: botItemSnoozePresetName(preset, translate), when: snoozeTime(preset.at, now),
  }))
}

/** Pick a time… (BotItemSnoozeDialog): the first and last days with an open quarter hour, as local midnights, and the
 *  time a picker starts on (9 AM). */
export function snoozePickRange(now: number): { first: number; last: number; minutes: number } {
  const { first, last } = botItemSnoozeDayRange(now)
  return { first: first.getTime(), last: last.getTime(), minutes: BOT_ITEM_SNOOZE_DEFAULT_MINUTES }
}

/** The quarter hours still open on a day (botItemSnoozeSlots): minutes past its midnight, the wake time, and the time as
 *  the picker's list says it ("9:15 AM"). */
export function snoozeSlots(day: number, now: number): { minutes: number; at: number; name: string }[] {
  const date = new Date(day)
  const clock = uiDateTimeFormat({ hour: 'numeric', minute: '2-digit' })
  return botItemSnoozeSlots(date, now).map((minutes) => {
    const at = botItemSnoozeAt(date, minutes)
    return { minutes, at, name: clock.format(at) }
  })
}

/** The wake time a day and a time give (botItemSnoozeSlotOn: a time already past rolls to the next open one); null
 *  when the day has none left. */
export function snoozePickAt(day: number, minutes: number, now: number): number | null {
  const date = new Date(day)
  const slot = botItemSnoozeSlotOn(date, minutes, now)
  return slot === null ? null : botItemSnoozeAt(date, slot)
}

/** A wait's deadline as its card says it (waitRowDetail): "Until Thu 5:00 PM", or "No deadline". The time in the snooze
 *  words, as Fire has no copy of Orca's wait-time format. */
export function waitDeadline(until: number | null, now: number): string {
  return until === null ? label('bots.waits.noDeadline') : label('bots.waits.until', { time: snoozeTime(until, now) })
}

/** A pick-several answer (botItemPicksText): the checked replies in the question's order, then the user's own words,
 *  joined by commas. */
export function picksText(replies: readonly BotItemQuickReply[], checked: readonly string[], other?: string): string {
  return botItemPicksText(replies, new Set(checked), other)
}

/** A held pick-several answer split back into its checked replies and its own words (botItemSplitMultiAnswer). */
export function splitPicks(replies: readonly BotItemQuickReply[], answer: string): { labels: string[]; other: string } {
  const { labels, other } = botItemSplitMultiAnswer(replies, answer)
  return { labels: [...labels], other }
}

/** Snoozed now: open, with a wake time still ahead (isBotItemSnoozed). */
export function itemSnoozed(item: { status: string | null; snoozedUntil: number | null }, now: number): boolean {
  return itemIsOpen(item.status) && item.snoozedUntil !== null && item.snoozedUntil > now
}

/** "Snoozed until Thu 9:00 AM". */
export function snoozedUntilLine(until: number, now: number): string {
  return label('bots.items.snooze.until', { when: snoozeTime(until, now) })
}

/** The Waiting dialog's title and limit: "What is #2's title waiting on?" */
export function waitingAsk(title: string): { title: string; placeholder: string; limit: number } {
  return { title: label('bots.items.wait.titleOne', { title }), placeholder: label('bots.items.wait.placeholder'),
    limit: BOT_ITEM_LIMITS.wait }
}

/** A done or canceled item's note, after Orca's "Done:" or "Canceled:" (BotItemCloseNote). */
export function closeNoteLead(status: string | null): string {
  return status === 'canceled' ? label('bots.items.view.canceledNote') : label('bots.items.view.doneNote')
}

export type ItemAssignee = { kind: 'bot'; botId: string; name: string | null } | { kind: 'owner' }

/** Who acts on it, named (BotItemAssigneeRow): "You", this bot, or another of the user's bots. */
export function assigneeName(assignee: ItemAssignee | null, owner: { botId: string; name: string | null }, botName: string): string {
  const who = assignee ?? { kind: 'bot', botId: owner.botId, name: owner.name }
  if (who.kind === 'owner') return label('bots.items.assignee.you')
  return (who.botId === owner.botId ? botName : who.name) ?? label('bots.items.activity.anotherAgent')
}

/** One chip under the header (BotItemLinkChips' Chip): its icon's kind, its name, what its tooltip adds, and what it
 *  opens: a worker's chat, a web page, or nothing (a file, a wait, server work's PR). */
export type ItemChip = {
  key: string
  kind: BotItemLinkRow['kind']
  label: string
  /** A titled PR or issue's "#48". */
  suffix: string | null
  tip: string | null
  url: string | null
  chat: string | null
  /** A worker's state as the chats tree draws it (running, done, failed, unreachable); a PR or issue's (open, merged, …). */
  state: string | null
  /** A PR or an issue. */
  type: 'pr' | 'issue' | null
  /** A wait's automation (its card reads it among the bot's waits); a file's path as the bot linked it. */
  ref: string | null
}

/** A PR or issue's state as GitHub's lists say it (getTaskPageGitHubWorkItemStateLabel). */
function gitHubStateName(type: 'pr' | 'issue', state: string): string {
  if (type === 'pr' && state === 'merged') return label('auto.components.github.pr.merge.state.83ecdbb4a6')
  if (type === 'pr' && state === 'draft') return label('auto.components.TaskPage.054bf695cc')
  return state === 'closed' ? label('auto.components.TaskPage.d09bf34db7') : label('auto.components.TaskPage.606a85c774')
}

/** A PR's checks (checksLabel). */
function checksName(checks: string | null): string | null {
  if (checks === 'success') return label('browser.newTab.checks.passing')
  if (checks === 'failure') return label('browser.newTab.checks.failing')
  if (checks === 'pending') return label('browser.newTab.checks.pending')
  return null
}

function chipOf(row: BotItemLinkRow, links: readonly ItemLink[]): ItemChip {
  const base = { key: row.key, kind: row.kind, suffix: null, tip: null, url: null, chat: null, state: null, type: null, ref: null }
  switch (row.kind) {
    case 'worker': {
      // The chain's newest Dispatch opens (botItemWorkerRow's dispatchId); a start that failed has no chat.
      const link = links.find((entry) => entry.kind === 'dispatch' && entry.ref === row.link.ref)
      return { ...base, label: row.link.title ?? row.link.ref, state: botItemWorkerState(row.link.state),
        chat: row.link.neverStarted ? null : link?.chat ?? null, tip: row.link.report?.subject ?? null }
    }
    case 'github': {
      const name = row.title ?? (row.type === 'pr' ? label('bots.items.link.pr', { number: row.number })
        : label('bots.items.link.issue', { number: row.number }))
      const tip = [row.state ? gitHubStateName(row.type, row.state) : label('bots.items.link.notRead'), checksName(row.checks),
        row.repo].filter(Boolean).join(' · ')
      return { ...base, label: name, suffix: row.title ? `#${row.number}` : null, tip, url: row.url, state: row.state, type: row.type }
    }
    case 'server-pr':
      return { ...base, label: label('bots.items.link.serverPr') }
    case 'web':
      return { ...base, label: row.title, tip: row.tip, url: row.url }
    case 'file':
      return { ...base, label: row.name, tip: row.path, ref: row.path }
    case 'automation':
      return { ...base, label: itemAutomationRowLabel(row, t), tip: label('bots.items.link.automationOn'), ref: row.ref }
  }
}

/** The chips under the header (BotItemLinkChips): the newest page of links in the list's order, a finished worker
 *  last; and every link as the "+N" list shows it, with how many there are. */
export function itemLinkChips(links: readonly ItemLink[]): { chips: ItemChip[]; all: ItemChip[] } {
  if (links.length === 0) return { chips: [], all: [] }
  const views = links as readonly BotItemLinkView[]
  return {
    chips: botItemLinkChipOrder(botItemLinkPage(views, BOT_ITEM_LINK_ROWS).rows).map((row) => chipOf(row, links)),
    all: botItemLinkRows(views).map((row) => chipOf(row, links)),
  }
}

/** "+3", and its name: "3 more links". */
export const moreLinksLabel = (count: number): string => label('bots.items.view.moreLinks', { count })

/** Home's groups as the walk reads them: each group's items, in its order. */
type ItemGroupList = readonly { id: string; items: readonly { uid: string }[] }[]

/** The items an open item steps through (botItemWalkOf): the group it opened from, fixed as it opened. */
export function itemWalkOf(groups: ItemGroupList, uid: string): BotItemWalk | null {
  const byId = Object.fromEntries(BOT_ITEM_GROUP_IDS.map((id) => [id, groups.find((group) => group.id === id)?.items ?? []]))
  // Home lists every item, Closed's too, so the walk's total is what it holds.
  return botItemWalkOf(byId as unknown as BotItemGroups, byId.closed.length, uid)
}

/** The item a step lands on, or null at either end (botItemWalkStep: no wrap-around). */
export function itemWalkStep(walk: BotItemWalk | null, uid: string, direction: 1 | -1): string | null {
  const step = walk ? botItemWalkStep(walk, uid, direction) : null
  return step?.kind === 'open' ? step.uid : null
}

/** The stepper's place, "2 / 5", and the words around it (BotItemStepper). */
export function itemPlace(walk: BotItemWalk | null, uid: string): { short: string; long: string; group: string } | null {
  const index = walk ? botItemWalkIndex(walk, uid) : null
  if (!walk || index === null) return null
  const place = { index: index + 1, total: walk.total }
  return { short: label('bots.items.view.place', place), long: label('bots.items.view.placeOf', place),
    group: label('bots.items.view.navigation', place) }
}

export type { BotItemWalk }

// ── The open question: a several-question ask's steps, the box's "Replying to", the Waiting card ────────────────

/** The item and its events as Orca's own code reads them: a Needs you comment's ask back in its data. */
function orcaItemOf(item: ItemRead): { view: Pick<BotItem, 'status' | 'question' | 'waitingAsk'>; events: BotItemEvent[] } {
  const view = { status: item.status, question: item.question, ...(item.waitingAsk ? { waitingAsk: item.waitingAsk } : {}) }
  const events = item.events.map((event) => ({ ...event, data: event.ask ? { ...event.data, ask: event.ask } : event.data }))
  return { view: view as unknown as Pick<BotItem, 'status' | 'question' | 'waitingAsk'>, events: events as unknown as BotItemEvent[] }
}

/** One question of a several-question ask (BotItemQuestionStep): its words, its first line as answers name it, its quick
 *  replies (the recommended one first), and the answer a comment already gave it. */
export type ItemAskLine = { question: string; line: string; replies: BotItemQuickReply[]; answered: string | null; multi: boolean }

/** The ask of several questions the bot waits on, as steps (useBotItemQuestionSteps over botItemWaitingAsk): its event,
 *  and each line with what was answered so far. Null for one question, one in prose, or none. */
export type ItemAskSteps = { askId: string; lines: ItemAskLine[]; shape: BotItemQuestionShape }
export function itemAskSteps(item: ItemRead): ItemAskSteps | null {
  const { view, events } = orcaItemOf(item)
  const waiting = botItemWaitingAsk(view, events)
  if (!waiting || waiting.shape.decisions.length < 2) return null
  return {
    askId: waiting.askId,
    shape: waiting.shape,
    lines: waiting.shape.decisions.map((decision, index) => {
      const reply = waiting.answers[index]
      return { question: decision.question, line: botItemQuestionLine(decision.question), replies: orderedReplies(decision.replies),
        multi: decision.multi === true, answered: reply ? (botItemAnswer(waiting.shape, index, reply.data)?.words ?? '') : null }
    }),
  }
}

/** The comment that answers several lines at once (botItemAnswersText): "Question → answer", one line each, in the
 *  ask's order; a line with no answer is left out. With `words`, the user's own words follow, answering no line
 *  (botItemRideAlongText). */
export function heldAnswersText(steps: ItemAskSteps, picks: readonly (string | null)[], words?: string): string {
  return words ? botItemRideAlongText(steps.shape, picks, words) : botItemAnswersText(steps.shape, picks)
}

/** "2 of 3 answered", or "1 answered, 1 skipped" (BotItemQuestionStep's count). */
export function answeredCount(count: number, total: number, skipped: number): string {
  return skipped > 0 ? label('bots.items.ask.answeredSkippedCount', { count, skipped })
    : label('bots.items.ask.answeredCount', { count, total })
}

/** What the box replies to while the bot waits (botItemWaitingLine): the first open line of its ask, by its first
 *  line, and whether it has quick replies; null when nothing waits on the user. */
export function itemReplyTarget(item: ItemRead): { eventId: string; line: string; replies: boolean } | null {
  const { view, events } = orcaItemOf(item)
  const target = botItemWaitingLine(view, events)
  return target ? { eventId: target.eventId, line: target.line, replies: target.replies } : null
}

/** The box's placeholder (useBotItemReplyMark): "Reply or pick an option", "Reply to Scout…", or "Add a comment…". */
export function commentPlaceholder(target: { replies: boolean } | null, asker: string): string {
  if (!target) return label('bots.items.comment.add')
  return target.replies ? label('bots.items.comment.replyOrPick') : label('bots.items.comment.replyTo', { name: asker })
}

/** The move to Waiting that the Waiting card stands in for (botItemWaitEntryKey): the last status move, when it went to
 *  Waiting and the item still waits. */
export function itemWaitEventId(item: ItemRead): string | null {
  if (item.status !== 'waiting' || !item.wait) return null
  const last = item.events.findLast((event) => event.kind === 'status')
  return last && last.data.to === 'waiting' ? last.id : null
}

/** A folded line's label (BotItemFoldedLine's shortLabel): the question's first line, its closing "?" or ":" gone so
 *  "Ship it: yes" reads well, cut to 24 characters. */
export function foldedLabel(question: string): string {
  const line = botItemQuestionLine(question).replace(/[?:：？\s]+$/u, '')
  if (line.length <= 24) return line
  // Never half a surrogate pair.
  const cut = /[\uD800-\uDBFF]/.test(line[22]!) ? 22 : 23
  return `${line.slice(0, cut).trimEnd()}…`
}
