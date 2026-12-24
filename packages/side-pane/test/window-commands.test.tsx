// The window as data: every change in the window is a command in one list, and an agent
// gets each one by the same name through chats_panes_act. This holds the build to it:
//   1. every shortcut row (the window's, a file's, a terminal's, a comment's…) names the command its key runs
//      (the page's keys run nothing else: packages/surface/src/keys.ts), and that command is declared in the page's code
//      (a name no command has fails);
//   2. every button on the frame (the rail, the workspace tools' edge, the usage strip) carries data-command naming a
//      command that is registered once the frame is mounted, or declared in the page's code (app.settings: Fire's
//      settings window registers it).
// A new key or frame button without a command fails here.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

const store = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
scope.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
scope.sessionStorage = scope.localStorage;
scope.window = globalThis;
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
scope.addEventListener ??= () => {};
scope.removeEventListener ??= () => {};
scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontSize: '16px' });
scope.document = { documentElement: {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', clipboard: { writeText: async () => {} } }, configurable: true });

const ORCA = { id: 'orca', name: 'Orca', agent: 'orca', state: 'connected', reason: '', builtIn: true, sections: [
  { id: 'workspaces', label: 'Workspaces', icon: 'folders', view: 'workspace-tree' },
  { id: 'search', label: 'Search', icon: 'search', view: 'search' },
  { id: 'tasks', label: 'Tasks', icon: 'list', view: 'tasks' },
  { id: 'activity', label: 'Activity', icon: 'activity', view: 'activity', placement: 'project-header' },
  { id: 'workspace-board', label: 'Workspace Board', icon: 'board', view: 'board', placement: 'project-footer' },
  { id: 'explorer', label: 'Explorer', icon: 'files', view: 'explorer', placement: 'right' },
  { id: 'agents', label: 'Agents', icon: 'agents', view: 'agents', placement: 'right' },
  { id: 'hooks', label: 'Hooks', icon: 'command', view: 'hooks', placement: 'settings' },
] };
scope.fetch = async (url: string) => {
  if (url === '/api/homes') return { ok: true, status: 200, json: async () => ({ homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }] }) };
  return { ok: false, status: 404, json: async () => ({}) };
};

const REPO = new URL('../../../', import.meta.url).pathname;
const SHORTCUTS: { id: string; scope: string; command?: string; args?: Record<string, unknown>; unavailable?: boolean; lifted?: boolean }[] =
  JSON.parse(readFileSync(join(REPO, 'packages/saint-elmo-contract/world/fire-shortcuts.json'), 'utf8'));

