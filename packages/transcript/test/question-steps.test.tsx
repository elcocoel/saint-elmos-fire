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
