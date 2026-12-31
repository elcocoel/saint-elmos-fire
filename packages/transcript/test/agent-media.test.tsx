// Agent-side media, Orca's way (stablyai/orca @ ccd4592). The images a tool run's reads showed the agent
// draw as Orca's strip over the run's line (native-chat-tool-viewed-images.ts, NativeChatToolRun.tsx); a markdown
// image in the transcript's markdown is Orca's inline image with the viewer (NativeChatMarkdownImage.tsx), through Fire's
// MarkdownView host hook, read through the engine's image route for this chat. Without the hook, MarkdownView is Fire's.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';
import { toolCallFromItem, type OrcaToolCall } from '../src/orca/shared/native-chat-tool-run.ts';
import { isRasterImagePath, nativeChatToolRunViewedImages } from '../src/orca/shared/native-chat-tool-viewed-images.ts';
import { routeNativeChatHref } from '../src/orca/shared/native-chat-href-routing.ts';

// MarkdownView and the pane import stylesheets; ESM has no CSS, so they load as empty modules here.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { MarkdownView, MarkdownViewHostContext } = await import('@/shared/transcript-widgets/MarkdownView.tsx');
const { OrcaToolRun } = await import('../src/orca/components/native-chat/OrcaToolRun.tsx');
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript.tsx');
const { NATIVE_CHAT_MARKDOWN_IMAGE_HOST, NativeChatMarkdownImageOwnerContext } = await import(
  '../src/orca/components/native-chat/media/images/NativeChatMarkdownImage.tsx'
);

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const CHAT = 'claude_00000000_0000_0000_0000_0000000000a8';
const EP = `http://127.0.0.1:8848/runtime-doors/${CHAT}`;
const route = (path: string) => `/api/chats/${CHAT}/image?path=${encodeURIComponent(path)}`;
const OWNER = { localImageSrc: route };
const seenAt = new Map<string, string>();
const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
const player = { addEventListener() {}, removeEventListener() {}, removeAttribute() {}, pause() {}, load() {}, duration: NaN };
const NODES = {
  createNodeMock: (element: { type: unknown }) =>
    element.type === 'section' ? section : element.type === 'video' ? player : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, width: 0, height: 0 }) },
};

let sequence = 0;
function tool(name: string, input: unknown, state = 'completed', extra: Record<string, unknown> = {}): ItemView {
  sequence += 1;
  return {
    itemId: `tool-${sequence}`, sequence, kind: 'tool-call', turnItemId: 'turn-1',
    tool: { name, state },
    orca: { turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body: { kind: 'tool-call', name, callId: `c-${sequence}`, input: JSON.stringify(input), state, outputChars: state === 'running' ? null : 40, ...extra } },
  } as ItemView;
}
function message(role: string, text: string): ItemView {
  sequence += 1;
  return { itemId: `msg-${sequence}`, sequence, kind: 'message', role, text, turnItemId: 'turn-1',
    orca: { turnScope: { kind: 'turn', turnItemId: 'turn-1' }, body: { kind: 'message', role, blocks: [{ type: 'text', text }] } } } as ItemView;
}
const calls = (...items: ItemView[]): OrcaToolCall[] => items.map((item) => toolCallFromItem(item)!);
const render = (element: React.ReactElement) => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(element, NODES);
  });
  return renderer;
};
const imgs = (root: TestRenderer.ReactTestInstance) => root.findAll((n) => n.type === 'img').map((n) => String(n.props.src));
const labels = (root: TestRenderer.ReactTestInstance) => root.findAll((n) => n.type === 'button' && /^View image/.test(String(n.props['aria-label']))).map((n) => String(n.props['aria-label']));

// ── what a run's reads showed the agent ─────────────────────────────────────

