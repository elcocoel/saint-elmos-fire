// The side panel's rows jumped under the pointer. The engine sends a freshly sorted tree every 3 s
// poll (newest activity first), so any agent finishing a turn moved its chat, workspace and whole project.
// Orca coalesces such bumps (src/shared/sidebar-list/sort-settle.ts @ ccd4592); these tests hold Fire to the
// same rule: a reshuffle waits SORT_SETTLE_MS after the last one, data stays live, adds and removes are at once.
import test from 'node:test';
import assert from 'node:assert/strict';

import type { OrcaTree, TreeChat, TreeProject, TreeWorkspace } from '../src/orca-tree.ts';
import {
  applyTreeOrders,
  INITIAL_TREE_SETTLE,
  reduceTreeSettle,
  SORT_SETTLE_MS,
  treeOrders,
  type TreeSettleState,
} from '../src/tree-settle.ts';

const chat = (sessionId: string, state: TreeChat['state'] = 'done', lastActiveAt = 0): TreeChat => ({
  sessionId, title: sessionId, agent: 'claude', state, background: false, outcome: null, lastActiveAt, selectable: true,
});
const ws = (id: string, chats: TreeChat[], children?: TreeWorkspace[]): TreeWorkspace => ({
  id, name: id, status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats,
  ...(children ? { children } : {}),
});
const project = (id: string, workspaces: TreeWorkspace[]): TreeProject => ({ id, name: id, lastActiveAt: 0, workspaces });
const tree = (...projects: TreeProject[]): OrcaTree => ({ capturedAt: 0, selected: null, projects });

/** What the panel draws: project ids, then each project's workspace ids and chat ids. */
const shown = (t: OrcaTree) =>
  t.projects.map((p) => `${p.id}[${p.workspaces.map((w) => `${w.id}(${w.chats.map((c) => c.sessionId).join(',')})`).join(' ')}]`).join(' | ');

/** Feed trees at given times, the way useOrcaTree does, and return what is on screen after each. */
function run(steps: { at: number; tree?: OrcaTree }[]) {
  let state: TreeSettleState = INITIAL_TREE_SETTLE;
  let latest: OrcaTree | null = null;
  const screens: string[] = [];
  for (const step of steps) {
    if (state.deadline !== null && step.at >= state.deadline) state = reduceTreeSettle(state, { kind: 'deadline' }, step.at);
    if (step.tree) {
      latest = step.tree;
      state = reduceTreeSettle(state, { kind: 'tree', orders: treeOrders(step.tree) }, step.at);
    }
    screens.push(shown(applyTreeOrders(latest!, state.settled)));
  }
  return { screens, state };
}

const A = project('alpha', [ws('a1', [chat('c1'), chat('c2')])]);
const B = project('beta', [ws('b1', [chat('c3')])]);
// beta's chat finished a turn: the engine now sorts beta first.
const B_BUMPED = project('beta', [ws('b1', [chat('c3', 'done', 99)])]);

test('a reshuffle waits: beta does not jump above alpha until 3 s after the bump', () => {
  const { screens } = run([
    { at: 0, tree: tree(A, B) },
    { at: 3_000, tree: tree(B_BUMPED, A) }, // bump: the order changed, the rows did not
    { at: 3_000 + SORT_SETTLE_MS - 1 },
    { at: 3_000 + SORT_SETTLE_MS },
  ]);
  assert.equal(screens[0], 'alpha[a1(c1,c2)] | beta[b1(c3)]');
  assert.equal(screens[1], 'alpha[a1(c1,c2)] | beta[b1(c3)]', 'held right after the bump');
  assert.equal(screens[2], 'alpha[a1(c1,c2)] | beta[b1(c3)]', 'still held just before the window ends');
  assert.equal(screens[3], 'beta[b1(c3)] | alpha[a1(c1,c2)]', 'settled once the window ends');
});

