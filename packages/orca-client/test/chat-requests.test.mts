import assert from 'node:assert/strict';
import test from 'node:test';
import { chatAction, interactionSlashMode, questionFields, questionResponse } from '../src/chat-requests';

test('a recovered grouped question retains exact host ids and free text', () => {
  const fields = questionFields({
    kind: 'question',
    questions: [
      { id: ' field ', question: 'Choose', multiSelect: true, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
      { id: 'custom', question: 'Name', options: [], freeTextQuestionId: 'custom', freeTextInput: { allowEmpty: true } },
    ],
  });
  assert.deepEqual(questionResponse(fields, [{ optionIds: ['b', 'a'], other: '' }, { optionIds: [], other: '' }]), [
    { questionId: ' field ', optionIds: ['b', 'a'] },
    { questionId: 'custom', optionIds: [], other: '' },
  ]);
});

test('a blank required field cannot submit a grouped answer', () => {
  const fields = questionFields({ kind: 'question', question: 'Choose', options: [{ id: 'a', label: 'A' }] });
  assert.equal(questionResponse(fields, [{ optionIds: [], other: '' }]), null);
});

test('the slash picker routes only supported exact interaction commands', () => {
  assert.equal(interactionSlashMode('codex', '/plan ', true), 'plan');
  assert.equal(interactionSlashMode('codex', '/default', true), 'default');
  assert.equal(interactionSlashMode('claude', '/plan', true), 'plan');
  assert.equal(interactionSlashMode('claude', '/default', true), null);
  assert.equal(interactionSlashMode('codex', '/plan text', true), null);
  assert.equal(interactionSlashMode('codex', '/plan', false), null);
});

test('a press an app gave no reason for not taking names that app, never another', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 502 }));
  await assert.rejects(chatAction('claude-code~1', 'requests/q/cancel', {}), { message: 'Claude Code did not complete the action.' });
  await assert.rejects(chatAction('1', 'requests/q/cancel', {}), { message: 'Orca did not complete the action.' });
});
