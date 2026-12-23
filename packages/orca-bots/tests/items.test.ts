// One of a bot's items as Orca 1.4.315's item view shows it (src/items.ts), on Orca's own code.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  answeredCount, commentPlaceholder, foldedLabel, heldAnswersText, itemAskSteps, itemReplyTarget, itemWaitEventId,
  askShape, assigneeName, closeNoteLead, itemEventLine, itemIsOpen, itemNumber, itemSnoozed, itemStatusChoices, itemStatusName,
  itemLinkChips, itemPlace, itemUnseen, itemWalkOf, itemWalkStep, itemWhere, moreLinksLabel, operationWrites, orderedReplies, quickReplyText, snoozeChoices, snoozedUntilLine, waitingAsk,
  picksText, splitPicks, snoozePickAt, snoozePickRange, snoozeSlots, waitDeadline,
  type BotRecord, type ItemLink, type ItemQuestion, type ItemRead
} from '../src/settings'

const BOT = 'b1'
const question: ItemQuestion = {
  eventId: 'e5', text: 'Two buyers asked.', gist: 'Two buyers asked.',
  decisions: [{ question: 'Lowest price?', replies: [{ label: '200', recommended: false }, { label: '250', detail: 'firm', recommended: true }] }]
}
const item: ItemRead = {
  uid: 'u2', number: 2, title: 'Price the sofa', status: 'needs_you', description: null, doneMeans: null,
  chat: { home: true, title: 'Home' }, createdAt: 1, question, owner: { botId: BOT, name: 'Seller' }, madeBy: null,
  events: [
    { id: 'e4', kind: 'made', at: 1, actor: { kind: 'bot', botId: BOT }, data: { status: 'planned' } },
    { id: 'e5', kind: 'commented', at: 2, actor: { kind: 'bot', botId: BOT }, data: { text: 'Two buyers asked.\n\nLowest price?\n   - 200' },
      ask: { context: 'Two buyers asked.', questions: [{ prompt: 'Lowest price?', options: [{ label: '200' }, { label: '250', detail: 'firm' }], recommended: 1 }] } },
    { id: 'e6', kind: 'status', at: 2, actor: { kind: 'bot', botId: BOT }, data: { from: 'planned', to: 'needs_you' } },
    { id: 'e7', kind: 'commented', at: 3, actor: { kind: 'owner' }, data: { text: '250' } },
    { id: 'e8', kind: 'status', at: 3, actor: { kind: 'orca' }, data: { from: 'needs_you', to: 'working' } },
    { id: 'e9', kind: 'status', at: 4, actor: { kind: 'bot', botId: 'other' }, data: { from: 'done', to: 'planned' } },
    { id: 'e10', kind: 'linked', at: 5, actor: { kind: 'bot', botId: BOT }, data: {} }
  ]
}

test("the header says the item's number, status and chat as Orca's does", () => {
  assert.equal(itemNumber(item), '#2')
  assert.equal(itemStatusName('needs_you'), 'Needs you')
  assert.equal(itemStatusName('working'), 'In progress')
  assert.equal(itemWhere(item), 'Item 2 · Home Chat')
  assert.equal(itemWhere({ number: 3, chat: { home: false, title: 'Pricing' } }), 'Item 3 · Pricing')
})

test("each Activity line names who did what, as Orca's EventBody does", () => {
  const lines = item.events.map((event) => itemEventLine(event, item))
  assert.deepEqual(lines[0], { by: 'Seller', words: 'added this item' })
  assert.deepEqual(lines[1], { by: 'Seller', words: 'Two buyers asked.\n\nLowest price?\n   - 200', comment: true })
  assert.deepEqual(lines[2], { by: 'Seller', words: 'moved this to Needs you' })
  assert.deepEqual(lines[3], { by: 'You', words: '250', comment: true })
  assert.deepEqual(lines[4], { by: 'Orca', words: 'moved this to In progress' })
  assert.deepEqual(lines[5], { by: 'Another agent', words: 'reopened this to Planned' })
  assert.equal(lines[6], null)
})

