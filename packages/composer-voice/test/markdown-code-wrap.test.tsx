// Wrap: a code block's header has a Wrap toggle beside Copy. Each block keeps its own choice; until one is made
// a phone (html[data-phone]) draws the block wrapped and a wider screen lets its long lines scroll in the block's box.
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

const html = renderToStaticMarkup(<MarkdownView>{'```ts\nconst a = 1;\n```'}</MarkdownView>);
const pre = (/<pre class="([^"]*)"/.exec(html)?.[1] ?? '').replaceAll('&amp;', '&');

test('a code block has Wrap beside Copy', () => {
  assert.match(html, /<button[^>]*>Wrap<\/button><button[^>]*>Copy<\/button>/);
});

test('until it is chosen, the screen decides: a phone wraps, a wider screen scrolls', () => {
  assert.ok(pre.split(' ').includes('overflow-x-auto'), pre);
  assert.ok(pre.includes('[html[data-phone]_&]:whitespace-pre-wrap'), pre);
  assert.ok(!pre.split(' ').includes('whitespace-pre-wrap'), 'wrapped on every screen');
  assert.ok(!/aria-pressed/.test(html), 'a choice before one was made');
});
