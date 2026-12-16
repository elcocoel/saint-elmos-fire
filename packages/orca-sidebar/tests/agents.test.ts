// The Agents body: Fire's plan from the desktop window's published verdicts lists what the window's own thread build
// lists, and the options change it as Orca's do.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Worktree } from '../lift/src/shared/worktree/types'
import type { Repo } from '../lift/src/shared/repository/repo-types'
import { chatPaneKey } from '../lift/src/shared/agent-session/view/chat-pane-address'
import { agentsList, agentsOptions, planAgents, windowThreads, windowVerdicts } from '../src/agents-view'
import { cardAgentRows, entryOf, rememberSessionStarts, type PsAgent, type PsRow, type WindowReads } from '../src/card-agents'

const NOW = Date.UTC(2026, 11, 13, 12)
const MIN = 60_000
const repo = { id: 'r1', displayName: 'alpha', path: '/scratch/alpha', kind: 'git' } as unknown as Repo
const worktree = { id: 'r1::/scratch/alpha', repoId: 'r1', displayName: 'main', branch: 'main', path: '/scratch/alpha' } as unknown as Worktree
const reads = { worktrees: [worktree], folderWorkspaces: [], lineage: {}, repos: [repo], settings: {} as never }

const agent = (sid: string, state: string, ago: number, extra: Partial<PsAgent> = {}): PsAgent => ({
  paneKey: chatPaneKey(sid), parentPaneKey: null, state: state as PsAgent['state'], agentType: 'claude', prompt: sid, taskTitle: null,
  displayName: null, lastAssistantMessage: `${sid} said`, toolName: null, toolInput: null, interrupted: false,
  stateStartedAt: NOW - ago, updatedAt: NOW - ago, ...(state === 'working' ? { hasLivePty: true as const } : {}), ...extra
})

function world(): PsRow[] {
  const lead = agent('lead', 'working', 5 * MIN)
  return [{ worktreeId: worktree.id, agents: [
    lead,
    agent('worker-done', 'done', 10 * MIN, { parentPaneKey: lead.paneKey }),
    agent('worker-live', 'working', 2 * MIN, { parentPaneKey: lead.paneKey }),
    agent('asks', 'blocked', 20 * MIN),
    agent('finished', 'done', 60 * MIN)
  ] }]
}

/** The ps rows with the verdicts Orca's window publishes for them. */
function published(ack: Record<string, number> = {}): PsRow[] {
  const ps = world()
  const panes = ps[0].agents!.map((a) => ({ entry: entryOf(a, worktree.id), worktreeId: worktree.id, hasLivePty: a.hasLivePty === true }))
  const verdicts = windowVerdicts(windowThreads(panes, reads, ack, {}, NOW), new Map(panes.map((p) => [p.entry.paneKey, p.entry])), ack)
  for (const a of ps[0].agents!) (a as PsAgent & { activity?: unknown }).activity = verdicts[a.paneKey]
  return ps
}

const keys = (plan: { groups: { key: string; rows: { key: string }[] }[] }) => plan.groups.map((g) => `${g.key}: ${g.rows.map((r) => r.key.slice(26, 40)).join(', ')}`)

test("the verdicts list what the window's own threads list", () => {
  const ps = published()
  const fire = planAgents(reads, {}, ps, NOW, agentsOptions({}))
  assert.equal(fire.source, 'window')
  const panes = ps[0].agents!.map((a) => ({ entry: entryOf(a, worktree.id), worktreeId: worktree.id, hasLivePty: a.hasLivePty === true }))
  const orca = agentsList(windowThreads(panes, reads, {}, {}, NOW), reads, {}, agentsOptions({}), NOW)
  assert.deepEqual(fire.groups, orca.groups)
  // A finished worker folds into its coordinator; a live one keeps its own row (activity-thread-child-agent.ts).
  const listed = fire.groups.flatMap((g) => g.rows.map((r) => r.title))
  assert.ok(!listed.includes('worker-done') && listed.includes('worker-live'))
})

test('the options: child agents, unread only, group by', () => {
  const ps = published({ [chatPaneKey('finished')]: NOW })
  const children = planAgents(reads, { agentsShowChildAgents: true }, ps, NOW, agentsOptions({ agentsShowChildAgents: true }))
  assert.ok(children.groups.some((g) => g.rows.some((r) => r.title === 'worker-done')))
  const unread = planAgents(reads, {}, ps, NOW, agentsOptions({ agentsReadFilter: 'unread' }))
  assert.ok(!unread.groups.some((g) => g.rows.some((r) => r.title === 'finished')))
  const none = planAgents(reads, {}, ps, NOW, agentsOptions({ agentsGroupBy: 'none' }))
  assert.deepEqual(none.groups.map((g) => g.key), ['all'])
  assert.deepEqual(keys(planAgents(reads, {}, ps, NOW, agentsOptions({ agentsGroupBy: 'worktree' }))).length, 1)
})

