// The layout schema: Herdr's node vocabulary, data only.
// Unknown blocks, props and keys are refused with a plain reason; what passes is a new object of known keys.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { BLOCK_NAMES, checkLayout, checkProp, findBlock, LIMITS, parseLayout, reasonLine, type Checked } from '../src/schema.ts';

const fire = JSON.parse(fs.readFileSync(new URL('../layouts/fire.json', import.meta.url), 'utf8'));
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const refused = (checked: Checked) => {
  assert.equal(checked.ok, false, 'expected a refusal');
  return checked as Extract<Checked, { ok: false }>;
};
const block = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, type: 'block', content: { block: name }, ...extra });
const row = (children: unknown[], extra: Record<string, unknown> = {}) => ({ id: 'root', type: 'row', children, ...extra });

test('the shipped fire.json is today\'s frame: rail | panel | panes over the usage strip (under the ledger)', () => {
  const checked = checkLayout(fire);
  assert.ok(checked.ok, checked.ok ? '' : reasonLine(checked));
  // Pinned: a change to Fire's own layout needs a decision, and this test changed with it.
  assert.deepEqual(fire, {
    id: 'root', type: 'column', title: 'Fire',
    children: [
      { id: 'frame', type: 'row', children: [
        { id: 'rail', type: 'block', content: { block: 'rail' } },
        { id: 'panel', type: 'block', content: { block: 'panel' } },
        { id: 'panes', type: 'block', size: { weight: 1 }, content: { block: 'panes' } },
      ] },
      { id: 'usage', type: 'block', content: { block: 'usage' } },
    ],
  });
  assert.deepEqual(BLOCK_NAMES, ['rail', 'panel', 'panes', 'usage']);
});

test('what passes is a new object of known keys, with block content normalised', () => {
  const input = clone(fire);
  const checked = checkLayout(input);
  assert.ok(checked.ok);
  assert.notEqual(checked.layout, input);
  const panes = findBlock(checked.layout, 'panes')!;
  assert.deepEqual(panes.node.content, { block: 'panes', props: {} });
  assert.deepEqual(panes.path.map((n) => n.id), ['root', 'frame']);
  // Herdr's spelling of the panes reads as ours.
  const herdr = checkLayout(row([block('rail', 'rail'), { id: 'main', type: 'block', content: { tab: 'active' } }]));
  assert.ok(herdr.ok);
  assert.equal(findBlock(herdr.layout, 'panes')!.node.id, 'main');
});

