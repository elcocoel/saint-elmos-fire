// The worker chip as Fire computes it (src/dock.ts, which calls Orca's copied code) on the inputs Orca's own tests use,
// against the words those tests expect: Orca 1.4.309
// src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-command-group.test.tsx (the chip, its spoken
// name, the open panel's region and groups). Plus the parts Orca keeps in components: needs-you from an open
// approval, a lost feed, the head actions and the approval stack.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { approvalAnswerParams, approvalStack, planDock, type DockInput, type WorkerApprovalEntry, type WorkerDockRowView } from '../src/dock'
import type { AgentSessionBackgroundTask } from '../lift/src/shared/agent-session/background-tasks/agent-session-background-task-wire'

function command(id: string, description = `make target-${id}`): AgentSessionBackgroundTask {
  return { id, kind: 'command', description, state: 'working', startedAt: 10, stoppable: true }
}
function subagent(id: string): AgentSessionBackgroundTask {
  return { id, kind: 'agent', description: `Explore ${id}`, state: 'working', startedAt: 10 }
}
function worker(id: string, state: WorkerDockRowView['state'] = 'running'): WorkerDockRowView {
  return {
    id: `home/source/worker/${id}`,
    dispatchId: `attempt-${id}`,
    source: 'source',
    kind: 'worker',
    name: `Worker ${id}`,
    title: `Review change ${id}`,
    model: null,
    state,
    changedAt: 100,
    startedAt: 0,
    reason: null,
    settlement: state === 'failed' ? 'failed' : null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true
  }
}

function input({ tasks = [], workers = [], approvals = [], dockLive = true }: {
  tasks?: AgentSessionBackgroundTask[]
  workers?: WorkerDockRowView[]
  approvals?: WorkerApprovalEntry[]
  dockLive?: boolean
}): DockInput {
  return {
    sessionId: 'session-1',
    dock: {
      revision: 1,
      expired: false,
      anchor: null,
      identities: workers.map(({ id, dispatchId, state, changedAt, ownerActionsAvailable, settlement }) =>
        ({ id, dispatchId, state, changedAt, ownerActionsAvailable, settlement, hasModel: false })),
      rows: workers
    },
    dockLive,
    approvals,
    backgroundTasks: {
      state: 'monitoring',
      tasks,
      supportsTaskStop: true,
      ...(workers.length ? { workerDock: { revision: '1', open: true } } : {})
    },
    items: [],
    now: 1_000
  }
}

const folded: [string, Parameters<typeof input>[0], string, string][] = [
  ['workers only', { workers: [worker('a'), worker('b')] }, '2 running', '2 running'],
  ['subagents only', { tasks: [subagent('sub-1'), subagent('sub-2')] }, '2 running', '2 running'],
  ['commands only', { tasks: [command('shell-1')] }, '1 background command', '1 background command'],
  ['subagents and commands', { tasks: [subagent('sub-1'), subagent('sub-2'), command('shell-1'), command('shell-2')] },
    '2 subagents · 2 commands', '2 subagents, 2 background commands'],
  ['one subagent and one command', { tasks: [subagent('sub-1'), command('shell-1')] }, '1 subagent · 1 command',
    '1 subagent, 1 background command'],
  ['workers and commands', { workers: [worker('a'), worker('b')], tasks: [command('shell-1')] }, '2 workers · 1 command',
    '2 workers, 1 background command'],
  ['workers and subagents without commands', { workers: [worker('a')], tasks: [subagent('sub-1'), subagent('sub-2')] },
    '1 worker · 2 subagents', '1 worker, 2 subagents'],
  ['workers, subagents, and commands', { workers: [worker('a')], tasks: [subagent('sub-1'), command('shell-1')] },
    '1 worker · 1 subagent · 1 command', '1 worker, 1 subagent, 1 background command']
]
for (const [name, given, text, spoken] of folded) {
  test(`folded chip with ${name}`, () => {
    const plan = planDock(input(given))
    assert.equal(plan.shown, true)
    assert.equal(plan.chip.label, text)
    assert.equal(plan.chip.spoken, spoken)
  })
}

test('subagent wording when idle subagents or attention rows show counts', () => {
  assert.equal(planDock(input({ tasks: [{ id: 'sub-1', kind: 'agent', description: 'Explore', state: 'idle', startedAt: 10 }] })).chip.label, '1 subagent')
  assert.equal(planDock(input({ workers: [worker('a', 'needs-you')], tasks: [subagent('sub-1')] })).chip.label, '1 needs you · 1 worker · 1 subagent')
})

test('nothing with no rows', () => {
  assert.equal(planDock(input({})).shown, false)
})

test('all-failed reads every listed row, commands included', () => {
  // Orca's test checks this as a substring (toHaveTextContent); its chip reads the failure first.
  const label = planDock(input({ workers: [worker('a', 'failed')], tasks: [command('shell-1')] })).chip.label
  assert.ok(label.includes('1 worker · 1 command'))
  assert.equal(label, '1 needs you · 1 worker · 1 command')
  assert.equal(planDock(input({ workers: [worker('a', 'failed'), worker('b', 'failed')] })).chip.label, '2 failed')
})

