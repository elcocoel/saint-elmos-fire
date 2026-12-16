import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import type { DoorHooks } from '../src/door-actions.ts';
// Use the repository's register-css hook for the shared appearance controller.
const { makeDoorActions } = createRequire(import.meta.url)('../src/door-actions.ts') as typeof import('../src/door-actions.ts');

test('HUD actions require the shell capability and pass canonical chat ids', async () => {
  const calls: unknown[] = [];
  const id = 'codex_fixture';
  const hooks = {
    tree: () => ({ projects: [{ workspaces: [{ chats: [{ title: 'Coordinator', sessionId: id, selectable: true }] }] }] }),
    inFront: (value: string) => value === id, laneOn: () => id, bringToFront: (value: string) => calls.push(value),
  } as unknown as DoorHooks<null>;
  const actions = makeDoorActions(hooks, { current: [] }).actions;
  const run = (name: string, args = {}) => actions.find(a => a.name === name)!.run(args);
  assert.equal((await run('hud.hide')).message, 'needs the Fire app');
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    const shell = { capabilities: ['hud.show', 'hud.hide', 'hud.toggle'], async send(message: unknown) {
      calls.push(message); return { visible: true };
    } };
    Object.defineProperty(globalThis, 'window', { value: { fireShell: shell }, configurable: true });
    assert.equal((await run('hud.show', {chat:'coordin'})).ok, true);
    assert.equal((await run('hud.hide')).ok, true);
    assert.equal((await run('hud.toggle')).ok, true);
    assert.equal((await run('hud.show', {chat:'absent'})).ok, false);
    assert.deepEqual(calls, [id, {type:'hud.show',chat:id}, {type:'hud.hide'}, {type:'hud.toggle'}]);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test("an agent starts a chat without a first message; the user's own start sends it", async () => {
  const hooks = { tree: () => ({ projects: [] }), inFront: () => false, laneOn: () => null } as unknown as DoorHooks<null>;
  const start = makeDoorActions(hooks, { current: [] }).actions.find(a => a.name === 'chats.start')!;
  const code = async (args: Record<string, unknown>, origin?: 'agent' | 'page') =>
    (await Promise.resolve().then(() => start.run(args, origin && { origin })).catch(() => ({ code: 'went on' })) as { code?: string }).code;
  assert.equal(await code({ prompt: 'Run it.' }, 'agent'), 'user_only');
  assert.equal(await code({ prompt: 'Run it.' }), 'user_only');
  assert.notEqual(await code({ prompt: 'Run it.' }, 'page'), 'user_only');
  assert.notEqual(await code({}, 'agent'), 'user_only');
});
