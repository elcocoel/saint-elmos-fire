// The empty middle's card: one component for every connection. Each app Fire ships a connection for, Orca, and one that
// exists only here: the card shows the connection's own name, and one press starts a chat in that app with no question.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { LifecycleContext, type ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { useCompanionProjection } from '@elmo/orca-client/companion-projection';
import { testAppSteps } from '../../orca-client/test/app-steps.fixture';
import { actionLabel, pickHome } from '@elmo/orca-client/homes';

register('data:text/javascript,' + encodeURIComponent("export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));
const { ASK_AGAIN_MS } = await import('@elmo/orca-client/ask-again');
const { closeSetup, setupOpen } = await import('@elmo/first-run/setup-store');
const { startPlace, useMeetsApp, Welcome } = await import('../src/welcome');

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');

type App = { id: string; name: string };
/** The connections the engine knows, from where it keeps them: the shipped bridges, the ACP agents and Orca. */
const SHIPPED = [...read('engine/fire_engine/connections.py').matchAll(/^ {4}"([a-z-]+)": Shipped\("\1", "([^"]+)"/gm)]
  .map(([, id, name]) => ({ id, name }));
const ACP = (JSON.parse(read('engine/connections/acp/agents.json')) as { agents: App[] }).agents.map(({ id, name }) => ({ id, name }));
const MADE_UP = { id: 'nimbus-nine', name: 'Nimbus the Ninth' };
const APPS: App[] = [{ id: 'orca', name: 'Orca' }, ...SHIPPED, ...ACP, MADE_UP];

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((done) => setImmediate(done)); }); };
const place = (app: string) => (app === 'orca' ? `repo-1::/work/site` : `${app}~/home/Fire`);
const tree = (app: string) => (app === 'orca'
  ? { projects: [{ id: 'repo-1', name: 'site', workspaces: [
    { id: 'repo-1::/work/old', name: 'old', path: '/work/old', chats: [] }, { id: 'repo-1::/work/site', name: 'site', path: '/work/site', chats: [] }] }],
    sidebar: { activeWorkspace: 'repo-1::/work/site' } }
  : { projects: [], start: { worktreeId: place(app), name: 'Fire', path: '/home/Fire' } });

/** The page's one feed of changes: it outlives a world. */
const views: { onmessage?: (event: { data: string }) => void }[] = [];
function world(home: Record<string, unknown>, trees: Record<string, unknown>, answers: Record<string, () => Response> = {}) {
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = Object.fromEntries(['fetch', 'WebSocket', 'window', 'localStorage'].map((key) => [key, Object.getOwnPropertyDescriptor(scope, key)]));
  const asked: string[] = [];
  const kept = new Map<string, string>();
  const set = (key: string, value: unknown) => Object.defineProperty(scope, key, { value, configurable: true, writable: true });
  set('window', { location: { href: 'http://127.0.0.1:1/' }, get WebSocket() { return scope.WebSocket; }, addEventListener() {}, removeEventListener() {} });
  set('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) });
  let socket: { onmessage?: (event: { data: string }) => void } | undefined;
  set('WebSocket', class { constructor(address: string | URL) { if (String(address).includes('/ws/view-changes')) views.push(this as never); else socket = this as never; } close() {} });
  set('fetch', async (path: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${path}`);
    const own = Object.entries(answers).find(([start]) => path.startsWith(start));
    if (own) return own[1]();
    if (path.startsWith('/api/companion-projection')) return Response.json({ type: 'snapshot', revision: 1, trees, errors: {}, crew: {}, liveCrew: {}, orcaLive: false });
    if (path.startsWith('/api/homes')) return Response.json({ homes: [home] });
    if (path.startsWith('/api/workspaces/agents')) return Response.json({ agents: ['its-agent', 'another'], defaultAgent: null });
    return Response.json({});
  });
  const started: { worktree: string; agent: string; app?: string | null }[] = [];
  const dialogs: unknown[] = [];
  let answer: Parameters<NonNullable<ChatLifecycle['launch']>>[2];
  const life = { pending: new Set(), startIn: (target: unknown) => void dialogs.push(target),
    launch: (target: { worktreeId: string; app?: string | null }, agent: string, options: typeof answer) => {
      started.push({ worktree: target.worktreeId, agent, app: target.app }); answer = options; } } as unknown as ChatLifecycle;
  function Window() { useCompanionProjection(); return <LifecycleContext.Provider value={life}><Welcome /></LifecycleContext.Provider>; }
  let view!: TestRenderer.ReactTestRenderer;
  const text = (node: TestRenderer.ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(text).join('');
  return {
    asked, started, dialogs, kept,
    async open() { await act(async () => { view = TestRenderer.create(<Window />); }); await settle(); },
    push: (next: object) => act(() => socket!.onmessage!({ data: JSON.stringify({ type: 'delta', from: 1, revision: 2, trees: next }) })),
    async homeIs(next: object) { Object.assign(home, next); await act(async () => { for (const one of views) one.onmessage?.({ data: '{"topic":"homes"}' }); }); await settle(); },
    title: () => view.root.findAllByType('h2').map(text).join(''),
    sentence: () => view.root.findAllByType('p').map(text).join(' / '),
    card: () => text(view.root),
    buttons: () => view.root.findAllByType('button'),
    async press(words: string) {
      const button = view.root.findAllByType('button').find((entry: { props: { onClick(event: object): void } }) => text(entry) === words);
      assert.ok(button, `${words} is offered: ${text(view.root)}`);
      await act(async () => { button.props.onClick({}); }); await settle();
    },
    fail: async (reason: string) => { act(() => answer!.failed!(reason)); await settle(); },
    async close() {
      await act(async () => view.unmount());
      for (const [key, was] of Object.entries(before)) { if (was) Object.defineProperty(scope, key, was); else delete scope[key]; }
    },
  };
}
const connected = ({ id, name }: App) => ({ id, name, agent: id, state: 'connected', switchedOn: ['start'] });

test('every connection is covered, and the card knows none of them', () => {
  assert.ok(SHIPPED.length >= 3 && ACP.length >= 3, `${SHIPPED.length} shipped, ${ACP.length} ACP`);
  const code = read('packages/fire-floor/src/welcome.tsx').replace(/^\s*\/\/.*$/gm, '');
  for (const { name } of APPS) if (name !== 'Orca') assert.ok(!new RegExp(`\\b${name}\\b`).test(code), `${name} is written into the card`);
  assert.ok(!/['"`>]Orca\b/.test(code));
});

