// A press on a bot's row always shows the bot: its pane when it has an open chat, else its Home, opened again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { botOpener } from '../src/open-bot.ts';

function host(open: string[], lists = true) {
  const said: string[] = [];
  const press = botOpener(() => ({
    facts: (bot) => (bot === 'gone' ? undefined : { bot, home: open[0] ?? null, open } as never),
    show: (facts) => said.push(`show ${facts.bot}`),
    openHome: async (bot) => { said.push(`home ${bot}`); return { sessionId: 'made' }; },
    listed: async () => lists,
    reopen: async (id) => { said.push(`reopen ${id}`); lists = true; },
    showChat: (id) => { said.push(`chat ${id}`); },
  }));
  return { said, press };
}

test("a bot with an open chat shows its pane", async () => {
  const { said, press } = host(['home']);
  await press('scout');
  assert.deepEqual(said, ['show scout']);
});

test("a bot whose Home was closed opens its Home again, once however often it is pressed", async () => {
  const { said, press } = host([], false);
  await Promise.all([press('scout'), press('scout')]);
  assert.deepEqual(said, ['home scout', 'reopen made', 'chat made']);
  await press('scout');
  assert.deepEqual(said.slice(3), ['home scout', 'chat made'], 'a later press works again; a listed chat is only shown');
});

test('a bot Orca no longer lists does nothing', async () => {
  const { said, press } = host([]);
  await press('gone');
  assert.deepEqual(said, []);
});