test('the recommended reply comes first, and a reply posts its label, naming the question when there are several', () => {
  assert.deepEqual(orderedReplies(question.decisions[0].replies).map((reply) => reply.label), ['250', '200'])
  assert.equal(quickReplyText(question, question.decisions[0], question.decisions[0].replies[1]), '250')
  const two: ItemQuestion = { ...question, decisions: [question.decisions[0], { question: 'Pickup day?', replies: [{ label: 'Sat', recommended: false }] }] }
  assert.equal(quickReplyText(two, two.decisions[1], two.decisions[1].replies[0]), 'Pickup day? → Sat')
})

test("an answer is Orca's owner comment naming the question it answers", () => {
  const bot = { id: BOT } as BotRecord
  assert.deepEqual(operationWrites.itemComment(bot, 'u2', '250', 'e5'),
    { method: 'bots.items.owner.comment', params: { botId: BOT, item: 'u2', text: '250', questionId: 'e5' } })
  assert.deepEqual(operationWrites.itemComment(bot, 'u2', 'Thanks').params, { botId: BOT, item: 'u2', text: 'Thanks' })
  assert.throws(() => operationWrites.itemComment(bot, 'u2', '  '))
})

test("a Needs you comment reads as Orca's card: its words, then each question with its replies", () => {
  assert.deepEqual(askShape(item.events[1]), { body: 'Two buyers asked.', decisions: [{ question: 'Lowest price?', replies: [
    { label: '200', recommended: false }, { label: '250', detail: 'firm', recommended: true }] }] })
  assert.equal(askShape(item.events[0]), null)
})

test("a row is new when someone else wrote on it after the seen mark (isBotItemUnseen)", () => {
  assert.equal(itemUnseen('e42', 'e41'), true)
  assert.equal(itemUnseen('e41', 'e41'), false)
  assert.equal(itemUnseen('e7', 'e0'), true)
  assert.equal(itemUnseen(null, 'e0'), false)
  assert.deepEqual(operationWrites.itemOpened({ id: BOT } as BotRecord), { method: 'bots.items.owner.opened', params: { botId: BOT } })
})

