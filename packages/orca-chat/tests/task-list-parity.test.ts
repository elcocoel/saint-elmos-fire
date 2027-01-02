// The to-do list above the message box (src/task-list.ts): Orca 1.4.309's own rules over the items Fire holds.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dockedTaskList, taskProgressLabel } from '../src/task-list'

const user = (n: number, turn: string) => ({ itemId: `u${n}`, sequence: n, turnScope: { kind: 'turn', turnItemId: turn }, body: { kind: 'message', role: 'user', blocks: [] } })
const steps = (...status: string[]) => status.map((one, i) => ({ title: `Step ${i + 1}`, status: one }))
const tasks = (n: number, turn: string, ...status: string[]) => ({ itemId: `t${n}`, sequence: n, turnScope: { kind: 'turn', turnItemId: turn }, body: { kind: 'tasks', name: 'update_steps', input: { steps: steps(...status) } } })
const statuses = (items: Record<string, unknown>[]) => dockedTaskList(items)?.tasks.map((task) => task.status) ?? null

test('the newest list is the one shown, and an empty one takes it away', () => {
  const items = [user(1, 'a'), tasks(2, 'a', 'in_progress', 'pending'), tasks(3, 'a', 'completed', 'in_progress')]
  assert.deepEqual(statuses([...items].reverse()), ['completed', 'in_progress'])
  assert.equal(statuses([...items, tasks(4, 'a')]), null)
})

test('a finished list stays until a later turn begins; words into its own turn begin none', () => {
  const done = [user(1, 'a'), tasks(2, 'a', 'completed', 'skipped')]
  assert.deepEqual(statuses([...done, user(3, 'a')]), ['completed', 'skipped'])
  assert.equal(statuses([...done, user(3, 'b')]), null)
  assert.deepEqual(statuses([user(1, 'a'), tasks(2, 'a', 'completed', 'pending'), user(3, 'b')]), ['completed', 'pending'])
})

test("Orca's own chats: a list tool's call, and Codex's plan as a provider frame", () => {
  const todo = (state: string, input: unknown) => ({ itemId: `c-${state}`, sequence: state === 'failed' ? 9 : 2, body: { kind: 'tool-call', name: 'TodoWrite', state, input: JSON.stringify(input) } })
  const todos = { todos: [{ content: 'Read it', activeForm: 'Reading it', status: 'in_progress' }] }
  assert.deepEqual(dockedTaskList([todo('completed', todos), todo('failed', { todos: [] })])?.tasks, [{ content: 'Read it', activeForm: 'Reading it', status: 'in_progress' }])
  const head = JSON.stringify({ explanation: 'Because', plan: [{ step: 'Read it', status: 'inProgress' }] })
  const frame = { itemId: 'f', sequence: 1, body: { kind: 'status', text: 'x', providerFrame: { provider: 'codex', kind: 'notification:turn/plan/updated', payload: { head, truncated: false } } } }
  assert.deepEqual(dockedTaskList([frame]), { tasks: [{ content: 'Read it', status: 'in_progress' }], explanation: 'Because' })
  assert.equal(dockedTaskList([{ ...frame, agentId: 'helper' }]), null)
  assert.equal(taskProgressLabel(1, 2), '1 of 2 tasks completed')
})

test('the order its steps were finished in comes with the list it was told of', () => {
  const told = (item: ReturnType<typeof tasks>, finished: string[]) => ({ ...item, body: { ...item.body, finished } })
  const items = [told(tasks(1, 'a', 'completed', 'completed'), ['Step 2', 'Step 1']), tasks(2, 'a', 'completed', 'in_progress')]
  assert.equal(dockedTaskList(items)?.finished, undefined)
  assert.deepEqual(dockedTaskList(items.slice(0, 1))?.finished, ['Step 2', 'Step 1'])
})