for (const app of APPS) {
  test(`${app.name}: its own name, and one press starts its chat with no question`, async () => {
    pickHome(app.id);
    const w = world(connected(app), { [app.id]: tree(app.id) });
    try {
      await w.open();
      assert.deepEqual([w.title(), w.sentence()], [`Welcome to ${app.name} in Fire.`, 'Want to start a chat?']);
      assert.deepEqual([w.started, w.asked.filter((line) => line.startsWith('POST'))], [[], []], 'nothing starts before the press');
      assert.equal(w.buttons().length, 1);
      await w.press('New chat');
      assert.deepEqual(w.started, [{ worktree: place(app.id), agent: 'its-agent', app: app.id }]);
      assert.deepEqual(w.dialogs, []);
    } finally { await w.close(); }
  });
}

test('once a chat of the app has been open, the card asks without the welcome', async () => {
  pickHome(MADE_UP.id);
  const w = world(connected(MADE_UP), { [MADE_UP.id]: tree(MADE_UP.id) });
  function Pane() { useMeetsApp(`${MADE_UP.id}~a-chat`); return null; }
  try {
    let pane!: TestRenderer.ReactTestRenderer;
    await act(async () => { pane = TestRenderer.create(<Pane />); });
    await w.open();
    assert.deepEqual([w.title(), w.sentence()], ['Want to start a chat?', '']);
    await act(async () => pane.unmount());
  } finally { await w.close(); }
});

test('while the old chats are still coming the press waits for the folder, then starts once', async () => {
  pickHome(MADE_UP.id);
  const w = world(connected(MADE_UP), {});
  try {
    await w.open();
    await w.press('New chat');
    assert.deepEqual(w.started, []);
    await w.push({ [MADE_UP.id]: tree(MADE_UP.id) }); await settle();
    await w.push({ [MADE_UP.id]: { ...tree(MADE_UP.id), more: 4 } }); await settle();
    assert.equal(w.started.length, 1);
  } finally { await w.close(); }
});

test('the disconnected welcome uses the shared step under the title and keeps the full accessible name', async (t) => {
  pickHome(MADE_UP.id);
  const w = world({ ...connected(MADE_UP), state: 'unreachable' }, {});
  try {
    await w.open();
    for (const { key, label, action, step } of testAppSteps(t)) {
      await w.homeIs({ action, step });
      assert.equal(w.title(), MADE_UP.name);
      assert.equal(w.buttons()[0].children.join(''), label, key);
      assert.equal(w.buttons()[0].props['aria-label'], actionLabel(action, MADE_UP.name, step));
    }
  } finally { await w.close(); }
});

test('an app to install says what comes along before the press', async () => {
  pickHome(MADE_UP.id);
  const w = world({ id: MADE_UP.id, name: MADE_UP.name, agent: MADE_UP.id, state: 'available', action: 'install', reason: 'Install it to connect it here.', with: ['Node.js'], bytes: 349e6 }, {});
  try {
    await w.open();
    assert.equal(w.sentence().replaceAll('\u00a0', ' '), 'Install it to connect it here. / With Node.js · 349 MB');
    assert.equal(w.buttons().length, 1);
  } finally { await w.close(); }
});

