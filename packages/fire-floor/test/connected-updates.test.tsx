// Settings, Updates & help: the table names every app installed on this machine, connected to Fire or not.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register('data:text/javascript,' + encodeURIComponent("export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));
// Fire's own release above the table reads the desktop shell: here there is none
Object.defineProperty(globalThis, 'window', { value: { addEventListener() {}, removeEventListener() {} }, configurable: true, writable: true });
const { default: ConnectedUpdates } = await import('../src/appearance/ConnectedUpdates');

const app = (id: string, home: string, name: string, more = {}) => ({ id, home, name, installed: { version: '1.0.0' }, mappedVersion: '1', hold: 'held', reason: '', ...more });
const APPS = [app('codex', 'codex', 'Codex CLI'), app('copilot', 'copilot', 'GitHub Copilot'), app('gemini', 'gemini', 'Gemini CLI'),
  app('hermes', 'hermes', 'Hermes', { installed: null }), app('hermes-codex', 'codex', 'Codex, kept by Hermes')];

test('the table lists every installed app, connected or not, and the copies another app keeps', async (t) => {
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string) => Response.json(String(url).endsWith('/latest') ? { versions: {} } : String(url).endsWith('/servers') ? { servers: [] } : { apps: APPS })) as typeof fetch;
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<ConnectedUpdates navigation={null} />); });
  t.after(() => { act(() => view.unmount()); globalThis.fetch = before; });
  const words = JSON.stringify(view.toJSON());
  assert.deepEqual(APPS.map(({ name }) => name).filter((name) => words.includes(`"${name}"`)),
    ['Codex CLI', 'GitHub Copilot', 'Gemini CLI', 'Codex, kept by Hermes'], 'all but the one that is not installed');
  assert.match(words, /The apps installed on this machine/);
});
