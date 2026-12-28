// Companion tests: the panel's rules and its two read-only fetches (packages/orca-client/src/orca-tree.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agentGlyph,
  allChats,
  DAY_MS,
  fetchChatOptions,
  fetchTree,
  liveMark,
  matchesFilter,
  needsYou,
  nowChats,
  openByDefault,
  placeOf,
  relativeAge,
  rowState,
  splitEarlier,
  subtreeChats,
  withTheirChat,
  type OrcaTree,
  type TreeChat,
} from '../src/orca-tree.ts';

const NOW = 1794785437832;
const H = 3_600_000;
const chat = (sessionId: string, state: TreeChat['state'], ago: number | null, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: sessionId, agent: sessionId.split('_')[0], state, background: false, outcome: 'success',
  lastActiveAt: ago === null ? null : NOW - ago, selectable: true, ...extra,
});

const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [
    { id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [
      { id: 'w1', name: 'Fire', status: 'in-progress', lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats: [
        chat('claude_coord', 'working', 1000, { background: true }),
        chat('opencode_test', 'done', 2 * H),
        chat('claude_old', 'done', 30 * H),
      ] },
    ] },
    { id: 'p2', name: 'Harbour', lastActiveAt: NOW - 5 * H, workspaces: [
      { id: 'w2', name: 'Atlas chats', status: 'in-progress', lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats: [
        chat('claude_meta', 'blocked', 5 * H),
        chat('codex_q', 'waiting', 6 * H),
        chat('codex_failed', 'done', 40 * H, { outcome: 'failure' }),
      ] },
      { id: 'w3', name: 'build', status: null, lastActivityAt: null, unregistered: true, unread: false, pinned: false, chats: [
        chat('codex_idle', 'idle', null),
      ] },
    ] },
  ],
};

test('relative age: now, minutes, hours, days, unknown', () => {
  assert.equal(relativeAge(NOW - 30_000, NOW), 'now');
  assert.equal(relativeAge(NOW - 12 * 60_000, NOW), '12m');
  assert.equal(relativeAge(NOW - 3 * H, NOW), '3h');
  assert.equal(relativeAge(NOW - 49 * H, NOW), '2d');
  assert.equal(relativeAge(null, NOW), '');
});

test('Now lists blocked, then waiting, then working, across projects', () => {
  const now = nowChats(allChats(TREE));
  assert.deepEqual(now.map((c) => c.sessionId), ['claude_meta', 'codex_q', 'claude_coord']);
  assert.equal(needsYou(now), 2);
  assert.equal(now[0].project.name, 'Harbour');
  assert.equal(now[0].workspace.name, 'Atlas chats');
});

test('done chats older than a day fold into earlier; live ones never do', () => {
  const { recent, earlier } = splitEarlier(TREE.projects[0].workspaces[0].chats, NOW);
  assert.deepEqual(recent.map((c) => c.sessionId), ['claude_coord', 'opencode_test']);
  assert.deepEqual(earlier.map((c) => c.sessionId), ['claude_old']);
  const stale = splitEarlier([chat('claude_stuck', 'blocked', 3 * DAY_MS)], NOW);
  assert.equal(stale.earlier.length, 0);
});

test('a workspace opens by default only when a chat moved in the last day', () => {
  assert.equal(openByDefault(TREE.projects[0].workspaces[0], NOW), true);
  assert.equal(openByDefault(TREE.projects[1].workspaces[1], NOW), false);
});

test('row state, folded mark, glyphs and filter', () => {
  assert.equal(rowState(chat('x', 'done', 0, { outcome: 'failure' })), 'failed');
  assert.equal(liveMark(TREE.projects[1].workspaces[0].chats), 'blocked');
  assert.equal(liveMark(TREE.projects[1].workspaces[1].chats), null);
  assert.deepEqual(['claude', 'codex', 'opencode', 'muse'].map(agentGlyph), ['Cl', 'Cx', 'Oc', 'Mu']);
  const chats = allChats(TREE);
  assert.deepEqual(chats.filter((c) => matchesFilter(c, 'atlas')).map((c) => c.sessionId), ['claude_meta', 'codex_q', 'codex_failed']);
  assert.equal(chats.filter((c) => matchesFilter(c, '  ')).length, chats.length);
  assert.equal(chats.filter((c) => matchesFilter(c, 'OPENCODE')).length, 1);
});

