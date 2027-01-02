// Settings, "System notifications": off until the system may show them, and turning it on is what asks. Only a real
// press asks.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register('data:text/javascript,' + encodeURIComponent("export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));
const page = Object.assign(new EventTarget(), {}) as EventTarget & { fireShell?: unknown };
Object.defineProperty(globalThis, 'window', { value: page, configurable: true, writable: true });
Object.defineProperty(globalThis, 'document', { value: { querySelector: () => ({}) }, configurable: true }); // the engine's page says it notifies
const { default: NotificationSettings } = await import('../src/notifications/NotificationSettings');
const { defaults } = await import('../src/notifications/rules');
const { SettingsGroups } = await import('@elmo/ui/settings/described');

type Switch = { name: string; help?: string; on: boolean; set(on: boolean, event: unknown): void };
const press = (isTrusted: boolean) => ({ nativeEvent: { isTrusted } });
const settle = () => new Promise(done => setTimeout(done, 20));

async function open(t: { after(done: () => void): void }, first: string, answer: string, system = true) {
  const before = globalThis.fetch, asked: unknown[] = [], saved: unknown[] = [];
  let permission = first;
  page.fireShell = { version: 1, capabilities: ['notify', 'notify.permission'], send: async (message: { request?: boolean }) => {
    if (message.request) { asked.push(message); permission = answer; }
    return { permission };
  } };
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
  const notifications = { settings: { ...defaults, system }, recent: [], address: (notice: unknown) => notice,
    update: async (patch: unknown) => { saved.push(patch); } } as never;
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<NotificationSettings notifications={notifications} homes={[]} />); await settle(); });
  t.after(() => { act(() => view.unmount()); globalThis.fetch = before; delete page.fireShell; });
  const row = () => view.root.findAllByType(SettingsGroups).flatMap(part => part.props.groups as { rows: (Switch | false)[] }[])
    .flatMap(group => group.rows).find(one => one && one.name === 'System notifications') as Switch;
  return { row, asked, saved, press: (on: boolean, real = true) => act(async () => { row().set(on, press(real)); await settle(); }) };
}

test('off while the system was not asked; a real press asks, and it is on once allowed', async (t) => {
  const page = await open(t, 'notDetermined', 'allowed');
  assert.equal(page.row().on, false);
  await page.press(true, false);
  assert.deepEqual([page.asked.length, page.row().on], [0, false], 'a script cannot ask');
  await page.press(true);
  assert.deepEqual([page.asked.length, page.row().on, page.saved], [1, true, []]);
});

test('refused, it stays off and says where to allow it', async (t) => {
  const page = await open(t, 'notDetermined', 'denied');
  await page.press(true);
  assert.deepEqual([page.row().on, page.row().help], [false, 'Allow it in System Settings → Notifications']);
});

test('allowed, it turns off and on without asking; off and not allowed, one press does both', async (t) => {
  const page = await open(t, 'allowed', 'allowed');
  assert.equal(page.row().on, true);
  await page.press(false);
  assert.deepEqual([page.asked.length, page.saved], [0, [{ system: false }]]);
  const off = await open(t, 'notDetermined', 'allowed', false);
  await off.press(true);
  assert.deepEqual([off.asked.length, off.saved], [1, [{ system: true }]]);
});
