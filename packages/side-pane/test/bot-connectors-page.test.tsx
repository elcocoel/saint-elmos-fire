// A bot's Connectors page in its settings (packages/side-pane/src/bot-page/settings/BotSettingsPages.tsx): it draws for
// a bot with Telegram connected, whose mirror switch Orca no longer takes, so it keeps its place and can't be pressed.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

// The page imports its stylesheet: stub .css for this ESM import (register-css.cjs covers require only).
register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { BotSettingsSubpage } = await import('../src/bot-page/settings/BotSettingsPages.tsx');

function connectors(record: Record<string, unknown>) {
  const sent: unknown[] = [];
  const settings = { read: null, failed: null, refused: null, busy: false, retry: () => {}, send: async (write: unknown) => { sent.push(write); } };
  const bot = { id: 'scout', name: 'Scout', agent: 'codex', notifications: {}, ...record };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<BotSettingsSubpage page="connectors" tree={{} as never} place={{} as never}
      read={{ bot } as never} settings={settings as never} />);
  });
  const mirror = (title: string) => renderer.root.find((node) => node.type === 'button' && node.props['data-setting-switch'] === title).props;
  return { renderer, sent, mirror };
}

test('a bot with Telegram connected: the page draws, its mirror switch keeps its place and value and sends nothing', () => {
  for (const on of [true, false, undefined]) {
    const { renderer, sent, mirror } = connectors({ telegramBots: [{}], telegramMirror: on });
    const shown = mirror('Mirror Telegram chats');
    assert.equal(shown.disabled, true);
    assert.equal(shown['aria-checked'], on === true);
    act(() => { shown.onClick?.(); });
    assert.deepEqual(sent, []);
    act(() => renderer.unmount());
  }
});

test('the Slack mirror switch still sends its change', () => {
  const { renderer, sent, mirror } = connectors({ slack: {} });
  assert.ok(!mirror('Mirror Slack threads').disabled);
  act(() => { mirror('Mirror Slack threads').onClick(); });
  assert.deepEqual(sent, [{ method: 'bots.update', params: { updates: { slackMirror: false } } }]);
  act(() => renderer.unmount());
});
