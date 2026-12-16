// The worker chip's Stop, Clear, Stop all and a worker's Allow and Deny are the user's own: Orca takes them only from a
// person, and Fire's window can be driven by an agent. A press an agent makes (surface controls run it inside asAgent)
// is refused by the write's window command and sends nothing; the user's own press sends it. The relay's call (origin
// agent) is refused the same way.
import assert from 'node:assert/strict';
import test from 'node:test';
import { asAgent } from '@elmo/surface/commands';
import { surfaceActions } from '@elmo/surface/actions';
import { WORKER_WRITES_USER_ONLY, workerWrite, type WorkerWrite } from '@elmo/orca-client/worker-writes';

const sent: string[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  sent.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
  return new Response(JSON.stringify({ ok: true, value: { done: true } }), { status: 200 });
}) as typeof fetch;

const presses: [WorkerWrite, object, string][] = [
  ['workers.dockStop', { dispatch: 'ctx_1', requestId: 'r1' }, 'worker-dock/stop'],
  ['workers.dockClear', { settlements: [{ dispatchId: 'ctx_1', settlement: 's1' }] }, 'worker-dock/acknowledge'],
  ['workers.answerApproval', { dispatch: 'ctx_1', prompt: 'p1', decision: 'allow' }, 'worker-approvals/answer'],
  ['workers.answerApproval', { dispatch: 'ctx_1', prompt: 'p1', decision: 'deny' }, 'worker-approvals/answer'],
  ['chats.stopAllTasks', {}, 'tasks/stop-all'],
];

test("an agent's press of Stop, Clear, Allow, Deny or Stop all is refused in the command's words and sends nothing", async () => {
  sent.length = 0;
  for (const [name, body] of presses) {
    await assert.rejects(asAgent(() => workerWrite(name, 'chat-1', body)),
      (error: unknown) => error instanceof Error && error.message === WORKER_WRITES_USER_ONLY && (error as { code?: string }).code === 'user_only');
  }
  for (const [name, body] of presses) {
    const answer = await surfaceActions.execute({ operation: 'invoke', action: name, arguments: { chat: 'chat-1', body }, origin: 'agent' });
    assert.deepEqual([answer.ok, answer.code], [false, 'user_only'], name);
  }
  assert.deepEqual(sent, []);
});

test("the user's own press sends each write to the chat's route", async () => {
  sent.length = 0;
  for (const [name, body, path] of presses) {
    assert.deepEqual(await workerWrite(name, 'chat-1', body), { done: true });
    assert.equal(sent.at(-1), `POST /api/chats/chat-1/${path} ${JSON.stringify(body)}`);
  }
  assert.equal(sent.length, presses.length);
});

test('Clear sends at most 1000 settlements a call, as Orca does', async () => {
  sent.length = 0;
  const settlements = Array.from({ length: 2001 }, (_, index) => ({ dispatchId: `ctx_${index}`, settlement: 's' }));
  await workerWrite('workers.dockClear', 'chat-1', { settlements });
  assert.deepEqual(sent.map((line) => JSON.parse(line.slice(line.indexOf('{'))).settlements.length), [1000, 1000, 1]);
});

test("discover lists the chip's writes as the user's own", async () => {
  const answer = await surfaceActions.execute({ operation: 'discover' });
  const listed = (answer.result as { actions: { name: string; userOnly?: boolean }[] }).actions;
  for (const name of ['workers.dockStop', 'workers.dockClear', 'workers.answerApproval', 'chats.stopAllTasks']) {
    assert.equal(listed.find((entry) => entry.name === name)?.userOnly, true, name);
  }
});