test('a finished read of a raster image is an image the agent saw; shell reads, SVGs, text and relative paths are not', () => {
  const seen = calls(
    tool('Read', { file_path: '/tmp/a8/square.png' }),
    tool('Read', { file_path: '/tmp/a8/Photo.JPG' }),
    tool('Read', { file_path: '/tmp/a8/square.png' }), // read twice, shown once
    tool('Read', { file_path: '/tmp/a8/logo.svg' }),
    tool('Read', { file_path: '/tmp/a8/notes.txt' }),
    tool('Read', { file_path: 'square.png' }),
    tool('Bash', { command: 'cat /tmp/a8/square.png' }),
    tool('exec_command', { cmd: 'sed -n 1p /tmp/a8/other.png' }),
  );
  assert.deepEqual(nativeChatToolRunViewedImages(seen), [
    { type: 'image-ref', path: '/tmp/a8/square.png' },
    { type: 'image-ref', path: '/tmp/a8/Photo.JPG' },
  ]);
  // Only a read that finished without error showed it.
  assert.deepEqual(nativeChatToolRunViewedImages(calls(tool('Read', { file_path: '/tmp/a8/r.png' }, 'running'))), []);
  assert.deepEqual(nativeChatToolRunViewedImages(calls(tool('Read', { file_path: '/tmp/a8/f.png' }, 'failed'))), []);
  assert.deepEqual(nativeChatToolRunViewedImages([]), []);
  assert.deepEqual(['.png', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg', '.avif', '.pdf'].map((ext) => isRasterImagePath(`/x/y${ext}`)),
    [true, true, true, true, true, true, false, false, false]);
});

test('the pictures an app’s call gave back are images the agent saw, in place of the path it read', () => {
  const blocks = [{ type: 'image-ref', path: '/store/1/shot.png' }, { type: 'image-ref', path: '/store/2/shot.jpg' }, { type: 'text', text: 'x' }];
  assert.deepEqual(nativeChatToolRunViewedImages(calls(
    tool('Read', { file_path: '/tmp/a8/square.png' }, 'completed', { blocks: blocks.slice(0, 1) }),
    tool('take_picture', {}, 'completed', { blocks }),
    tool('Read', { file_path: '/tmp/a8/other.png' }),
  )), [
    { type: 'image-ref', path: '/store/1/shot.png' },
    { type: 'image-ref', path: '/store/2/shot.jpg' },
    { type: 'image-ref', path: '/tmp/a8/other.png' },
  ]);
});

test('OrcaToolRun draws the images over its header while collapsed, through the host; without the host, none', () => {
  const items = [tool('Read', { file_path: '/tmp/a8/square.png' }), tool('Read', { file_path: '/tmp/a8/notes.txt' })];
  let seenImages: unknown = null;
  const run = render(
    <OrcaToolRun items={items} renderViewedImages={(images) => { seenImages = images; return <div data-run-images="">{images.length}</div>; }} />,
  );
  assert.deepEqual(seenImages, [{ type: 'image-ref', path: '/tmp/a8/square.png' }]);
  const box = run.toJSON() as TestRenderer.ReactTestRendererJSON;
  const order = (box.children ?? []).map((child) => (typeof child === 'string' ? child : child.props['data-run-images'] !== undefined ? 'images' : child.props.className));
  assert.deepEqual(order, ['fm-tool-run-shown', 'fm-tool-run-head']); // collapsed: what it shows, then its line; no members
  const shown = run.root.find((n) => n.type === 'div' && n.props.className === 'fm-tool-run-shown');
  assert.equal(shown.findAll((n) => n.type === 'div' && n.props['data-run-images'] !== undefined).length, 1);
  let called = false;
  render(<OrcaToolRun items={[tool('Read', { file_path: '/tmp/a8/notes.txt' })]} renderViewedImages={() => { called = true; return null; }} />);
  assert.equal(called, false);
  const plain = render(<OrcaToolRun items={items} />);
  assert.equal(plain.root.findAll((n) => n.props['data-run-images'] !== undefined).length, 0);
});

// ── what a markdown image's source means (Orca's href routing) ─────────────

test('Orca’s routing: query and fragment off, %XX decoded; file: URLs read; web, data and fragments are not files', () => {
  assert.deepEqual(routeNativeChatHref('/tmp/a%20b.png?raw=1#L3'), { kind: 'file', pathText: '/tmp/a b.png', line: 3 });
  assert.deepEqual(routeNativeChatHref('file:///p%20q/r.png'), { kind: 'file', pathText: '/p q/r.png', line: null });
  assert.deepEqual(routeNativeChatHref('docs/shot.png'), { kind: 'file', pathText: 'docs/shot.png', line: null });
  assert.deepEqual(routeNativeChatHref('~/Pictures/a%20b.png'), { kind: 'file', pathText: '~/Pictures/a b.png', line: null });
  assert.deepEqual(routeNativeChatHref('README.md:5'), { kind: 'file', pathText: 'README.md:5', line: null });
  assert.deepEqual(routeNativeChatHref('https://example.com/x.png'), { kind: 'web', url: 'https://example.com/x.png' });
  assert.deepEqual(routeNativeChatHref('data:image/png;base64,AAAA'), { kind: 'none' });
  assert.deepEqual(routeNativeChatHref('#top'), { kind: 'none' });
  assert.deepEqual(routeNativeChatHref('  '), { kind: 'none' });
});

test('a numbered list goes on with the number the app wrote, whole or while it grows', () => {
  const words = '1. One\n2. Two\n\n```\ncode\n```\n\n3. Three\n4. Four';
  for (const growing of [false, true]) {
    const view = render(<MarkdownView growing={growing}>{words}</MarkdownView>);
    assert.deepEqual(view.root.findAllByType('ol').map((list) => list.props.start), [undefined, 3]);
  }
});

// ── the MarkdownView hook ──────────────────────────────────────────────────

const REPLY = [
  'An absolute one ![square](/tmp/a8/square.png), a relative one ![](docs/shots/chart.png),',
  'one from home ![home](~/Pictures/a%20b.png), a file URL ![url](file:///tmp/a8/my%20shot.png),',
  'a spaced one ![spaced](</tmp/a8/two words.png>) and a web one ![web](https://example.com/x.png).',
].join(' ');

test('without a host MarkdownView is Fire’s: a null host draws byte-for-byte the same', () => {
  const md = '# Title\n\nSome *words*, a [link](https://example.com) and ![pic](/tmp/a8/square.png).\n\n```ts\nconst x = 1;\n```';
  const fire = render(<MarkdownView>{md}</MarkdownView>).toJSON();
  const nullHost = render(<MarkdownViewHostContext.Provider value={null}><MarkdownView>{md}</MarkdownView></MarkdownViewHostContext.Provider>).toJSON();
  assert.equal(JSON.stringify(nullHost), JSON.stringify(fire));
  // Fire's own image is the plain element react-markdown makes.
  const plain = render(<MarkdownView>{md}</MarkdownView>);
  assert.deepEqual(imgs(plain.root), ['/tmp/a8/square.png']);
});

test('with the transcript’s host, each markdown image is Orca’s: a "View image" button drawing it through the engine', () => {
  const view = render(
    <NativeChatMarkdownImageOwnerContext.Provider value={OWNER}>
      <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
        <MarkdownView>{REPLY}</MarkdownView>
      </MarkdownViewHostContext.Provider>
    </NativeChatMarkdownImageOwnerContext.Provider>,
  );
  assert.deepEqual(labels(view.root), [
    'View image: square', 'View image: chart.png', 'View image: home', 'View image: url', 'View image: spaced',
  ]);
  assert.deepEqual(imgs(view.root), [
    route('/tmp/a8/square.png'),
    route('docs/shots/chart.png'),     // relative: the engine resolves it against the chat's workspace
    route('~/Pictures/a b.png'),
    route('/tmp/a8/my shot.png'),      // file: kept for images (react-markdown's default rule would drop it)
    route('/tmp/a8/two words.png'),
  ]);
  // a web image is the chat's own link, never loaded
  assert.deepEqual(view.root.findAllByType('a').map((a) => [a.props.href, a.children.join('')]), [['https://example.com/x.png', 'web']]);
  const button = view.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'View image: square');
  assert.equal(button.props.className, 'fm-md-image');
  assert.equal(button.findByType('img').props.className, 'fm-md-image-img fm-shown');
  // A modified click is the file link's: it leaves the viewer closed.
  let prevented = false;
  act(() => button.props.onClick({ metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, stopPropagation() {}, preventDefault() { prevented = true; } }));
  assert.equal(prevented, true);
  assert.equal(view.root.findAll((n) => n.props.open === true).length, 0);
});

