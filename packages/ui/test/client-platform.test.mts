// The page's platform layer (packages/ui/src/client-platform.ts): the browser's name and agent, read in one place.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { appleKeyboard, browserAgent, browserPlatform, classicScrollbars, fireApp, keyboardPlatform, markScrollbars } from '../src/client-platform.ts';
import { shortcutPlatform } from '../src/shortcuts.ts';

const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const browser = (value: object | undefined) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
afterEach(() => { if (real) Object.defineProperty(globalThis, 'navigator', real); else delete (globalThis as { navigator?: unknown }).navigator; });

test('keyboard chords follow the platform name, as shortcutPlatform always did', () => {
  for (const [name, want] of [['MacIntel', 'darwin'], ['iPhone', 'darwin'], ['iPad', 'darwin'], ['Win32', 'win32'],
    ['Linux x86_64', 'linux'], ['', 'linux']] as const) {
    assert.equal(keyboardPlatform(name), want, name);
    assert.equal(shortcutPlatform(name), want, name);
  }
  browser({ platform: 'Win32', userAgent: 'x' });
  assert.equal(shortcutPlatform(), 'win32');
  assert.equal(browserPlatform(), 'Win32');
});

test("Apple's keyboard, with the agent only when asked", () => {
  browser({ platform: '', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
  assert.equal(appleKeyboard(), false);
  assert.equal(appleKeyboard(true), true);
  assert.equal(browserAgent(), 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
  browser({ platform: 'MacIntel', userAgent: '' });
  assert.equal(appleKeyboard(), true);
  browser(undefined);
  assert.equal(appleKeyboard(true), false);
  assert.equal(browserPlatform(), '');
  assert.equal(browserAgent(), '');
});

test("Fire's own iPhone and iPad app, and its build, from the web view's agent", () => {
  const ipad = 'Mozilla/5.0 (iPad; CPU OS 26_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  assert.deepEqual(fireApp(`${ipad} FirePhone/1 FireBuild/6`), { build: '6' });
  assert.deepEqual(fireApp(`${ipad} FirePhone/1`), { build: null }, 'build 5 or earlier said no build');
  assert.equal(fireApp(ipad), null, 'Safari on the iPad is not the app');
  assert.equal(fireApp('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 FireBuild/6'), null);
  browser({ platform: 'iPad', userAgent: `${ipad} FirePhone/1 FireBuild/12` });
  assert.deepEqual(fireApp(), { build: '12' });
  browser(undefined);
  assert.equal(fireApp(), null);
});

test('classic scroll bars: Windows and Linux mark the page; Apple, Android and no browser never do', () => {
  const ua = 'Mozilla/5.0';
  for (const [platform, agent, want] of [['Win32', ua, true], ['Linux x86_64', ua, true], ['Linux aarch64', ua, true],
    ['MacIntel', ua, false], ['iPhone', ua, false], ['iPad', ua, false], ['Linux armv8l', 'Mozilla/5.0 (Linux; Android 15)', false],
    ['', ua, false]] as const) {
    assert.equal(classicScrollbars(platform, agent), want, platform);
    const marks = new Map<string, string>();
    const root = { setAttribute: (name: string, value: string) => marks.set(name, value) } as unknown as Element;
    assert.equal(markScrollbars(root, platform, agent), want, platform);
    assert.equal(marks.get('data-scrollbars'), want ? 'classic' : undefined, platform);
  }
  browser(undefined);
  assert.equal(classicScrollbars(), false);
  assert.equal(markScrollbars(null), false);
});
