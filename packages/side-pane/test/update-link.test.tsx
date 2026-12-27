// The rail's update link (src/UpdateLink.tsx, src/update-link.ts): it appears for a ready
// release and its one click applies it: a page-only release reloads (no hand-off), anything more restarts (the hand-off
// armed first). Nothing shows while nothing is ready.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

// The updating line goes to document.body through a portal; here it renders in place.
const reactDom = pathToFileURL(`${process.cwd()}/node_modules/react-dom/index.js`).href;
register('data:text/javascript,' + encodeURIComponent(
  `export async function resolve(specifier, context, next) { return specifier === 'react-dom' ? { url: 'data:text/javascript,' + encodeURIComponent("import RD from '${reactDom}'; export const createPortal = (children) => children; export default { ...RD, createPortal };"), shortCircuit: true } : next(specifier, context); }`));

const events = new EventTarget();
const scope = globalThis as Record<string, unknown>;
scope.window = Object.assign(globalThis, {
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
});

const page = new EventTarget();
const doc = Object.assign(page, { hidden: false });
scope.document = doc;

const { UpdateLink } = await import('../src/UpdateLink.tsx');
const { LifecycleContext } = await import('@elmo/chat-lifecycle/lifecycle-context.ts');

function fakeApp(status: Record<string, unknown>) {
  const sent: string[] = [];
  const posted: string[] = [];
  (globalThis as { fireShell?: unknown }).fireShell = {
    version: 1,
    capabilities: ['update.status', 'update.install', 'update.apply', 'voice.state'],
    send: async (message: { type: string }) => { sent.push(message.type); return message.type === 'update.status' ? status : true; },
  };
  globalThis.fetch = (async (path: string, init?: { body?: string }) => {
    posted.push(`${path} ${init?.body ?? ''}`);
    return new Response('{}');
  }) as typeof fetch;
  return { sent, posted };
}

async function rendered() {
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<UpdateLink />); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return view;
}
const link = (view: TestRenderer.ReactTestRenderer) => view.root.findAll((node) => node.props['data-update-link'] !== undefined && node.type === 'button');

test('nothing ready: no link', async () => {
  fakeApp({ available: false });
  const view = await rendered();
  assert.equal(link(view).length, 0);
  view.unmount();
});

test('a delayed release stays off the rail and only an explicit action can stage it', async () => {
  const app = fakeApp({ available: true, availableAt: '2030-04-24T00:00:00Z' });
  const view = await rendered();
  assert.equal(link(view).length, 0);
  assert.deepEqual(app.sent, ['update.status']);
  view.unmount();
});

