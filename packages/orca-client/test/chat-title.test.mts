import assert from 'node:assert/strict';
import test from 'node:test';
import { chatTitleText } from '../src/chat-title';

test('chat titles render inline Markdown as text while dropping link destinations', () => {
  assert.equal(chatTitleText('**Review** [the notes](https://example.test) for `agent.run`'), 'Review the notes for agent.run');
});

test('chat titles preserve literal punctuation and readable list text', () => {
  assert.equal(chatTitleText('R&D: x_y + a * b'), 'R&D: x_y + a * b');
  assert.equal(chatTitleText('# Review\n\n- Draft\n- Final'), 'Review Draft Final');
  assert.equal(chatTitleText('![diagram](test.png) and <b>notes</b>'), 'diagram and notes');
});

test('a title is parsed once per text and answers the same afterwards (the panel asks on every tree)', () => {
  const titles = ['**Review** [the notes](https://example.test) for `agent.run`', 'R&D: x_y + a * b', '# Review\n\n- Draft\n- Final',
    '![diagram](test.png) and <b>notes</b>', '~~old~~ new', ''];
  const first = titles.map(chatTitleText);
  assert.deepEqual(first, ['Review the notes for agent.run', 'R&D: x_y + a * b', 'Review Draft Final', 'diagram and notes', 'old new', '']);
  const started = performance.now();
  for (let round = 0; round < 1000; round++) assert.deepEqual(titles.map(chatTitleText), first);
  assert.ok(performance.now() - started < 500, 'a thousand rounds of kept titles are no parse');
  for (let index = 0; index < 2500; index++) chatTitleText(`title ${index} **bold**`);
  assert.equal(chatTitleText('title 3 **bold**'), 'title 3 bold', 'an old title past the limit is parsed again, the same');
});
