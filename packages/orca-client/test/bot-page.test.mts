// An Orca bot's page and side-panel rules, as Orca 1.4.301 has them: the Chats tab's paging and row actions,
// and "Show N older" (packages/orca-client/src/bot-page.ts, bot-older-chats.ts, bot-space-facts.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatListView, chatRowAction, olderLabel, shownRowCount, type BotPageChat } from '../src/bot-page.ts';
import { botOlderChats, olderToggleLabel, OLDER_BOT_CHAT_AGE_MS } from '../src/bot-older-chats.ts';
import { botFacts, botOfChat } from '../src/bot-space-facts.ts';
import type { OrcaTree } from '../src/orca-tree.ts';

const chat = (id: string, extra: Partial<BotPageChat> = {}): BotPageChat => ({ id, title: id, origin: 'side', home: false,
  closed: false, tab: true, live: 'idle', unread: false, lastActiveAt: 1, line: '', running: 0, needsYou: 0, ...extra });

test('a Chats row: an ended chat opens its history, a closed tab opens again, the rest open', () => {
  assert.equal(chatRowAction(chat('a', { closed: true, tab: false })), 'history');
  assert.equal(chatRowAction(chat('b', { tab: false })), 'reopen');
  assert.equal(chatRowAction(chat('c')), 'open');
  assert.equal(chatRowAction(chat('h', { home: true })), 'open');
});

test('the Chats tab shows 8, then 8 more a step, and a list one longer than the cut whole', () => {
  const many = Array.from({ length: 20 }, (_, i) => chat(`c${i}`));
  assert.equal(chatListView(many, 0, '').shown.length, 8);
  assert.equal(chatListView(many, 0, '').older, 12);
  assert.equal(olderLabel(12), 'Show 8 more · 12 older');
  assert.equal(olderLabel(4), 'Show 4 older');
  assert.equal(chatListView(many, 1, '').shown.length, 16);
  assert.equal(shownRowCount(9, 8), 9);
  assert.equal(chatListView(many, 0, 'c1').shown.length, 11);
  assert.equal(chatListView(many, 0, 'zzz').noMatch, true);
  assert.equal(chatListView([chat('h', { home: true })], 0, '').onlyHome, true);
});

test("a search lists the chats found by their own words, then apart the workers found by title in the others", () => {
  const worker = (key: string, title: string) => ({ key, title, state: 'running' });
  const chats = [chat('Plan', { workers: [worker('a', 'Draft plan')] }), chat('Sofa', { workers: [worker('b', 'Draft listing'),
    worker('c', 'Photos')] }), chat('Grant', { workers: Array.from({ length: 10 }, (_, i) => worker(`g${i}`, `Draft ${i}`)) })];
  const view = chatListView(chats, 0, 'plan');
  assert.deepEqual(view.shown.map((c) => c.id), ['Plan']);
  assert.deepEqual(view.workerHits, []);
  const drafts = chatListView(chats, 0, 'draft');
  assert.deepEqual(drafts.shown, []);
  assert.deepEqual(drafts.workerHits.map((hit) => `${hit.chat.id}:${hit.worker.key}`).slice(0, 3), ['Plan:a', 'Sofa:b', 'Grant:g0']);
  assert.equal(drafts.workerHits.filter((hit) => hit.chat.id === 'Grant').length, 8);
  assert.equal(drafts.noMatch, false);
});

test('Show N older folds settled chats a day old, never Home, a live one or the one in front, and only two or more', () => {
  const now = 10 * OLDER_BOT_CHAT_AGE_MS;
  const old = now - OLDER_BOT_CHAT_AGE_MS - 1;
  const rows = [
    { sessionId: 'home', lastActiveAt: old, botHome: true },
    { sessionId: 'a', lastActiveAt: old },
    { sessionId: 'b', lastActiveAt: old },
    { sessionId: 'c', lastActiveAt: old, state: 'working' },
    { sessionId: 'd', lastActiveAt: now },
  ];
  assert.deepEqual(botOlderChats(rows, now, null).older.map((r) => r.sessionId), ['a', 'b']);
  assert.deepEqual(botOlderChats(rows, now, 'a').older, []); // one left due: nothing folds
  assert.equal(olderToggleLabel(2, false), 'Show 2 older');
  assert.equal(olderToggleLabel(2, true), 'Hide older');
});

test("a bot's facts: Home first, then its open chats in Orca's tab order", () => {
  const chatRow = (sessionId: string, tabIndex: number, botHome = false) => ({ sessionId, tabIndex, botHome });
  const tree = { projects: [{ id: 'bots', name: 'Bots', lastActiveAt: 0, workspaces: [{ id: 'folder:f', name: 'Scout',
    chats: [chatRow('side-new', 2), chatRow('home', 0, true), chatRow('side-old', 1)],
    bot: { id: 'scout', homeChat: 'home' } }] }] } as unknown as OrcaTree;
  assert.deepEqual(botFacts(tree).get('scout'), { bot: 'scout', home: 'home', open: ['home', 'side-old', 'side-new'] });
  assert.equal(botOfChat(tree)('side-new')?.bot, 'scout');
  assert.equal(botOfChat(tree)('elsewhere'), null);
});
