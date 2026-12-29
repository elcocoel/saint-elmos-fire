// A question of several steps: a step has its tick only once the user picked or typed something there. A step that may
// stay empty has none, and is still skipped and sent as before.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Check } from '@phosphor-icons/react';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { OrcaQuestionCard } = await import('../src/orca/components/native-chat/prompts/OrcaQuestionCard.tsx');

const may = { allowEmpty: true };
const request = { itemId: 'q', revision: 1, body: { kind: 'question', questions: [
  { id: 'delivery', header: 'Delivery', question: 'How?', options: [{ id: 'a', label: 'Summary' }, { id: 'b', label: 'Full' }], freeTextQuestionId: 'delivery', freeTextInput: may },
  { id: 'heading', header: 'Heading', question: 'Which?', options: [], freeTextQuestionId: 'heading', freeTextInput: may },
  { id: 'place', header: 'Place', question: 'Where?', options: [], freeTextQuestionId: 'place', freeTextInput: { ...may, initialValue: 'notes' } }] } };

function draw(asked: object = request) {
  const sent: unknown[] = [];
  let page!: TestRenderer.ReactTestRenderer;
  act(() => { page = TestRenderer.create(<OrcaQuestionCard request={asked as never} onAnswer={async (answers) => { sent.push(answers); }} onCancel={async () => { assert.fail('not cancelled'); }} />); });
  const words = (node: TestRenderer.ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(words).join('');
  const button = (label: string) => page.root.findAll((n) => n.type === 'button' && words(n) === label)[0]!;
  return { page, sent,
    press: (label: string) => act(async () => { button(label).props.onClick(); }),
    disabled: (label: string) => button(label).props.disabled as boolean,
    type: (text: string) => act(() => { page.root.findAll((n) => (n.type === 'input' || n.type === 'textarea'))[0]!.props.onChange({ target: { value: text }, currentTarget: { value: text } }); }),
    ticked: () => ['Delivery', 'Heading', 'Place'].filter((label) => button(label).findAllByType(Check).length > 0) };
}

test('no step is ticked before the user answers it, also one the app filled in', () => {
  assert.deepEqual(draw().ticked(), []);
});

test('a picked step and a typed step are ticked; taking the answer back takes the tick', async () => {
  const card = draw();
  await card.press('Summary');
  assert.deepEqual(card.ticked(), ['Delivery']);
  await card.press('Heading');
  card.type('Launch');
  assert.deepEqual(card.ticked(), ['Delivery', 'Heading']);
  card.type('  ');
  assert.deepEqual(card.ticked(), ['Delivery']);
  act(() => card.page.unmount());
});

test('steps that may stay empty are passed over and sent as before', async () => {
  const card = draw();
  await card.press('Next');
  await card.press('Next');
  await card.press('Submit');
  assert.deepEqual(card.sent, [[{ questionId: 'delivery', optionIds: [], other: '' }, { questionId: 'heading', optionIds: [], other: '' },
    { questionId: 'place', optionIds: [], other: 'notes' }]]);
});

const pets = (optional: object) => ({ itemId: 'q', revision: 1, body: { kind: 'question', questions: [
  { id: 'name', header: 'Name', question: 'Your name', options: [], freeTextQuestionId: 'name', freeTextInput: {} },
  { id: 'pet', header: 'Pet', question: 'Which pet?', options: [{ id: 'cat', label: 'Cat' }], ...optional },
  { id: 'fish', header: 'Fish', question: 'Which fish?', multiSelect: true, options: [{ id: 'tuna', label: 'Tuna' }], ...optional }] } });

test('a choice that may stay open is skipped, and the rest is sent without it', async () => {
  const card = draw(pets({ optional: true }));
  card.type('Sam');
  await card.press('Next');
  await card.press('Skip');
  await card.press('Submit');
  assert.deepEqual(card.sent, [[{ questionId: 'name', optionIds: [], other: 'Sam' }, { questionId: 'pet', optionIds: [] }, { questionId: 'fish', optionIds: [] }]]);
});

test('a choice the app needs holds the answer back', async () => {
  const card = draw(pets({}));
  card.type('Sam');
  await card.press('Fish');
  assert.equal(card.disabled('Submit'), true);
  act(() => card.page.unmount());
});

// ── double-clicks: they answer the question they began on, once ──

const drink = { id: 'drink', header: 'Drink', question: 'Drink?', options: [{ id: 'tea', label: 'Tea' }, { id: 'coffee', label: 'Coffee' }] };
const food = { id: 'food', header: 'Food', question: 'Food?', options: [{ id: 'soup', label: 'Soup' }, { id: 'bread', label: 'Bread' }] };
const asking = (...questions: object[]) => ({ itemId: 'q', revision: 1, body: { kind: 'question', questions } });
const answer = (questionId: string, ...optionIds: string[]) => ({ questionId, optionIds });
let place = 0;

/** A card under a mouse or a finger: presses the choice at one row, as a browser sends them, whichever question shows by then. */
function pointed(t: test.TestContext, asked: object, pointerType: 'mouse' | 'touch' = 'mouse') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const card = draw(asked), at = ++place * 100; // no card's first press is near the one before
  let now = at * 1000;
  const root = () => card.page.root.find((n) => n.type === 'div' && n.props.role === 'group').props;
  const rows = () => card.page.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-question-option');
  const wait = (ms: number) => act(async () => { now += ms; t.mock.timers.tick(ms); });
  const down = (count: number) => {
    const event = { pointerType, detail: pointerType === 'touch' ? 1 : count, timeStamp: now, clientX: at, clientY: at };
    root().onPointerDownCapture?.(event);
    root().onMouseDownCapture?.(event);
    return event;
  };
  const click = (row: number, count: number) => act(async () => {
    const event = down(count);
    root().onClickCapture?.(event);
    if (!rows()[row]!.props.disabled) rows()[row]!.props.onClick(event);
  });
  return { ...card, wait, click,
    /** A press no click follows. */
    lost: () => act(async () => { down(1); }),
    /** That many clicks in a row, so far apart. */
    clicks: async (row: number, times: number, gap: number) => {
      for (let count = 1; count <= times; count += 1) { if (count > 1) await wait(gap); await click(row, count); }
    },
    /** A key on the card itself (the renderer has no nodes: the card's own is null). */
    key: (key: string) => act(async () => { root().onKeyDown({ key, target: null, nativeEvent: { isComposing: false }, preventDefault() {} }); }),
    enter: (row: number) => act(async () => { const event = { detail: 0 }; root().onClickCapture?.(event); rows()[row]!.props.onClick(event); }),
    picked: () => rows().map((n) => n.props['aria-pressed'] as boolean) };
}

