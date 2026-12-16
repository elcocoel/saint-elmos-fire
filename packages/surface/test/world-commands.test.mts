// The engine's world commands from the page (world-commands.ts): a name the page holds runs on the page; a name the
// engine's own list has, called by the page itself, goes to the engine (POST /api/commands, its target as the
// command's); any other name answers "not here" at once, so a key whose command isn't mounted still falls through; and
// an agent's call relayed to the page is never sent on (the engine runs those itself).
import assert from 'node:assert/strict';
import test from 'node:test';

Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel' }, configurable: true });
(globalThis as Record<string, unknown>).document = { querySelector: () => null, querySelectorAll: () => [] }; // no dialog open
const { createSurfaceActions, hasFallback, setFallback } = await import('../src/actions.ts');
const { runKey } = await import('../src/keys.ts');
const { installWorldCommands } = await import('../src/world-commands.ts');
const { shortcuts } = await import('@elmo/ui/shortcuts');

type Sent = { url: string; body: Record<string, unknown> };
function engine(sent: Sent[], answer: (body: Record<string, unknown>) => unknown = () => ({ ok: true, code: 'ok', result: { view: { ok: true } } })) {
  return (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.operation === 'discover') return new Response(JSON.stringify({ ok: true, result: { names: ['chats.setOption', 'chats.stop'] } }));
    sent.push({ url, body });
    return new Response(JSON.stringify(answer(body)));
  }) as typeof fetch;
}
const toggle = { name: 'layout.toggle', description: 'toggle', inputSchema: { type: 'object' }, run: () => ({ ok: true, code: 'ok', message: 'page' }) };

test('the engine\'s names go to the engine for the page; others, and an agent\'s calls, do not', async () => {
  const sent: Sent[] = [];
  try {
    const loading = installWorldCommands(engine(sent));
    const registry = createSurfaceActions();
    registry.register(toggle);
    const target = { home: 'orca', kind: 'chat', id: 'c1' };
    const call = { operation: 'invoke', action: 'chats.setOption', arguments: { target, key: 'model', value: 'm' }, origin: 'page' } as const;
    assert.equal((await registry.execute(call)).code, 'action_unavailable', 'until the names arrive, as before');
    await loading;
    assert.equal(hasFallback('chats.setOption'), true);
    assert.equal(hasFallback('worktree.palette'), false);
    assert.equal((await registry.execute(call)).ok, true);
    assert.deepEqual(sent, [{ url: '/api/commands', body: { operation: 'invoke', action: 'chats.setOption', arguments: { key: 'model', value: 'm' }, target } }]);
    assert.equal((await registry.execute({ operation: 'invoke', action: 'layout.toggle', origin: 'page' })).message, 'page');
    assert.equal((await registry.execute({ operation: 'invoke', action: 'worktree.palette', origin: 'page' })).code, 'action_unavailable');
    assert.equal((await registry.execute({ operation: 'invoke', action: 'chats.setOption', arguments: { target } })).code, 'action_unavailable');
    assert.equal(sent.length, 1, 'an agent\'s call relayed to the page is not sent on');
  } finally {
    setFallback(null);
  }
});

test('a key whose command is not mounted still falls through to the next row', async () => {
  const sent: Sent[] = [];
  try {
    await installWorldCommands(engine(sent));
    const registry = createSurfaceActions();
    registry.register(toggle);
    // ⌘K: the comment box's link when one is open, else the workspace palette (the rows in the order the page asks).
    const rows = (shortcuts as { id: string; scope: string; command?: string }[]).filter((r) => r.id === 'comment.link' || r.id === 'worktree.palette')
      .sort((a, b) => (a.scope === 'comment' ? -1 : b.scope === 'comment' ? 1 : 0));
    const event = { code: 'KeyK', key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false,
      target: null, getModifierState: () => false, preventDefault() {}, stopImmediatePropagation() {} } as unknown as KeyboardEvent;
    const ran: string[] = [];
    registry.register({ ...toggle, name: 'workspaces.search' });
    const execute = (request: Parameters<typeof registry.executeNow>[0]) => { ran.push(request.action ?? ''); return registry.executeNow(request); };
    assert.equal(runKey(event, rows as never, execute), true);
    assert.deepEqual(ran, ['comment.format', 'workspaces.search'], 'the unmounted comment.format said "not here" at once');
    assert.equal(sent.length, 0);
  } finally {
    setFallback(null);
  }
});

test('an engine that answers badly or not at all: a plain refusal, never a throw', async () => {
  try {
    const registry = createSurfaceActions();
    registry.register(toggle);
    await installWorldCommands(engine([], () => 'oops'));
    assert.deepEqual(await registry.execute({ operation: 'invoke', action: 'chats.stop', origin: 'page' }), { ok: false, code: 'engine_error', message: 'The engine answered 200.' });
    let first = true;
    const offline = (async (_url: string, init: RequestInit) => {
      if (first) { first = false; return new Response(JSON.stringify({ ok: true, result: { names: ['chats.stop'] } })); }
      void init;
      throw new Error('offline');
    }) as typeof fetch;
    await installWorldCommands(offline);
    assert.deepEqual(await registry.execute({ operation: 'invoke', action: 'chats.stop', origin: 'page' }), { ok: false, code: 'engine_unreachable', message: 'offline' });
    await installWorldCommands((async () => { throw new Error('no engine'); }) as typeof fetch);
    assert.equal(hasFallback('chats.stop'), false, 'no engine: the page\'s own commands only');
  } finally {
    setFallback(null);
  }
});
