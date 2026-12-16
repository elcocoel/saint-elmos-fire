// A door's own blocks and shipped layout (schema.ts registerBlocks, store.ts registerShippedLayout): a door adds parts of
// its own beside the shared ones and ships its layout, read-only like Fire's; Fire's own blocks and layout are unchanged.
// Each test file runs in its own process, so what this file registers stays in this file.
import assert from 'node:assert/strict';
import test from 'node:test';

import { BLOCK_NAMES, blockNames, blockSpec, checkLayout, reasonLine, registerBlocks, type BlockSpec } from '../src/schema.ts';
import { createLayoutStore, registerShippedLayout, shippedLayout, SHIPPED_FILES } from '../src/store.ts';

const spec = (says: string): BlockSpec => ({ says, size: { weight: 1 }, props: {}, floats: false });
const desk = {
  id: 'root', type: 'row', title: 'Desk',
  children: [
    { id: 'rail', type: 'block', content: { block: 'rail' } },
    { id: 'chart', type: 'block', content: { block: 'chart' } },
    { id: 'panes', type: 'block', content: { block: 'panes' } },
  ],
};

test('before a door registers anything, only the shared blocks exist and the refusal is Fire\'s, word for word', () => {
  assert.deepEqual(blockNames(), ['rail', 'panel', 'panes', 'usage']);
  assert.deepEqual(BLOCK_NAMES, ['rail', 'panel', 'panes', 'usage']);
  const checked = checkLayout(desk);
  assert.equal(checked.ok, false);
  assert.match(reasonLine(checked as Extract<typeof checked, { ok: false }>), /Fire has no block called “chart”\. Its blocks are rail, panel, panes and usage\./);
});

test('a door can\'t take a shared or malformed name', () => {
  assert.throws(() => registerBlocks({ panes: spec('mine') }), /shared block's name/);
  assert.throws(() => registerBlocks({ 'Chart!': spec('mine') }), /lower case/);
  assert.deepEqual(blockNames(), ['rail', 'panel', 'panes', 'usage']);
});

test('a door\'s blocks check like the shared ones, and the refusal names the door', () => {
  registerBlocks({ chart: spec('The chart.'), ticket: { ...spec('The ticket.'), size: { px: 300 } } }, 'Desk');
  assert.deepEqual(blockNames(), ['rail', 'panel', 'panes', 'usage', 'chart', 'ticket']);
  assert.equal(blockSpec('chart')?.says, 'The chart.');
  assert.equal(blockSpec('panes')?.says.startsWith("The chats' split panes"), true, 'a shared spec is unchanged');
  const checked = checkLayout(desk);
  assert.ok(checked.ok, checked.ok ? '' : reasonLine(checked));
  const clock = checkLayout({ ...desk, children: [...desk.children, { id: 'clock', type: 'block', content: { block: 'clock' } }] });
  assert.equal(clock.ok, false);
  assert.match(reasonLine(clock as Extract<typeof clock, { ok: false }>), /Desk has no block called “clock”\. Its blocks are rail, panel, panes, usage, chart and ticket\./);
  const props = checkLayout({ ...desk, children: [{ id: 'chart', type: 'block', content: { block: 'chart', props: { colour: 'red' } } }] });
  assert.equal(props.ok, false, 'a door block\'s props are checked against its spec (none here)');
});

test('a door ships its layout read-only, beside Fire\'s; a broken one or a taken name is refused', () => {
  assert.throws(() => registerShippedLayout('Desk Layout', desk), /lower case letters/);
  assert.throws(() => registerShippedLayout('broken', { id: 'root', type: 'row', children: [{ id: 'x', type: 'block', content: { block: 'nope' } }] }), /broken/);
  assert.throws(() => registerShippedLayout('fire', desk), /already a shipped layout/);
  registerShippedLayout('desk', desk);
  registerShippedLayout('desk', desk); // the same file again (a hot reload) is fine
  assert.equal(shippedLayout('desk')?.title, 'Desk');
  assert.ok(SHIPPED_FILES.fire, 'Fire\'s own layout is still shipped');
  assert.equal(shippedLayout('fire')?.title, 'Fire');
});

test('a door\'s store opens on its own shipped layout, and the escape key brings it back', () => {
  const store = createLayoutStore({ door: 'desk', home: 'desk', label: 'Desk', fetch: (async () => new Response('{"layouts":[]}')) as never, storage: null });
  const shown = store.get();
  assert.equal(shown.name, 'desk');
  assert.equal(shown.source, 'shipped');
  assert.equal(shown.layout.title, 'Desk');
  assert.equal(store.backHome(), false, 'already home');
});
