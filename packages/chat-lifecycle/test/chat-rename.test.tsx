// Rename by hand, the traditional way, as Orca does it. Orca @ ccd4592 renames a chat on its tab:
// the tab menu's "Change Title" (a pencil) or a double-click opens the title as a field, text selected; Enter or a click
// away keeps the name, Escape drops it; a blank name says "A chat name can't be empty" and sends nothing; a failure
// says "Couldn't rename this chat". Fire: the same row in the one chat menu (a pane tab's and a panel row's), the
// field opening where the menu was asked for, the new name drawn at once and the app's own words when it says no.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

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

const { ChatLifecycleProvider, useChatLifecycle } = await import('../src/ChatLifecycle.tsx');
const { useChatRename } = await import('../src/orca/components/tab-bar/use-sortable-tab-rename.ts');
const { setOffers } = await import('@elmo/orca-client/offers.ts');
const { shownTitle } = await import('@elmo/orca-client/chat-rename.ts');

const NODES = {
  createNodeMock: () => ({
    getBoundingClientRect: () => ({ top: 4, bottom: 28, left: 600, right: 624, width: 24, height: 24 }),
    querySelector: () => null, querySelectorAll: () => [], focus() {}, select() {}, blur() {}, contains: () => false,
    addEventListener() {}, removeEventListener() {},
  }),
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

let api: ReturnType<typeof useChatLifecycle> = null;
function Grab() {
  api = useChatLifecycle();
  return null;
}
/** A stand-in for a tab or a row: its title, and the field while renaming (the hook the tab and rows use). */
function Title({ sessionId, title, anchor }: { sessionId: string; title: string; anchor?: object }) {
  const rename = useChatRename({ sessionId, title, owner: anchor ? { current: anchor } : null });
  return rename.isEditing
    ? <input data-rename-for={sessionId} value={rename.renameValue} ref={rename.setRenameInputElement}
        onChange={(event) => rename.setRenameValue(event.target.value)} onBlur={rename.commitRename} onKeyDown={rename.onRenameKeyDown} />
    : <span data-title-for={sessionId} onDoubleClick={rename.canRename ? rename.handleRenameOpen : undefined}>{rename.shownTitle}</span>;
}

function mount(children: React.ReactNode, refreshTree = async () => {}) {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(
      <ChatLifecycleProvider chatState={() => 'idle'} onClosed={() => {}} onOpened={() => {}} refreshTree={refreshTree}>
        <Grab />
        {children}
      </ChatLifecycleProvider>,
      NODES,
    );
  });
  return r;
}
const menuRows = (r: TestRenderer.ReactTestRenderer) => r.root.findAll((n) => n.props.role === 'menuitem' && typeof n.type === 'string');
const rowLabel = (n: TestRenderer.ReactTestInstance) => textOf(n.findAll((c) => c.props.className === 'fm-chat-menu-label')[0]);
const toast = (r: TestRenderer.ReactTestRenderer) => r.root.findAll((n) => n.props.className === 'fm-line-text').map(textOf);
const key = (input: TestRenderer.ReactTestInstance, name: string) =>
  act(() => { input.props.onKeyDown({ key: name, preventDefault() {}, stopPropagation() {}, nativeEvent: { isComposing: false } }); });

