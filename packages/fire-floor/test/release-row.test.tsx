// Settings, Updates & help: which Fire this is. The row stands on every system from the app's own `versions` and
// `update.status`, says the release's number, and never says "Up to date" when nobody could look.
// Its buttons are pressed in a real page: apps/fire/tests/e2e/release_row_e2e.mjs.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register('data:text/javascript,' + encodeURIComponent("export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));
const page = Object.assign(new EventTarget(), {}) as EventTarget & { fireShell?: unknown };
Object.defineProperty(globalThis, 'window', { value: page, configurable: true, writable: true });
const { ReleaseUpdates } = await import('../src/appearance/ReleaseUpdates');
const { SettingsGroups } = await import('@elmo/ui/settings/described');

// What each app offers today (ShellServices.swift; main.cjs before and since it replaces itself).
const MAC = ['openExternal', 'versions', 'update.status', 'update.install', 'update.apply'];
const OLD_DESKTOP = MAC, DESKTOP = [...MAC, 'update.app'];
type World = { shell: string; caps: string[]; status?: Record<string, unknown>; release?: unknown; online?: boolean; newer?: string };

type Row = { name: string; help?: string; actions?: { verb: string; run(event: unknown): void }[] };
async function open(t: { after(done: () => void): void }, { shell, caps, status = {}, release = '0.2.109', online = true, newer }: World) {
  const before = globalThis.fetch;
  page.fireShell = { version: 1, capabilities: caps, send: async (message: { type: string }) => {
    if (message.type === 'versions') return { shell, payload: 'b3d8cc66b0123456789012345678901234567890' };
    return message.type === 'update.status' ? { available: false, ...status } : true;
  } };
  globalThis.fetch = (async (path: string) => {
    if (path === '/release.json') return release ? Response.json({ release }) : new Response('Not found', { status: 404 });
    if (path === '/api/update/reach') return Response.json({ reached: online });
    if (path === '/api/update/app') return Response.json({ version: newer ? '0.2.11' : null, url: newer ?? null });
    return Response.json({ servers: [] });
  }) as typeof fetch;
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<ReleaseUpdates />); await new Promise(done => setTimeout(done, 20)); });
  t.after(() => { act(() => view.unmount()); globalThis.fetch = before; delete page.fireShell; });
  const rows = () => (view.root.findByType(SettingsGroups).props.groups as ({ id?: string; rows: (Row | false)[] } | false)[])
    .flatMap(group => group && group.id === 'desktop' ? group.rows : []).filter(Boolean) as Row[];
  return { rows };
}
const line = (rows: Row[]) => rows.map(({ name, help }) => [name, help]);

test('the row says the release and its state, no other number, on the Mac, Windows and Linux alike, and no row sets what the app cannot', async (t) => {
  for (const [shell, caps] of [['0.2.6', MAC], ['0.2.11', DESKTOP], ['0.2.9', OLD_DESKTOP]] as const) {
    const { rows } = await open(t, { shell, caps: [...caps] });
    assert.deepEqual(line(rows()), [['Version 0.2.109', 'Up to date']]);
    assert.deepEqual(rows()[0].actions!.map(action => action.verb), ['Check', 'Release notes']);
  }
});

test('what waits is said in the row: a payload, a newer app, or the download for an app that cannot replace itself', async (t) => {
  const help = async (world: Partial<World>) => (await open(t, { shell: '0.2.11', caps: DESKTOP, ...world })).rows()[0].help;
  assert.equal(await help({ status: { restart: true } }), 'Ready to restart');
  assert.equal(await help({ status: { restart: true, page: true } }), 'Ready to reload');
  assert.equal(await help({ status: { frame: true } }), 'Ready to restart');
  assert.equal(await help({ status: { download: 'https://example.test/Fire.deb' } }), 'Update available');
  assert.equal(await help({ shell: '0.2.9', caps: OLD_DESKTOP, newer: 'https://example.test/Fire.deb' }), 'Update available');
});

test('with the internet off the row still says which Fire this is, and does not claim it is the newest', async (t) => {
  const { rows } = await open(t, { shell: '0.2.11', caps: DESKTOP, online: false });
  assert.deepEqual(line(rows()), [['Version 0.2.109', '']]);
  // What was downloaded before still waits, and is said.
  await act(async () => { page.dispatchEvent(new CustomEvent('fire:update.status', { detail: { frame: true } })); });
  assert.equal(rows()[0].help, 'Ready to restart');
});

test('a build without a number shows its commit, and a page outside the app shows no row', async (t) => {
  const { rows } = await open(t, { shell: '0.2.11', caps: DESKTOP, release: null });
  assert.equal(rows()[0].name, 'Version b3d8cc66b012');
  assert.deepEqual((await open(t, { shell: '', caps: ['openExternal'] })).rows(), []);
});
