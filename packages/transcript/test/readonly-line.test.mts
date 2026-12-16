// Read-only chats carry on here: the composer's one quiet line for a read-only chat of another app that can't be
// carried on here, in the app's own words; nothing when it can (a send then carries it on, and says so).
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));

const { continuedLine, readOnlyLine } = await import('../src/orca/components/native-chat/ChatWorkspaceLine.tsx');
const { setOffers } = await import('@elmo/orca-client/offers.ts');

test("a read-only chat its app can't carry on says so in one line, with the app's reason", () => {
  setOffers([{ id: 'claude', state: 'connected', switchedOn: ['see', 'drive'],
    notOffered: { continue: "The Claude app can't resume this chat outside its window." } }]);
  const where = { sessionId: 'claude~s1', readOnly: 'This chat is read-only here: another program is writing to it.' };
  assert.equal(readOnlyLine({ ...where, carriesOn: false }), "Read-only here. The Claude app can't resume this chat outside its window.");
  assert.equal(readOnlyLine({ ...where, carriesOn: true }), null, 'a send carries it on: nothing to say yet');
  assert.equal(readOnlyLine({ sessionId: 'claude~s2', readOnly: null, carriesOn: false }), null, 'a writable chat');
  setOffers([{ id: 'claude', state: 'connected', switchedOn: ['see', 'drive'] }]);
  assert.equal(readOnlyLine({ ...where, carriesOn: false }), null, "the app said nothing: a send asks it, and its answer shows");
});

test('a live copy says, for as long as it is open, which chat it carries on and that the app\'s own is untouched', () => {
  const where = { continues: { sessionId: 'claude~s1', title: 'Fix the login bug', app: 'Claude Code' } };
  assert.equal(continuedLine(where), "Carried on in a live copy of Fix the login bug. Claude Code's own chat is untouched.");
  assert.equal(continuedLine({ continues: null }), null, 'not a copy');
  assert.equal(continuedLine({}), null, "Orca's chats, and bridges that don't say");
});