test('fetchTree and fetchChatOptions read the two endpoints and surface refusals', async () => {
  const calls: string[] = [];
  const ok = (body: unknown) => async (url: string) => { calls.push(url); return new Response(JSON.stringify(body), { status: 200 }); };
  const tree = await fetchTree(ok({ capturedAt: NOW, selected: 'opencode_test', projects: TREE.projects }));
  assert.equal(tree.selected, 'opencode_test');
  assert.equal(tree.projects.length, 2);
  const options = await fetchChatOptions('claude_a b', ok({ sessionId: 'claude_a b', model: 'opus', effort: 'high', context: null, models: [] }));
  assert.equal(options.model, 'opus');
  assert.deepEqual(calls, ['/api/tree', '/api/chats/claude_a%20b/options']);
  const refused = async () => new Response(JSON.stringify({ error: 'outside FIRE_ALLOWED_CHATS' }), { status: 403 });
  await assert.rejects(fetchChatOptions('x', refused), /outside FIRE_ALLOWED_CHATS/);
  await assert.rejects(fetchTree(async () => new Response('nope', { status: 503 })), /That did not work\. Try again\./);
});

test('nested workspaces: chats inside are listed with their parents, and open their parent', () => {
  const child = { id: 'nb', name: 'neobank-brain', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
    chats: [chat('claude_nb', 'waiting', 1000)], children: [] };
  const parent = { id: 'wd', name: '002-strategist', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
    chats: [chat('claude_meta', 'done', 40 * H)], children: [child] };
  const tree: OrcaTree = { capturedAt: NOW, selected: null, projects: [{ id: 'p', name: 'Workflow Design', lastActiveAt: NOW, workspaces: [parent] }] };
  const chats = allChats(tree);
  assert.deepEqual(chats.map((c) => c.sessionId), ['claude_meta', 'claude_nb']);
  assert.equal(placeOf(chats[1]), 'Workflow Design › 002-strategist › neobank-brain');
  assert.equal(chats[1].project.name, 'Workflow Design');
  assert.deepEqual(subtreeChats(parent).map((c) => c.sessionId), ['claude_meta', 'claude_nb']);
  assert.equal(openByDefault(parent, NOW), true, 'its own chat is 40 h old, but a nested one moved now');
  assert.equal(matchesFilter(chats[1], 'strategist'), true, 'a parent name finds the nested chat');
  assert.equal(nowChats(chats)[0].sessionId, 'claude_nb');
});

test("an app's helper is where its chat is, and nowhere without it", () => {
  const ids = (list: readonly TreeChat[]) => list.map((c) => c.sessionId);
  const parent = chat('codex_parent', 'done', 40 * H);
  const tests = chat('codex_tests', 'working', 1000, { under: 'codex_parent' });
  const one = chat('codex_one', 'done', 2000, { under: 'codex_tests' });
  const other = chat('codex_other', 'working', 3000);
  assert.deepEqual(ids(withTheirChat([one, tests, parent, other])), ['codex_one', 'codex_tests', 'codex_parent', 'codex_other']);
  assert.deepEqual(ids(withTheirChat([one, tests, other])), ['codex_other'], 'and a helper of a helper goes too');
  const place = { project: TREE.projects[0], workspace: TREE.projects[0].workspaces[0], path: [] };
  const placed = [tests, parent, other].map((c) => ({ ...c, ...place })) as unknown as Parameters<typeof nowChats>[0];
  assert.deepEqual(ids(nowChats(placed)), ['codex_other'], 'its chat is not at work: no row of its own in Now');
  const split = splitEarlier([one, tests, parent, other], NOW);
  assert.deepEqual([ids(split.recent), ids(split.earlier)], [['codex_other'], ['codex_one', 'codex_tests', 'codex_parent']]);
});