function withFetch(answer: (url: string, body: string) => Response) {
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`);
    return answer(url, String(init?.body ?? ''));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

test("the chat menu: Orca's \"Change Title\" after the close group, on Orca's chats and an app's that offers rename", () => {
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'drive', 'rename'] }]);
  for (const id of ['claude_abc', 'codex~t1']) {
    const r = mount(<Title sessionId={id} title="A chat" />);
    act(() => api?.openChatMenu?.(id, { x: 10, y: 10 }));
    const rows = menuRows(r);
    assert.equal(rowLabel(rows[rows.length - 1]), 'Change title', id);
    assert.equal(rows[rows.length - 1].props['aria-disabled'], undefined, id);
    const separators = r.root.findAll((n) => n.props.role === 'separator');
    assert.ok(separators.length >= 1, 'a separator before it, as in Orca');
    act(() => r.unmount());
  }
});

test("an app that doesn't offer rename: the row is greyed and shows the app's own words; without words, no row", () => {
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive'], notOffered: { rename: 'Hermes names its chats itself.' } }]);
  let r = mount(<Title sessionId="hermes~t1" title="Morning" />);
  act(() => api?.openChatMenu?.('hermes~t1', { x: 10, y: 10 }));
  const row = menuRows(r).find((n) => rowLabel(n) === 'Change title');
  assert.ok(row, 'the row stays');
  assert.equal(row!.props['aria-disabled'], 'true');
  assert.equal(textOf(row!.findAll((c) => c.props.className === 'fm-chat-menu-detail')[0]), 'Hermes names its chats itself.');
  assert.equal(row!.props.onClick, undefined, 'nothing to choose');
  assert.equal(r.root.findAll((n) => n.props['data-title-for'] === 'hermes~t1')[0].props.onDoubleClick, undefined, 'no double-click either');
  act(() => r.unmount());
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive'] }]);
  r = mount(<Title sessionId="hermes~t1" title="Morning" />);
  act(() => api?.openChatMenu?.('hermes~t1', { x: 10, y: 10 }));
  assert.ok(!menuRows(r).some((n) => rowLabel(n) === 'Change title'), 'no words from the app: no row');
  act(() => r.unmount());
  r = mount(null);
  act(() => api?.openChatMenu?.('claude_nowhere', { x: 10, y: 10 }));
  assert.ok(!menuRows(r).some((n) => rowLabel(n) === 'Change title'), 'no place shows its name as a field: no row');
  act(() => r.unmount());
});

test('"Change title" opens the field where the menu was asked for; Enter keeps the name, shown at once', async () => {
  const net = withFetch(() => new Response(JSON.stringify({ ok: true })));
  try {
    const tab = {}; const row = {};
    let refreshed = 0;
    const r = mount(<><Title sessionId="claude_a" title="Old name" anchor={tab} /><Title sessionId="claude_a" title="Old name" anchor={row} /></>,
      async () => { refreshed += 1; });
    act(() => api?.openChatMenu?.('claude_a', { x: 10, y: 10 }, { anchor: row as Element }));
    const choose = menuRows(r).find((n) => rowLabel(n) === 'Change title')!;
    act(() => choose.props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }));
    const fields = r.root.findAll((n) => n.type === 'input');
    assert.equal(fields.length, 1, 'one field, in the place right-clicked');
    assert.equal(r.root.findAll((n) => n.props['data-title-for'] === 'claude_a').length, 1, 'the other place keeps its title');
    assert.equal(fields[0].props.value, 'Old name', 'the field starts with the name');
    act(() => fields[0].props.onChange({ target: { value: '  Voice   bugs ' } }));
    key(r.root.findAll((n) => n.type === 'input')[0], 'Enter');
    assert.deepEqual(r.root.findAll((n) => n.props['data-title-for'] === 'claude_a').map(textOf), ['Voice bugs', 'Voice bugs'],
      'both places show the new name at once');
    await act(async () => { await settle(); });
    assert.deepEqual(net.calls, ['POST /api/chats/claude_a/rename {"title":"Voice bugs"}']);
    assert.equal(refreshed, 1, 'the list is asked again');
    assert.equal(shownTitle('claude_a', 'Old name'), 'Voice bugs', 'kept until the list shows it');
    act(() => r.unmount());
  } finally {
    net.restore();
  }
});

test('Escape drops the edit; an unchanged name sends nothing; a click away keeps the name once', async () => {
  const net = withFetch(() => new Response(JSON.stringify({ ok: true })));
  try {
    const r = mount(<Title sessionId="claude_e" title="Same" />);
    const open = () => act(() => r.root.findAll((n) => n.props['data-title-for'] === 'claude_e')[0].props.onDoubleClick());
    const field = () => r.root.findAll((n) => n.type === 'input')[0];
    open();
    act(() => field().props.onChange({ target: { value: 'Thrown away' } }));
    key(field(), 'Escape');
    assert.equal(r.root.findAll((n) => n.type === 'input').length, 0);
    assert.equal(textOf(r.root.findAll((n) => n.props['data-title-for'] === 'claude_e')[0]), 'Same');
    open();
    key(field(), 'Enter');                                   // unchanged
    open();
    act(() => field().props.onChange({ target: { value: 'Blurred' } }));
    const blur = field().props.onBlur;
    act(() => blur());
    act(() => blur());                                       // a second blur as the field goes: no second rename
    await act(async () => { await settle(); });
    assert.deepEqual(net.calls, ['POST /api/chats/claude_e/rename {"title":"Blurred"}']);
    act(() => r.unmount());
  } finally {
    net.restore();
  }
});

test('a blank name says Orca\'s words and sends nothing; a refusal brings the old name back with the app\'s words', async () => {
  const net = withFetch(() => new Response(JSON.stringify({ ok: false, error: 'Codex refused session/titleChanged.' }), { status: 503 }));
  try {
    setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'drive', 'rename'] }]);
    const r = mount(<Title sessionId="codex~t9" title="Kept" />);
    const open = () => act(() => r.root.findAll((n) => n.props['data-title-for'] === 'codex~t9')[0].props.onDoubleClick());
    const field = () => r.root.findAll((n) => n.type === 'input')[0];
    open();
    act(() => field().props.onChange({ target: { value: '   ' } }));
    key(field(), 'Enter');
    assert.deepEqual(toast(r), ["A chat name can't be empty"]);
    assert.equal(textOf(r.root.findAll((n) => n.props['data-title-for'] === 'codex~t9')[0]), 'Kept');
    open();
    act(() => field().props.onChange({ target: { value: 'Wanted' } }));
    key(field(), 'Enter');
    assert.equal(textOf(r.root.findAll((n) => n.props['data-title-for'] === 'codex~t9')[0]), 'Wanted', 'shown at once');
    await act(async () => { await settle(); });
    assert.equal(textOf(r.root.findAll((n) => n.props['data-title-for'] === 'codex~t9')[0]), 'Kept', 'the app said no');
    assert.deepEqual(toast(r), ["Couldn't rename this chat. Codex refused session/titleChanged."]);
    assert.deepEqual(net.calls, ['POST /api/chats/codex~t9/rename {"title":"Wanted"}']);
    act(() => r.unmount());
  } finally {
    net.restore();
  }
});