test('a failed image shows its title; without an owner a local image is only its title; a web image is a link', () => {
  const view = render(
    <NativeChatMarkdownImageOwnerContext.Provider value={OWNER}>
      <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
        <MarkdownView>{'![square](/tmp/a8/square.png)'}</MarkdownView>
      </MarkdownViewHostContext.Provider>
    </NativeChatMarkdownImageOwnerContext.Provider>,
  );
  act(() => view.root.findByType('img').props.onError());
  assert.equal(view.root.findAll((n) => n.type === 'img').length, 0);
  assert.equal(view.root.findByProps({ className: 'fm-md-image-label' }).children.join(''), 'square');
  const ownerless = render(
    <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
      <MarkdownView>{'![](/tmp/a8/square.png) ![web](https://example.com/x.png)'}</MarkdownView>
    </MarkdownViewHostContext.Provider>,
  );
  assert.deepEqual(imgs(ownerless.root), []);
  assert.deepEqual(labels(ownerless.root), ['View image: square.png']);
  assert.equal(ownerless.root.findByType('a').props.href, 'https://example.com/x.png');
});

test('a video in the words plays in Fire’s player, read through the chat; one it can’t play, and one from the web, is a link', () => {
  const owner = { ...OWNER, localVideoSrc: (path: string) => `/raw?path=${path}` };
  const view = render(
    <NativeChatMarkdownImageOwnerContext.Provider value={owner}>
      <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
        <MarkdownView>{'![Walk](/tmp/a8/walk.MP4) ![](http://localhost:3000/b.webm?v=1) ![web](https://example.com/x.mp4) [file](/tmp/a8/walk.mp4)'}</MarkdownView>
      </MarkdownViewHostContext.Provider>
    </NativeChatMarkdownImageOwnerContext.Provider>,
  );
  const players = () => view.root.findAllByType('video').map((n) => [n.props.src, n.props['aria-label']]);
  const links = () => view.root.findAllByType('a').map((n) => n.children.join(''));
  assert.deepEqual(players(), [['/raw?path=/tmp/a8/walk.MP4#t=0.001', 'Walk'], ['http://localhost:3000/b.webm?v=1#t=0.001', 'b.webm']]);
  assert.deepEqual(links(), ['web', 'file']);
  act(() => view.root.findAllByType('video')[0].props.onError());
  assert.equal(players().length, 1);
  assert.deepEqual(links(), ['Walk', 'web', 'file']);
});

