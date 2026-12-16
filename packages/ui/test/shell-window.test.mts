// Which of Fire's windows a page is in (packages/ui/src/shell-window.ts), as the Mac app and the desktop shell name it.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { MAIN_WINDOW, shellWindow } from '../src/shell-window.ts';

const real = Object.getOwnPropertyDescriptor(globalThis, 'window');
afterEach(() => { if (real) Object.defineProperty(globalThis, 'window', real); else delete (globalThis as { window?: unknown }).window; });

test('a window New Window opened reads its key and number from the frame', () => {
  const key = '6f1d1c1e-5f0a-4d43-9a43-8f2a6c0d9b11';
  assert.deepEqual(shellWindow({ window: { key, number: 3 } }), { key, number: 3, main: false });
  assert.deepEqual(shellWindow({ window: { key: 'hud', number: 0 } }), { key: 'hud', number: 0, main: false });
  assert.equal(shellWindow({ window: { key: 'main', number: 1 } }), MAIN_WINDOW);
});

test('the bridge is read from the page itself by default', () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { fireShell: { window: { key: 'k-2', number: 2 } } } });
  assert.deepEqual(shellWindow(), { key: 'k-2', number: 2, main: false });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  assert.equal(shellWindow(), MAIN_WINDOW, 'a browser, the phone or an app from before windows: the main window');
});

test('anything the frame did not say plainly is the main window', () => {
  for (const shell of [undefined, null, 1, {}, { window: null }, { window: { key: 'a' } }, { window: { number: 2 } },
    { window: { key: '', number: 2 } }, { window: { key: 'a b', number: 2 } }, { window: { key: 'x'.repeat(65), number: 2 } },
    { window: { key: 'a', number: -1 } }, { window: { key: 'a', number: 2.5 } }, { window: { key: 'a', number: '2' } }]) {
    assert.equal(shellWindow(shell), MAIN_WINDOW, JSON.stringify(shell));
  }
  assert.ok(Object.isFrozen(shellWindow({ window: { key: 'a', number: 2 } })));
});
