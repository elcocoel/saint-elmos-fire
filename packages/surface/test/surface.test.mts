// The page's registry (Fire's lib/surface/actions.ts, lifted)
// and its end of the engine's relay. An agent discovers what the page offers and invokes one action; a command the
// engine delivers twice runs once, and both deliveries get the same answer (Fire's retained results).
import assert from 'node:assert/strict';
import test from 'node:test';

import { createSurfaceActions, setBrief, type SurfaceAction } from '../src/actions.ts';
import { createSurfaceBridge, currentSurfaceBurst } from '../src/bridge.ts';

const action = (name: string, run: SurfaceAction['run']): SurfaceAction => ({
  name, description: `${name} does it`, inputSchema: { type: 'object', properties: {} }, run,
});

test('discover lists the mounted actions; invoke runs exactly one', async () => {
  const registry = createSurfaceActions();
  assert.equal((await registry.execute({ operation: 'discover' })).code, 'surface_unavailable');
  let ran = 0;
  const remove = registry.register(action('chats.hide', () => ({ ok: true, code: 'ok', message: '', result: { ran: ++ran } })));
  const found = await registry.execute({ operation: 'discover' });
  assert.equal(found.ok, true);
  assert.deepEqual((found.result as { actions: { name: string }[] }).actions.map((a) => a.name), ['chats.hide']);
  const done = await registry.execute({ operation: 'invoke', action: 'chats.hide', arguments: {} });
  assert.deepEqual(done, { ok: true, code: 'ok', message: '', result: { ran: 1 } });
  assert.equal((await registry.execute({ operation: 'invoke', action: 'chats.nope' })).code, 'action_unavailable');
  assert.equal((await registry.execute({ operation: 'invoke', action: 'chats.hide', arguments: [] as never })).code, 'invalid_arguments');
  assert.equal((await registry.execute({ operation: 'click' })).code, 'invalid_arguments');
  const twin = registry.register(action('chats.hide', () => ({ ok: true, code: 'ok', message: '' })));
  assert.equal((await registry.execute({ operation: 'invoke', action: 'chats.hide' })).code, 'surface_ambiguous');
  twin();
  remove();
  assert.equal((await registry.execute({ operation: 'discover' })).code, 'surface_unavailable');
});

test("a door's brief rides on discover, read fresh each time, and goes with its removal", async () => {
  const registry = createSurfaceActions();
  const remove = registry.register(action('chart.read', () => ({ ok: true, code: 'ok', message: '' })));
  const briefOf = async () => ((await registry.execute({ operation: 'discover' })).result as { brief?: string }).brief;
  assert.equal(await briefOf(), undefined);
  let words = '  Act on the desk.  ';
  const drop = setBrief(() => words);
  assert.equal(await briefOf(), 'Act on the desk.');
  words = 'One line back.';
  assert.equal(await briefOf(), 'One line back.');
  const other = setBrief(() => { throw new Error('broken'); });
  assert.equal(await briefOf(), undefined);
  drop(); // an older removal leaves the newer brief in place
  assert.equal(await briefOf(), undefined);
  other();
  words = '';
  setBrief(() => words)();
  assert.equal(await briefOf(), undefined);
  remove();
});

test('an action that throws still answers the agent', async () => {
  const registry = createSurfaceActions();
  registry.register(action('boom', () => {
    throw new Error('the pane is gone');
  }));
  assert.deepEqual(await registry.execute({ operation: 'invoke', action: 'boom' }),
    { ok: false, code: 'action_failed', message: 'the pane is gone' });
});

function fakeSocket() {
  const sent: unknown[] = [];
  const socket = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    onopen: null as (() => void) | null,
    onclose: null as (() => void) | null,
    readyState: 0,
    send: (data: string) => void sent.push(JSON.parse(data)),
    close() {},
  };
  return { socket, sent, up: () => { socket.readyState = 1; socket.onopen?.(); } };
}

test('the bridge answers each command under its id, once, however often it arrives', async () => {
  const opened: string[] = [];
  const fake = fakeSocket();
  let runs = 0;
  const bridge = createSurfaceBridge({
    tab: 'tab 1',
    connect: (path) => {
      opened.push(path);
      return fake.socket;
    },
    execute: async (request) => ({ ok: true, code: 'ok', message: '', result: { action: request.action, run: ++runs } }),
  });
  assert.deepEqual(opened, ['/api/surface/socket?tab=tab%201']);
  fake.up();
  assert.deepEqual(fake.sent, [{ type: 'claim' }]); // open while the user looks at it: this page is the door's
  const frame = JSON.stringify({ event: 'surface_command', id: 'r1', request: { operation: 'invoke', action: 'chats.hide', arguments: {} } });
  await bridge.handle(frame);
  await bridge.handle(frame); // the engine delivered it again
  await bridge.handle(JSON.stringify({ event: 'surface_ready', door: 'fire' })); // not a command
  await bridge.handle('not json');
  assert.equal(runs, 1);
  const answer = { ok: true, code: 'ok', message: '', result: { action: 'chats.hide', run: 1 } };
  assert.deepEqual(fake.sent.slice(1), [{ type: 'result', id: 'r1', answer }, { type: 'result', id: 'r1', answer }]);
  bridge.claim();
  assert.deepEqual(fake.sent.at(-1), { type: 'claim' });
});

