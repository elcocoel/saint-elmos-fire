// The line over the message box: an error as it is, but not the engine's "no Orca chat <id>" while that chat's app
// isn't connected. The line over the chat says that already.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { FloorViewModel } from '../src/ChatFloor.tsx';
import { fakeViewFeed } from '../../ui/test/view-feed.fixture';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const scope = globalThis as Record<string, unknown>;
scope.IS_REACT_ACT_ENVIRONMENT = true;
scope.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
scope.sessionStorage = scope.localStorage;
scope.window = globalThis;
scope.location ??= { origin: 'http://127.0.0.1:8848', href: 'http://127.0.0.1:8848/', search: '' };
const viewFeed = fakeViewFeed(scope);
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
scope.addEventListener ??= () => {};
scope.removeEventListener ??= () => {};
scope.document = { documentElement: { dataset: {}, style: { setProperty() {} } }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  visibilityState: 'visible', activeElement: null, body: null, addEventListener() {}, removeEventListener() {} };

let state = 'unreachable';
globalThis.fetch = (async (url: string) => (url === '/api/homes'
  ? new Response(JSON.stringify({ homes: [{ id: 'mango', name: 'Mango', agent: 'mango', state }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  : new Response('{}', { status: 404 }))) as typeof fetch;

const { AttentionRow } = await import('../src/ChatFloor.tsx');
const row = (error: string | null) => <AttentionRow vm={{ error, errorDismissible: false, selectedOrcaChatId: null } as unknown as FloorViewModel} />;
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0)); });
const shown = (r: TestRenderer.ReactTestRenderer) => JSON.stringify(r.toJSON()) ?? 'null';

test('a chat of an app that is not connected: no red line, also as the app comes back; any other error shows', async () => {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => { r = TestRenderer.create(row('no Orca chat mango~s-1')); });
  assert.equal(shown(r), 'null', 'nothing before the engine said where the apps stand');
  await settle();
  assert.equal(shown(r), 'null');
  state = 'connected';
  await act(async () => { viewFeed.emit('homes'); });
  await settle();
  assert.equal(shown(r), 'null', 'nor while the chat is being picked again');
  act(() => r.update(row('Mango refused this.')));
  assert.match(shown(r), /Mango refused this\./);
  act(() => r.update(row('no Orca chat mango~s-2')));
  await settle();
  assert.match(shown(r), /This chat is gone from Mango/, 'its app is connected and does not list it: said in words, no id');
  act(() => r.unmount());
});

test("the words it looks for are the engine's", () => {
  assert.match(readFileSync(new URL('../../../engine/fire_engine/lane.py', import.meta.url), 'utf8'), /super\(\).__init__\(f"no Orca chat \{session_id\}"\)/);
});
