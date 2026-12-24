// A new chat in any folder. The New chat dialog has Orca's "Add
// project" (Orca @ ccd4592: the "Add a project" dialog: "Browse folder", then "Other ways to add": "Create new project";
// a folder that isn't Git asks "Open as Folder" with Orca's own sentence). The chosen folder becomes the workspace the
// chat starts in: Orca adds it as a project its own way, another app's chat starts there. Whatever Orca or the app
// answers is said in its own words.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { homedir } from 'node:os';

// Any home folder will do; nothing here depends on whose.
const H = homedir();

const reactDom = pathToFileURL(`${process.cwd()}/node_modules/react-dom/index.js`).href;
register(
  'data:text/javascript,' +
    encodeURIComponent(
      [
        "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
        `export async function resolve(specifier, context, next) { return specifier === 'react-dom' ? { url: 'data:text/javascript,' + encodeURIComponent("import RD from '${reactDom}'; export const createPortal = (children) => children; export const flushSync = RD.flushSync; export default { ...RD, createPortal };"), shortCircuit: true } : next(specifier, context); }`,
      ].join('\n'),
    ),
);

const scope = globalThis as Record<string, unknown>;
scope.window = { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
scope.document = { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null };
scope.CSS ??= { escape: (value: string) => value };

const { NewChatDialog } = await import('../src/NewChatDialog.tsx');
const { setOffers } = await import('@elmo/orca-client/offers.ts');

const NODES = { createNodeMock: () => ({ focus() {}, select() {}, blur() {}, contains: () => false, addEventListener() {}, removeEventListener() {} }) };
const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

type Answer = { status?: number; body: unknown };
function engine(answers: (method: string, url: string, body: string) => Answer | undefined) {
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = String(init?.body ?? '');
    calls.push(`${method} ${url}${body ? ` ${body}` : ''}`);
    const custom = answers(method, url, body);
    if (custom) return new Response(JSON.stringify(custom.body), { status: custom.status ?? 200 });
    if (url.startsWith('/api/workspaces/agents')) return new Response(JSON.stringify({ agents: ['codex', 'claude'], defaultAgent: null }));
    if (url.startsWith('/api/workspaces/models')) return new Response(JSON.stringify({ models: [] }));
    if (url === '/api/projects/defaults') return new Response(JSON.stringify({ parent: `${H}/orca/projects` }));
    if (url === '/api/workspaces/start') return new Response(JSON.stringify({ ok: true, sessionId: 'codex_new' }));
    return new Response(JSON.stringify({ ok: false, error: `unscripted ${url}` }), { status: 404 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

async function open(target: Parameters<typeof NewChatDialog>[0]['target'], onClose = () => {}) {
  const added: string[] = [];
  const started: string[] = [];
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    r = TestRenderer.create(<NewChatDialog target={target} onClose={onClose} onStarted={(id) => { started.push(id); }}
      onAdded={() => { added.push('refresh'); }} />, NODES);
    await settle();
  });
  const find = (pred: (n: TestRenderer.ReactTestInstance) => boolean) => r.root.findAll(pred);
  const action = (key: string) => find((n) => n.type === 'button' && n.props['data-add-action'] === key)[0];
  const press = async (node: TestRenderer.ReactTestInstance | undefined) => {
    assert.ok(node, 'the control is there');
    await act(async () => { node!.props.onClick({ stopPropagation() {}, preventDefault() {} }); await settle(); });
  };
  const description = () => find((n) => n.props.className === 'fm-newchat-where-text').map(textOf).join('');
  const heading = () => find((n) => String(n.props.className ?? '').split(' ').includes('fm-window-title')).map(textOf).join('');
  const problem = () => find((n) => typeof n.props.className === 'string' && n.props.className.includes('fm-handoff-note--error')).map(textOf).join('');
  return { r, find, action, press, description, heading, problem, added, started };
}
const HERE = { worktreeId: `repo-1::${H}/fire`, name: 'fire', path: `${H}/fire`, preferAgent: 'codex' };

test('"Add project" → "Browse folder": the Mac\'s picker, Orca adds the folder, and the chat starts there', async () => {
  setOffers([]);
  const net = engine((method, url) => {
    if (url === '/api/folders/pick') return { body: { ok: true, path: `${H}/code/site` } };
    if (url === '/api/projects/add') return { body: { ok: true, worktreeId: `repo-2::${H}/code/site`, name: 'site', path: `${H}/code/site`, added: 'project' } };
    return undefined;
  });
  try {
    const d = await open(HERE);
    assert.ok(d.description().startsWith(`In fire · ${H}/fire`));
    await d.press(d.find((n) => n.type === 'button' && n.props['data-add-project'] === '')[0]);
    assert.equal(d.heading(), 'Add a project');
    const browse = d.action('browse');
    assert.match(textOf(browse), /Browse folder/);
    assert.ok(d.find((n) => textOf(n) === 'Other').length, "Orca's heading for the rest");
    assert.match(textOf(d.action('create')), /Create new project/);
    await d.press(browse);
    assert.equal(d.heading(), 'New chat', 'back to the chat, in the new folder');
    assert.ok(d.description().startsWith(`In site · ${H}/code/site`));
    assert.deepEqual(d.added, ['refresh'], 'the panel reads the tree again');
    await d.press(d.find((n) => n.type === 'button' && typeof n.props.className === 'string' && n.props.className.includes('fm-handoff-button--primary'))[0]);
    assert.deepEqual(d.started, ['codex_new']);
    const mine = net.calls.filter((c) => !c.startsWith('GET /api/workspaces/models'));
    assert.deepEqual(mine, [
      `GET /api/workspaces/agents?worktree=${encodeURIComponent(`repo-1::${H}/fire`)}`,
      `POST /api/folders/pick {"start":"${H}/fire"}`,
      `POST /api/projects/add {"folder":"${H}/code/site"}`,
      `GET /api/workspaces/agents?worktree=${encodeURIComponent(`repo-2::${H}/code/site`)}`,
      `POST /api/workspaces/start {"worktree":"repo-2::${H}/code/site","agent":"codex","model":null,"effort":null,"prompt":null}`,
    ]);
    act(() => d.r.unmount());
  } finally {
    net.restore();
  }
});

test('a folder that isn\'t Git asks "Open as Folder" in Orca\'s words; Cancel keeps it out, the yes adds it as a folder', async () => {
  setOffers([]);
  const net = engine((method, url, body) => {
    if (url === '/api/projects/add' && !body.includes('"kind":"folder"')) {
      return { status: 409, body: { ok: false, notGit: true, folder: `${H}/notes`, error: `Not a valid git repository: ${H}/notes` } };
    }
    if (url === '/api/projects/add') return { body: { ok: true, worktreeId: `repo-3::${H}/notes`, name: 'notes', path: `${H}/notes`, added: 'folder' } };
    return undefined;
  });
  try {
    const d = await open(HERE);
    await d.press(d.find((n) => n.type === 'button' && n.props['data-add-project'] === '')[0]);
    const typed = d.find((n) => n.type === 'input' && n.props['data-add-path'] === '')[0];
    act(() => typed.props.onChange({ target: { value: '~/notes' } }));
    await d.press(d.action('path'));
    assert.equal(d.heading(), 'Open as Folder');
    const all = textOf(d.r.root);
    assert.ok(all.includes('Not a Git repository'));
    assert.ok(all.includes(`${H}/notes`));
    await d.press(d.find((n) => n.type === 'button' && textOf(n) === 'Cancel')[0]);
    assert.equal(d.heading(), 'Add a project', 'Cancel: back, nothing added');
    await d.press(d.action('path'));
    await d.press(d.find((n) => n.type === 'button' && textOf(n) === 'Open as Folder')[0]);
    assert.ok(d.description().startsWith(`In notes · ${H}/notes`));
    assert.deepEqual(net.calls.filter((c) => c.startsWith('POST /api/projects/add')), [
      'POST /api/projects/add {"folder":"~/notes"}',
      'POST /api/projects/add {"folder":"~/notes"}',
      `POST /api/projects/add {"folder":"${H}/notes","kind":"folder"}`,
    ]);
    act(() => d.r.unmount());
  } finally {
    net.restore();
  }
});

test('a cancelled picker changes nothing; Orca\'s refusal is said in its words', async () => {
  setOffers([]);
  const net = engine((method, url) => {
    if (url === '/api/folders/pick') return { body: { ok: false, cancelled: true } };
    if (url === '/api/projects/add') return { status: 503, body: { ok: false, error: 'Path does not exist: /nope' } };
    return undefined;
  });
  try {
    const d = await open(HERE);
    await d.press(d.find((n) => n.type === 'button' && n.props['data-add-project'] === '')[0]);
    await d.press(d.action('browse'));
    assert.equal(d.heading(), 'Add a project');
    assert.equal(d.problem(), '');
    act(() => d.find((n) => n.type === 'input' && n.props['data-add-path'] === '')[0].props.onChange({ target: { value: '/nope' } }));
    await d.press(d.action('path'));
    assert.equal(d.problem(), 'Failed to add project. Path does not exist: /nope');
    act(() => d.r.unmount());
  } finally {
    net.restore();
  }
});

test('"Create new project": a name in Orca\'s default place, made a project, and the chat starts there', async () => {
  setOffers([]);
  const net = engine((method, url) => {
    if (url === '/api/projects/create') return { body: { ok: true, worktreeId: `repo-4::${H}/orca/projects/demo`, name: 'demo', path: `${H}/orca/projects/demo`, added: 'project' } };
    return undefined;
  });
  try {
    const d = await open(HERE);
    await d.press(d.find((n) => n.type === 'button' && n.props['data-add-project'] === '')[0]);
    await d.press(d.action('create'));
    assert.equal(d.heading(), 'Create a new project');
    assert.ok(textOf(d.r.root).includes(`Git repository in ${H}/orca/projects`));
    const create = () => d.find((n) => n.type === 'button' && n.props['data-create-project'] === '')[0];
    assert.equal(create().props.disabled, true, 'a name first, as Orca');
    act(() => d.find((n) => n.type === 'input' && n.props['data-project-name'] === '')[0].props.onChange({ target: { value: 'demo' } }));
    assert.ok(textOf(d.r.root).includes(`${H}/orca/projects/demo`), 'the path it will make');
    await d.press(create());
    assert.ok(d.description().startsWith(`In demo · ${H}/orca/projects/demo`));
    assert.ok(net.calls.includes(`POST /api/projects/create {"name":"demo","parent":"${H}/orca/projects"}`));
    act(() => d.r.unmount());
  } finally {
    net.restore();
  }
});

test("another app: the folder is that app's (its chat starts there); no workspace yet opens on Add a project", async () => {
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'drive', 'start'] }]);
  const net = engine((method, url) => {
    if (url === '/api/folders/pick') return { body: { ok: true, path: `${H}/code/app` } };
    if (url === '/api/projects/add') return { body: { ok: true, worktreeId: `codex~${H}/code/app`, name: 'app', path: `${H}/code/app`, added: 'folder' } };
    return undefined;
  });
  try {
    let d = await open({ worktreeId: `codex~${H}/x`, name: 'x', path: `${H}/x` });
    await d.press(d.find((n) => n.type === 'button' && n.props['data-add-project'] === '')[0]);
    await d.press(d.action('browse'));
    assert.ok(net.calls.includes(`POST /api/projects/add {"folder":"${H}/code/app","app":"codex"}`));
    assert.ok(d.description().startsWith(`In app · ${H}/code/app`));
    act(() => d.r.unmount());

    d = await open({ worktreeId: '', name: '', path: null, app: 'codex' });
    assert.equal(d.heading(), 'Add a project', 'the panel head\'s Add project opens here');
    assert.ok(!net.calls.some((c) => c.includes('worktree=&') || c.endsWith('worktree=')), 'no agents asked for no folder');
    await d.press(d.action('browse'));
    assert.equal(net.calls.filter((c) => c === `POST /api/projects/add {"folder":"${H}/code/app","app":"codex"}`).length, 2);
    assert.equal(d.heading(), 'New chat');
    act(() => d.r.unmount());
  } finally {
    net.restore();
  }
});