test('a page-only release: the link, and its click reloads with no hand-off', async () => {
  const app = fakeApp({ available: false, restart: true, page: true });
  const view = await rendered();
  const [button] = link(view);
  assert.equal(button.props['aria-label'], 'Update available');
  assert.equal(button.props['data-update-link'], 'page');
  await act(async () => { button.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(app.sent.slice(-2), ['voice.state', 'update.apply'], 'listening off, then the app applies it');
  assert.equal(app.posted.length, 0, 'a reload needs no hand-off');
  view.unmount();
});

test('a release that changes more: the click arms the hand-off, then restarts', async () => {
  const app = fakeApp({ available: false, restart: true });
  const view = await rendered();
  const [button] = link(view);
  assert.equal(button.props['data-update-link'], 'payload');
  await act(async () => { button.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(app.posted, ['/api/update/handoff {"kind":"payload"}']);
  assert.equal(app.sent.at(-1), 'update.apply');
  view.unmount();
});

// While Fire restarts or reloads into the update, the window says so in one plain line; a failed apply gives way to
// the link's own error, as before.
const line = (view: TestRenderer.ReactTestRenderer) => view.root.findAll((node) => node.props['data-updating'] !== undefined && node.type === 'div');
const text = (view: TestRenderer.ReactTestRenderer) => line(view).flatMap((node) => node.findAllByType('p')).map((p) => p.children.join(''));

test('apply: the window shows one line until the new page replaces it', async () => {
  fakeApp({ available: false, restart: true });
  const view = await rendered();
  assert.equal(line(view).length, 0, 'nothing before the click');
  await act(async () => { link(view)[0].props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(text(view), ['Updating, back in a moment']);
  assert.equal(line(view)[0].props.role, 'status');
  view.unmount();
});

test('apply fails: the line gives way to the error on the link', async () => {
  fakeApp({ available: false, restart: true, page: true });
  (globalThis as { fireShell?: { send: (m: { type: string }) => Promise<unknown> } }).fireShell!.send = async (message) => {
    if (message.type === 'update.status') return { available: false, restart: true, page: true };
    if (message.type === 'update.apply') throw new Error('The staged release is missing.');
    return true;
  };
  const view = await rendered();
  await act(async () => { link(view)[0].props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(line(view).length, 0);
  assert.equal(link(view)[0].props['aria-label'], 'The staged release is missing.');
  view.unmount();
});

// applyUpdate with a fake host: a payload restart first gets the newest, then applies.
const { applyUpdate, GETTING_LABEL } = await import('../src/update-link.ts');
function host(caps: string[], opts: { install?: () => Promise<unknown>; status?: Record<string, unknown> } = {}) {
  const sent: string[] = [];
  return {
    sent,
    host: {
      capabilities: caps,
      send: async (message: { type: string }) => {
        sent.push(message.type);
        if (message.type === 'update.install') return opts.install ? opts.install() : { restart: true };
        if (message.type === 'update.status') return opts.status ?? { restart: true };
        return true;
      },
    },
  };
}
const ALL = ['update.status', 'update.install', 'update.apply', 'voice.state'];
const posts = () => { const list: string[] = []; return { list, post: (async (path: string, body: object) => { list.push(`${path} ${JSON.stringify(body)}`); return { ok: true, json: async () => ({}) }; }) as never }; };
const quiet = () => {};

test('payload restart: install first, then apply, with the link saying so meanwhile', async () => {
  const app = host(ALL);
  const p = posts();
  const states: boolean[] = [];
  assert.equal(await applyUpdate(app.host, 'payload', p.post, quiet, (on) => states.push(on)), null);
  assert.deepEqual(app.sent.filter((t) => t !== 'voice.state' && t !== 'update.status'), ['update.install', 'update.apply']);
  assert.ok(app.sent.indexOf('update.install') < app.sent.indexOf('update.apply'));
  assert.deepEqual(states, [true, false]);
  assert.deepEqual(p.list, ['/api/update/handoff {"kind":"payload"}']);
  assert.equal(GETTING_LABEL, 'Getting the newest');
});

test('updating turns on after the download, before the restart, and off only when apply fails', async () => {
  const order: string[] = [];
  const app = { capabilities: ALL, send: async (message: { type: string }) => {
    order.push(message.type);
    if (message.type === 'update.status') return { restart: true };
    if (message.type === 'update.install') return { restart: true };
    return true;
  } };
  const p = { post: (async (path: string) => { order.push(path); return { ok: true, json: async () => ({}) }; }) as never };
  assert.equal(await applyUpdate(app, 'payload', p.post, quiet, (on) => order.push(`getting ${on}`), (on) => order.push(`updating ${on}`)), null);
  assert.deepEqual(order.filter((step) => step !== 'voice.state' && step !== 'update.status'),
    ['getting true', 'update.install', 'getting false', 'updating true', '/api/update/handoff', 'update.apply']);

  const failing = { capabilities: ALL, send: async (message: { type: string }) => {
    if (message.type === 'update.apply') throw new Error('no');
    return { restart: true, page: true };
  } };
  const states: boolean[] = [];
  assert.equal(await applyUpdate(failing, 'page', posts().post, quiet, quiet, (on) => states.push(on)), 'no');
  assert.deepEqual(states, [true, false]);

  const old: boolean[] = [];
  assert.equal(await applyUpdate(host(['update.status']).host, 'payload', posts().post, quiet, quiet, (on) => old.push(on)), null);
  assert.deepEqual(old, [true], '0.1.1 apps: the engine restart shows it too');
});

test('nothing changed (the password window closed, or a download opened instead): the link is as it was, with no words of its own', async () => {
  const sent: string[] = [], states: boolean[] = [], signals: string[] = [];
  const app = { capabilities: ALL, send: async (m: { type: string }) => { sent.push(m.type); return m.type === 'update.apply' ? { stays: true } : {}; } };
  const p = posts();
  assert.equal(await applyUpdate(app, 'frame', p.post, (name) => signals.push(name), quiet, (on) => states.push(on)), '');
  assert.deepEqual(states, [true, false]);
  assert.equal(signals.at(-1), 'fire:wake', 'listening comes back');
  assert.match(p.list.at(-1)!, /handoff.*cancel/, 'a plain Quit again');
});

test('nothing newer: install returns at once, apply follows', async () => {
  const app = host(ALL, { install: async () => ({ restart: true }) });
  assert.equal(await applyUpdate(app.host, 'payload', posts().post, quiet), null);
  assert.equal(app.sent.at(-1), 'update.apply');
});

test('install fails (offline): apply still runs on what is staged', async () => {
  const app = host(ALL, { install: async () => { throw new Error('offline'); } });
  const states: boolean[] = [];
  assert.equal(await applyUpdate(app.host, 'payload', posts().post, quiet, (on) => states.push(on)), null);
  assert.equal(app.sent.at(-1), 'update.apply');
  assert.deepEqual(states, [true, false]);
});

test('the newest changes only the page: apply with no hand-off', async () => {
  const app = host(ALL, { status: { restart: true, page: true } });
  const p = posts();
  assert.equal(await applyUpdate(app.host, 'payload', p.post, quiet), null);
  assert.equal(app.sent.at(-1), 'update.apply');
  assert.equal(p.list.length, 0);
});

test('page reload and frame install do not fetch', async () => {
  for (const kind of ['page', 'frame'] as const) {
    const app = host(ALL);
    await applyUpdate(app.host, kind, posts().post, quiet);
    assert.ok(!app.sent.includes('update.install'), kind);
    assert.equal(app.sent.at(-1), 'update.apply');
  }
});

test('0.1.1 apps without update.apply: engine restart, no fetch', async () => {
  const app = host(['update.status', 'update.install', 'voice.state']);
  const p = posts();
  assert.equal(await applyUpdate(app.host, 'payload', p.post, quiet), null);
  assert.ok(!app.sent.includes('update.install'));
  assert.deepEqual(p.list, ['/api/update/restart {}']);
});

test('apps without update.install: apply only', async () => {
  const app = host(['update.status', 'update.apply']);
  await applyUpdate(app.host, 'payload', posts().post, quiet);
  assert.deepEqual(app.sent, ['update.apply']);
});

// No timer. The page looks at the feed (update.install) when the window comes forward or the user
// comes back, and with a sent message at most every ten minutes; hidden or idle, never.
const { checkDue, MESSAGE_SENT } = await import('../src/update-link.ts');
const looks = (app: { sent: string[] }) => app.sent.filter((type) => type === 'update.install').length;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });

test('checkDue: a return looks, a send waits ten minutes, hidden never', () => {
  assert.equal(checkDue('focus', 1_000, null, false), true, 'first return: right away');
  assert.equal(checkDue('focus', 99 * 24 * 3_600_000, 1_000, false), true, 'weeks away: right away');
  assert.equal(checkDue('focus', 10_000, 1_000, false), false, 'focus and visibility together: one look');
  assert.equal(checkDue('send', 1_000, null, false), true);
  assert.equal(checkDue('send', 9 * 60_000, 1_000, false), false, 'under ten minutes');
  assert.equal(checkDue('send', 10 * 60_000 + 1_000, 1_000, false), true, 'ten minutes');
  assert.equal(checkDue('focus', 1_000, null, true), false, 'hidden');
  assert.equal(checkDue('send', 1_000, null, true), false, 'hidden');
});

test('no look by itself: mounting and idling ask the feed nothing', async () => {
  const app = fakeApp({ available: false });
  const view = await rendered();
  await settle();
  assert.equal(looks(app), 0);
  view.unmount();
});

test('coming back looks; a second focus right after does not; a hidden page never', async () => {
  const app = fakeApp({ available: false });
  doc.hidden = false;
  const view = await rendered();
  await act(async () => { window.dispatchEvent(new Event('focus')); }); await settle();
  assert.equal(looks(app), 1);
  await act(async () => { doc.dispatchEvent(new Event('visibilitychange')); }); await settle();
  assert.equal(looks(app), 1, 'visibility right after focus is the same return');
  view.unmount();
  const second = fakeApp({ available: false });
  doc.hidden = true;
  const hidden = await rendered();
  await act(async () => { window.dispatchEvent(new Event('focus')); doc.dispatchEvent(new Event('visibilitychange')); }); await settle();
  assert.equal(looks(second), 0);
  doc.hidden = false;
  hidden.unmount();
});

test('a sent message looks once, and not again within ten minutes', async () => {
  const app = fakeApp({ available: false });
  const view = await rendered();
  await act(async () => { window.dispatchEvent(new Event(MESSAGE_SENT)); }); await settle();
  await act(async () => { window.dispatchEvent(new Event(MESSAGE_SENT)); }); await settle();
  assert.equal(looks(app), 1);
  view.unmount();
});

test('no look while a restart is already pending, and the link shows when a look finds a release', async () => {
  const pending = fakeApp({ available: false, restart: true });
  const view = await rendered();
  await act(async () => { window.dispatchEvent(new Event('focus')); }); await settle();
  assert.equal(looks(pending), 0, 'a release is already staged');
  view.unmount();
  let ready = false;
  const sent: string[] = [];
  (globalThis as { fireShell?: unknown }).fireShell = {
    version: 1, capabilities: ['update.status', 'update.install', 'update.apply'],
    send: async (message: { type: string }) => {
      sent.push(message.type);
      if (message.type === 'update.install') ready = true;
      return message.type === 'update.status' ? { restart: ready, page: ready } : true;
    },
  };
  const fresh = await rendered();
  assert.equal(link(fresh).length, 0);
  await act(async () => { window.dispatchEvent(new Event('focus')); }); await settle();
  assert.equal(link(fresh).length, 1, 'the existing link appears, nothing else');
  fresh.unmount();
});

// Windows and Linux apps up to 0.2.10 can't replace themselves: the engine names the newer app's file for this system,
// and the same link opens it. An app with `update.app` never asks: its own `frame` is the link.
function olderApp(capabilities: string[], status: Record<string, unknown>, url: string | null) {
  const sent: Record<string, unknown>[] = [], asked: string[] = [];
  (globalThis as { fireShell?: unknown }).fireShell = { version: 1, capabilities,
    send: async (message: Record<string, unknown>) => { sent.push(message); return message.type === 'update.status' ? status : true; } };
  globalThis.fetch = (async (path: string) => { asked.push(path); return new Response(JSON.stringify({ version: url && '0.3.0', url })); }) as typeof fetch;
  return { sent, asked };
}
const OLDER = [...ALL, 'openExternal'];
const FILE = 'https://github.com/elcocoel/fire-releases/releases/latest/download/fire-desktop_0.3.0_amd64.deb';

test('an app that can\'t replace itself: the same link, and its click opens the download', async () => {
  const app = olderApp(OLDER, { available: false }, FILE);
  const view = await rendered();
  const [button] = link(view);
  assert.equal(button.props['aria-label'], 'Update available');
  await act(async () => { button.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(app.sent.at(-1), { type: 'openExternal', url: FILE });
  assert.ok(!app.sent.some((message) => message.type === 'update.apply' || message.type === 'voice.state'), 'nothing restarts, voice stays');
  assert.equal(line(view).length, 0, 'no updating line');
  view.unmount();
});

test('a payload that is ready goes first; no newer app, no link; an app that replaces itself never asks', async () => {
  olderApp(OLDER, { restart: true }, FILE);
  let view = await rendered();
  assert.equal(link(view)[0].props['data-update-link'], 'payload');
  view.unmount();
  olderApp(OLDER, { available: false }, null);
  view = await rendered();
  assert.equal(link(view).length, 0);
  view.unmount();
  const app = olderApp([...OLDER, 'update.app'], { frame: true }, FILE);
  view = await rendered();
  assert.equal(link(view)[0].props['data-update-link'], 'frame');
  assert.deepEqual(app.asked, []);
  view.unmount();
});

test('an update that did not go through is told in the window\'s failure notice, and forgotten once the user closes it', async () => {
  const failed = { error: 'The update didn’t go through. Fire is as it was.', errorDetails: 'App update: Putting the old app back' };
  const sent: object[] = [];
  let status: Record<string, unknown> = { failed };
  (globalThis as { fireShell?: unknown }).fireShell = {
    capabilities: ['update.status', 'update.install', 'update.apply'],
    send: async (message: { type: string }) => { sent.push(message); return message.type === 'update.status' ? status : true; },
  };
  const told: [unknown, (() => void) | undefined][] = [];
  const lifecycle = { notifyFailure: (failure: unknown, closed?: () => void) => { told.push([failure, closed]); } } as never;
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<LifecycleContext.Provider value={lifecycle}><UpdateLink /></LifecycleContext.Provider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(told.at(-1)?.[0], failed, 'also when the app said it before the page was up');
  told.at(-1)?.[1]?.();
  assert.deepEqual(sent.at(-1), { type: 'update.status', seen: true });
  status = {};
  await act(async () => { events.dispatchEvent(new Event('fire:update.status')); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(told.at(-1)?.[0], null);
  view.unmount();
});
