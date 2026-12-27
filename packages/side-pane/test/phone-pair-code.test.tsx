// A pairing code is good for one phone. The window kept showing the used one until it ran out, so a second phone or iPad
// read a dead code; now a phone that pairs brings a fresh one, and nothing else does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));
const { usePairingCode } = await import('../src/PhonePair.tsx');

const state = (...ids: string[]) => ({ available: true, on: true, devices: ids.map((id) => ({ id, name: id, paired_at: 1 })) });
let asked = 0;
globalThis.fetch = (async () => {
  asked += 1;
  return new Response(JSON.stringify({ ok: true, svg: `code ${asked}`, expires_at: Date.now() / 1000 + 300, devices: [] }));
}) as typeof fetch;
function Code({ state: now }: { state: ReturnType<typeof state> | null }) {
  return <i>{usePairingCode(now).ticket?.svg}</i>;
}

test('a phone that pairs brings a fresh code; the phones that were there, and one removed, do not', async (t) => {
  let r!: TestRenderer.ReactTestRenderer;
  t.after(() => act(async () => { r.unmount(); })); // its renewal timer goes with it
  await act(async () => { r = TestRenderer.create(<Code state={null} />); });
  assert.equal(r.root.findByType('i').children[0], 'code 1');
  await act(async () => { r.update(<Code state={state('iPad')} />); });
  assert.equal(asked, 1);
  await act(async () => { r.update(<Code state={state('iPad', 'iPhone')} />); });
  assert.equal(r.root.findByType('i').children[0], 'code 2');
  await act(async () => { r.update(<Code state={state('iPhone')} />); });
  assert.equal(asked, 2);
});
