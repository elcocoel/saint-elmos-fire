// Which pictures are links (src/web-pictures.ts): the ones another computer would be asked for. The browser's own proof,
// with every form a message can carry, is apps/fire/tests/e2e/web_pictures_e2e.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { WEB_PICTURE_HOST, webPicture } = await import('../src/web-pictures.ts');
const { MarkdownView, MarkdownViewHostContext } = await import('@/shared/transcript-widgets/MarkdownView.tsx');
const { NATIVE_CHAT_MARKDOWN_IMAGE_HOST } = await import('../src/orca/components/native-chat/media/images/NativeChatMarkdownImage.tsx');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const PAGE = 'http://127.0.0.1:8848/';
const PHONE = 'https://192.168.1.20:8850/'; // the same page, on the phone
type Host = React.ContextType<typeof MarkdownViewHostContext>;

const draw = (host: Host, text: string) => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(<MarkdownViewHostContext.Provider value={host}><MarkdownView>{text}</MarkdownView></MarkdownViewHostContext.Provider>);
  });
  return {
    links: view.root.findAllByType('a').map((a) => [a.props.href, a.children.join('')]),
    imgs: view.root.findAllByType('img').map((img) => img.props.src),
  };
};

test('a picture on another computer names its site, and its address as a link', () => {
  for (const [source, site, href] of [
    ['https://example.com/x.png?chat=words', 'example.com', 'https://example.com/x.png?chat=words'],
    ['HTTP://Example.com/x.png', 'example.com', 'http://example.com/x.png'],
    ['  https://example.com/x.png', 'example.com', 'https://example.com/x.png'],
    ['//example.com/x.png', 'example.com', 'http://example.com/x.png'],
    ['/\\example.com/x.png', 'example.com', 'http://example.com/x.png'],
    ['http://localhost@example.com/x.png', 'example.com', 'http://localhost@example.com/x.png'],
    ['http://127.0.0.1.example.com/x.png', '127.0.0.1.example.com', 'http://127.0.0.1.example.com/x.png'],
    ['http://192.168.1.9/x.png', '192.168.1.9', 'http://192.168.1.9/x.png'],
    ['http://0.0.0.0/x.png', '0.0.0.0', 'http://0.0.0.0/x.png'],
    ['file://example.com/share/x.png', 'example.com', 'file://example.com/share/x.png'],
    ['%5C%5Cexample.com%5Cshare%5Cx.png', 'example.com', '%5C%5Cexample.com%5Cshare%5Cx.png'],
    ['https://[not an address/x.png', 'https://[not an address/x.png', 'https://[not an address/x.png'],
  ] as const) {
    const picture = webPicture(source, PAGE);
    assert.deepEqual([picture?.site, picture?.href], [site, href], source);
  }
});

test('a picture on this machine is none', () => {
  for (const source of [
    '/tmp/a.png', 'docs/shot.png', '~/Pictures/a.png', 'file:///tmp/a.png', 'file://localhost/tmp/a.png', 'C:/shots/a.png',
    'data:image/png;base64,AAAA', 'blob:http://127.0.0.1:8848/1', 'http://localhost:3000/a.png', 'http://127.0.0.1:8848/a.png',
    'http://[::1]:3000/a.png', '', null, undefined,
  ]) assert.equal(webPicture(source, PAGE), null, String(source));
  assert.equal(webPicture('https://192.168.1.20:8850/a.png', PHONE), null);
  assert.equal(webPicture('https://192.168.1.21/a.png', PHONE)?.site, '192.168.1.21');
});

const WORDS = '![a chart](https://example.com/a.png) ![](https://example.com/b.png "Its title") ![](https://example.com/c.png) ![here](/tmp/c.png)';

test('the link’s words: the picture’s own, its title, else its site; a local picture stays a picture', () => {
  const links = [['https://example.com/a.png', 'a chart'], ['https://example.com/b.png', 'Its title'], ['https://example.com/c.png', 'example.com']];
  assert.deepEqual(draw(NATIVE_CHAT_MARKDOWN_IMAGE_HOST, WORDS).links, links);
  assert.deepEqual(draw(WEB_PICTURE_HOST, WORDS), { links, imgs: ['/tmp/c.png'] }); // a closed chat's preview
});

test('a picture inside a link is that link’s words', () => {
  for (const host of [NATIVE_CHAT_MARKDOWN_IMAGE_HOST, WEB_PICTURE_HOST]) {
    assert.deepEqual(draw(host, '[![a chart](https://example.com/a.png)](https://example.org/page)'),
      { links: [['https://example.org/page', 'a chart']], imgs: [] });
  }
});

test('a web picture’s link is drawn as any other link of the chat', () => {
  const drawn = (text: string) => {
    let view!: TestRenderer.ReactTestRenderer;
    act(() => { view = TestRenderer.create(<MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}><MarkdownView>{text}</MarkdownView></MarkdownViewHostContext.Provider>); });
    return JSON.stringify(view.toJSON());
  };
  assert.equal(drawn('See ![a chart](https://example.com/a.png).'), drawn('See [a chart](https://example.com/a.png).'));
});
