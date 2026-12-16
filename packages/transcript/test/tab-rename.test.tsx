// Rename by hand on a pane tab (Orca @ ccd4592, SortableTab.tsx): a double-click on a chat tab opens its title as a
// field (Orca's compact Input, "Rename tab {title}"), the drag listeners off while it is open; Enter or a click away
// keeps the name, Escape drops it. A file tab isn't a chat (its double-click does nothing here), and another app's chat
// opens the field only when that app offers rename. The tab draws the new name at once (chat-rename.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context.ts';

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
scope.window ??= { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
scope.document ??= { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null };
scope.CSS ??= { escape: (value: string) => value };

const { DndContext } = await import('@dnd-kit/core');
const TabGroupPanel = (await import('../src/orca/components/tab-group/TabGroupPanel.tsx')).default;
const { fileTabId } = await import('../src/orca/store/split-model.ts');
const { LifecycleContext } = await import('@elmo/chat-lifecycle/lifecycle-context.ts');
const { requestChatRename } = await import('@elmo/chat-lifecycle/orca/components/tab-bar/use-sortable-tab-rename.ts');
const { setOffers } = await import('@elmo/orca-client/offers.ts');
const { holdTitle, dropTitle } = await import('@elmo/orca-client/chat-rename.ts');

const NODES = {
  createNodeMock: () => ({
    getBoundingClientRect: () => ({ top: 0, bottom: 32, left: 0, right: 100, width: 100, height: 32 }),
    querySelector: () => null, querySelectorAll: () => [], focus() {}, select() {}, blur() {}, contains: () => false,
    addEventListener() {}, removeEventListener() {}, scrollLeft: 0, clientWidth: 0, clientLeft: 0,
  }),
};
const EDGES = { touchesLeftEdge: true, touchesRightEdge: true, touchesTopEdge: true, touchesBottomEdge: true,
  suppressLeftBorder: false, suppressRightBorder: false, suppressBottomBorder: false };

function strip(tabs: { id: string; title: string }[]) {
  const renamed: string[] = [];
  const lifecycle: ChatLifecycle = {
    requestClose: () => {}, reopen: () => {}, startIn: () => {}, openInOrca: () => {}, pending: new Set(),
    rename: (id, title) => renamed.push(`${id}=${title}`),
  };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(
      <LifecycleContext.Provider value={lifecycle}>
        <DndContext>
        <TabGroupPanel groupId="g1" tabs={tabs.map((t) => ({ ...t, agent: 'codex', glyph: null }))} activeTabId={tabs[0].id}
          isFocused hasSplitGroups={false} edges={EDGES} onActivateTab={() => {}} onCloseTab={() => {}}>
          <div />
        </TabGroupPanel>
        </DndContext>
      </LifecycleContext.Provider>,
      NODES,
    );
  });
  const tab = (id: string) => r.root.find((n) => n.props.role === 'tab' && n.props['data-tab-id'] === id);
  const field = () => r.root.findAll((n) => n.type === 'input');
  const dbl = (id: string) => act(() => { tab(id).props.onDoubleClick?.({ stopPropagation() {} }); });
  const key = (name: string) => act(() => {
    field()[0].props.onKeyDown({ key: name, preventDefault() {}, stopPropagation() {}, nativeEvent: { isComposing: false } });
  });
  return { r, renamed, tab, field, dbl, key };
}

test('a double-click on a chat tab opens its title as a field; Enter keeps the new name', () => {
  setOffers([]);
  const s = strip([{ id: 'claude_t1', title: 'Before' }, { id: 'claude_t2', title: 'Other' }]);
  assert.ok(s.tab('claude_t1').props.onPointerDown, 'drag listeners while not editing');
  s.dbl('claude_t1');
  const [input] = s.field();
  assert.equal(input.props.value, 'Before');
  assert.equal(input.props['aria-label'], 'Rename tab Before');
  assert.equal(input.props['data-tab-rename-input'], 'true');
  // In place, as the label at rest; its box sized to its text by the copy beside it.
  assert.equal(input.props.className, 'fm-tab-rename-input');
  assert.equal(input.props.size, 1, 'the field adds no width of its own');
  const box = s.tab('claude_t1').find((n) => n.props.className === 'fm-tab-rename mr-1');
  assert.equal(box.props['data-value'], 'Before');
  assert.equal(s.tab('claude_t1').props.onPointerDown, undefined, 'no drag while typing');
  act(() => input.props.onChange({ target: { value: 'After' } }));
  s.key('Enter');
  assert.equal(s.field().length, 0);
  assert.deepEqual(s.renamed, ['claude_t1=After']);
  act(() => s.r.unmount());
});

test("a file tab's double-click does nothing; another app's chat opens the field only when it offers rename", () => {
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive'] }]);
  const file = fileTabId('claude_t1', '/x/notes.md');
  let s = strip([{ id: file, title: 'notes.md' }, { id: 'hermes~t1', title: 'Morning' }]);
  s.dbl(file);
  s.dbl('hermes~t1');
  assert.equal(s.field().length, 0);
  act(() => s.r.unmount());
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive', 'rename'] }]);
  s = strip([{ id: 'hermes~t1', title: 'Morning' }]);
  s.dbl('hermes~t1');
  assert.equal(s.field().length, 1, 'the app offers rename');
  s.key('Escape');
  assert.equal(s.field().length, 0);
  assert.deepEqual(s.renamed, [], 'Escape sends nothing');
  act(() => s.r.unmount());
});

test("the menu's Change title opens the right-clicked tab's field; the tab draws the new name at once", () => {
  setOffers([]);
  const s = strip([{ id: 'claude_t3', title: 'Listed' }]);
  assert.equal(requestChatRename('claude_t3', null), true);
  assert.equal(s.field().length, 1);
  s.key('Escape');
  const token = holdTitle('claude_t3', 'Typed just now');
  act(() => {});
  const label = s.tab('claude_t3').findAll((n) => typeof n.children?.[0] === 'string').map((n) => n.children.join(''));
  assert.ok(label.includes('Typed just now'), label.join('|'));
  assert.equal(s.tab('claude_t3').props['data-tab-title'], 'Typed just now');
  act(() => dropTitle('claude_t3', token));
  assert.equal(s.tab('claude_t3').props['data-tab-title'], 'Listed');
  act(() => s.r.unmount());
});
