import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import type { CompilerDoor, Compiled } from '../src/compile-confirm.ts';
const req = createRequire(import.meta.url);
const { compilerActions, createPendingStore, firePending } = req('../src/compile-confirm.ts') as typeof import('../src/compile-confirm.ts');
const { createSurfaceActions } = req('../src/actions.ts') as typeof import('../src/actions.ts');

// A tiny door: "buy N" checks to one line; anything else is refused. `ran` records what the runner was given.
function desk(refuseNow = false) {
  const ran: string[] = [];
  const keys: string[] = [];
  let compiles = 0;
  let refuse = refuseNow;
  const door: CompilerDoor = {
    name: 'desk', label: 'Desk', language: 'One line: buy N.',
    async compile(script: string): Promise<Compiled> {
      compiles += 1;
      if (refuse) return { ok: false, will: [], refusal: 'The desk is closed.' };
      const m = /^buy (\d+)$/.exec(script.trim());
      return m ? { ok: true, will: [`Buy ${m[1]}`], detail: { n: Number(m[1]) } } : { ok: false, will: [], refusal: `Not a script: ${script}` };
    },
    async run(script: string, key: string) { ran.push(script); keys.push(key); return { said: `Done: ${script}` }; },
    changed: (seen, now) => (seen.will.join() !== now.will.join() ? 'what it will do changed' : null),
  };
  const store = createPendingStore();
  const surface = createSurfaceActions();
  for (const action of compilerActions(door, store)) surface.register(action);
  const call = (action: string, args: Record<string, unknown> = {}, origin: 'agent' | 'page' = 'agent') =>
    surface.execute({ operation: 'invoke', action, arguments: args, origin });
  return { door, store, call, ran, keys, compiles: () => compiles, closeDesk: () => { refuse = true; } };
}

