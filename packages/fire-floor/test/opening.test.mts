// The splash and this page: it stays while the chat on screen isn't there yet, only on the page a launch loads, and
// always ends (a time, so a page that fails can't keep it). The probe is the one every shell reads.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { holdSplash, showWindow, windowWaits, type OnScreen } from '../src/opening.ts';

const PROBE = fs.readFileSync(new URL('../../../apps/mac/Resources/fire-splash/door-probe.js', import.meta.url), 'utf8');
const page = (content: string | null) => ({ querySelector: () => (content === null ? null : { getAttribute: () => content }) }) as never;
const painted = (win: object, now: number) => vm.runInNewContext(PROBE, {
  window: win, Date: { now: () => now },
  document: { body: { innerText: 'A window with its chats' }, querySelector: () => ({}) },
});

test("the page a launch loads keeps the splash, for at most the engine's time; any other page doesn't", () => {
  const win = {};
  holdSplash(page('3000'), win, 1000);
  assert.equal(painted(win, 3999), false);
  assert.equal(painted(win, 4000), true, 'nothing on the page ended it: the time did');
  for (const content of [null, '', '0', 'x']) {
    const other = {};
    holdSplash(page(content), other, 1000);
    assert.equal(painted(other, 1000), true, String(content));
  }
});

test('the window works: the splash goes at once', () => {
  const win = {};
  holdSplash(page('3000'), win, 1000);
  showWindow(win);
  assert.equal(painted(win, 1001), true);
});

test('it waits for the chat in the focused pane: its name, the message box and its words; never for more', () => {
  const ready: OnScreen = { setup: false, listed: true, chat: 'a~1', named: true, lane: 'a~1', words: true };
  assert.equal(windowWaits(ready), 'now');
  assert.equal(windowWaits({ ...ready, words: false }), 'words', 'a chat may have none');
  for (const missing of [{ listed: false }, { named: false }, { lane: null }, { lane: 'a~2' }]) {
    assert.equal(windowWaits({ ...ready, ...missing }), 'more', JSON.stringify(missing));
  }
  assert.equal(windowWaits({ ...ready, chat: null, named: false, lane: null, words: false }), 'now', 'no chat on screen');
  assert.equal(windowWaits({ ...ready, setup: true, listed: false, chat: null }), 'now', 'setup is the window');
});