for (const pointer of ['mouse', 'touch'] as const) for (const gap of [0, 100, 250, 400]) for (const times of [2, 3]) {
  test(`${times} clicks ${gap} ms apart answer one question once (${pointer})`, async (t) => {
    const card = pointed(t, asking(drink), pointer);
    await card.clicks(0, times, gap);
    await card.wait(1000);
    assert.deepEqual(card.sent, [[answer('drink', 'tea')]]);
  });
  test(`${times} clicks ${gap} ms apart leave the next question alone (${pointer})`, async (t) => {
    for (const multiSelect of [false, true]) {
      const card = pointed(t, asking(drink, { ...food, multiSelect }), pointer);
      await card.clicks(0, times, gap);
      await card.wait(1000);
      assert.deepEqual(card.sent, []);
      assert.deepEqual(card.picked(), [false, false]);
      await card.click(1, 1);
      await card.wait(1000);
      if (multiSelect) await card.press('Submit');
      assert.deepEqual(card.sent, [[answer('drink', 'tea'), answer('food', 'bread')]]);
      t.mock.timers.reset();
    }
  });
}

test('a double tap that iOS sends as two presses and one click still answers', async (t) => {
  const card = pointed(t, asking(drink, food), 'touch');
  await card.lost();
  await card.wait(60);
  await card.click(0, 2);
  await card.wait(1000);
  assert.deepEqual(card.picked(), [false, false], 'the next question');
  await card.click(0, 1);
  await card.wait(1000);
  assert.deepEqual(card.sent, [[answer('drink', 'tea'), answer('food', 'soup')]]);
});

test('a later click takes a pick back, and a double-click puts it back again', async (t) => {
  for (const pointer of ['mouse', 'touch'] as const) {
    const card = pointed(t, asking(drink, food), pointer);
    await card.click(0, 1);
    await card.wait(1000);
    await card.press('Drink');
    await card.click(0, 1);
    assert.deepEqual(card.picked(), [false, false]);
    await card.wait(1000);
    assert.deepEqual(card.picked(), [false, false], 'and stays on its question');
    await card.click(0, 1);
    await card.wait(1000);
    await card.press('Drink');
    await card.clicks(0, 3, 60);
    await card.wait(1000);
    assert.deepEqual(card.picked(), [false, false], 'the next question');
    await card.click(0, 1);
    await card.wait(1000);
    assert.deepEqual(card.sent, [[answer('drink', 'tea'), answer('food', 'soup')]]);
    t.mock.timers.reset();
  }
});

test('where several may be picked, each click still counts', async (t) => {
  for (const pointer of ['mouse', 'touch'] as const) {
    const card = pointed(t, asking({ ...food, multiSelect: true }), pointer);
    await card.clicks(0, 2, 100);
    assert.deepEqual(card.picked(), [false, false]);
    await card.clicks(1, 3, 100);
    assert.deepEqual(card.picked(), [false, true]);
    await card.wait(1000);
    assert.deepEqual(card.sent, []);
    t.mock.timers.reset();
  }
});

test('1 to 9 and Enter on a choice pick and take back each time, also right after a double-click', async (t) => {
  const card = pointed(t, asking(drink, food));
  await card.clicks(0, 2, 250);
  await card.enter(0);
  assert.deepEqual(card.picked(), [true, false]);
  await card.enter(0);
  assert.deepEqual(card.picked(), [false, false]);
  await card.key('1');
  assert.deepEqual(card.picked(), [true, false]);
  await card.key('1');
  assert.deepEqual(card.picked(), [false, false]);
  await card.key('2');
  await card.wait(1000);
  assert.deepEqual(card.sent, [[answer('drink', 'tea'), answer('food', 'bread')]]);
});
