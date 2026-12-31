// However a picture reaches a chat, a press opens the one large view: a link or a path in the words, a file's card, a
// picture in a page the agent drew. Any other file's card keeps its viewer, and its menu saves the file.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const reactDom = pathToFileURL(`${process.cwd()}/node_modules/react-dom/index.js`).href;
register(
  'data:text/javascript,' +
    encodeURIComponent(
      [
        "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
        `export async function resolve(specifier, context, next) { return specifier === 'react-dom' ? { url: 'data:text/javascript,' + encodeURIComponent("import RD from '${reactDom}'; export const createPortal = (children) => children; export const flushSync = RD.flushSync; export default { ...RD, createPortal };"), shortCircuit: true } : next(specifier, context); }`,
      ].join('\n'),
    ),
);
const scope = globalThis as Record<string, unknown>;
scope.IS_REACT_ACT_ENVIRONMENT = true;
const saved: { href: string; download: string }[] = [];
scope.window ??= { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
scope.document ??= { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null,
  createElement: () => { const link = { href: '', download: '', click() { saved.push({ href: link.href, download: link.download }); } }; return link; } };

const { MarkdownView, MarkdownViewHostContext } = await import('@/shared/transcript-widgets/MarkdownView.tsx');
const { NATIVE_CHAT_MARKDOWN_IMAGE_HOST } = await import('../src/orca/components/native-chat/media/images/NativeChatMarkdownImage.tsx');
const { NativeChatScopeContext, NativeChatTextAttachmentOpener, NativeChatTextAttachments } = await import('../src/orca/components/native-chat/media/text/NativeChatTextAttachments.tsx');
const { FileOpenContext } = await import('../src/file-open-context.ts');
const { PopupMenu } = await import('@elmo/ui/PopupMenu.tsx');
const { isPicturePath } = await import('../src/orca/shared/native-chat-text-attachment-references.ts');
const { pagePicture } = await import('../src/orca/components/native-chat/media/visuals/visual-document.ts');

const CHAT = 'codex_00000000_0000_0000_0000_00000000pics';

/** What a press opened: `large` the large view (the chat's own preview), `beside` the file view next to the chat. */
function draw(children: React.ReactNode, beside: boolean) {
  const opened: string[] = [];
  const notices: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  const createNodeMock = () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false, closest: () => null, focus() {}, style: {} });
  act(() => {
    renderer = TestRenderer.create(
      <FileOpenContext.Provider value={beside ? (request) => opened.push(`beside:${request.path}`) : null}>
        <NativeChatScopeContext.Provider value={{ sessionId: CHAT, onNotice: (text) => notices.push(text) }}>
          <NativeChatTextAttachmentOpener.Provider value={(path) => opened.push(`large:${path}`)}>
            <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>{children}</MarkdownViewHostContext.Provider>
          </NativeChatTextAttachmentOpener.Provider>
        </NativeChatScopeContext.Provider>
      </FileOpenContext.Provider>,
      { createNodeMock },
    );
  });
  return { root: renderer.root, opened, notices };
}
const engine = (async (url: string) => {
  const path = new URL(String(url), 'http://127.0.0.1').searchParams.get('path')!;
  return new Response(JSON.stringify({ ok: true, path, exists: true, directory: false, inWorkspace: true, readable: true, outcome: 'opened' }), { status: 200 });
}) as typeof fetch;
const press = { metaKey: false, ctrlKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {} };

test('a link and a path to a picture open large, with or without a viewer beside the chat; another file opens as before', async (t) => {
  t.mock.method(globalThis, 'fetch', engine);
  for (const beside of [true, false]) {
    const { root, opened } = draw(<MarkdownView>{'[the shot](/work/out/shot.png) and [notes](/work/notes.md)'}</MarkdownView>, beside);
    const links = root.findAllByType('a');
    for (const link of links) {
      await act(async () => { link.props.onClick(press); await new Promise((done) => setTimeout(done, 5)); });
    }
    assert.deepEqual(opened, ['large:/work/out/shot.png', ...(beside ? ['beside:/work/notes.md'] : [])]);
  }
});

test("a picture's card opens large; a file's menu is Open, Copy location, Save file, and Save file saves it under its name", async (t) => {
  t.mock.method(globalThis, 'fetch', engine);
  const files = ['/work/out/shot.png', '/work/tide times.pdf'];
  const { root, opened, notices } = draw(<NativeChatTextAttachments content="" files={files} sessionId={CHAT} />, true);
  for (const card of root.findAll((n) => n.props.className === 'fm-file-card-open')) act(() => card.props.onClick(press));
  assert.deepEqual(opened, ['large:/work/out/shot.png', 'beside:/work/tide times.pdf']);
  const card = root.findAll((n) => n.props.className === 'fm-file-card')[1]!;
  act(() => card.props.onContextMenu({ ...press, clientX: 5, clientY: 5, currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) } }));
  const items = root.findByType(PopupMenu as never).props.items as { label: string; action: () => void }[];
  assert.deepEqual(items.map((item) => item.label), ['Open', 'Copy location', 'Save file']);
  await act(async () => { items[2]!.action(); await new Promise((done) => setTimeout(done, 5)); });
  assert.deepEqual(saved.splice(0).map((file) => file.download), ['tide times.pdf']);
  assert.deepEqual(notices, []);
});

test('saving asks the engine first, then keeps the file under its own name; a refusal is said', async () => {
  const { saveChatFile } = await import('@elmo/orca-client/attachments-api.ts');
  assert.equal(await saveChatFile(CHAT, '/work/tide times.pdf', 'tide times.pdf', engine), null);
  assert.deepEqual(saved, [{ href: `/api/chats/${CHAT}/files/raw?path=%2Fwork%2Ftide%20times.pdf&save=1`, download: 'tide times.pdf' }]);
  const gone = (async () => new Response(JSON.stringify({ ok: false, error: 'No such file' }), { status: 404 })) as typeof fetch;
  assert.equal(await saveChatFile(CHAT, '/work/x.pdf', 'x.pdf', gone), 'No such file');
  assert.equal(saved.length, 1);
});

test('what counts as a picture, and which pictures of a drawn page open', () => {
  assert.deepEqual(['/a/b.PNG', 'C:\\shots\\b.jpg', '/a/png', '/a/.png', '/a/b.pdf'].map(isPicturePath), [true, true, false, false, false]);
  assert.equal(pagePicture('data:image/png;base64,YWJj'), 'data:image/png;base64,YWJj');
  assert.equal(pagePicture('https://example.test/a.png'), null);
  assert.equal(pagePicture(undefined), null);
});
