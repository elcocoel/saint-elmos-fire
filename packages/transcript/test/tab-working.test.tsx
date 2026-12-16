// A chat at work says so where it is drawn, in any pane, selected or not. Its tab's
// agent mark breathes (replacing the logo would lose information), and the pane whose chat in view is at work
// lights its transcript's bottom edge in the theme's colour (the WebGL working light). The tab's name edits in
// place, as the label at rest.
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
scope.window ??= { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
scope.document ??= { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null };
scope.CSS ??= { escape: (value: string) => value };

const { DndContext } = await import('@dnd-kit/core');
const TabGroupPanel = (await import('../src/orca/components/tab-group/TabGroupPanel.tsx')).default;

const NODES = {
  createNodeMock: () => ({
    getBoundingClientRect: () => ({ top: 0, bottom: 32, left: 0, right: 100, width: 100, height: 32 }),
    querySelector: () => null, querySelectorAll: () => [], focus() {}, select() {}, blur() {}, contains: () => false,
    addEventListener() {}, removeEventListener() {}, scrollLeft: 0, clientWidth: 0, clientLeft: 0,
  }),
};
const EDGES = { touchesLeftEdge: true, touchesRightEdge: true, touchesTopEdge: true, touchesBottomEdge: true,
  suppressLeftBorder: false, suppressRightBorder: false, suppressBottomBorder: false };

function pane(working: boolean, tabs: { id: string; working?: boolean }[]) {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(
      <DndContext>
        <TabGroupPanel groupId="g1" tabs={tabs.map((t) => ({ ...t, title: t.id, agent: 'codex', glyph: <svg /> }))}
          activeTabId={tabs[0].id} isFocused hasSplitGroups={false} edges={EDGES} working={working}
          onActivateTab={() => {}} onCloseTab={() => {}}>
          <div />
        </TabGroupPanel>
      </DndContext>,
      NODES,
    );
  });
  const root = () => r.root.find((n) => n.props['data-tab-group-id'] === 'g1');
  const tab = (id: string) => r.root.find((n) => n.props.role === 'tab' && n.props['data-tab-id'] === id);
  const mark = (id: string) => tab(id).find((n) => typeof n.props.className === 'string' && n.props.className.split(' ').includes('fm-glyph'));
  return { r, root, tab, mark };
}

test("a working chat's tab marks it for the pane (data-working); an idle one doesn't; the logo is the row's mark, never animated", () => {
  const p = pane(false, [{ id: 'a', working: true }, { id: 'b' }]);
  assert.equal(p.tab('a').props['data-working'], '');
  assert.equal(p.tab('b').props['data-working'], undefined);
  assert.equal(p.mark('a').props['data-working'], undefined);
  act(() => p.r.unmount());
});

test('the pane says whether the chat in view is at work', () => {
  let p = pane(true, [{ id: 'a', working: true }]);
  assert.equal(p.root().props['data-working'], '');
  act(() => p.r.unmount());
  p = pane(false, [{ id: 'a' }]);
  assert.equal(p.root().props['data-working'], undefined);
  act(() => p.r.unmount());
});