test('a chat that cannot start says the one reason, with the button that solves it', async () => {
  pickHome(MADE_UP.id);
  const refused = world(connected(MADE_UP), { [MADE_UP.id]: tree(MADE_UP.id) });
  try {
    await refused.open();
    await refused.press('New chat');
    await refused.fail('The working directory does not exist.');
    assert.equal(refused.sentence(), 'The working directory does not exist.', 'the reason has the sentence’s place');
    await refused.press('Add project');
    assert.deepEqual(refused.dialogs, [{ worktreeId: '', name: '', path: null, app: MADE_UP.id }]);
    await refused.press('Try again');
    assert.equal(refused.started.length, 2);
    await refused.fail('RuntimeError: unknown variant `thread/start`, expected one of …');
    assert.match(refused.card(), /The chat didn’t start/, 'never the raw text');
    await refused.homeIs({ state: 'available', reason: 'Use this agent in Fire.', action: 'connect' });
    await refused.homeIs({ state: 'connected', reason: '', action: undefined });
    assert.doesNotMatch(refused.card(), /didn’t start/, 'connected again: what the earlier connection answered is gone');
  } finally { await refused.close(); }

  const folderless = world(connected(MADE_UP), { [MADE_UP.id]: { projects: [] } });
  try {
    await folderless.open();
    await folderless.press('New chat');
    assert.match(folderless.card(), /Choose a folder first/);
    await folderless.press('Add project');
    assert.equal(folderless.dialogs.length, 1);
  } finally { await folderless.close(); }

  // What was missing and is there now takes its sentence away by itself; nothing starts before a press.
  const added = world(connected(MADE_UP), { [MADE_UP.id]: { projects: [] } });
  try {
    await added.open();
    await added.press('New chat');
    assert.match(added.card(), /Choose a folder first/);
    await added.push({ [MADE_UP.id]: tree(MADE_UP.id) }); await settle();
    assert.doesNotMatch(added.card(), /needs a folder|Add project/);
    assert.deepEqual(added.started, []);
    await added.press('New chat');
    assert.equal(added.started.length, 1);
  } finally { await added.close(); }

  const signedOut = world({ ...connected(MADE_UP), state: 'unreachable', reason: `${MADE_UP.name} is signed out.`, action: 'sign-in' }, {},
    { [`/api/homes/${MADE_UP.id}/action/sign-in`]: () => Response.json({ ok: true }) });
  try {
    await signedOut.open();
    assert.deepEqual([signedOut.title(), signedOut.sentence()], [MADE_UP.name, `${MADE_UP.name} is signed out.`]);
    assert.equal(signedOut.buttons()[0].props['aria-label'], `Sign in to ${MADE_UP.name}`);
    await signedOut.press('Sign in');
    assert.ok(signedOut.asked.includes(`POST /api/homes/${MADE_UP.id}/action/sign-in`));
  } finally { await signedOut.close(); }
});

test('an agent installed while the card says there is none: the card says so by itself, without a restart', async (t) => {
  for (const how of ['Fire’s own Get', 'outside Fire']) {
    pickHome('orca');
    let agents: string[] = [];
    if (how === 'outside Fire') t.mock.timers.enable({ apis: ['setInterval'] });
    const w = world(connected({ id: 'orca', name: 'Orca' }), { orca: tree('orca') },
      { '/api/workspaces/agents': () => Response.json({ agents, defaultAgent: null }) });
    const later = async () => {
      if (how === 'outside Fire') { await act(async () => t.mock.timers.tick(ASK_AGAIN_MS)); await settle(); } else await w.homeIs({});
    };
    const asks = () => w.asked.filter((line) => line.includes('/api/workspaces/agents')).length;
    try {
      await w.open();
      await later();
      assert.equal(asks(), 0, 'nothing is asked before the press');
      await w.press('New chat');
      assert.deepEqual([w.title(), w.sentence(), w.buttons().length], ['No app is connected', '', 1]);
      await w.press('Connect');
      assert.ok(setupOpen(), 'the way into Setup');
      closeSetup();
      await later();
      assert.equal(w.title(), 'No app is connected', `${how}: still true`);
      agents = ['claude'];
      await later();
      assert.deepEqual([w.sentence(), w.buttons().length], ['Want to start a chat?', 1], how);
      assert.deepEqual(w.started, []);
      const before = asks();
      await later();
      assert.equal(asks(), before, 'answered: it is not asked again');
      await w.press('New chat');
      assert.deepEqual(w.started, [{ worktree: 'repo-1::/work/site', agent: 'claude', app: 'orca' }]);
    } finally { await w.close(); t.mock.timers.reset(); }
  }
});

test('the place: the group’s workspace, the folder the tree names, the workspace in use, the first', () => {
  const orca = tree('orca') as never;
  assert.equal(startPlace(undefined), undefined);
  assert.equal(startPlace(orca, 'repo-1::/work/old')?.worktreeId, 'repo-1::/work/old');
  assert.equal(startPlace(orca, 'gone')?.worktreeId, 'repo-1::/work/site');
  assert.equal(startPlace({ ...(orca as object), sidebar: undefined } as never)?.worktreeId, 'repo-1::/work/old');
  assert.equal(startPlace(tree('codex') as never)?.worktreeId, 'codex~/home/Fire');
  assert.equal(startPlace({ projects: [] } as never), null);
});
