// What an answer's Markdown can hold beyond words: a table's sides, a note, a diagram.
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
const { MarkdownView, MarkdownViewHostContext } = await import('../lift/src/shared/transcript-widgets/MarkdownView.tsx');
const draw = (markdown: string) => renderToStaticMarkup(<MarkdownView>{markdown}</MarkdownView>);

test('a table keeps left, centre and right, in its heads and its cells', () => {
  const sides = [...draw('| a | b | c | d |\n| :-- | :-: | --: | --- |\n| 1 | 2 | 3 | 4 |').matchAll(/<t[hd]\b([^>]*)>/g)]
    .map(([, attributes]) => /text-align:(\w+)/.exec(attributes)?.[1] ?? null);
  assert.deepEqual(sides, ['left', 'center', 'right', null, 'left', 'center', 'right', null]);
});

test('a note is a quote with its word and an icon; anything else in a quote stays as written', () => {
  for (const word of ['Note', 'Tip', 'Important', 'Warning', 'Caution']) {
    const html = draw(`> [!${word.toUpperCase()}]\n> The hose is **too** short.`);
    assert.match(html, new RegExp(`^<blockquote[^>]*><p[^>]*><svg.*?</svg>${word}</p>\\s*<p[^>]*>The hose is <strong`), word);
    assert.doesNotMatch(html, /\[!/);
  }
  assert.match(draw('> [!TIP]  \n> **Bold** first.'), /<\/svg>Tip<\/p>\s*<p[^>]*><strong/);
  assert.match(draw('> [!NOTE]\n>\n> - one'), /<\/svg>Note<\/p>\s*<ul/);
  for (const raw of ['> [!WARNING] with words beside it', '> [!OTHER]\n> words', '> [!NOTE]**x**', '[!NOTE]\nno quote']) assert.match(draw(raw), /\[!/);
});

test('a mermaid block is the host’s to draw, from its source; without one, and for any other code, it is code', () => {
  const diagram = ({ source }: { source: string }) => <i>{`drawn ${source.trim()}`}</i>;
  const hosted = (markdown: string) => renderToStaticMarkup(
    <MarkdownViewHostContext.Provider value={{ diagram }}><MarkdownView>{markdown}</MarkdownView></MarkdownViewHostContext.Provider>);
  const fence = '```mermaid\nflowchart LR\n```';
  assert.equal(hosted(fence), '<i>drawn flowchart LR</i>'); // nothing around it, no bar
  assert.match(draw(fence), /<pre[^>]*><code[^>]*>flowchart LR/);
  assert.match(hosted('```ts\nflowchart\n```'), /<pre/);
});
