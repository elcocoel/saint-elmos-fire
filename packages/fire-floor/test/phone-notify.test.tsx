// The phone's own notification switch and a pressed notification (src/notifications/phone-link.ts), with a made-up app.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const page = Object.assign(new EventTarget(), {}) as EventTarget & { webkit?: unknown };
Object.defineProperty(globalThis, 'window', { value: page, configurable: true, writable: true });
const sight = Object.assign(new EventTarget(), { visibilityState: 'visible' });
Object.defineProperty(globalThis, 'document', { value: sight, configurable: true, writable: true });
const { default: PhoneNotificationSetting } = await import('../src/notifications/PhoneNotificationSetting');
const { usePressedNotification } = await import('../src/notifications/phone-link');
const { SettingsGroups } = await import('@elmo/ui/settings/described');

type Said = { on: boolean; refused: boolean };
const rest = () => act(() => new Promise<void>(done => setTimeout(done, 20)));

function world(t: { after(done: () => void): void }, { offered = true, app = true, state = { on: false, refused: false }, pressed = [] as string[] } = {}) {
  const before = globalThis.fetch, asked: string[] = [], words: string[] = [];
  if (app) page.webkit = { messageHandlers: { fireNotify: { postMessage: async (word: string): Promise<Said | string | null> => {
    words.push(word);
    if (word === 'pressed') return pressed.shift() ?? null;
    if (word !== 'state' && !state.refused) state.on = word === 'on';
    return { ...state };
  } } } };
  globalThis.fetch = (async (path: string) => {
    asked.push(path);
    if (path === '/api/phone-notify') return Response.json({ offered });
    return path.endsWith('/known') ? Response.json({ home: 'garden', chat: 'garden~1' }) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = before; delete page.webkit; });
  return { asked, words, state, pressed };
}

async function row(t: { after(done: () => void): void }) {
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<PhoneNotificationSetting />); });
  await rest();
  t.after(() => act(() => view.unmount()));
  return () => {
    const group = view.root.findByType(SettingsGroups).props.groups[0];
    return group ? group.rows[0] as { name: string; on: boolean; help?: string; set(on: boolean): void } : null;
  };
}

test('no switch in a browser, nor with a computer that cannot send', async (t) => {
  const none = world(t, { app: false });
  assert.equal((await row(t))(), null);
  assert.deepEqual(none.asked, []);
  const old = world(t, { offered: false });
  assert.equal((await row(t))(), null);
  assert.deepEqual(old.words, []);
});

test('the switch says what the phone says, and follows it', async (t) => {
  const { state } = world(t);
  const now = await row(t);
  assert.deepEqual([now()?.name, now()?.on, now()?.help || undefined], ['System notifications', false, undefined]);
  await act(async () => now()!.set(true));
  await rest();
  assert.equal(now()?.on, true);
  Object.assign(state, { on: false, refused: true });
  page.dispatchEvent(new Event('fire-notify'));
  await rest();
  assert.deepEqual([now()?.on, now()?.help], [false, 'Allow it in Settings']);
});

test('a press is shown once its chat is there, and only once', async (t) => {
  const { pressed, asked } = world(t, { pressed: ['known'] });
  const shown: unknown[] = [];
  function Floor({ chats }: { chats: string[] }) {
    usePressedNotification(({ chat }, first) => { shown.push([chat, first]); return chats.includes(chat); }, [chats]);
    return null;
  }
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<Floor chats={[]} />); });
  await rest();
  await act(async () => view.update(<Floor chats={['garden~1']} />));
  await act(async () => view.update(<Floor chats={['garden~1', 'garden~2']} />));
  assert.deepEqual(shown, [['garden~1', true], ['garden~1', false]]);
  pressed.push('unknown');  // a number this computer doesn't know opens nothing
  page.dispatchEvent(new Event('fire-notify'));
  await rest();
  assert.equal(shown.length, 2);
  sight.visibilityState = 'hidden';
  sight.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(asked.filter(path => /(front|away)$/.test(path)), ['/api/phone-notify/front', '/api/phone-notify/away']);
  act(() => view.unmount());
});
