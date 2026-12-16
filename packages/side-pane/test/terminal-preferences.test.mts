import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_TERMINAL_PREFERENCES, TERMINAL_DEVICE_KEY, TERMINAL_PREFERENCES_KEY, normalizeTerminalPreferences,
  readTerminalPreferences, saveTerminalPreferences, usesOptionAsAlt,
} from '../src/terminal-preferences';

test('terminal preferences retain defaults and clamp invalid saved numbers', () => {
  assert.deepEqual(normalizeTerminalPreferences({ scrollback: 65000, scrollSpeed: NaN,
    fastScrollSpeed: 0, tuiScrollSpeed: 2.9, gpu: 'unknown', inlineImages: false }), {
    ...DEFAULT_TERMINAL_PREFERENCES, scrollback: 50000, fastScrollSpeed: 1, tuiScrollSpeed: 3, inlineImages: false,
  });
});

test('terminal changes persist together and preserve the previous copy-on-select preference', () => {
  const store = new Map([['fire.terminal.copyOnSelect', '1']]);
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: store.set.bind(store) };
  assert.equal(readTerminalPreferences(storage).copyOnSelect, true);
  saveTerminalPreferences(storage, { scrollback: 7800, copyOnSelect: false });
  saveTerminalPreferences(storage, { wordSeparator: '/', osc52: false });
  assert.deepEqual(readTerminalPreferences(storage), {
    ...DEFAULT_TERMINAL_PREFERENCES, scrollback: 7800, wordSeparator: '/', osc52: false,
  });
  store.set(TERMINAL_PREFERENCES_KEY, '{');
  assert.equal(readTerminalPreferences(storage).scrollback, 5000);
});

test('Option as Alt respects the configured side and the automatic layout result', () => {
  assert.equal(usesOptionAsAlt('auto', true, 'right'), true);
  assert.equal(usesOptionAsAlt('auto', false, 'left'), false);
  assert.equal(usesOptionAsAlt('true', false, null), true);
  assert.equal(usesOptionAsAlt('false', true, 'right'), false);
  assert.equal(usesOptionAsAlt('left', false, 'left'), true);
  assert.equal(usesOptionAsAlt('left', true, 'right'), false);
  assert.equal(usesOptionAsAlt('right', false, null), false);
});

test('the GPU and the Option key stay this device’s own; the rest is shared', () => {
  const store = new Map<string, string>([[TERMINAL_PREFERENCES_KEY, JSON.stringify({ scrollback: 9000, gpu: 'off', optionAsAlt: 'left' })]]);
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: store.set.bind(store) };
  // a device from before: its own GPU and Option choice carried from the shared row once
  assert.equal(readTerminalPreferences(storage).gpu, 'off');
  saveTerminalPreferences(storage, { copyOnSelect: true });
  assert.deepEqual(JSON.parse(store.get(TERMINAL_DEVICE_KEY)!), { gpu: 'off', optionAsAlt: 'left' });
  const shared = JSON.parse(store.get(TERMINAL_PREFERENCES_KEY)!);
  assert.equal(shared.gpu, undefined);
  assert.equal(shared.optionAsAlt, undefined);
  assert.equal(shared.scrollback, 9000);
  // another device's shared row arrives: its GPU never replaces this one's
  store.set(TERMINAL_PREFERENCES_KEY, JSON.stringify({ ...shared, scrollback: 25000, gpu: 'on' }));
  const now = readTerminalPreferences(storage);
  assert.equal(now.scrollback, 25000);
  assert.equal(now.gpu, 'off');
  assert.equal(now.optionAsAlt, 'left');
});