test('without a desktop window the list is built from the ps rows, and says so', () => {
  const plan = planAgents(reads, {}, world(), NOW, agentsOptions({}))
  assert.equal(plan.source, 'ps')
  assert.ok(plan.gaps.some((gap) => gap.includes('no desktop window')))
  assert.ok(plan.count > 0)
})

test("the inbox (app rail and activity center on): asks and outcomes, a live blocked agent is a To do, workers never", () => {
  const ps = published({ [chatPaneKey('finished')]: NOW })
  const inboxReads = { ...reads, settings: { experimentalAppRail: true, experimentalActivityCenter: true } as never }
  assert.equal(planAgents(reads, {}, ps, NOW, agentsOptions({})).inbox, null)
  const inbox = planAgents(inboxReads, {}, ps, NOW, agentsOptions({})).inbox!
  // Running work is never listed; a dispatched worker reports to its coordinator (activity-inbox.ts activityInboxKind).
  assert.deepEqual(inbox.rows.map((r) => r.title), ['asks', 'finished'])
  // Blocked twenty minutes ago is still live (stale only at 30): a to-do, never cleared, left alone by Mark all read.
  const asks = inbox.rows[0]
  assert.ok(asks.todo && !asks.news && !asks.clearable)
  assert.equal(inbox.rows[1].read, true) // read rows stay listed, below the unread
  assert.deepEqual(inbox.markAllReadKeys, [])
  // The same ask gone quiet two hours ago: news, read or cleared like any outcome.
  const quiet = published()
  Object.assign(quiet[0].agents!.find((a) => a.paneKey === chatPaneKey('asks'))!, { stateStartedAt: NOW - 120 * MIN, updatedAt: NOW - 120 * MIN })
  const panes = quiet[0].agents!.map((a) => ({ entry: entryOf(a, worktree.id), worktreeId: worktree.id, hasLivePty: a.hasLivePty === true }))
  const verdicts = windowVerdicts(windowThreads(panes, reads, {}, {}, NOW), new Map(panes.map((p) => [p.entry.paneKey, p.entry])), {})
  for (const a of quiet[0].agents!) (a as PsAgent & { activity?: unknown }).activity = verdicts[a.paneKey]
  const news = planAgents(inboxReads, {}, quiet, NOW, agentsOptions({})).inbox!
  const row = news.rows.find((r) => r.title === 'asks')!
  assert.ok(!row.todo && row.news && row.clearable)
  assert.ok(news.markAllReadKeys.includes(chatPaneKey('asks')))
  // Unreads and the status filter.
  assert.deepEqual(planAgents(inboxReads, { agentsReadFilter: 'unread' }, ps, NOW, agentsOptions({})).inbox!.rows.map((r) => r.title), ['asks'])
  assert.deepEqual(planAgents(inboxReads, { activityInboxStatusFilter: 'done' }, ps, NOW, agentsOptions({})).inbox!.rows.map((r) => r.title), ['finished'])
})

test("a card's lineage tree: workers under their coordinator, two or more idle ones behind their count, the folded signal", () => {
  const lead = agent('lead', 'working', 5 * MIN)
  const row: PsRow = { worktreeId: worktree.id, agents: [
    lead,
    agent('worker-live', 'blocked', 2 * MIN, { parentPaneKey: lead.paneKey }),
    agent('worker-idle-1', 'idle', 30 * MIN, { parentPaneKey: lead.paneKey }),
    agent('worker-idle-2', 'idle', 40 * MIN, { parentPaneKey: lead.paneKey }),
    agent('alone', 'done', 60 * MIN)
  ] }
  const rows = cardAgentRows(row, NOW, false)
  // buildAgentRowLineageTree: the workers are not roots; the coordinator carries "+3". Roots keep the card's order
  // (compareWorktreeAgentRows: the earlier session first).
  assert.deepEqual(rows.map((r) => r.title), ['alone', 'lead'])
  const top = rows[1]
  assert.equal(top.children, 3)
  // partitionIdleChildAgents: the live worker stays in the list, the two idle ones fold behind "2 idle".
  assert.deepEqual(top.childRows.map((r) => r.title), ['worker-live'])
  assert.deepEqual(top.idleRows.map((r) => r.title).sort(), ['worker-idle-1', 'worker-idle-2'])
  // buildCollapsedChildAgentSignalStates: the folded coordinator shows its most urgent worker's state.
  assert.equal(top.childSignal, 'blocked')
  assert.equal(rows[0].children, null)
  assert.deepEqual(rows[0].childRows, [])
})