test('a block that is not one of ours is refused, never drawn: unknown, a mod, a terminal, reserved', () => {
  const unknown = refused(checkLayout(row([block('clock', 'clock')])));
  assert.equal(reasonLine(unknown), 'clock: Fire has no block called “clock”. Its blocks are rail, panel, panes and usage.');
  const mod = refused(checkLayout(row([{ id: 'x', type: 'block', content: { mod: 'files' } }])));
  assert.match(mod.reason, /Fire runs no mods and a layout is data only/);
  const terminal = refused(checkLayout(row([{ id: 'x', type: 'block', content: { terminal: 't7' } }])));
  assert.match(terminal.reason, /data only/);
  const hud = refused(checkLayout(row([block('hud', 'hud')])));
  assert.match(hud.reason, /“hud” is reserved: the HUD is Fire's own floating window/);
  assert.match(refused(checkLayout(row([block('p', 'placeholder')]))).reason, /importer/);
});

test('unknown keys and props are refused with what is allowed; Herdr\'s look keys say they come later', () => {
  assert.match(refused(checkLayout(row([block('rail', 'rail', { colour: 'red' })]))).reason, /A block has no “colour”\. It takes id, type, title, size, min, max, hidden, floating and content\./);
  assert.match(refused(checkLayout(row([block('rail', 'rail')], { gap: 6 }))).reason, /“gap” is Herdr's, and Fire doesn't take it yet: the look on a layout comes in a later step/);
  assert.match(refused(checkLayout(row([block('rail', 'rail', { background: '#ff0000' })]))).reason, /never hex/);
  assert.match(refused(checkLayout(row([block('rail', 'rail')], { terminal_menu: 'm' }))).reason, /it names code/);
  assert.match(refused(checkLayout(row([{ id: 'r', type: 'block', content: { block: 'rail', props: { side: 'left' } } }]))).reason, /rail takes no props/);
  assert.match(refused(checkLayout({ ...row([block('rail', 'rail')]), script: 'alert(1)' })).reason, /has no “script”/);
  assert.match(refused(checkLayout(row([block('rail', 'rail')], { origin: { from: 'x' } }))).reason, /only by an importer/);
});

test('a prop is checked against its spec: a listed string, a number in range, a boolean', () => {
  assert.equal(checkProp('root', 'x.side', { type: 'string', enum: ['left', 'right'] }, 'left'), 'left');
  assert.throws(() => checkProp('root', 'x.side', { type: 'string', enum: ['left', 'right'] }, 'javascript:alert(1)'), /x\.side is one of “left” and “right”/);
  assert.equal(checkProp('root', 'x.n', { type: 'number', min: 0, max: 4 }, 3), 3);
  assert.throws(() => checkProp('root', 'x.n', { type: 'number', min: 0, max: 4 }, 9), /between 0 and 4/);
  assert.throws(() => checkProp('root', 'x.b', { type: 'boolean' }, 'true'), /true or false/);
});

test('sizes are Herdr\'s px or weight; min and max hold a px node and min holds a weight open', () => {
  assert.ok(checkLayout(row([block('panel', 'panel', { size: { px: 320 }, min: 200, max: 480 })])).ok);
  assert.match(refused(checkLayout(row([block('panel', 'panel', { size: { token: 'size-sidebar' } })]))).reason, /\{"px": <number>\} or \{"weight": <number>\}/);
  assert.match(refused(checkLayout(row([block('panel', 'panel', { size: { px: 600 }, max: 480 })]))).reason, /outside min and max/);
  assert.match(refused(checkLayout(row([block('panes', 'panes', { size: { weight: 1 }, max: 900 })]))).reason, /max bounds a node sized in px/);
  assert.match(refused(checkLayout(row([block('panes', 'panes', { size: { weight: 0 } })]))).reason, /more than 0/);
  assert.match(refused(checkLayout(row([block('panel', 'panel', { min: 500, max: 200 })]))).reason, /min \(500\) is more than max \(200\)/);
  assert.match(refused(checkLayout(row([block('panel', 'panel', { size: { px: 'calc(100% - 1px)' } })]))).reason, /size\.px is a number/);
});

test('ids are unique, each block shows once, the root is "root" and never hidden', () => {
  assert.match(refused(checkLayout(row([block('a', 'rail'), block('a', 'panel')]))).reason, /Two nodes are called “a”/);
  assert.match(refused(checkLayout(row([block('a', 'rail'), block('b', 'rail')]))).reason, /rail is placed twice/);
  assert.ok(checkLayout(row([block('a', 'rail'), block('b', 'rail', { hidden: true })])).ok, 'a hidden duplicate is not placed');
  assert.match(refused(checkLayout({ ...row([block('a', 'rail')]), id: 'top' })).reason, /root node’s id is "root"/);
  assert.match(refused(checkLayout(row([block('a', 'rail')], { hidden: true }))).reason, /root can't be hidden/);
  assert.match(refused(checkLayout(row([block('A B', 'rail')]))).reason, /id is lower case/);
});

test('stacks show one child; floats sit on a container, only blocks that float, peek on side edges', () => {
  const stack = checkLayout({ id: 'root', type: 'stack', active: 'b', children: [block('a', 'rail'), block('b', 'panes')] });
  assert.ok(stack.ok);
  assert.match(refused(checkLayout({ id: 'root', type: 'stack', active: 'z', children: [block('a', 'rail')] })).reason, /active names one of this stack's children/);
  const floats = (f: unknown) => checkLayout(row([block('panes', 'panes')], { floating: [f] }));
  assert.ok(floats({ id: 'meter', content: { block: 'usage' }, edge: 'bottom', align: 'end' }).ok);
  assert.ok(floats({ id: 'meter', content: { block: 'usage' }, edge: 'right', align: 'center', peek: 24 }).ok);
  assert.match(refused(floats({ id: 'r', content: { block: 'rail' }, edge: 'left', align: 'start' })).reason, /rail doesn't float; the blocks that do are usage/);
  assert.match(refused(floats({ id: 'm', content: { block: 'usage' }, edge: 'top', align: 'end', peek: 24 })).reason, /peek is for the left and right edges/);
  assert.match(refused(floats({ id: 'm', content: { block: 'usage' }, edge: 'middle', align: 'end' })).reason, /edge is/);
  assert.match(refused(checkLayout(row([block('panes', 'panes', { floating: [] })]))).reason, /floating goes on a row, column or stack/);
});

test('a file is small: depth, node count and children are bounded; bad JSON says where', () => {
  let deep: unknown = block('leaf', 'panes');
  for (let i = 0; i < LIMITS.depth + 1; i += 1) deep = { id: `c${i}`, type: 'column', children: [deep] };
  assert.match(refused(checkLayout({ ...(deep as object), id: 'root' })).reason, /nests at most 8 deep/);
  const many = Array.from({ length: LIMITS.children + 1 }, (_, i) => ({ id: `n${i}`, type: 'column', children: [block(`b${i}`, 'rail', { hidden: true })] }));
  assert.match(refused(checkLayout(row(many))).reason, /at most 16 children/);
  const broken = refused(parseLayout('{"id": "root", "type": "row",'));
  assert.equal(broken.at, 'file');
  assert.match(reasonLine(broken), /^It isn't valid JSON: /);
});

test('cloned_from is provenance only: a name and a version', () => {
  const copied = checkLayout({ ...clone(fire), cloned_from: { name: 'fire', version: 'shipped-1a2b3c4d' } });
  assert.ok(copied.ok);
  assert.deepEqual(copied.layout.cloned_from, { name: 'fire', version: 'shipped-1a2b3c4d' });
  assert.match(refused(checkLayout({ ...clone(fire), cloned_from: { name: 'https://example.com/x.js' } })).reason, /cloned_from is/);
});
