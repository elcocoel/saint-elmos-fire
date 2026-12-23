// A worker's row under its chat as Orca 1.4.315's BotChatTreeWorkerRow draws it (src/workers.ts), on Orca's own code.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workerElapsed, workerLine, workerLook, workerMeta, workerOpen, workerStopProblem } from '../src/settings'

const NOW = 1_800_000_000_000

test("a worker's time slot: the time it ran (Orca's formatNativeChatDuration), else what Orca says in its place", () => {
  assert.equal(workerElapsed({ key: 'a', title: 'A', state: 'running', startedAt: NOW - 3_725_000 }, NOW), '1h 2m 5s')
  assert.equal(workerElapsed({ key: 'b', title: 'B', state: 'done', startedAt: NOW - 9_000, settledAt: NOW }, NOW + 60_000), '9s')
  assert.equal(workerElapsed({ key: 'c', title: 'C', state: 'done', startedAt: NOW }, NOW), null) // no honest end
  assert.equal(workerMeta({ key: 'd', title: 'D', state: 'running', idle: true, waitsOnBackground: true }, 'Scout')?.text,
    'Waiting on its background task')
  assert.equal(workerMeta({ key: 'e', title: 'E', state: 'needs-you', idle: true }, 'Scout')?.tone, 'ask')
  assert.equal(workerMeta({ key: 'f', title: 'F', state: 'running' }, 'Scout'), null)
  assert.equal(workerLook({ key: 'g', title: 'G', state: 'running', idle: true }), 'idle')
  assert.deepEqual(['running', 'needs-you', 'asking-bot', 'unreachable', 'done', 'failed']
    .map((state) => workerOpen({ key: 'h', title: 'H', state })), [true, true, true, true, false, false])
  assert.equal(workerLine({ key: 'i', title: 'I', state: 'done', note: 'handed-over' }, 'Trip'), 'Trip · Handed over')
})

test("a stop is done only when Orca's receipt proves it: the worker settled and every helper's stop done", () => {
  assert.equal(workerStopProblem({ receipt: { state: 'stopped' } }, 'Draft'), null)
  assert.equal(workerStopProblem({ receipt: { state: 'stopped', helpers: [{ outcome: 'kept_open' }] } }, 'Draft'), null)
  assert.deepEqual(workerStopProblem({ receipt: { state: 'running', next: 'Try again.' } }, 'Draft'),
    { title: 'Orca couldn’t confirm the worker stopped.', reason: 'Try again.' })
  assert.deepEqual(workerStopProblem({ receipt: { state: 'stopped', helpers: [{ outcome: 'unconfirmed', lastError: 'No answer.' }] } }, 'Draft'),
    { title: 'Orca couldn’t confirm a helper of Draft stopped.', reason: 'No answer.' })
  assert.deepEqual(workerStopProblem({ error: 'Orca did not answer.' }, 'Draft'),
    { title: 'Orca couldn’t confirm the worker stopped.', reason: 'Orca did not answer.' })
})