test('one idle worker stays among the others; a quiet lineage gives no signal', () => {
  const lead = agent('lead', 'working', 5 * MIN)
  const row: PsRow = { worktreeId: worktree.id, agents: [
    lead,
    agent('worker-idle', 'idle', 30 * MIN, { parentPaneKey: lead.paneKey }),
    agent('worker-done', 'done', 40 * MIN, { parentPaneKey: lead.paneKey })
  ] }
  const [top] = cardAgentRows(row, NOW, false)
  assert.equal(top.childRows.length, 2)
  assert.deepEqual(top.idleRows, [])
  assert.equal(top.childSignal, null)
})

test("an inbox row's message line is its Markdown made one plain line, as Orca 1.4.310 draws it", () => {
  const ps = published()
  Object.assign(ps[0].agents!.find((a) => a.paneKey === chatPaneKey('finished'))!, {
    lastAssistantMessage: '## Shipped\n\n**Done**: see [the notes](https://example.com/notes) and `x.ts`.\n\n- one\n- two'
  })
  const inboxReads = { ...reads, settings: { experimentalAppRail: true, experimentalActivityCenter: true } as never }
  const row = planAgents(inboxReads, {}, ps, NOW, agentsOptions({})).inbox!.rows.find((r) => r.title === 'finished')!
  assert.equal(row.line, 'Shipped Done: see the notes and x.ts. one two')
})

test("a card's agents keep the order of their sessions' first starts, as Orca's client dates them, whatever their states do", () => {
  // Two terminal agents: "first" started its session an hour ago and began its current turn a minute ago; "second"
  // started twenty minutes ago and has worked since.
  const first = agent('first', 'working', 1 * MIN, { paneKey: 'tab-a:1' })
  const second = agent('second', 'working', 20 * MIN, { paneKey: 'tab-b:1' })
  const row: PsRow = { worktreeId: worktree.id, agents: [first, second] }
  const titles = (window: Partial<WindowReads>) => cardAgentRows(row, NOW, false, false, {}, window).map((r) => r.title)
  // With nothing to date them by but the current state's clock, the later turn sorts last.
  assert.deepEqual(titles({}), ['second', 'first'])
  // The terminal tab's agentStatus carries the window's accepted first start (firstStateStartedAt): it decides.
  assert.deepEqual(titles({ agentStatus: { 'tab-a:1': { firstStateStartedAt: NOW - 60 * MIN } } }), ['first', 'second'])
  // Without a desktop window the host sends no first start; the page accepts what it saw first and keeps it.
  const earlier: PsRow = { worktreeId: worktree.id, agents: [{ ...first, stateStartedAt: NOW - 60 * MIN }, second] }
  const seen = rememberSessionStarts({ ps: { worktrees: [earlier] }, tabs: [], now: NOW - 30 * MIN })
  assert.equal(seen['tab-a:1'].firstStateStartedAt, NOW - 60 * MIN)
  assert.deepEqual(titles({ sessionStarts: seen }), ['first', 'second'])
  // An unchanged read changes nothing (the same object back, so the page writes nothing).
  const window: WindowReads = { ps: { worktrees: [row] }, tabs: [], now: NOW, sessionStarts: seen }
  assert.equal(rememberSessionStarts(window), seen)
  // A new provider session in the same pane dates the agent afresh (resolveAgentSessionStartedAt sessionChanged).
  const before = { ...seen, 'tab-a:1': { ...seen['tab-a:1'], providerSession: { key: 'session_id' as const, id: 'one' } } } as WindowReads['sessionStarts']
  const swapped = { agentStatus: { 'tab-a:1': { providerSession: { key: 'session_id' as const, id: 'two' } } }, sessionStarts: before } as Partial<WindowReads>
  assert.deepEqual(titles(swapped), ['second', 'first'])
  // So does another agent in the pane.
  const other = { sessionStarts: { ...seen, 'tab-a:1': { ...seen['tab-a:1'], agentType: 'codex' } } } as Partial<WindowReads>
  assert.deepEqual(titles(other), ['second', 'first'])
})

test('a session unseen for a day is forgotten; one seen stays', () => {
  const seen = { 'gone:1': { firstStateStartedAt: NOW - 3 * 24 * 60 * MIN, seenAt: NOW - 2 * 24 * 60 * MIN } }
  const next = rememberSessionStarts({ ps: { worktrees: [] }, tabs: [], now: NOW, sessionStarts: seen })
  assert.deepEqual(next, {})
  const kept = { 'away:1': { firstStateStartedAt: NOW - 60 * MIN, seenAt: NOW - 60 * MIN } }
  assert.equal(rememberSessionStarts({ ps: { worktrees: [] }, tabs: [], now: NOW, sessionStarts: kept }), kept)
})