test('a terminal mark only when only commands run', () => {
  assert.equal(planDock(input({ tasks: [command('shell-1')] })).chip.commandsOnly, true)
  assert.equal(planDock(input({ workers: [worker('a')], tasks: [command('shell-1')] })).chip.commandsOnly, false)
  assert.equal(planDock(input({ tasks: [subagent('sub-1'), command('shell-1')] })).chip.commandsOnly, false)
})

const regions: [string, Parameters<typeof input>[0], string, string][] = [
  ['workers only', { workers: [worker('a'), worker('b')] }, '2 running', 'Workers'],
  ['subagents only', { tasks: [subagent('sub-1'), subagent('sub-2')] }, '2 running', 'Subagents'],
  ['commands only', { tasks: [command('shell-1')] }, '1 background command', 'Background commands'],
  ['workers and commands', { workers: [worker('a')], tasks: [command('shell-1')] }, '1 worker · 1 command', 'Workers and background commands'],
  ['subagents and commands', { tasks: [subagent('sub-1'), command('shell-1')] }, '1 subagent · 1 command', 'Subagents and background commands'],
  ['workers and subagents', { workers: [worker('a')], tasks: [subagent('sub-1')] }, '1 worker · 1 subagent', 'Workers and subagents']
]
for (const [name, given, header, region] of regions) {
  test(`header and region with ${name}`, () => {
    const plan = planDock(input(given))
    assert.equal(plan.chip.label, header)
    assert.equal(plan.regionLabel, region)
  })
}

test('agents first, then the commands under their own group', () => {
  const plan = planDock(input({ workers: [worker('a')], tasks: [command('shell-1'), subagent('sub-1')] }))
  assert.deepEqual(plan.agents.rows.map((row) => row.title), ['Review change a', 'Explore sub-1'])
  assert.deepEqual(plan.commands.rows.map((row) => row.title), ['make target-shell-1'])
  assert.equal(plan.commands.label, 'Background commands')
})

const approval = (dispatchId: string, approvalId: string, askedAt: string, label = 'Worker a'): WorkerApprovalEntry => ({
  approval: {
    approvalId,
    state: 'open',
    worker: { dispatchId },
    summary: { title: `Run tests for ${approvalId}` },
    allowedActions: ['allow', 'deny']
  },
  at: askedAt,
  askedAt,
  worker: { label }
}) as unknown as WorkerApprovalEntry

test('an open approval turns its worker into Waiting on you, its question the title', () => {
  const plan = planDock(input({ workers: [worker('a'), worker('b')], approvals: [approval('attempt-a', 'p1', '1970-01-01T00:00:00.500Z')] }))
  assert.equal(plan.chip.label, '1 needs you · 2 workers')
  assert.equal(plan.chip.glyph, 'ask')
  const first = plan.agents.rows[0]
  assert.equal(first.row.state, 'needs-you')
  assert.equal(first.title, 'Run tests for p1')
  assert.equal(first.detail, 'Waiting on you')
  assert.deepEqual([first.work, first.under], ['waiting', ''])
})

test('a lost feed marks unsettled workers Status unavailable, without Stop', () => {
  const plan = planDock(input({ workers: [worker('a')], dockLive: false }))
  assert.equal(plan.agents.rows[0].row.state, 'unavailable')
  assert.equal(plan.agents.rows[0].detail, 'Status unavailable')
  assert.equal(plan.agents.rows[0].work, 'unverifiable')
  assert.equal(plan.agents.rows[0].action, null)
})

test('Clear failed once two failures can be cleared; Clear on a failed row, Stop on a running one', () => {
  const plan = planDock(input({ workers: [worker('a', 'failed'), worker('b', 'failed'), worker('c')] }))
  assert.equal(plan.head.clearAll?.label, 'Clear failed')
  assert.equal(plan.head.clearAll?.name, 'Clear all 2 failed workers')
  const actions = Object.fromEntries(plan.agents.rows.map((row) => [row.row.name, row.action?.action]))
  assert.deepEqual(actions, { 'Worker a': 'clear', 'Worker b': 'clear', 'Worker c': 'stop' })
})

test('the approval stack: newest asked first, the rest queued, Deny with the owner reason', () => {
  const a = approval('attempt-a', 'p1', '1970-01-01T00:00:00.100Z', 'Worker a')
  const b = approval('attempt-b', 'p2', '1970-01-01T00:00:00.200Z', 'Worker b')
  const stack = approvalStack([a, b], 1_000)
  assert.equal(stack.heading, 'Worker b · Waiting on you')
  assert.equal(stack.queuedHeading, '1 more waiting on you')
  assert.deepEqual(approvalAnswerParams(a, 'deny'), { dispatch: 'attempt-a', prompt: 'p1', decision: 'deny', reason: 'Denied by the owner.' })
})
