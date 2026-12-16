import assert from 'node:assert/strict';
import test from 'node:test';
import description from '../../saint-elmo-contract/world/homes/orca/source-control.json';
import { arrangeChanges, bindChangeAction, type ChangesDescription } from '../src/changes-and-diff';
import { historyRevisionMark, layoutHistory } from '../src/change-history';
import { normalizeTextDiff, toPatchText } from '../../composer-voice/lift/src/shared/transcript-widgets/diff';

const spec = description as unknown as ChangesDescription;
const workspace = { home: spec.home, kind: 'workspace', id: 'checkout' };
const entity = {
  workspace: 'checkout',
  entries: [
    { path: 'docs/shared.md', area: 'staged', status: 'modified', added: 2, removed: 1 },
    { path: 'docs/shared.md', area: 'unstaged', status: 'modified', added: 1, removed: 0 },
    { path: 'docs/first.md', area: 'untracked', status: 'untracked' },
    { path: 'ignored.txt', area: 'ignored', status: 'ignored' },
  ],
};
const catalogue = spec.actions.map(({ command, slot, id }) => ({
  name: command, family: 'files', target: 'workspace',
  effect: slot === 'selection' ? 'read' as const : id === 'discard' ? 'destructive' as const : 'write' as const,
  confirm: id === 'discard' ? 'human' as const : 'none' as const,
  support: { state: 'supported' },
}));
const action = (id: string) => spec.actions.find(a => a.id === id)!;

test('the graph revision format abbreviates the mark and retains the full clipboard value', () => {
  const format = spec.history!.graph.revisions!;
  for (const width of [40, 64]) {
    const value = 'a1b2c3d4'.repeat(width / 8);
    assert.deepEqual(historyRevisionMark(value, format), { text: 'a1b2c3d', value });
  }
  assert.equal(historyRevisionMark('machine-output', format), undefined);
});

test('the history graph connects both merge parents and rejoins their common ancestor', () => {
  const rows = layoutHistory([
    { id: 'merge', parents: ['main', 'topic'] },
    { id: 'topic', parents: ['base'] },
    { id: 'main', parents: ['base'] },
    { id: 'base', parents: [] },
  ]);
  assert.deepEqual(rows.map(row => row.lane), [0, 1, 0, 0]);
  assert.deepEqual(rows[0].down.map(edge => [edge.from, edge.to]), [[0, 0], [0, 1]]);
  assert.deepEqual(rows[2].down.map(edge => [edge.from, edge.to]), [[1, 1], [0, 0]]);
  assert.deepEqual(rows[3].up.map(edge => [edge.from, edge.to]), [[0, 0], [1, 0]]);
  assert.equal(rows[3].color, rows[0].color);
  assert.deepEqual(rows[3].down, []);
});

test('commit diff arguments are bound to the comparison and committed rename, independent of the checkout', () => {
  const commitAction = action('history-diff');
  const commitCatalogue = [{ name: 'git.commitDiff', family: 'files', target: 'workspace',
    effect: 'read' as const, confirm: 'none' as const, support: { state: 'supported' } }];
  const comparison = { summary: { commitOid: 'commit', parentOid: null } };
  const commitFile = { path: 'docs/new.md', oldPath: 'docs/old.md' };
  const bound = bindChangeAction(spec, commitAction, commitCatalogue, { workspace, entity, comparison, commitFile });
  assert.deepEqual(bound?.arguments, {
    commitOid: 'commit', parentOid: null, filePath: 'docs/new.md', oldPath: 'docs/old.md',
  });
});

test('the graph keeps its scope when asking for a subsequent page', () => {
  const graph = action('history-graph');
  const commands = [{ name: 'git.history', family: 'files', target: 'workspace',
    effect: 'read' as const, confirm: 'none' as const, support: { state: 'supported' } }];
  const bind = (page?: { skip: number; token: string }) => bindChangeAction(spec, graph, commands, { workspace, entity, page });
  assert.deepEqual(bind()?.arguments, { limit: 100, refs: 'all' });
  assert.deepEqual(bind({ skip: 100, token: 'snapshot' })?.arguments,
    { limit: 100, refs: 'all', skip: 100, historyToken: 'snapshot' });
});