test("the header's menus are Orca's: statuses with Waiting…, snooze presets, Waiting's question, the close note, who acts", () => {
  const choices = itemStatusChoices()
  assert.deepEqual(choices.map((c) => c.status), ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'])
  assert.equal(choices.find((c) => c.status === 'waiting')!.name, 'Waiting…')
  assert.equal(choices.find((c) => c.status === 'working')!.name, 'In progress')
  // A Tuesday at 10 AM: Later today at 6 PM, Tomorrow and Monday at 9 AM.
  const tuesday = new Date(2026, 11, 15, 10, 0).getTime()
  const presets = snoozeChoices(tuesday)
  assert.deepEqual(presets.map((p) => p.name), ['Later today', 'Tomorrow', 'Monday'])
  assert.equal(new Date(presets[0]!.at).getHours(), 18)
  assert.ok(presets.every((p) => p.when.length > 0))
  assert.equal(itemSnoozed({ status: 'working', snoozedUntil: tuesday + 1 }, tuesday), true)
  assert.equal(itemSnoozed({ status: 'done', snoozedUntil: tuesday + 1 }, tuesday), false)
  assert.match(snoozedUntilLine(presets[1]!.at, tuesday), /^Snoozed until /)
  assert.equal(waitingAsk('Sofa').title, 'What is Sofa waiting on?')
  assert.equal(closeNoteLead('canceled'), 'Canceled:')
  assert.equal(closeNoteLead('done'), 'Done:')
  assert.equal(itemIsOpen('needs_you'), true)
  assert.equal(itemIsOpen('canceled'), false)
  const owner = { botId: BOT, name: 'Seller' }
  assert.equal(assigneeName(null, owner, 'Seller'), 'Seller')
  assert.equal(assigneeName({ kind: 'owner' }, owner, 'Seller'), 'You')
  assert.equal(assigneeName({ kind: 'bot', botId: 'b2', name: 'Scout' }, owner, 'Seller'), 'Scout')
  assert.equal(assigneeName({ kind: 'bot', botId: 'b2', name: null }, owner, 'Seller'), 'Another agent')
})

test("the header's writes are Orca's owner methods: a status with Waiting's note, and a reassign", () => {
  const bot = { id: BOT } as BotRecord
  assert.deepEqual(operationWrites.itemStatus(bot, ['u2'], 'waiting', 'The buyer'),
    { method: 'bots.items.owner.status', params: { botId: BOT, items: ['u2'], status: 'waiting', note: 'The buyer' } })
  assert.deepEqual(operationWrites.itemStatus(bot, ['u2'], 'done'),
    { method: 'bots.items.owner.status', params: { botId: BOT, items: ['u2'], status: 'done' } })
  assert.deepEqual(operationWrites.itemReassign(bot, 'u2', { kind: 'owner' }),
    { method: 'bots.items.owner.reassign', params: { botId: BOT, item: 'u2', assignee: { kind: 'owner' } } })
  assert.throws(() => operationWrites.itemStatus(bot, ['u2'], 'nonsense'))
})

test("the links are Orca's chips: workers, then PRs and issues, then pages, files and waits; a finished worker last", () => {
  const worker = (ref: string, state: 'working' | 'completed', chat?: string): ItemLink => ({
    kind: 'dispatch', ref, latest: null, title: `Worker ${ref}`, state, host: null, startedAt: 1, settledAt: null,
    report: state === 'completed' ? { subject: 'Listed it', body: null } : null, pr: null, ...(chat ? { chat } : {}),
  })
  const links: ItemLink[] = [
    { kind: 'file', ref: 'notes/sofa.md' },
    worker('ctx_done', 'completed', 'w-done'),
    { kind: 'url', ref: 'https://example.com/sofa/' },
    { kind: 'pr', ref: 'o/r#4', pr: { shown: true, ref: 'o/r#4', number: 4, url: 'https://github.com/o/r/pull/4', state: 'merged',
      checks: 'success', review: null, title: 'Price the sofa', checkedAt: 1 } },
    { kind: 'url', ref: 'https://github.com/o/r/issues/9' },
    { kind: 'automation', ref: 'a1', name: 'PR o/r#4', active: true,
      on: [{ source: 'github', event: 'pull_request', subject: 'o/r#4' }] },
    { kind: 'automation', ref: 'a2', name: 'Ended', active: false },
    worker('ctx_live', 'working', 'w-live'),
  ]
  const { chips, all } = itemLinkChips(links)
  assert.deepEqual(chips.map((chip) => chip.kind), ['worker', 'github', 'github', 'web', 'file', 'automation', 'worker'])
  assert.deepEqual(all.map((chip) => chip.key)[0], 'dispatch:ctx_done')
  const [live, , , web, file, wait, done] = chips
  assert.deepEqual([live!.label, live!.state, live!.chat], ['Worker ctx_live', 'running', 'w-live'])
  assert.deepEqual([done!.state, done!.chat, done!.tip], ['done', 'w-done', 'Listed it'])
  const pr = chips.find((chip) => chip.type === 'pr')!
  assert.deepEqual([pr.label, pr.suffix, pr.tip, pr.url], ['Price the sofa', '#4', 'Merged · Checks passing · o/r', 'https://github.com/o/r/pull/4'])
  const issue = chips.find((chip) => chip.type === 'issue')!
  assert.deepEqual([issue.label, issue.tip], ['Issue #9', 'Not read yet · o/r'])
  assert.deepEqual([web!.label, web!.tip, web!.url], ['example.com/sofa', 'example.com', 'https://example.com/sofa/'])
  assert.deepEqual([file!.label, file!.tip, file!.url], ['sofa.md', 'notes/sofa.md', null])
  assert.deepEqual([wait!.label, wait!.tip], ['Watching PR #4', 'Will wake the agent for this item'])
  // A file's chip opens the path the bot linked; a wait's chip finds its card by its automation.
  assert.deepEqual([file!.ref, wait!.ref], ['notes/sofa.md', 'a1'])
  assert.equal(moreLinksLabel(3), '3 more links')
  assert.deepEqual(itemLinkChips([]), { chips: [], all: [] })
})

test('an open item steps through the group it opened from, in its order, with no wrap-around', () => {
  const groups = [{ id: 'needs_you', items: [{ uid: 'a' }] }, { id: 'working', items: [{ uid: 'b' }, { uid: 'c' }, { uid: 'd' }] }]
  const walk = itemWalkOf(groups, 'c')
  assert.deepEqual(walk, { uids: ['b', 'c', 'd'], total: 3 })
  assert.equal(itemWalkStep(walk, 'c', -1), 'b')
  assert.equal(itemWalkStep(walk, 'c', 1), 'd')
  assert.equal(itemWalkStep(walk, 'd', 1), null)
  assert.equal(itemWalkStep(walk, 'b', -1), null)
  assert.deepEqual(itemPlace(walk, 'c'), { short: '2 / 3', long: '2 of 3', group: 'Item 2 of 3' })
  assert.equal(itemWalkOf(groups, 'nowhere'), null)
  assert.equal(itemPlace(null, 'c'), null)
})

test("an ask of several questions is Orca's steps: lines answered so far, and one comment for the picks", () => {
  const ask = { context: 'Plan the week.', questions: [
    { prompt: 'Which goal first?', options: [{ label: 'Sofa' }, { label: 'Grants' }] },
    { prompt: 'Who reviews it?', options: [{ label: 'You' }, { label: 'Scout' }], recommended: 1 },
    { prompt: 'Due when?', options: [] }] }
  const decisions = [
    { question: 'Which goal first?', replies: [{ label: 'Sofa', recommended: false }, { label: 'Grants', recommended: false }] },
    { question: 'Who reviews it?', replies: [{ label: 'You', recommended: false }, { label: 'Scout', recommended: true }] },
    { question: 'Due when?', replies: [] }]
  const asking: ItemRead = { ...item, status: 'needs_you', question: { eventId: 'e2', text: 'Plan the week.', gist: 'Plan the week.', decisions },
    events: [
      { id: 'e1', kind: 'made', at: 1, actor: { kind: 'bot', botId: BOT }, data: { status: 'planned' } },
      { id: 'e2', kind: 'commented', at: 2, actor: { kind: 'bot', botId: BOT }, data: { text: 'Plan the week.' }, ask },
      { id: 'e3', kind: 'status', at: 2, actor: { kind: 'bot', botId: BOT }, data: { from: 'planned', to: 'needs_you' } },
    ] }
  const steps = itemAskSteps(asking)!
  assert.equal(steps.askId, 'e2')
  assert.deepEqual(steps.lines.map((line) => [line.line, line.answered]), [['Which goal first?', null], ['Who reviews it?', null], ['Due when?', null]])
  assert.deepEqual(steps.lines[1]!.replies.map((reply) => reply.label), ['Scout', 'You'], 'the recommended reply first')
  assert.equal(heldAnswersText(steps, ['Grants', null, 'Friday']), 'Which goal first? → Grants\nDue when? → Friday')
  assert.equal(heldAnswersText(steps, ['Grants', null, null], 'And keep it short'), 'Which goal first? → Grants\nAnd keep it short')
  assert.deepEqual(itemReplyTarget(asking), { eventId: 'e2', line: 'Which goal first?', replies: true })
  // A comment that answered the first line: the box replies to the next.
  const partly: ItemRead = { ...asking, events: [...asking.events,
    { id: 'e4', kind: 'commented', at: 3, actor: { kind: 'owner' }, data: { text: 'Which goal first? → Sofa', answers: 'e2' } }] }
  assert.deepEqual(itemAskSteps(partly)!.lines.map((line) => line.answered), ['Sofa', null, null])
  assert.deepEqual(itemReplyTarget(partly), { eventId: 'e2', line: 'Who reviews it?', replies: true })
  assert.equal(answeredCount(1, 3, 0), '1 of 3 answered')
  assert.equal(answeredCount(1, 3, 1), '1 answered, 1 skipped')
  assert.equal(commentPlaceholder({ replies: true }, 'Seller'), 'Reply or pick an option')
  assert.equal(commentPlaceholder({ replies: false }, 'Seller'), 'Reply to Seller…')
  assert.equal(commentPlaceholder(null, 'Seller'), 'Add a comment…')
  assert.equal(foldedLabel('Which goal first?'), 'Which goal first')
  assert.equal(foldedLabel('Which of these grants should we apply to first?'), 'Which of these grants s…')
  // One question is no steps; the box still replies to it.
  assert.equal(itemAskSteps(item), null)
})

test("a Waiting item's move to Waiting is the one its Waiting card stands in for", () => {
  const waiting: ItemRead = { ...item, status: 'waiting', wait: { text: 'The buyer', at: 5 }, events: [
    { id: 'e1', kind: 'status', at: 4, actor: { kind: 'owner' }, data: { from: 'working', to: 'waiting' } },
    { id: 'e2', kind: 'commented', at: 5, actor: { kind: 'bot', botId: BOT }, data: { text: 'Still on it' } }] }
  assert.equal(itemWaitEventId(waiting), 'e1')
  assert.equal(itemWaitEventId({ ...waiting, status: 'working' }), null)
  assert.equal(itemWaitEventId({ ...waiting, wait: null }), null)
})

test("a pick-several question's answer is the checked replies in its order, then the user's words (botItemPicksText)", () => {
  const replies = [{ label: 'Sofa', recommended: false }, { label: 'Lamp', recommended: false }, { label: 'Desk', recommended: true }]
  assert.equal(picksText(replies, ['Desk', 'Sofa']), 'Sofa, Desk')
  assert.equal(picksText(replies, ['Lamp'], ' and the rug '), 'Lamp, and the rug')
  assert.deepEqual(splitPicks(replies, 'Sofa, Desk'), { labels: ['Sofa', 'Desk'], other: '' })
  assert.deepEqual(splitPicks(replies, 'Lamp, and the rug'), { labels: ['Lamp'], other: 'and the rug' })
  const multi: ItemRead = { ...item, question: { eventId: 'e2', text: '', gist: '', decisions: [
    { question: 'Which?', replies, multi: true }, { question: 'When?', replies: [] }] },
    events: [
      { id: 'e2', kind: 'commented', at: 2, actor: { kind: 'bot', botId: BOT }, data: { text: 'Pick' },
        ask: { questions: [{ prompt: 'Which?', options: replies.map(({ label }) => ({ label })), recommended: 2, multi: true },
          { prompt: 'When?', options: [] }] } },
      { id: 'e3', kind: 'status', at: 2, actor: { kind: 'bot', botId: BOT }, data: { from: 'planned', to: 'needs_you' } },
    ] }
  assert.deepEqual(itemAskSteps(multi)!.lines.map((line) => line.multi), [true, false])
})

test("Pick a time… offers Orca's quarter hours from now to its cap, starting on 9 AM, a past time rolling on", () => {
  const now = new Date(2026, 11, 14, 15, 7).getTime()
  const { first, last, minutes } = snoozePickRange(now)
  assert.equal(first, new Date(2026, 11, 14).getTime(), 'today still has open quarter hours')
  assert.ok(last > first)
  assert.equal(minutes, 9 * 60)
  const today = snoozeSlots(first, now)
  assert.equal(today[0]!.minutes, 15 * 60 + 15, 'the first open quarter hour after 3:07 PM')
  assert.equal(today[0]!.at, new Date(2026, 11, 14, 15, 15).getTime())
  assert.equal(snoozeSlots(new Date(2026, 11, 15).getTime(), now).length, 96)
  assert.equal(snoozePickAt(first, 9 * 60, now), new Date(2026, 11, 14, 15, 15).getTime(), '9 AM has passed today')
  assert.equal(snoozePickAt(new Date(2026, 11, 15).getTime(), 9 * 60, now), new Date(2026, 11, 15, 9, 0).getTime())
})

test("a wait's card says its deadline as Orca's wait rows do, and a comment carries its images", () => {
  const now = new Date(2026, 11, 14, 15, 0).getTime()
  assert.equal(waitDeadline(null, now), 'No deadline')
  assert.match(waitDeadline(new Date(2026, 11, 14, 17, 0).getTime(), now), /^Until 5:00\sPM$/)
  const write = operationWrites.itemComment({ id: BOT } as BotRecord, 'u2', 'Here', undefined, ['/s/agent-session-attachments/x/shot.png'])
  assert.deepEqual(write.params, { botId: BOT, item: 'u2', text: 'Here', images: ['/s/agent-session-attachments/x/shot.png'] })
  assert.equal('images' in operationWrites.itemComment({ id: BOT } as BotRecord, 'u2', 'Here', undefined, []).params, false)
})
