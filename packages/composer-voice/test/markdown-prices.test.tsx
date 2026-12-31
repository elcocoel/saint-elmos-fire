// Prices are not math: with single-dollar math on, a reply saying "It cost $5 and then $10 more." drew
// "5 and then" as an italic formula (KaTeX), and the read-along highlight could not find that sentence. A formula that
// starts with a digit is put back as the text it was written as; real formulas stay math.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { MarkdownView } = await import('../lift/src/shared/transcript-widgets/MarkdownView.tsx');
const { parseBlocks } = await import('../src/markdown-blocks.ts');

const draw = (markdown: string) => renderToStaticMarkup(<MarkdownView>{markdown}</MarkdownView>);
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'");

test('two prices on one line are text', () => {
  const html = draw('It cost $5 and then $10 more. The fee is $2.50 a month.');
  assert.ok(!html.includes('katex'), 'drawn as a formula');
  assert.equal(text(html), 'It cost $5 and then $10 more. The fee is $2.50 a month.');
});

test('prices in a list item and in bold are text too', () => {
  const html = draw('1. Between $20 and $30, **$5 or $6** each.');
  assert.ok(!html.includes('katex'), 'drawn as a formula');
  assert.match(text(html), /Between \$20 and \$30, \$5 or \$6 each\./);
});

test('a formula is still math', () => {
  assert.ok(draw('The area is $x^2$ here.').includes('katex'));
  assert.ok(draw('$$\n5 + 5\n$$').includes('katex'), 'display math stays math, whatever it starts with');
});

test('a price in code stays as written', () => {
  assert.equal(text(draw('Run `echo $5 and $10`.')), 'Run echo $5 and $10.');
});

test('a command between two dollar signs is text', () => {
  for (const said of [
    'RUN for i in $(seq 1 30); do echo "Building part $i"; sleep 0.4; done',
    'Set $HOME and then $PATH.',
    'It is $a$5 long.',
  ]) {
    const html = draw(said);
    assert.ok(!html.includes('katex'), said);
    assert.equal(text(html).replace(/&quot;/g, '"'), said);
  }
});

test('a formula beside a command or a price is still math', () => {
  for (const said of ['Set $HOME, then $x^2$ grows.', 'For $5 you get $x + y$.', 'It is $x^2$, $a + b$ and $$c$$.', 'Over $a +\nb$ lines.']) {
    assert.ok(draw(said).includes('katex'), said);
  }
  assert.equal(draw('It is $x^2$, $a + b$ and $$c$$.').split('class="katex"').length - 1, 3);
});

test('a growing message reads dollars the same way', () => {
  const { children } = parseBlocks('echo $a; echo $b and $x^2$');
  assert.deepEqual((children[0] as { children: { type: string }[] }).children.map((node) => node.type), ['text', 'inlineMath']);
});