test('opened from an app\'s own list, a folder the app added closes the dialog; an app that keeps no projects goes on to the chat', async () => {
  setOffers([]);
  for (const [added, closes] of [['project', true], ['folder', false]] as const) {
    const net = engine((_method, url) => {
      if (url === '/api/folders/pick') return { body: { ok: true, path: `${H}/code/site` } };
      if (url === '/api/projects/add') return { body: { ok: true, worktreeId: `made-up~${H}/code/site`, name: 'site', path: `${H}/code/site`, added } };
      return undefined;
    });
    const seen: string[] = [];
    try {
      const d = await open({ worktreeId: '', name: '', path: null, app: 'made-up', onlyAdd: () => { seen.push('listed'); } }, () => { seen.push('closed'); });
      assert.equal(d.heading(), 'Add a project');
      await d.press(d.action('browse'));
      assert.deepEqual(net.calls.filter((call) => call.startsWith('POST')),
        ['POST /api/folders/pick {}', `POST /api/projects/add {"folder":"${H}/code/site","app":"made-up"}`], 'the one route, for this app');
      assert.deepEqual(seen, closes ? ['closed', 'listed'] : []);
      if (!closes) assert.equal(d.heading(), 'New chat');
      assert.deepEqual(d.started, []);
      act(() => d.r.unmount());
    } finally {
      net.restore();
    }
  }
});
