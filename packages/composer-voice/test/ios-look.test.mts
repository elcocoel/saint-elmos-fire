// The iPhone's message box draws Fire's own icons and wheel, from Fire's source (apps/ios/scripts/fire-look.mjs): this
// fails when one of them changes and the app's copy does not, and when the app needs a colour the page doesn't say.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LOOK } from '../src/native-box/dock-state.ts';

const at = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

test('the iPhone’s icons and wheel are Fire’s', () => {
  execFileSync(process.execPath, [at('apps/ios/scripts/fire-look.mjs'), '--check'], { stdio: 'pipe' });
});

test('the page says every colour the app draws with', () => {
  const box = readFileSync(at('apps/ios/Sources/BoxLook.swift'), 'utf8');
  const swift = readFileSync(at('apps/ios/Sources/FireLook.generated.swift'), 'utf8') + box;
  const used = new Set([...swift.matchAll(/(?:\.init|Ink)\("([\w-]+)"/g)].map(([, name]) => name));
  assert.ok(used.size > 8);
  assert.deepEqual([...used].filter((name) => !(LOOK as readonly string[]).includes(name)), []);
  // The app takes the page's colours only when it knows them all.
  const known = [...box.slice(box.indexOf('['), box.indexOf('\n    ]')).matchAll(/"([\w-]+)": \./g)].map(([, name]) => name);
  assert.deepEqual(known.sort(), [...LOOK].sort());
});
