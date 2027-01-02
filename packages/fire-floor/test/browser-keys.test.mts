// A key pressed over a page in Fire's browser: the window and the system keep theirs, the browser has its own, and the page gets the rest.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readKey } from '../src/browser/hands';

const press = (name: string, apple: boolean) => {
  const held = name.split('+'), key = held.pop()!;
  return readKey({ key: key === 'Space' ? ' ' : key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, keyCode: 1, location: 0, repeat: false, isComposing: false,
    ctrlKey: held.includes('C'), altKey: held.includes('A'), shiftKey: held.includes('S'), metaKey: held.includes('M') } as unknown as KeyboardEvent, apple).act;
};

test('full screen, quit, hide and the like stay the window’s', () => {
  for (const key of ['F11', 'A+F4', 'A+Space']) assert.equal(press(key, false), 'window', key);
  for (const key of ['M+q', 'M+h', 'A+M+h', 'M+m', 'M+`', 'C+M+f', 'C+M+Space', 'A+M+n']) assert.equal(press(key, true), 'window', key);
});

test('every second key of Windows and Linux does what it does in any browser', () => {
  const does = { F5: 'reload', 'C+r': 'reload', 'C+F5': 'anew', 'S+F5': 'anew', 'C+S+r': 'anew', 'A+d': 'address', 'A+ArrowLeft': 'back',
    'C+Insert': 'copy', 'S+Insert': 'field', 'S+Delete': 'cut' };
  for (const [key, act] of Object.entries(does)) assert.equal(press(key, false), act, key);
});

test('what is nobody else’s goes to the page', () => {
  for (const key of ['a', 'F4', 'F10', 'C+a', 'C+z', 'Delete', 'Insert', 'Space']) assert.equal(press(key, false), 'send', key);
  for (const key of ['F5', 'F11', 'h', 'M+a', 'M+z', 'A+ArrowLeft']) assert.equal(press(key, true), 'send', key);
});
