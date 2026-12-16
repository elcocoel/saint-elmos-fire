// Bot item links: in a bot's Home Chat a click on `[title](item:14)`, the way Orca's bots link their
// items, reloaded the whole Fire window: react-markdown's URL rule dropped the `item:` target, the anchor kept an empty
// href, and an empty href is the page's own address. Now the link opens the item through the door's opener (Orca's
// item link), carries no href, and any other link whose target was dropped (an `orca://` one) carries none either.
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { MarkdownView, MarkdownViewHostContext } = await import('@/shared/transcript-widgets/MarkdownView.tsx');
const { NATIVE_CHAT_MARKDOWN_IMAGE_HOST } = await import('../src/orca/components/native-chat/media/images/NativeChatMarkdownImage.tsx');
const { BotItemLinkContext, botItemReferenceNumber } = await import('../src/item-link-context.ts');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const REPLY = 'Next: [Plan the week](item:14). Also [the bot in Orca](orca://bot/abc), [a page](https://example.com) and [zero](item:0).';

// Unmounted after each test, passed or failed, so a failure never leaves the run waiting.
const mounted: TestRenderer.ReactTestRenderer[] = [];
afterEach(() => { for (const renderer of mounted.splice(0)) act(() => renderer.unmount()); });

function render(open: ((number: number) => void) | null) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <BotItemLinkContext.Provider value={open}>
        <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
          <MarkdownView>{REPLY}</MarkdownView>
        </MarkdownViewHostContext.Provider>
      </BotItemLinkContext.Provider>,
    );
  });
  mounted.push(renderer);
  const anchors = renderer.root.findAllByType('a');
  const words = (node: TestRenderer.ReactTestInstance): string =>
    node.children.map((child) => (typeof child === 'string' ? child : words(child))).join('');
  return { renderer, anchors, byWords: (text: string) => anchors.find((a) => words(a) === text) };
}

test('Orca’s reading of an item link target: item:<n> with n from 1', () => {
  assert.equal(botItemReferenceNumber('item:14'), 14);
  assert.equal(botItemReferenceNumber(' item:7 '), 7);
  for (const href of ['item:0', 'item:', 'item:1x', 'items:3', 'https://item:3', '', undefined]) {
    assert.equal(botItemReferenceNumber(href), null, String(href));
  }
});

test('in a bot’s chat an item link opens the item through the door, and never navigates', () => {
  const opened: number[] = [];
  const { byWords } = render((number) => opened.push(number));
  const link = byWords('Plan the week');
  assert.ok(link, 'the item link is drawn as a link');
  assert.equal(link.props.href, undefined, 'no href: nothing to navigate to');
  assert.equal(link.props['data-bot-item-link'], 14);
  let prevented = false;
  act(() => link.props.onClick({ preventDefault: () => { prevented = true; }, stopPropagation: () => {} }));
  assert.deepEqual(opened, [14]);
  assert.ok(prevented, 'the click does nothing else');
  act(() => link.props.onKeyDown({ key: 'Enter', preventDefault: () => {} }));
  assert.deepEqual(opened, [14, 14], 'Enter opens it too (Orca)');
});

test('in a chat that is no bot’s, an item link is plain words (Orca)', () => {
  const { renderer, byWords } = render(null);
  assert.equal(byWords('Plan the week'), undefined);
  assert.match(JSON.stringify(renderer.toJSON()), /Plan the week/);
});

test('a link whose target the URL rule drops (orca://, item:0) has no href, so a click never reloads the page', () => {
  const { byWords, anchors } = render(() => {});
  assert.equal(byWords('the bot in Orca')?.props.href, undefined);
  assert.equal(byWords('zero')?.props.href, undefined);
  assert.equal(byWords('a page')?.props.href, 'https://example.com', 'a web link keeps its address');
  for (const anchor of anchors) assert.notEqual(anchor.props.href, '', 'no anchor points at the page itself');
});