test('the page says whether its window is in front as it connects, and when that changes', () => {
  const fake = fakeSocket(), had = Object.getOwnPropertyDescriptor(globalThis, 'document');
  let front = false;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible', hasFocus: () => front } });
  try {
    const bridge = createSurfaceBridge({ tab: 't', connect: () => fake.socket, execute: async () => ({ ok: true, code: 'ok', message: '' }) });
    fake.up();
    assert.deepEqual(fake.sent, [{ type: 'claim' }, { type: 'front', front: false }]);
    front = true;
    bridge.front();
    assert.deepEqual(fake.sent.at(-1), { type: 'front', front: true });
  } finally {
    if (had) Object.defineProperty(globalThis, 'document', had); else delete (globalThis as { document?: unknown }).document;
  }
});

test('a dropped socket reconnects; a closed bridge does not', async () => {
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const timers: Array<() => void> = [];
  const bridge = createSurfaceBridge({
    tab: 't',
    connect: () => {
      const next = fakeSocket();
      sockets.push(next);
      return next.socket;
    },
    execute: async () => ({ ok: true, code: 'ok', message: '' }),
    later: (run) => timers.push(run),
  });
  sockets[0]!.up();
  sockets[0]!.socket.onclose?.(); // the engine restarted
  assert.equal(timers.length, 1);
  timers.shift()!();
  assert.equal(sockets.length, 2);
  bridge.close();
  sockets[1]!.socket.onclose?.();
  assert.equal(timers.length, 0);
});

test('a failing execute is answered, not dropped', async () => {
  const fake = fakeSocket();
  const bridge = createSurfaceBridge({
    tab: 't',
    connect: () => fake.socket,
    execute: async () => {
      throw new Error('no page');
    },
  });
  fake.up();
  await bridge.handle(JSON.stringify({ event: 'surface_command', id: 'r2', request: { operation: 'discover' } }));
  assert.deepEqual(fake.sent.at(-1), { type: 'result', id: 'r2', answer: { ok: false, code: 'action_failed', message: 'no page' } });
});

// Calls an agent sends together act on one window, so they run one at a time, in
// the order they came; and while a command waits or runs the page says it is on it, so a long one isn't cut off.
test('commands run one at a time, in order, and the page says it is working on each until it answers', async () => {
  const fake = fakeSocket();
  const order: string[] = [];
  const beats: Array<() => void> = [];
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  const bridge = createSurfaceBridge({
    tab: 't',
    connect: () => fake.socket,
    execute: async (request) => {
      order.push(`start ${request.action}`);
      if (request.action === 'panes.split') await first;
      order.push(`end ${request.action}`);
      return { ok: true, code: 'ok', message: '', result: { action: request.action } };
    },
    every: (run) => {
      beats.push(run);
      return () => { beats.splice(beats.indexOf(run), 1); };
    },
  });
  fake.up();
  const command = (id: string, action: string) => JSON.stringify({ event: 'surface_command', id, request: { operation: 'invoke', action, arguments: {} } });
  const a = bridge.handle(command('a', 'panes.split'));
  const b = bridge.handle(command('b', 'view.read'));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(order, ['start panes.split']); // the second waits for the first
  assert.equal(beats.length, 2);
  beats.forEach((beat) => beat());
  assert.deepEqual(fake.sent.slice(1), [{ type: 'working', id: 'a' }, { type: 'working', id: 'b' }]);
  release();
  await Promise.all([a, b]);
  assert.deepEqual(order, ['start panes.split', 'end panes.split', 'start view.read', 'end view.read']);
  assert.equal(beats.length, 0); // every heartbeat stopped with its answer
  assert.deepEqual(fake.sent.slice(3).map((m) => (m as { id: string }).id), ['a', 'b']);
});

test('a command that fails does not hold up the ones behind it', async () => {
  const fake = fakeSocket();
  const bridge = createSurfaceBridge({
    tab: 't',
    connect: () => fake.socket,
    execute: async (request) => {
      if (request.action === 'boom') throw new Error('gone');
      return { ok: true, code: 'ok', message: '' };
    },
    every: () => () => undefined,
  });
  fake.up();
  await Promise.all([
    bridge.handle(JSON.stringify({ event: 'surface_command', id: 'x', request: { operation: 'invoke', action: 'boom' } })),
    bridge.handle(JSON.stringify({ event: 'surface_command', id: 'y', request: { operation: 'invoke', action: 'view.read' } })),
  ]);
  assert.deepEqual(fake.sent.slice(1).map((m) => [(m as { id: string }).id, (m as { answer: { ok: boolean } }).answer.ok]), [['x', false], ['y', true]]);
});

test('only commands that arrive while another is in flight share an undo burst', async () => {
  const fake = fakeSocket();
  const bursts: unknown[] = [];
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  const bridge = createSurfaceBridge({
    tab: 't',
    connect: () => fake.socket,
    execute: async (request) => {
      bursts.push(currentSurfaceBurst());
      if (request.action === 'first') await first;
      assert.equal(currentSurfaceBurst(), bursts.at(-1));
      return { ok: true, code: 'ok', message: '' };
    },
    every: () => () => undefined,
  });
  const command = (id: string) => JSON.stringify({ event: 'surface_command', id, request: { operation: 'invoke', action: id } });
  const a = bridge.handle(command('first'));
  const b = bridge.handle(command('overlapping'));
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  await Promise.all([a, b]);
  await bridge.handle(command('sequential'));
  await bridge.handle(command('sequential-again'));
  assert.ok(bursts[0]);
  assert.equal(bursts[0], bursts[1]);
  assert.notEqual(bursts[1], bursts[2]);
  assert.notEqual(bursts[2], bursts[3]);
  assert.equal(currentSurfaceBurst(), undefined);
  bridge.close();
});
