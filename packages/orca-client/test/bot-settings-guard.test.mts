// A bot's owner changes are the user's own: Orca takes them only from a person, and Fire's window can be driven by an
// agent. A press an agent makes (surface controls run it inside asAgent) is refused by bots.change and sends nothing;
// the user's own press sends the change.
import assert from 'node:assert/strict';
import test from 'node:test';
import { asAgent } from '@elmo/surface/commands';
import { BOTS_CHANGE_USER_ONLY, BotWriteRefused, writeBot } from '@elmo/orca-client/bot-settings';

const recorder = () => {
  const sent: string[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    return new Response(JSON.stringify({ ok: true, result: { done: true } }), { status: 200 });
  };
  return { sent, fetcher };
};

test("an agent's press of a bot's owner change is refused in the command's words and sends nothing", async () => {
  const { sent, fetcher } = recorder();
  const write = { method: 'bots.update', params: { updates: { paused: true } } };
  const pressed = asAgent(() => writeBot('b1', write, fetcher));
  await assert.rejects(pressed, (error: unknown) => error instanceof BotWriteRefused && error.message === BOTS_CHANGE_USER_ONLY);
  assert.deepEqual(sent, []);
});

test("the user's own press sends the change to the engine, which sends it to Orca as the person", async () => {
  const { sent, fetcher } = recorder();
  assert.deepEqual(await writeBot('b1', { method: 'bots.update', params: { updates: { paused: true } } }, fetcher), { done: true });
  assert.deepEqual(sent, ['POST /api/bots/b1/settings {"method":"bots.update","params":{"updates":{"paused":true}}}']);
  const created = recorder();
  await writeBot(null, { method: 'bots.create', params: { name: 'Scout' } }, created.fetcher);
  assert.deepEqual(created.sent, ['POST /api/bots {"method":"bots.create","params":{"name":"Scout"}}']);
});
