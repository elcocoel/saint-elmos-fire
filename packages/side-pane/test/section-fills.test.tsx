// An app is connected before its chats are read: a section that lists them fills as they come.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { ReactElement } from 'react';
import { useCompanionProjection } from '@elmo/orca-client/companion-projection';
import type { ListWithDetailsDescription } from '../src/list-with-details';
import { ListWithDetailsView } from '../src/ListWithDetailsView';

const { act, create } = createRequire(import.meta.url)('react-test-renderer') as {
  act: (update: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => { toJSON: () => unknown; unmount: () => void };
};

const tree = (chats: string[], doing = 'done', more = 0) => ({
  projects: chats.length ? [{ id: 'codex:/work', name: 'work', workspaces: [
    { id: 'codex~/work', name: 'work', chats: chats.map(sessionId => ({ sessionId, title: sessionId, state: doing })) }] }] : [],
  more,
});

test("a section that lists an app's chats fills too, and its rows stay while it reads", async () => {
  const sessions = JSON.parse(readFileSync(new URL(
    './fixtures/chats-list.json', import.meta.url), 'utf8')) as ListWithDetailsDescription;
  const scope = globalThis as unknown as Record<string, unknown>;
  const page = { fetch: scope.fetch, WebSocket: scope.WebSocket, window: scope.window };
  let chats: string[] = [], down = false, revision = 1;
  let socket: { onmessage?: (event: { data: string }) => void } | undefined;
  scope.window = { location: { href: 'http://127.0.0.1:1/' }, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout };
  scope.WebSocket = class { constructor() { socket = this as never; } close() {} };
  scope.fetch = async (path: string) => {
    if (path.startsWith('/api/companion-projection')) {
      return Response.json({ type: 'snapshot', revision, trees: { pi: tree([]) }, errors: {}, crew: {}, liveCrew: {}, orcaLive: false });
    }
    if (!path.startsWith('/api/world')) return Response.json({ result: { commands: [] } });
    if (down) return Response.json({}, { status: 503 });
    return Response.json({ ok: true, unavailable: [], entities: chats.map(id => ({ ref: { home: 'pi', kind: 'chat', id: `pi~${id}` },
      entity: { id: `pi~${id}`, title: id, agent: 'pi', launchDirectory: '/work', updatedAt: 1 } })) });
  };
  const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setTimeout(done, 5)); }); };
  const read = async () => { await new Promise(done => setTimeout(done, 2_100)); await settle(); };  // READ_AGAIN_MS
  const push = (next: object) => act(() => socket!.onmessage!({ data: JSON.stringify({ type: 'delta', from: revision, revision: ++revision, trees: { pi: next } }) }));
  function Window() {
    useCompanionProjection();
    return <ListWithDetailsView description={sessions} chatId={null} workspace={{ id: '/work', path: '/work', name: 'work' } as never} home={{ id: 'pi', name: 'Pi', agent: 'pi', state: 'connected' } as never}
      section={{ id: 'sessions', label: 'Sessions', icon: 'list', view: 'sessions' } as never} onOpenChat={() => {}} onActivateWorkspace={() => {}} />;
  }
  let view!: ReturnType<typeof create>;
  const shown = () => JSON.stringify(view.toJSON());
  await act(async () => { view = create(<Window />); });
  try {
    await settle();
    chats = ['one tide'];
    await push(tree(chats));
    await read();
    assert.ok(shown().includes('one tide'), 'the section shows the chat that came');
    down = true;
    await push(tree([...chats, 'two']));
    await read();
    assert.ok(shown().includes('one tide') && !shown().includes(sessions.states.unavailable), 'a reading that fails takes nothing away');
  } finally {
    await act(() => view.unmount());
    Object.assign(scope, page);
  }
});
