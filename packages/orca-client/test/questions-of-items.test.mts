// Another app's chat has no Orca journal: its open questions, and the way to a closed one, are read from what it has.
import assert from 'node:assert/strict';
import test from 'node:test';

import { questionsOfItems } from '../src/chat-requests.ts';
import { closedInItsApp, type OrcaTree } from '../src/orca-tree.ts';
import type { ItemView } from '../src/companion-api.ts';

const question = (itemId: string, state: string): ItemView => ({
  itemId, revision: 7, kind: 'question',
  orca: { body: { kind: 'question', questions: [{ id: 'q', question: 'Tea?', multiSelect: false, options: [] }], resolution: { state } } },
});

test('only questions still waiting are asked, each with the revision the user sees', () => {
  const items: ItemView[] = [question('done', 'resolved'), { itemId: 'm', kind: 'message', text: 'hi' }, question('open', 'pending')];
  assert.deepEqual(questionsOfItems(items).map((r) => [r.itemId, r.revision]), [['open', 7]]);
});

test('a page a server asks for can be dismissed too; an approval of its own app cannot', () => {
  const approval = (itemId: string, subject?: object): ItemView => ({
    itemId, revision: 3, kind: 'approval', orca: { body: { kind: 'approval', title: 'Yes?', ...(subject ? { subject } : {}), resolution: { state: 'pending' } } },
  });
  assert.deepEqual(questionsOfItems([approval('tool'), approval('plan', { kind: 'plan' }), approval('page', { kind: 'url' })]).map((r) => r.itemId), ['page']);
});

test('a closed chat of another app is known as closed; an open one and one of Orca are not', () => {
  const tree = { projects: [{ workspaces: [{ id: 'w', chats: [{ sessionId: 'codex~a' }], closed: [{ sessionId: 'codex~b' }, { sessionId: 'codex_1' }],
    children: [{ id: 'c', chats: [], closed: [{ sessionId: 'codex~c' }] }] }] }] } as unknown as OrcaTree;
  assert.equal(closedInItsApp(tree, 'codex~b'), true);
  assert.equal(closedInItsApp(tree, 'codex~c'), true, 'in a nested workspace');
  assert.equal(closedInItsApp(tree, 'codex~a'), false);
  assert.equal(closedInItsApp(tree, 'codex_1'), false, "Orca's own closed chats keep their preview");
  assert.equal(closedInItsApp(null, 'codex~b'), false);
});
