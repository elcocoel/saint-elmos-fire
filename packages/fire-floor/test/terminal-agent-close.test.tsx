import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { continueInTerminal } from '@elmo/orca-client/chat-lifecycle-api';
import { runCommand } from '@elmo/surface/commands';
import { connectedTab, EMPTY_SPLIT, groupOfTab } from '@elmo/transcript/orca/store/split-model';
import { setBotLookup, useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { closePaneTab, useChatTabShortcuts } from '../src/chat-tab-shortcuts';

const split = useSplitStore.getState;

for (const close of ['tab ×', 'Close Tab']) {
  test(`Continue in terminal in a bot pane, then ${close} stays closed across tree refreshes`, async (t) => {
    const bot = { bot: 'scout', home: 'source', open: ['source'] };
    setBotLookup((id) => bot.open.includes(id) ? bot : null);
    t.after(() => { setBotLookup(undefined); useSplitStore.setState(EMPTY_SPLIT); });
    split().openBot(bot);
    const pane = split().focusedGroupId!;
    const agent = await continueInTerminal('source', 'folder:scout', async () => Response.json({ terminal: 'term_1' }));
    bot.open.push(agent);
    split().openChatIn(pane, agent);
    assert.equal(connectedTab(split()), agent);

    // Hide removes the row from the bot's open chats. The terminal keeps running in its app.
    const life: ChatLifecycle = {
      liveTabs: { order: 'mru', confirmPinned: true, confirmActive: true },
      hide(id) { bot.open = bot.open.filter((tab) => tab !== id); split().closeTab(id); },
      requestClose() { assert.fail('A terminal agent has no structured chat to stop'); },
      pending: new Set(), reopen() {}, startIn() {}, openInOrca() {},
    };
    if (close === 'tab ×') closePaneTab(agent, life);
    else {
      function Keys() { useChatTabShortcuts(life); return null; }
      let keys!: TestRenderer.ReactTestRenderer;
      act(() => { keys = TestRenderer.create(<Keys />); });
      t.after(() => act(() => keys.unmount()));
      const answer = await runCommand('tab.close');
      assert.ok(answer.ok, answer.message);
    }
    assert.equal(groupOfTab(split(), agent), null);
    bot.open.push('new-side-chat');
    for (let i = 0; i < 2; i++) {
      split().prune(new Set(bot.open));
      split().syncBots(new Map([[bot.bot, bot]]));
      assert.deepEqual(split().groups[pane]!.tabOrder, ['source', 'new-side-chat']);
      assert.equal(connectedTab(split()), 'source');
    }
  });
}
