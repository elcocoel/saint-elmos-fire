// The needs-input alert's body as Fire computes it (src/notification-body.ts, Orca's code) on the inputs Orca's own
// test uses, against what that test expects: Orca 1.4.309 src/main/ipc/notifications/notification-options.test.ts
// ("…a pending question…" and "falls back on markup-only replies/questions…"), plus the 180-character cut
// (NOTIFICATION_BODY_PREVIEW_MAX_LENGTH) and what Fire does without a question. Then Fire's port against Orca's whole
// file (lifted, the oracle; it is not in the page) on the same inputs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildNotificationOptions } from '../lift/src/main/ipc/notifications/notification-options'
import { pendingQuestionNotificationBody } from '../src/notification-body'

test("a pending question is the body, as plain text (Orca's case)", () => {
  assert.equal(
    pendingQuestionNotificationBody('Should I update **config.ts** or keep `legacy_mode`?', 'claude'),
    'Should I update config.ts or keep legacy_mode?'
  )
})

test("a markup-only question falls back to Orca's agent line (Orca's case)", () => {
  assert.equal(pendingQuestionNotificationBody('---', 'claude'), 'Claude needs input.')
  assert.equal(pendingQuestionNotificationBody('---'), 'Agent needs input.')
})

test('a long question is cut at 180 characters with an ellipsis; spaces and lines fold', () => {
  const body = pendingQuestionNotificationBody(`Pick one:\n\n${'word '.repeat(80)}`, 'codex')!
  assert.equal(body.length, 180)
  assert.ok(body.startsWith('Pick one: word word') && body.endsWith('…'))
})

test('without a question there is no Orca body (Fire keeps the chat title)', () => {
  assert.equal(pendingQuestionNotificationBody(undefined), null)
  assert.equal(pendingQuestionNotificationBody(null, 'claude'), null)
  assert.equal(pendingQuestionNotificationBody('   ', 'claude'), null)
})

test("Fire's body is Orca's own buildNotificationOptions body for a blocked chat with that question", () => {
  const questions = [
    'Should I update **config.ts** or keep `legacy_mode`?', '---', '# Heading\n\n> quoted *choice*', '```\ncode only\n```',
    'Use [the docs](https://example.com) or ~~not~~?', `${'é'.repeat(179)}😀tail`, `  ${'long line '.repeat(60)}  `,
    'Tabs\tand\nnewlines\r\nfold', '`a` | `b`', '- one\n- two\n- three'
  ]
  for (const agent of ['claude', 'codex', 'opencode', 'unknown-agent', undefined]) {
    for (const question of questions) {
      const orca = buildNotificationOptions({
        source: 'agent-task-complete', ...(agent ? { agentType: agent } : {}), agentState: 'blocked',
        agentPendingPrompt: { question }
      }).body
      assert.equal(pendingQuestionNotificationBody(question, agent), orca, JSON.stringify({ agent, question }))
    }
  }
})
