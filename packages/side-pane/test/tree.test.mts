import assert from 'node:assert/strict';
import { test } from 'node:test';
import { treeRows, treeKey, treeIndex, matchesTreeNode, projectTree, type TreeWorldNode } from '../src/tree';

type Node = { id: string; parent?: string; branch?: boolean };
const roots: Node[] = [{ id: 'project', branch: true }, { id: 'other' }];
const children: Node[] = [{ id: 'draft', parent: 'project' }, { id: 'final', parent: 'project' }];
const data = [...roots, ...children];
const index = treeIndex(data, node => node.id, node => node.parent ?? '');

test('stable branch keys control visibility and selection has no effect on it', () => {
  const rows = treeRows('', parent => index.get(parent), node => node.id, node => !!node.branch, ['project']);
  assert.deepEqual(rows.map(({ key, parent, depth, open }) => [key, parent, depth, open]), [
    ['project', '', 0, true], ['draft', 'project', 1, false], ['final', 'project', 1, false], ['other', '', 0, false],
  ]);
  assert.deepEqual(treeKey(rows, 'draft', 'ArrowDown'), { focus: 'final' });
  assert.deepEqual(treeKey(rows, 'final', 'ArrowLeft'), { focus: 'project' });
  assert.deepEqual(treeKey(rows, 'project', 'ArrowRight'), { focus: 'draft' });
  assert.deepEqual(treeKey(rows, 'project', 'ArrowLeft'), { toggle: 'project' });
  assert.deepEqual(treeKey(rows, 'other', 'Home'), { focus: 'project' });
});

test('unavailable and empty branches stay distinguishable and cycles terminate', () => {
  const branches = [{ id: 'loop', branch: true }, { id: 'empty', branch: true }, { id: 'failed', branch: true }];
  const rows = treeRows('', key => key === '' ? branches : key === 'loop' ? branches : key === 'empty' ? [] : null,
    node => node.id, node => !!node.branch, ['loop', 'empty', 'failed']);
  assert.deepEqual(rows.map(row => [row.key, row.childState]), [
    ['loop', 'ready'], ['empty', 'empty'], ['failed', 'unavailable'],
  ]);
});


test('filtering typed fields keeps each result under its nearest visible ancestor', () => {
  const parent: TreeWorldNode = { ref: { home: 'home', kind: 'entry', id: 'root' }, entity: { labels: { name: 'root' } } };
  const hidden: TreeWorldNode = { ref: { home: 'home', kind: 'entry', id: 'hidden' }, entity: { parent: 'root' } };
  const child: TreeWorldNode = { ref: { home: 'home', kind: 'entry', id: 'child' }, entity: { parent: 'hidden', labels: { name: 'child' } } };
  const filtered = projectTree([parent, hidden, child], row => row.ref.id, row => String(row.entity.parent ?? ''),
    row => matchesTreeNode(row, [{ field: 'labels.name', present: true }]));
  assert.deepEqual(filtered.get('root'), [child]);
  assert.equal(filtered.has('hidden'), false);
});