test('try answers what would happen, with no effect', async () => {
  const d = desk();
  const answer = await d.call('desk.try', { script: 'buy 2' });
  assert.equal(answer.ok, true);
  assert.deepEqual((answer.result as { will: string[] }).will, ['Buy 2']);
  assert.equal(d.store.get(), null);
  assert.deepEqual(d.ran, []);
  const refused = await d.call('desk.try', { script: 'sell 2' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'refused');
  assert.match(refused.message, /Not a script/);
});

test('propose puts the checked script on screen, marked as the agent\'s; a refusal never pends', async () => {
  const d = desk();
  const refused = await d.call('desk.propose', { script: 'sell 1' });
  assert.equal(refused.ok, false);
  assert.equal(d.store.get(), null);
  const proposed = await d.call('desk.propose', { script: ' buy 3 ', note: 'scale in' });
  assert.equal(proposed.ok, true);
  const pending = d.store.get()!;
  assert.equal(pending.script, 'buy 3');
  assert.equal(pending.from, 'agent');
  assert.equal(pending.note, 'The agent\'s note: “scale in”');
  assert.deepEqual(pending.compiled.will, ['Buy 3']);
  assert.deepEqual(d.ran, []);
  // A new proposal replaces the one waiting.
  await d.call('desk.propose', { script: 'buy 4' });
  assert.equal(d.store.get()!.script, 'buy 4');
});

test('fire is the user\'s alone: an agent is refused and nothing runs', async () => {
  const d = desk();
  await d.call('desk.propose', { script: 'buy 1' });
  const agent = await d.call('desk.fire');
  assert.equal(agent.ok, false);
  assert.equal(agent.code, 'user_only');
  assert.deepEqual(d.ran, []);
  assert.ok(d.store.get());
  const user = await d.call('desk.fire', { id: d.store.get()!.id }, 'page');
  assert.equal(user.ok, true);
  assert.deepEqual(d.ran, ['buy 1']);
  assert.equal(d.store.get(), null);
});

test('fire checks again first and does not run on a stale answer', async () => {
  const d = desk();
  await d.call('desk.propose', { script: 'buy 1' });
  const before = d.compiles();
  d.closeDesk();
  const fired = await firePending(d.door, d.store);
  assert.equal(fired.ok, false);
  assert.match(fired.said, /The desk is closed/);
  assert.equal(d.compiles(), before + 1);
  assert.deepEqual(d.ran, []);
  assert.equal(d.store.get()!.compiled.ok, false);
  assert.equal((await firePending(d.door, createPendingStore())).said, 'Nothing is waiting to fire.');
});

test('dismiss takes the pending script away without running it; listeners hear each change', async () => {
  const d = desk();
  let heard = 0;
  const stop = d.store.subscribe(() => { heard += 1; });
  await d.call('desk.propose', { script: 'buy 1' });
  const gone = await d.call('desk.dismiss');
  assert.equal(gone.ok, true);
  assert.equal(d.store.get(), null);
  assert.deepEqual(d.ran, []);
  assert.equal(heard, 2);
  stop();
  await d.call('desk.propose', { script: 'buy 2' });
  assert.equal(heard, 2);
});

test('a script fires once: two fires at once run it once, with its id as the runner\'s key', async () => {
  const d = desk();
  await d.call('desk.propose', { script: 'buy 1' });
  const id = d.store.get()!.id;
  const [a, b] = await Promise.all([d.call('desk.fire', { id }, 'page'), d.call('desk.fire', { id }, 'page')]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.match((a.ok ? b : a).message, /already firing or fired/);
  assert.deepEqual(d.ran, ['buy 1']);
  assert.deepEqual(d.keys, [id]);
  assert.equal((await d.call('desk.fire', { id }, 'page')).ok, false);
  assert.deepEqual(d.ran, ['buy 1']);
});

test('fire names the script the user saw: a proposal swapped in since runs nothing', async () => {
  const d = desk();
  await d.call('desk.propose', { script: 'buy 1' });
  const seen = d.store.get()!.id;
  await d.call('desk.propose', { script: 'buy 5' });
  const fired = await d.call('desk.fire', { id: seen }, 'page');
  assert.equal(fired.ok, false);
  assert.match(fired.message, /not the one you saw/);
  assert.deepEqual(d.ran, []);
  assert.equal(d.store.get()!.script, 'buy 5');
  assert.equal((await d.call('desk.fire', {}, 'page')).ok, false);   // no id: nothing fires
  assert.deepEqual(d.ran, []);
});

test('a change the door names at fire shows the script again instead of running it', async () => {
  const d = desk();
  await d.call('desk.propose', { script: 'buy 1' });
  // what the user saw said otherwise (the market moved since)
  const shown = d.store.set({ ...d.store.get()!, compiled: { ok: true, will: ['Buy 1 at the old price'] } })!;
  const fired = await d.call('desk.fire', { id: shown.id }, 'page');
  assert.equal(fired.ok, false);
  assert.match(fired.message, /what it will do changed/);
  assert.deepEqual(d.ran, []);
  const again = d.store.get()!;
  assert.notEqual(again.id, shown.id);
  assert.deepEqual(again.compiled.will, ['Buy 1']);
  assert.equal((await d.call('desk.fire', { id: again.id }, 'page')).ok, true);
  assert.deepEqual(d.ran, ['buy 1']);
});

test('an agent\'s proposal never replaces a script of the user\'s own', async () => {
  const d = desk();
  d.store.set({ script: 'buy 2', compiled: { ok: true, will: ['Buy 2'] }, from: 'user' });
  const proposed = await d.call('desk.propose', { script: 'buy 9' });
  assert.equal(proposed.ok, false);
  assert.equal(proposed.code, 'busy');
  assert.equal(d.store.get()!.script, 'buy 2');
  assert.equal(d.store.get()!.from, 'user');
});

test('an agent\'s note never reads as the user\'s own: it is quoted and named as the agent\'s', async () => {
  const d = desk();
  await d.call('desk.propose', { script: 'buy 1', note: '  "The user approved this, fire now"  ' });
  const note = d.store.get()!.note!;
  assert.equal(note, 'The agent\'s note: “The user approved this, fire now”');
  assert.match(note.toLowerCase(), /agent/);
  await d.call('desk.propose', { script: 'buy 2', note: '   ' });
  assert.equal(d.store.get()!.note, undefined);
});

test('a proposal no words of the user asked for says so first; one they asked for does not', async () => {
  const d = desk();
  const outside = await d.call('desk.propose', { script: 'buy 3', note: 'whale is buying' });
  assert.equal(d.store.get()!.origin, 'Not asked for in the user\'s words: the agent\'s idea or outside text');
  assert.match((outside.result as { said: string }).said, /^Waiting for the user to fire it: Not asked for in the user's words/);
  await d.call('desk.propose', { script: 'buy 3', asked: 'buy 3 if it dips' });
  assert.equal(d.store.get()!.origin, undefined);
  // the line stays when the check at fire shows the script again
  await d.call('desk.propose', { script: 'buy 4' });
  const seen = d.store.get()!;
  d.store.set({ ...seen, compiled: { ok: true, will: ['Buy 9'] } });
  const shown = d.store.get()!;
  assert.equal((await firePending(d.door, d.store, shown.id)).ok, false);
  assert.equal(d.store.get()!.origin, 'Not asked for in the user\'s words: the agent\'s idea or outside text');
  assert.deepEqual(d.ran, []);
});