test('the hook carries F3’s shape: a host’s plugins run after Fire’s, its components go over Fire’s, the caller’s link rules still win', () => {
  const tagParagraphs = () => (tree: { children?: unknown[] }) => {
    const visit = (node: { type?: string; tagName?: string; properties?: Record<string, unknown>; children?: unknown[] }) => {
      if (node.type === 'element' && node.tagName === 'p') node.properties = { ...node.properties, dataHost: 'yes' };
      for (const child of node.children ?? []) visit(child as typeof node);
    };
    visit(tree as Parameters<typeof visit>[0]);
  };
  const host = { rehypePlugins: [tagParagraphs], components: { a: ({ children }: { children?: React.ReactNode }) => <span data-host-link="">{children}</span> } };
  const view = render(
    <MarkdownViewHostContext.Provider value={host}>
      <MarkdownView>{'See [x](https://example.com).'}</MarkdownView>
    </MarkdownViewHostContext.Provider>,
  );
  assert.equal(view.root.findAll((n) => n.props['data-host-link'] === '').length, 1);
  const own = render(
    <MarkdownViewHostContext.Provider value={host}>
      <MarkdownView resolveLink={(href) => `${href}#resolved`}>{'See [x](https://example.com).'}</MarkdownView>
    </MarkdownViewHostContext.Provider>,
  );
  assert.equal(own.root.findAll((n) => n.props['data-host-link'] === '').length, 0);
  assert.equal(own.root.findByType('a').props.href, 'https://example.com#resolved');
});

// ── in the pane ────────────────────────────────────────────────────────────

test('in the pane: an agent reply’s markdown image and a read’s image both draw, read through this chat’s route', () => {
  const items = [
    message('user', 'what colour is /tmp/a8/square.png'),
    tool('Read', { file_path: '/tmp/a8/square.png' }),
    message('assistant', 'It is blue: ![square](/tmp/a8/square.png)'),
  ];
  const turns = orcaTranscript(items, EP, { working: false, seenAt });
  const pane = render(
    <OrcaTranscriptPane turns={turns} items={items} chatId={CHAT} labelFor={(e) => e} runtimeBySpeaker={{}} notices={[]}
      progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey="a8" />,
  );
  const runStrip = pane.root.findAll((n) => n.props['data-image-strip'] === '');
  assert.equal(runStrip.length, 1);
  assert.equal(runStrip[0]!.props.className, 'fm-media-strip fm-media-strip-run');
  assert.ok(pane.root.findAll((n) => n.props.className === 'fm-md-image').length >= 1);
  assert.ok(imgs(pane.root).every((src) => src === route('/tmp/a8/square.png')));
  assert.ok(imgs(pane.root).length >= 2);
});
