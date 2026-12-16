// Read-only chats carry on here: the floor opens the live copy where its source was, and only for a lane move the page
// didn't ask for (carry-on.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

const { carriedOnTo, carryOnStep } = await import('../src/carry-on.ts');

test('a lane move from the chat in view to another chat of the same app is a candidate copy', () => {
  assert.equal(carriedOnTo('claude~a', 'claude~cont-1', 'claude~a'), 'claude~cont-1');
  assert.equal(carriedOnTo('claude~a', 'claude~b', 'claude~b'), null, 'the page asked for it: the new chat is in view');
  assert.equal(carriedOnTo('claude~a', 'codex~c', 'claude~a'), null, 'another app: never a copy');
  assert.equal(carriedOnTo('claude_orca1', 'claude_orca2', 'claude_orca1'), null, "Orca's own chats don't carry on");
  assert.equal(carriedOnTo('claude~a', null, 'claude~a'), null, 'let go (a hide): nothing to open');
  assert.equal(carriedOnTo(null, 'claude~cont-1', null), null);
  assert.equal(carriedOnTo('claude~a', 'claude~a', 'claude~a'), null);
});

test('the candidate opens once its row says it continues the chat in view; otherwise read again or let go', () => {
  const pending = { copy: 'claude~cont-1', source: 'claude~a' };
  assert.equal(carryOnStep(pending, 'claude~a', 'claude~a'), 'open');
  assert.equal(carryOnStep(pending, 'claude~a', undefined), 'read', 'not listed yet: read the tree now');
  assert.equal(carryOnStep(pending, 'claude~a', null), 'drop', 'listed, and not a copy of it');
  assert.equal(carryOnStep(pending, 'claude~b', 'claude~a'), 'drop', 'the user moved on to another chat');
});
