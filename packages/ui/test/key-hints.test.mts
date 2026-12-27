// A shortcut shows only where there are keys to press (client-platform.ts, keysAtHand), whatever draws it.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

const real = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
const scope = globalThis as unknown as Record<string, unknown>;
const heard = new Map<string, () => void>();
const marks = new Map<string, string>();
let touch = false;
const APP = 'Mozilla/5.0 (iPad; CPU OS 26_4 like Mac OS X) AppleWebKit/605.1.15 FirePhone/1 FireBuild/19';
const device = (userAgent: string, platform = 'MacIntel') =>
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent, platform } });
device('Mozilla/5.0 (Macintosh)');
scope.window = {
  addEventListener: (name: string, act: () => void) => { heard.set(name, act); },
  matchMedia: () => ({ matches: touch, addEventListener: (name: string, act: () => void) => { heard.set(name, act); } }),
};
scope.document = { documentElement: {
  getAttribute: (name: string) => marks.get(name) ?? null,
  setAttribute: (name: string, value: string) => { marks.set(name, value); },
  removeAttribute: (name: string) => { marks.delete(name); },
} };
after(() => {
  delete scope.window;
  delete scope.document;
  if (real.navigator) Object.defineProperty(globalThis, 'navigator', real.navigator);
});
const { ariaShortcut, effectiveBindings, getShortcutState, keyHint, shortcutLabel, subscribeToShortcuts } = await import('../src/shortcuts');

test('a computer shows them, on every system', () => {
  assert.equal(shortcutLabel('tab.newAgent', 'darwin'), '⌘⌥T');
  assert.equal(shortcutLabel('tab.newTerminal', 'win32'), 'Ctrl+T');
  assert.equal(ariaShortcut('tab.newTerminal', 'darwin'), 'Meta+T');
  assert.equal(keyHint('⌘F'), '⌘F');
  assert.equal(marks.has('data-keys'), false);
});

test('an iPhone shows none, an iPad only with a keyboard, and the keys keep working', () => {
  let changes = 0;
  const before = getShortcutState(), stop = subscribeToShortcuts(() => { changes += 1; });
  device(APP);
  heard.get('fire:real-keyboard')!();
  assert.equal(shortcutLabel('tab.newAgent', 'darwin'), '');
  assert.equal(ariaShortcut('tab.newAgent', 'darwin'), undefined);
  assert.equal(keyHint('⌘F'), '');
  assert.equal(marks.get('data-keys'), 'none');
  assert.equal(changes, 1);
  assert.notEqual(getShortcutState(), before, 'what is drawn is drawn again');
  assert.deepEqual(effectiveBindings('tab.newAgent', 'darwin'), ['Alt+Meta+KeyT']);
  marks.set('data-real-keyboard', 'attached');
  heard.get('fire:real-keyboard')!();
  assert.equal(shortcutLabel('tab.newAgent', 'darwin'), '⌘⌥T');
  assert.equal(marks.has('data-keys'), false);
  assert.equal(changes, 2);
  marks.delete('data-real-keyboard');
  device('Mozilla/5.0 (Macintosh)');
  stop();
});

test('a phone’s browser shows none either', () => {
  touch = true;
  heard.get('change')!();
  assert.equal(shortcutLabel('tab.newAgent', 'darwin'), '');
  assert.equal(marks.get('data-keys'), 'none');
  touch = false;
  heard.get('change')!();
  assert.equal(marks.has('data-keys'), false);
});

test('every key drawn by hand carries the mark, or stands in something that does', () => {
  assert.match(readFileSync('packages/ui/src/overlay.css', 'utf8'), /:root\[data-keys='none'\] \[data-key-hint\] \{ display: none; \}/);
  // The shortcut editor draws the keys the user sets, not a hint.
  const own = new Set(['packages/fire-floor/src/appearance/KeyboardShortcuts.tsx']);
  const bare: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) { if (!['node_modules', 'lift', 'dist', 'test'].includes(entry.name)) walk(path); continue; }
      if (!entry.name.endsWith('.tsx') || own.has(path)) continue;
      const text = readFileSync(path, 'utf8');
      for (const key of text.matchAll(/<kbd\b[^>]*>/g)) {
        const holder = text.lastIndexOf('data-key-hint', key.index), open = text.slice(holder, key.index);
        if (!key[0].includes('data-key-hint') && (holder < 0 || /<\/(?:div|footer)>/.test(open))) bare.push(`${path}: ${key[0]}`);
      }
    }
  };
  for (const root of ['packages', 'apps/fire/src']) walk(root);
  assert.deepEqual(bare, []);
});