test('while held, every row shows the newest data (state, time); only the order waits', () => {
  let state = reduceTreeSettle(INITIAL_TREE_SETTLE, { kind: 'tree', orders: treeOrders(tree(A, B)) }, 0);
  const bumped = tree(B_BUMPED, A);
  state = reduceTreeSettle(state, { kind: 'tree', orders: treeOrders(bumped) }, 1);
  const screen = applyTreeOrders(bumped, state.settled);
  assert.deepEqual(screen.projects.map((p) => p.id), ['alpha', 'beta']);
  assert.equal(screen.projects[1].workspaces[0].chats[0].lastActiveAt, 99);
});

test('a burst re-sorts once: each new bump restarts the window (Orca\'s rule)', () => {
  const C = project('gamma', [ws('g1', [chat('c4')])]);
  const { screens } = run([
    { at: 0, tree: tree(A, B, C) },
    { at: 1_000, tree: tree(B, A, C) },
    { at: 3_000, tree: tree(C, B, A) }, // a second bump inside the window
    { at: 1_000 + SORT_SETTLE_MS }, // the first window would have ended here
    { at: 3_000 + SORT_SETTLE_MS },
  ]);
  assert.equal(screens[3], 'alpha[a1(c1,c2)] | beta[b1(c3)] | gamma[g1(c4)]');
  assert.equal(screens[4], 'gamma[g1(c4)] | beta[b1(c3)] | alpha[a1(c1,c2)]');
});

test('the same pending order on the next poll does not push the window out', () => {
  const { screens } = run([
    { at: 0, tree: tree(A, B) },
    { at: 1_000, tree: tree(B, A) },
    { at: 3_500, tree: tree(B, A) }, // the poll repeats it: no new bump
    { at: 1_000 + SORT_SETTLE_MS },
  ]);
  assert.equal(screens[3], 'beta[b1(c3)] | alpha[a1(c1,c2)]');
});

test('adds and removes show at once, in the new order', () => {
  const added = project('alpha', [ws('a1', [chat('c0'), chat('c1'), chat('c2')])]);
  const { screens, state } = run([
    { at: 0, tree: tree(A, B) },
    { at: 1_000, tree: tree(B, added) }, // a new chat c0 and a reshuffle
  ]);
  assert.equal(screens[1], 'beta[b1(c3)] | alpha[a1(c0,c1,c2)]');
  assert.equal(state.deadline, null);
  const removed = run([
    { at: 0, tree: tree(A, B) },
    { at: 1_000, tree: tree(project('alpha', [ws('a1', [chat('c2')])]), B) },
  ]);
  assert.equal(removed.screens[1], 'alpha[a1(c2)] | beta[b1(c3)]');
});

test('chats inside a workspace and nested workspaces settle too', () => {
  const nested = (first: string, second: string) =>
    tree(project('alpha', [ws('a1', first === 'c1' ? [chat('c1'), chat('c2')] : [chat('c2'), chat('c1')], [ws(second, []), ws(second === 'k1' ? 'k2' : 'k1', [])])]));
  const { screens } = run([
    { at: 0, tree: nested('c1', 'k1') },
    { at: 1_000, tree: nested('c2', 'k2') },
    { at: 1_000 + SORT_SETTLE_MS },
  ]);
  const order = (s: string) => s;
  assert.equal(order(screens[1]), 'alpha[a1(c1,c2)]');
  assert.equal(order(screens[2]), 'alpha[a1(c2,c1)]');
  const settled = run([{ at: 0, tree: nested('c1', 'k1') }, { at: 1_000, tree: nested('c2', 'k2') }]).state.settled!;
  assert.deepEqual(settled.get('children:a1'), ['k1', 'k2']);
});

test('back to the order on screen before the window ends: nothing pending', () => {
  const { state } = run([
    { at: 0, tree: tree(A, B) },
    { at: 1_000, tree: tree(B, A) },
    { at: 2_000, tree: tree(A, B) },
  ]);
  assert.equal(state.deadline, null);
});
