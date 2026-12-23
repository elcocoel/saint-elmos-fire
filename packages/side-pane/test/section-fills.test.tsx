// An app is connected before its chats and projects are read. Its Projects section, open meanwhile, read its list once and
// said "No projects or chats yet." until it was closed and opened again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { ReactElement } from 'react';
import { useCompanionProjection } from '@elmo/orca-client/companion-projection';
import { WorldTreeView, type WorldTreeDescription } from '../src/WorldTreeView';

const { act, create } = createRequire(import.meta.url)('react-test-renderer') as {
  act: (update: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => { toJSON: () => unknown; unmount: () => void };
};
const description = JSON.parse(readFileSync(new URL(
  '../../saint-elmo-contract/world/homes/codex/projects.json', import.meta.url), 'utf8')) as WorldTreeDescription;
const EMPTY = description.states.empty;

const tree = (chats: string[], doing = 'done', more = 0) => ({
  projects: chats.length ? [{ id: 'codex:/work', name: 'work', workspaces: [
    { id: 'codex~/work', name: 'work', chats: chats.map(sessionId => ({ sessionId, title: sessionId, state: doing })) }] }] : [],
  more,
});
const row = (kind: string, id: string, entity: object) => ({ ref: { home: 'codex', kind, id }, entity });

test('an open Projects section fills as the app reads its chats, and reads nothing while they only work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  let chats: string[] = [], down = false, reads = 0, revision = 1;
  let socket: { onmessage?: (event: { data: string }) => void; close: () => void } | undefined;
  const scope = globalThis as unknown as Record<string, unknown>;
  const page = { fetch: scope.fetch, WebSocket: scope.WebSocket, window: scope.window };
  scope.window = { location: { href: 'http://127.0.0.1:1/' }, addEventListener() {}, removeEventListener() {} };
  scope.WebSocket = class { constructor() { socket = this as never; } close() {} };
  const body = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  scope.fetch = async (path: string) => {
    if (path.startsWith('/api/companion-projection')) {
      return body({ type: 'snapshot', revision, trees: { codex: tree([]) }, errors: {}, crew: {}, liveCrew: {}, orcaLive: false });
    }
    if (!path.startsWith('/api/world')) return body({ commands: [] });
    const kind = new URL(path, 'http://127.0.0.1').searchParams.get('kind');
    if (kind === description.source.entity) reads++;
    if (down) return body({}, 503);
    const entities = !chats.length ? [] : kind === 'project' ? [row('project', 'codex~file:///work', { name: 'work', native: true })]
      : chats.map(id => row(kind!, `codex~${id}`, { id: `codex~${id}`, title: id, agent: 'codex', project: 'codex~file:///work' }));
    return body({ entities, unavailable: [] });
  };
  const push = (next: object) => socket!.onmessage!({ data: JSON.stringify({ type: 'delta', from: revision, revision: ++revision, trees: { codex: next } }) });
  const settle = async (ms = 0) => {
    for (let i = 0; i < 6; i++) await act(async () => { await new Promise(done => setImmediate(done)); });
    if (ms) { await act(() => { t.mock.timers.tick(ms); }); await settle(); }
  };
  function Window() {
    useCompanionProjection();
    return <WorldTreeView home={{ id: 'codex', label: 'Codex', state: 'connected' } as never} section={{ id: 'projects' } as never}
      description={description} onOpenChat={() => {}} onActivateWorkspace={() => {}} />;
  }
  let view!: ReturnType<typeof create>;
  const shown = () => JSON.stringify(view.toJSON());
  await act(async () => { view = create(<Window />); });
  try {
    await settle(5_000);
    assert.ok(shown().includes(EMPTY), 'nothing is read yet');

    chats = ['one', 'two'];
    await act(() => push(tree(chats)));
    await settle(5_000);
    assert.ok(!shown().includes(EMPTY), 'the section shows the chats that came');
    assert.ok(shown().includes('work'));

    const before = reads;
    for (let i = 0; i < 20; i++) { await act(() => push(tree(chats, i % 2 ? 'done' : 'working'))); await settle(5_000); }
    assert.equal(reads, before, 'a chat that works is no new list');

    for (let i = 0; i < 40; i++) { chats = [...chats, `more ${i}`]; await act(() => push(tree(chats))); await settle(50); }
    await settle(5_000);
    assert.ok(reads - before <= 3, `40 changes within 2 s are ${reads - before} readings`);

    down = true;
    await act(() => push(tree([...chats, 'last'])));
    await settle(5_000);
    assert.ok(shown().includes('work') && !shown().includes(description.states.unavailable), 'a reading that fails takes nothing away');
  } finally {
    await act(() => view.unmount());
    Object.assign(scope, page);
  }
});