test('file identity includes the change area and each selection asks for the corresponding version', () => {
  const [, changes, staged] = arrangeChanges(spec, entity);
  assert.deepEqual(changes.rows.map(row => row.path), ['docs/first.md', 'docs/shared.md']);
  const first = changes.rows[1], second = staged.rows[0];
  assert.notEqual(first.key, second.key);
  const bind = (row: typeof first) => bindChangeAction(spec, action('read-diff'), catalogue, { workspace, entity, row });
  assert.deepEqual(bind(first)?.arguments, { filePath: 'docs/shared.md', staged: false });
  assert.deepEqual(bind(second)?.arguments, { filePath: 'docs/shared.md', staged: true });
});

test('group actions receive only eligible paths from that group and catalogue permissions control writes', () => {
  const [, changes, staged] = arrangeChanges(spec, entity);
  const bind = (id: string, context: Parameters<typeof bindChangeAction>[3], commands = catalogue) =>
    bindChangeAction(spec, action(id), commands, context);
  assert.deepEqual(bind('stage-group', { workspace, entity, group: changes })?.arguments,
    { filePaths: ['docs/first.md', 'docs/shared.md'] });
  assert.equal(bind('stage-group', { workspace, entity, group: staged }), undefined);
  for (const description of [{ confirm: 'none' as const }, { support: { state: 'denied' } }]) {
    assert.equal(bind('discard', { workspace, entity, row: changes.rows[1] },
      catalogue.map(c => c.name === 'git.discard' ? { ...c, ...description } : c)), undefined);
  }
  assert.equal(bind('discard', { workspace, entity, row: changes.rows[1] })?.confirm, true);
});

test('before and after text retains line numbers, multiple hunks and newline-only edits', () => {
  const oldText = 'first\n' + Array.from({ length: 20 }, (_, i) => `unchanged ${i}\n`).join('') + 'last\n';
  const newText = oldText.replace('first', 'new first').replace('last\n', 'last');
  const diff = normalizeTextDiff('docs/shared.md', oldText, newText);
  assert.ok(diff);
  const { lines } = diff.files[0];
  assert.equal(lines.filter(l => l.kind === 'hunk').length, 2);
  assert.equal(lines.find(l => l.kind === 'del' && l.text === 'last')?.oldNo, 22);
  assert.match(toPatchText(diff), /\\ No newline at end of file/);
  assert.equal(normalizeTextDiff('docs/shared.md', oldText, oldText), undefined);
});

test('hunk actions bind the selected file and actual line range', () => {
  const [, changes] = arrangeChanges(spec, entity);
  const row = changes.rows[1];
  const example = {
    id: 'revert-hunk', slot: 'hunk', target: 'workspace', command: 'review.revertHunk', label: 'Revert hunk',
    arguments: {
      path: { from: 'row', field: 'path' },
      firstLine: { from: 'hunk', field: 'newStart' },
      lineCount: { from: 'hunk', field: 'newLines' },
    },
    when: [{ source: { from: 'hunk', field: 'newStart' }, present: true }],
  } as const;
  const command = { name: example.command, family: 'files', target: 'workspace', effect: 'destructive' as const,
    confirm: 'human' as const, support: { state: 'supported' } };
  const hunk = { oldStart: 2, oldLines: 4, newStart: 2, newLines: 5 };
  assert.equal(bindChangeAction(spec, example, [command], { workspace, entity, row }), undefined);
  const bound = bindChangeAction(spec, example, [command], { workspace, entity, row, hunk });
  assert.deepEqual(bound?.target, workspace);
  assert.deepEqual(bound?.arguments, { path: 'docs/shared.md', firstLine: 2, lineCount: 5 });
  assert.equal(bound?.confirm, true);
});

test('the graph inherits the named current, remote and base lane colours', () => {
  const rows = layoutHistory([
    { id: 'merge', parents: ['main', 'topic'], references: [{ id: 'main-ref' }] },
    { id: 'topic', parents: ['root'], references: [{ id: 'remote-ref' }] },
    { id: 'main', parents: ['root'] },
    { id: 'root', parents: [] },
  ], { current: 'main-ref', remote: 'remote-ref', base: 'base-ref' });
  assert.deepEqual(rows.map(row => row.color), ['current', 'remote', 'current', 'current']);
});

test('the graph creates a branch at the selected commit', () => {
  const commit = { id: 'a'.repeat(40) };
  const command = { name: 'git.createBranch', effect: 'write' as const, confirm: 'none' as const,
    family: 'files', target: 'workspace', support: { state: 'supported' } };
  const bound = bindChangeAction(spec, action('create-branch'), [command],
    { workspace, entity: {}, commit, input: { name: 'feature/new' } });
  assert.deepEqual(bound?.arguments, { startPoint: commit.id, name: 'feature/new' });
});
