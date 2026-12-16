import assert from 'node:assert/strict';
import test from 'node:test';
import { boardAge, boardColumns, boardCreateTargets, boardMoves, boardPin, type BoardDescription } from '../src/board';
import orca from '../../saint-elmo-contract/world/homes/orca/workspace-board.json' with { type: 'json' };
import hermes from '../../saint-elmo-contract/world/homes/hermes/kanban.json' with { type: 'json' };
import type { ListCommand, ListEntity } from '../src/list-with-details';

const row = (kind: string, id: string, entity: ListEntity['entity']): ListEntity =>
  ({ ref: { home: 'orca', kind, id }, entity });
const catalogue = (name: string, family: string, target: string): ListCommand =>
  ({ name, family, target, effect: 'write', confirm: 'none', support: { state: 'supported' } });

test('Orca follows native custom lane order, adds unlabeled cards to Todo, and leaves empty lanes visible', () => {
  const spec = orca as BoardDescription;
  const workspace = row('workspace', 'code', { name: "Release notes", machine: "local", flags: { status: null } });
  const settings = row('appSettings', 'window', { values: { workspaceStatuses: [
    { id: 'completed', label: 'Shipped' }, { id: 'todo', label: 'Todo' }, { id: 'holding', label: 'Holding' },
  ] } });
  const columns = boardColumns(spec, [workspace, settings], undefined, 'release', {});
  assert.deepEqual(columns.map(lane => [lane.label, lane.cards.map(card => card.ref.id)]),
    [['Shipped', []], ['Todo', ['code']], ['Holding', []]]);
  assert.deepEqual(boardMoves(spec, columns, workspace, [catalogue('workspaces.set', 'workspaces', 'workspace')])
    .map(move => [move.label, move.arguments]), [
    ['Shipped', { field: 'status', value: 'completed' }], ['Holding', { field: 'status', value: 'holding' }],
  ]);
});

test('Hermes shares the same projection and only offers eligible catalogue transitions', () => {
  const spec = hermes as BoardDescription;
  const board = row('kanbanBoard', 'board-1', { name: 'Default' });
  const card = row('kanbanCard', 'card-1', { board: 'board-1', title: 'Review a script', assignee: 'writer',
    status: 'ready', moves: ['todo', 'done'] });
  const columns = boardColumns(spec, [board, card], board, '', { assignee: 'writer' });
  assert.equal(columns.find(lane => lane.id === 'ready')?.cards[0], card);
  assert.deepEqual(boardMoves(spec, columns, card, []).map(move => move.label), []);
  const command = catalogue('kanban.hermes.move', 'orchestration', 'kanbanCard');
  assert.deepEqual(boardMoves(spec, columns, card, [command]).map(move => [move.label, move.arguments]),
    [['Todo', { status: 'todo', expectedStatus: 'ready' }], ['Done', { status: 'done', expectedStatus: 'ready' }]]);
  assert.ok(boardColumns(spec, [board, card], board, '', { assignee: 'reviewer' }).every(lane => !lane.cards.length));
});

test('Orca pinning carries only the pinned flag and uses native lane colours', () => {
  const spec = orca as BoardDescription;
  const workspace = row('workspace', 'code', { machine: 'local', flags: { status: 'in-review', pinned: false } });
  const settings = row('appSettings', 'window', { values: { workspaceStatuses: [
    { id: 'in-review', label: 'In review', color: 'conductor-review' },
  ] } });
  const write = catalogue('workspaces.set', 'workspaces', 'workspace');
  assert.equal(boardColumns(spec, [workspace, settings], undefined, '', {})[0]?.dot, '#16a34a');
  assert.deepEqual(boardPin(spec, workspace, [write])?.arguments, { field: 'pinned', value: true });
  assert.deepEqual(boardPin(spec, row('workspace', 'pinned', { machine: 'local', flags: { pinned: true } }), [write])
    ?.arguments, { field: 'pinned', value: false });
  assert.equal(boardPin(spec, row('workspace', 'remote', { machine: 'remote' }), [write]), undefined);
  assert.equal(boardPin(spec, workspace, []), undefined);
});

test('Hermes colour is declared independently of the app theme', () => {
  const spec = hermes as BoardDescription;
  assert.equal(boardColumns(spec, [], undefined, '', {}).find(lane => lane.id === 'ready')?.dot, '#60a5fa');
});

test('lane creation uses catalogue-supported Git repositories from the selected scope', () => {
  const spec = orca as BoardDescription;
  const repo = row('repo', 'repo', { kind: 'git' });
  const remote = row('repo', 'remote', { kind: 'git', machine: 'ssh-host' });
  const project = row('project', 'project', { repos: ['repo', 'remote'] });
  const command = catalogue('workspaces.create', 'workspaces', 'repo');
  assert.deepEqual(boardCreateTargets(spec, [repo, remote], project, [command]), [repo]);
  assert.deepEqual(boardCreateTargets(spec, [repo, remote], project, []), []);
  assert.deepEqual(boardCreateTargets(spec, [repo], row('project', 'empty', { repos: [] }), [command]), []);
});

test('card age uses short, localized relative time', () => {
  const now = 1700000000000;
  assert.equal(boardAge(now - 600000, now), new Intl.RelativeTimeFormat(undefined, { style: 'short' }).format(-10, 'minute'));
  assert.equal(boardAge(null, now), undefined);
});

test('the live roster orders attention, work and completion and keeps idle behind a toggle', async () => {
  const { default: desc } = await import('../../saint-elmo-contract/world/homes/orca/agent-dashboard.json', { with: { type: 'json' } });
  const rows = [
    row('paneAgent', 'old', { title: 'Review', bucket: 'attention', stateChangedAt: 1 }),
    row('paneAgent', 'new', { title: 'Check approval', bucket: 'attention', stateChangedAt: 2 }),
    row('paneAgent', 'idle', { title: 'Ready', bucket: 'idle', stateChangedAt: 3 }),
    row('task', 'other', { title: 'Task', bucket: 'working' }),
  ];
  assert.deepEqual(boardColumns(desc as BoardDescription, rows, undefined, '', {}).map(lane => [lane.id, lane.cards.map(card => card.ref.id)]),
    [['attention', ['new', 'old']], ['working', []], ['done', []]]);
  assert.deepEqual(boardColumns(desc as BoardDescription, rows, undefined, 'ready', {}, true).at(-1)?.cards.map(card => card.ref.id),
    ['idle']);
});

test('the roster searches displayed excerpts, its review number and attached subagents', async () => {
  const { default: desc } = await import('../../saint-elmo-contract/world/homes/orca/agent-dashboard.json', { with: { type: 'json' } });
  assert.deepEqual(desc.collection.meta, [{ field: 'workspaceName', icon: 'folder' }]);
  const card = row('paneAgent', 'chat', {
    title: 'Code review', bucket: 'working', lastAgentMessage: 'All tests pass',
    review: { number: 42, state: 'draft' }, subagents: [{ id: 'child', name: 'Compatibility', status: 'working' }],
  });
  for (const text of ['tests pass', '#42', 'compatibility']) {
    assert.deepEqual(boardColumns(desc as BoardDescription, [card], undefined, text, {})
      .flatMap(lane => lane.cards), [card]);
  }
});
