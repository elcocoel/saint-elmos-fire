// panes.arrange's layouts: chats each in their own pane, as even as the shape allows.
import assert from 'node:assert/strict';
import test from 'node:test';

import { arrangePanes, gridSize } from '@elmo/fire-floor/pane-grid.ts';
import type { TabGroupLayoutNode } from '@elmo/transcript/orca/shared/tab-types';

/** Each leaf's share of the window: [width, height] as fractions. */
function shares(node: TabGroupLayoutNode | null, w = 1, h = 1, out: Map<string, [number, number]> = new Map()) {
  if (!node) return out;
  if (node.type === 'leaf') return out.set(node.groupId, [w, h]);
  const r = node.ratio ?? 0.5;
  if (node.direction === 'horizontal') {
    shares(node.first, w * r, h, out);
    shares(node.second, w * (1 - r), h, out);
  } else {
    shares(node.first, w, h * r, out);
    shares(node.second, w, h * (1 - r), out);
  }
  return out;
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `chat-${i + 1}`);
const counter = () => {
  let n = 0;
  return () => `g${++n}`;
};

test('a hundred chats: a 10 by 10 grid, every pane the same size, the first focused', () => {
  const state = arrangePanes(ids(100), 'grid', counter());
  assert.equal(Object.keys(state.groups).length, 100);
  const sizes = [...shares(state.layout).values()];
  assert.equal(sizes.length, 100);
  for (const [w, h] of sizes) {
    assert.ok(Math.abs(w - 0.1) < 1e-9 && Math.abs(h - 0.1) < 1e-9, `${w} × ${h}`);
  }
  assert.equal(state.focusedGroupId, 'g1');
  assert.deepEqual(state.groups.g1, { id: 'g1', activeTabId: 'chat-1', tabOrder: ['chat-1'], recentTabIds: ['chat-1'] });
});

test('columns first, the way a grid comes out in Orca: columns of equal width, a short column shares its height evenly', () => {
  assert.deepEqual(gridSize(10), { columns: 4, rows: 3 });
  const sizes = [...shares(arrangePanes(ids(10), 'grid', counter()).layout).values()];
  for (const [w] of sizes) assert.ok(Math.abs(w - 0.25) < 1e-9);
  assert.equal(sizes.filter(([, h]) => Math.abs(h - 1 / 3) < 1e-9).length, 6);
  assert.equal(sizes.filter(([, h]) => Math.abs(h - 0.5) < 1e-9).length, 4);
});

test('a 2x2: split right, then each column split down; chats still read left to right, then down', () => {
  const state = arrangePanes(ids(4), 'grid', counter());
  const leaf = (n: number) => ({ type: 'leaf', groupId: `g${n}` });
  assert.deepEqual(state.layout, {
    type: 'split', direction: 'horizontal', ratio: 0.5,
    first: { type: 'split', direction: 'vertical', ratio: 0.5, first: leaf(1), second: leaf(3) },
    second: { type: 'split', direction: 'vertical', ratio: 0.5, first: leaf(2), second: leaf(4) },
  });
  // chat 1 top left, chat 2 top right, chat 3 bottom left, chat 4 bottom right
  assert.deepEqual(['g1', 'g2', 'g3', 'g4'].map((g) => state.groups[g]!.activeTabId), ['chat-1', 'chat-2', 'chat-3', 'chat-4']);
  // three chats: the third goes below the first and the second runs the full height, as in Orca
  const three = arrangePanes(ids(3), 'grid', counter());
  assert.equal(three.layout?.type === 'split' && three.layout.direction, 'horizontal');
  assert.equal(three.layout?.type === 'split' && three.layout.second.type, 'leaf');
});

test('columns and rows: one line of equal panes', () => {
  for (const [w] of shares(arrangePanes(ids(7), 'columns', counter()).layout).values()) assert.ok(Math.abs(w - 1 / 7) < 1e-9);
  for (const [, h] of shares(arrangePanes(ids(3), 'rows', counter()).layout).values()) assert.ok(Math.abs(h - 1 / 3) < 1e-9);
  const one = arrangePanes(['only'], 'grid', counter());
  assert.deepEqual(one.layout, { type: 'leaf', groupId: 'g1' });
  assert.deepEqual(arrangePanes([], 'grid', counter()), { groups: {}, layout: null, focusedGroupId: null });
});

// panes.arrange keeps Orca's rule: a pane holds only its workspace's tabs.
import { arrangeScope } from '@elmo/fire-floor/pane-grid.ts';

const home: Record<string, string> = { a1: 'wsA', a2: 'wsA', b1: 'wsB' };
const of = (id: string) => home[id] ?? null;
const chat = (sessionId: string) => ({ sessionId });

test('"all" lays out only the shown workspace, keeping chats with no known workspace', () => {
  const scope = arrangeScope(['a1', 'b1', 'a2', 'x'].map(chat), true, 'wsA', of);
  assert.deepEqual(scope, { kind: 'one', workspace: 'wsA', chats: ['a1', 'a2', 'x'].map(chat) });
});

test('"all" with no shown workspace (another app) keeps every chat', () => {
  const scope = arrangeScope(['a1', 'b1'].map(chat), true, null, () => null);
  assert.deepEqual(scope, { kind: 'one', workspace: null, chats: ['a1', 'b1'].map(chat) });
});

test('named chats in another workspace name that workspace, to be shown first', () => {
  assert.deepEqual(arrangeScope([chat('b1')], false, 'wsA', of), { kind: 'one', workspace: 'wsB', chats: [chat('b1')] });
});

test('named chats across workspaces are refused, each workspace with its chats', () => {
  assert.deepEqual(arrangeScope(['a1', 'b1', 'a2'].map(chat), false, 'wsA', of), {
    kind: 'several',
    byWorkspace: [{ workspace: 'wsA', chats: ['a1', 'a2'].map(chat) }, { workspace: 'wsB', chats: [chat('b1')] }],
  });
});
