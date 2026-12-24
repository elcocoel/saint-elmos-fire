// A row that leads nowhere isn't drawn as something to press.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React, { type ReactElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { ListWithDetailsView } from '../src/ListWithDetailsView';
import { WorldTreeView, type WorldTreeDescription } from '../src/WorldTreeView';
import type { ListWithDetailsDescription } from '../src/list-with-details';

const HOMES = new URL('../../saint-elmo-contract/world/homes/', import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, HOMES), 'utf8'));
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setImmediate(done)); }); };

/** What `look` sees in the view once these entities have loaded. */
async function shown<T>(element: ReactElement, entities: any[], look: (root: TestRenderer.ReactTestInstance) => T): Promise<T> {
  const before = globalThis.fetch;
  globalThis.fetch = (async (path: string) => {
    const kind = new URL(path, 'http://x').searchParams.get('kind');
    return Response.json(path.startsWith('/api/world')
      ? { ok: true, unavailable: [], entities: entities.filter((one) => !kind || one.ref.kind === kind) }
      : { ok: true, result: { commands: [] }, commands: [] });
  }) as typeof fetch;
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(element); });
    await settle();
    return look(view.root);
  } finally {
    await act(async () => view.unmount());
    globalThis.fetch = before;
  }
}

const tree = (home: string, section: string, entities: any[]) => shown(
  <WorldTreeView home={{ id: home, name: home, agent: home, state: 'connected' } as never} section={{ id: section } as never}
    description={read(`${home}/${section}.json`) as WorldTreeDescription} workspace={{ id: `${home}~/work` } as never}
    onOpenChat={() => {}} onActivateWorkspace={() => {}} />, entities,
  (root) => root.findAll((node) => typeof node.type === 'string' && node.props.role === 'treeitem')
    .map((row) => [row.type, row.props.title, typeof row.props.onClick]));

const entity = (home: string, kind: string, id: string, more: object) => ({ ref: { kind, home, id }, entity: { id, ...more } });

test('a worktree is a row to read, not a button', async () => {
  assert.deepEqual(await tree('opencode', 'worktrees', [
    entity('opencode', 'workspace', 'w1', { path: '/work', checkoutKind: 'base' }),
    entity('opencode', 'workspace', 'w2', { path: '/trees/fix', checkoutKind: 'worktree', branch: 'fix' }),
  ]), [['div', '/work', 'undefined'], ['div', '/trees/fix', 'undefined']]);
});

test('a folder with folders in it folds; one without is a row to read', async () => {
  assert.deepEqual(await tree('gemini', 'workspace', [
    entity('gemini', 'workspace', 'gemini~/work', { name: 'work' }),
    entity('gemini', 'workspaceDirectory', 'a', { path: '/work', kind: 'directory' }),
    entity('gemini', 'workspaceDirectory', 'b', { path: '/work/notes', parent: '/work', kind: 'directory' }),
  ]), [['button', '/work', 'function']]);
});

test('a checkpoint opens when there is something in it', async () => {
  const description = read('claude-code/checkpoints.json') as ListWithDetailsDescription;
  const checkpoint = (id: string, more: object) => {
    const ref = { kind: 'sessionCheckpoint', home: 'claude-code', id };
    return { ref, entity: { ref, id, ...more }, ...more };
  };
  const rows = await shown(<ListWithDetailsView home={{ id: 'claude-code', name: 'Claude Code', agent: 'claude-code', state: 'connected' } as never}
    section={{ id: 'checkpoints' } as never} description={description} chatId="claude-code~c" workspace={{ id: 'claude-code~/work' } as never}
    onOpenChat={() => {}} onActivateWorkspace={() => {}} />, [
    checkpoint('a', { name: 'Run it', timestamp: '2026-12-24T01:00:00Z', group: 'No code restore' }),
    checkpoint('b', { name: 'Write it', timestamp: '2026-12-24T01:01:00Z', group: 'Code', prompt: 'Write it, please.' }),
  ], (root) => root.findAll((node) => node.type === 'button' && String(node.props.className).includes('fm-list-row-button'))
    .map((row) => [row.props.disabled, row.props['aria-expanded']]));
  assert.deepEqual(rows, [[true, undefined], [false, false]]);
});