/** The apps the publication boundary lets through: a private app's door keeps its own commands out of the public catalog. */
function publicApps(): Set<string> {
  const allow = readFileSync(join(REPO, '.publication-boundary'), 'utf8').split(/^\[allow\]$/m)[1]!.split(/^\[/m)[0]!;
  return new Set([...allow.matchAll(/^apps\/([\w-]+)\/$/gm)].map((m) => m[1]!));
}

/** Every command name the page's code declares: the first argument of action(…) and of the kits that wrap it. */
function declaredCommands(): Set<string> {
  const apps = publicApps();
  const names = new Set<string>();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'lift' || name === 'test') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) files.push(path);
    }
  };
  for (const root of ['apps', 'packages']) {
    for (const pkg of readdirSync(join(REPO, root))) {
      if (root === 'apps' && !apps.has(pkg)) continue;
      const src = join(REPO, root, pkg, 'src');
      try { if (statSync(src).isDirectory()) walk(src); } catch { /* a package without src */ }
    }
  }
  const call = /\b(?:action|panelCommand|toggleCommand|picker|move|registerScoped|useCommand)\(\s*'([a-z][\w-]*(?:\.[\w-]+)+)'/g;
  const list = /\(\[((?:\s*'[a-z]+\.[a-zA-Z]+',?)+)\s*\] as const\)\.map\(/g;
  const tuple = /\[\s*'([a-z]+\.[a-zA-Z]+)',\s*-?\d/g; // ([['pane.next', 1, …], …] as const).map(… action(name …
  const scoped = /'([a-z]+\.[a-zA-Z]+)':\s*(?:\{\s*description|chordCommand\()/g; // useScopedCommands(…, { 'name': {…} })
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(call)) names.add(match[1]!);
    for (const match of text.matchAll(list)) for (const name of match[1]!.matchAll(/'([^']+)'/g)) names.add(name[1]!);
    for (const pattern of [tuple, scoped]) for (const match of text.matchAll(pattern)) names.add(match[1]!);
  }
  return names;
}

const declared = declaredCommands();

test('every key runs a named command', () => {
  assert.ok(SHORTCUTS.length >= 88, `the table is read (${SHORTCUTS.length} rows)`);
  // A row with no command runs nothing: `unavailable` rows (Orca's reference, nothing in Fire yet) and `lifted` rows,
  // whose key the lifted code (kept byte for byte) answers itself. Every other row names its command.
  const missing = SHORTCUTS.filter((row) => !row.command && !row.unavailable && !row.lifted).map((row) => row.id);
  assert.deepEqual(missing, [], `these keys name no command: ${missing.join(', ')}`);
  const unknown = SHORTCUTS.filter((row) => row.command && !declared.has(row.command)).map((row) => `${row.id} → ${row.command}`);
  assert.deepEqual(unknown, [], `these keys name a command no code declares: ${unknown.join(', ')}`);
  for (const row of SHORTCUTS) {
    if (row.args !== undefined) assert.equal(typeof row.args, 'object', `${row.id}: args is an object`);
  }
});

test('one list: every command the page declares is in the engine\'s catalog, the window\'s own routed to the window', () => {
  const catalog = new Map<string, { engine?: string }>();
  for (const name of readdirSync(join(REPO, 'packages/saint-elmo-contract/world/families'))) {
    if (!name.endsWith('.json')) continue;
    const family = JSON.parse(readFileSync(join(REPO, 'packages/saint-elmo-contract/world/families', name), 'utf8')) as { commands?: { name: string; engine?: string }[] };
    for (const entry of family.commands ?? []) catalog.set(entry.name, entry);
  }
  const missing = [...declared].filter((name) => !catalog.has(name)).sort();
  assert.deepEqual(missing, [], `commands the page declares that the catalog doesn't list: ${missing.join(', ')}`);
  // The same name on both sides is one command: these four call the very route the catalog names, from the page.
  const SHARED = new Set(['chats.start', 'chats.rename', 'chats.close', 'chat.find']);
  const elsewhere = [...declared].filter((name) => catalog.get(name)?.engine !== 'POST /api/surface' && !SHARED.has(name)).sort();
  assert.deepEqual(elsewhere, [], `page commands the catalog routes elsewhere: ${elsewhere.join(', ')}`);
});

test('every button on the frame runs a named command', async () => {
  store.set('fire.panel-open', 'open');
  const { pickHome } = await import('@elmo/orca-client/homes');
  pickHome('orca');
  const { CompanionShell } = await import('../src/CompanionShell.tsx');
  const { SetupRailButton } = await import('@elmo/first-run/SetupRailButton');
  const { surfaceActions } = await import('@elmo/surface/actions');
  const settings: string[] = [];
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    r = TestRenderer.create(
      <CompanionShell onOpenSettings={(section) => { settings.push(section); }} tree={{ capturedAt: 0, selected: null, projects: [], sidebar: { activeWorkspace: null, statuses: [], preferences: {} } }}
        treeError={null} selectedId={null} onSelect={() => {}} refreshTree={async () => {}} onSettings={() => {}}
        renderSettings={() => null} railTools={<SetupRailButton />} phonePairPlacement="bottom"
        homeSectionViews={{ orca: Object.fromEntries(['search', 'tasks', 'activity', 'board', 'explorer', 'agents', 'hooks'].map((v) => [v, () => <p>{v}</p>])) }}>
        <div />
      </CompanionShell>,
      { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440, left: 0, top: 0, right: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false, querySelector: () => null, toggleAttribute() {}, removeAttribute() {}, setAttribute() {}, childNodes: [] }) },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  try {
    const found = await surfaceActions.execute({ operation: 'discover' });
    const registered = new Set(((found.result as { actions: { name: string }[] }).actions).map((a) => a.name));
    const inside = (node: TestRenderer.ReactTestInstance, test: (n: TestRenderer.ReactTestInstance) => boolean): boolean => {
      for (let at: TestRenderer.ReactTestInstance | null = node.parent; at; at = at.parent) if (test(at)) return true;
      return false;
    };
    const popup = (n: TestRenderer.ReactTestInstance) => typeof n.type === 'string' && ['menu', 'dialog'].includes(n.props.role);
    const frames = r.root.findAll((n) => typeof n.type === 'string'
      && (n.props.className === 'fm-rail' || n.props.className === 'fm-context-rail' || n.props.className === 'fm-usage-strip'));
    assert.ok(frames.some((n) => n.props.className === 'fm-rail') && frames.some((n) => n.props.className === 'fm-context-rail'), 'the rail and the tools edge are drawn');
    const buttons = frames.flatMap((frame) => frame.findAll((n) => n.type === 'button' && !inside(n, popup)));
    assert.ok(buttons.length >= 8, `the frame's buttons are found (${buttons.length})`);
    const without = buttons.filter((b) => !b.props['data-command']).map((b) => b.props['aria-label'] ?? b.props.className);
    assert.deepEqual(without, [], `frame buttons without a command: ${without.join(', ')}`);
    const unknown = buttons.map((b) => b.props['data-command'] as string)
      .filter((name) => !registered.has(name) && !declared.has(name));
    assert.deepEqual(unknown, [], `frame buttons naming no command: ${unknown.join(', ')}`);
    const frameNames = ['layout.toggle', 'layout.show', 'layout.hide', 'layout.resize', 'sections.toggle', 'search.quickAction',
      'apps.select', 'apps.add', 'appearance.menu', 'phone.pair', 'setup.open'];
    for (const name of frameNames) assert.ok(registered.has(name), `${name} is registered with the frame`);
    // A user-only command is refused to an agent (the relay's calls are 'agent') and runs for the page.
    const refused = await surfaceActions.execute({ operation: 'invoke', action: 'phone.pair', arguments: {} });
    assert.equal(refused.code, 'user_only');
    // A page kept in Settings has no button on the frame, and opens there by the same command.
    assert.ok(!buttons.some((b) => b.props['aria-label'] === 'Hooks'), 'no button for a page in Settings');
    let opened!: Awaited<ReturnType<typeof surfaceActions.execute>>;
    await act(async () => { opened = await surfaceActions.execute({ operation: 'invoke', action: 'sections.toggle', arguments: { section: 'hooks' } }); });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.deepEqual(settings, ['app:orca:@section-hooks']);
  } finally {
    act(() => r.unmount());
  }
});
