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
