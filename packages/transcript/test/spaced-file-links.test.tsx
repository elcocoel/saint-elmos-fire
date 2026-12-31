// Links and pictures whose address is a file path Markdown reads otherwise: a space in it (it showed as raw text), a
// Windows path (a link with no address), a `#` in a folder's name (a link to a file that isn't there). The rules are
// Orca's (src/orca/shared/*file-dest*, remark-windows-paths.ts); what stays text and what is refused is held here too.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';
import { nativeChatFileLinkTarget, routeNativeChatHref } from '../src/orca/shared/native-chat-href-routing.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { MarkdownView, MarkdownViewHostContext } = await import('@/shared/transcript-widgets/MarkdownView.tsx');
const { NATIVE_CHAT_MARKDOWN_IMAGE_HOST, NativeChatMarkdownImage } = await import('../src/orca/components/native-chat/media/images/NativeChatMarkdownImage.tsx');
const { NativeChatFileLinkExistenceProvider, NativeChatFilePathLinks } = await import('../src/orca/components/native-chat/links/NativeChatFilePathLinks.tsx');
const { WEB_PICTURE_HOST } = await import('../src/web-pictures.ts');
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript.tsx');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const message = (text: string, growing = false) => (
  <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
    <NativeChatFileLinkExistenceProvider sessionId="chat">
      <NativeChatFilePathLinks streaming={growing}><MarkdownView growing={growing}>{text}</MarkdownView></NativeChatFilePathLinks>
    </NativeChatFileLinkExistenceProvider>
  </MarkdownViewHostContext.Provider>
);
const render = (element: React.ReactElement) => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(element); });
  return view;
};
const words = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(words).join(''));

/** What a message draws: each link's file (`path:line`) or address, each picture's file, and its words. */
function drawn(text: string, wrap = message) {
  const { root } = render(wrap(text));
  return {
    links: root.findAllByType('a').map((a) => a.props['data-native-chat-file-link'] ?? a.props.href),
    pictures: root.findAllByType(NativeChatMarkdownImage).map((img) => { const to = routeNativeChatHref(img.props.src); return to.kind === 'file' ? to.pathText : to.kind; }),
    text: words(root),
  };
}

const PATHS: [written: string, path: string][] = [
  ['/Volumes/Work/My Project/notes.md', '/Volumes/Work/My Project/notes.md'],
  ['/Volumes/Work/Library/Application Support/x/chart (1).png', '/Volumes/Work/Library/Application Support/x/chart (1).png'],
  ['/home/someone/my work/a.md', '/home/someone/my work/a.md'],
  ['~/My Docs/a.md', '~/My Docs/a.md'],
  ['./my docs/a.md', './my docs/a.md'],
  ['docs/my folder/a.md', 'docs/my folder/a.md'],
  ['file:///Volumes/Work/My Docs/a.md', '/Volumes/Work/My Docs/a.md'],
  ['C:\\Work\\me\\a.md', 'C:\\Work\\me\\a.md'],
  ['C:/Work/me/a.md', 'C:/Work/me/a.md'],
  ['C:\\Work\\me\\My Docs\\a.md', 'C:\\Work\\me\\My Docs\\a.md'],
  ['C:\\repo\\.github\\_a.md', 'C:\\repo\\.github\\_a.md'],
  ['C:\\Work\\Ann Lee\\.orca\\my shot.png', 'C:\\Work\\Ann Lee\\.orca\\my shot.png'],
  ['/Volumes/Work/C#/App.cs', '/Volumes/Work/C#/App.cs'],
  ['/Volumes/Work/My C# Work/App.cs', '/Volumes/Work/My C# Work/App.cs'],
  ['C:\\src\\C#\\App.cs', 'C:\\src\\C#\\App.cs'],
  ['file:///Volumes/Work/C#/App.cs', '/Volumes/Work/C#/App.cs'],
];

test('a link and a picture reach the file their path names, on every system', () => {
  for (const [written, path] of PATHS) {
    assert.deepEqual(drawn(`See [it](${written}) now`), { links: [path], pictures: [], text: 'See it now' }, `link ${written}`);
    assert.deepEqual(drawn(`See ![it](${written}) now`), { links: [], pictures: [path], text: 'See it now' }, `picture ${written}`);
  }
});

test('they look like any other link and picture of the chat', () => {
  const html = (text: string) => JSON.stringify(render(message(text)).toJSON());
  for (const mark of ['', '!']) {
    assert.equal(html(`${mark}[it](/Volumes/a/My Docs/a.png)`), html(`${mark}[it](</Volumes/a/My Docs/a.png>)`));
    assert.equal(html(`${mark}[it](/Volumes/a/My Docs/a.png)`), html(`${mark}[it](/Volumes/a/My%20Docs/a.png)`));
  }
});

test('a line stays a place in the file, and an address keeps its `?` and `#`', () => {
  const at = (href: string) => { const to = nativeChatFileLinkTarget(href); return to && [to.pathText, to.line]; };
  assert.deepEqual(at('src/a.ts#L10'), ['src/a.ts', 10]);
  assert.deepEqual(at('/x/C#/a.cs#L10'), ['/x/C#/a.cs', 10]);
  assert.deepEqual(at('/x/C#/a.cs:10'), ['/x/C#/a.cs', 10]);
  assert.deepEqual(at('C:\\x\\a.ts:10:2'), ['C:\\x\\a.ts', 10]);
  assert.deepEqual(at('C:%5Cx%5Ca%20b.ts#L3'), ['C:\\x\\a b.ts', 3]);
  assert.deepEqual(at('notes.md#a/b'), ['notes.md', null]);
  assert.deepEqual(at('Makefile#build/all'), ['Makefile', null]);
  assert.deepEqual(at('/x/a.ts?raw=1#L3'), ['/x/a.ts', 3]);
  assert.deepEqual(drawn('[a](docs/my folder/a.ts:12) [b](docs/my folder/b.ts#L10)').links, ['docs/my folder/a.ts', 'docs/my folder/b.ts']);
  assert.deepEqual(drawn('[a](https://example.com/C#/a?b=c d) [b](https://example.com/x/C#/a?b=c#d)').links,
    ['https://example.com/C#/a?b=c', 'https://example.com/x/C#/a?b=c#d']); // the first is text, with GFM's own link in it
});

test('what isn’t clearly one path stays text', () => {
  for (const text of [
    '[a](see src/a.ts and b)', '[1](see src/a.ts)', '[both](src/a.ts, src/b.ts)', '[a.ts](/repo/src/a.ts line 42)',
    'arr[0](x / y.length)', '[1](and/or section 2.3)', '[a](/x/y z?.md)', '[a](/x/y 50%20z.md)', '[a](https://example.com/my file.png)',
    '[a](www.example.com/my file.png)', '[a](sandbox:/mnt/my data/a.png)', '[a](/Volumes/Work/My Proj',
  ]) {
    const { links, pictures, text: shown } = drawn(text);
    assert.deepEqual([links.filter((href: string) => !/^https?:/.test(href)), pictures, shown], [[], [], text], text);
  }
  assert.deepEqual(drawn('`[a](/x/my docs/a.md)`'), { links: [], pictures: [], text: '[a](/x/my docs/a.md)' });
  assert.deepEqual(drawn('```\n[a](/x/my docs/a.md)\n```').links, []);
  assert.deepEqual(drawn('    [a](/x/my docs/a.md)').links, []);
  // Markdown's own reading comes first: a title, a nested link, a path in angle brackets.
  assert.deepEqual(drawn('[a](/x/a.md "a title/b.md") [b](</x/my docs/b.md>)').links, ['/x/a.md', '/x/my docs/b.md']);
  // A Windows path in the words themselves is drawn as it was.
  assert.equal(drawn('In C:\\repo\\.github now').text, 'In C:\\repo.github now');
});

test('a path in the words keeps its underscores; emphasis stays emphasis', () => {
  const text = 'See /a/pkg/__init__.py, src/__tests__/a.ts:4, __tests__/b.ts, /a/_x.md and /b/y_.md';
  assert.equal(drawn(text).text, text);
  for (const [written, shown] of [['_src/a.ts_', 'src/a.ts'], ['_/a/_b_/c.md_', '/a/_b_/c.md'], ['_yes_/_no_', 'yes/no'], ['__Yes__/__No__', 'Yes/No'], ['_see src/b.ts_', 'see src/b.ts']]) {
    assert.equal(drawn(written!).text, shown);
  }
});

test('the safety rules hold with a space in the path', () => {
  // A web picture is never a picture; the network, another computer and any other scheme never become a link.
  for (const address of ['https://example.com/my shot.png', '//server/my share/a.png', '\\\\server\\my share\\a.png', 'file://server/my share/a.png',
    'javascript:alert(1)/my x.js', 'vscode://x/my file.ts', 'data:image/png;base64,AA/a b.png', 'c:javascript/my x.js']) {
    for (const mark of ['', '!']) {
      const { links, pictures } = drawn(`${mark}[a](${address})`);
      assert.deepEqual([links.filter((href: string) => !/^https:\/\/example\.com\/my$/.test(href)), pictures], [[], []], mark + address);
    }
  }
  // In angle brackets Markdown makes them links: a web or network picture is still only a link, a scheme has no address.
  assert.deepEqual(drawn('![a](<https://example.com/my shot.png>)'), { links: ['https://example.com/my%20shot.png'], pictures: [], text: 'a' });
  assert.deepEqual(drawn('![a](<\\\\server\\my share\\a.png>)').pictures, []);
  assert.deepEqual(drawn('![a](<//server/my share/a.png>)').pictures, []);
  for (const address of ['javascript:alert(1)/my x.js', 'vscode://x/my file.ts', 'x:my file.ts']) {
    assert.deepEqual(drawn(`[a](<${address}>)`).links, [undefined], address);
  }
});

test('a closed chat’s preview reads them too', () => {
  const preview = (text: string) => <MarkdownViewHostContext.Provider value={WEB_PICTURE_HOST}><MarkdownView>{text}</MarkdownView></MarkdownViewHostContext.Provider>;
  const { root } = render(preview('[a](/x/my docs/a.md) ![b](/x/my docs/b.png)'));
  assert.equal(root.findByType('a').props.href, '/x/my%20docs/a.md');
  assert.equal(root.findByType('img').props.src, '/x/my%20docs/b.png');
});

test('while a message arrives: words until its `)`, then the link, step by step as one without a space', () => {
  const before = 'First paragraph.\n\nSecond, with ';
  for (const [spaced, plain] of [['[notes](/x/My Docs/a.md)', '[notes](/x/My-Docs/a.md)'], ['![notes](/x/My Docs/a.png)', '![notes](/x/My-Docs/a.png)']] as const) {
    const steps = (link: string) => {
      const view = render(message(before, true));
      const shown: string[] = [];
      for (let end = 1; end <= link.length; end += 1) {
        act(() => { view.update(message(before + link.slice(0, end), true)); });
        shown.push(JSON.stringify(view.toJSON()).replaceAll('%20', '-').replace(/My[ -]/g, 'My'));
      }
      return shown;
    };
    assert.deepEqual(steps(spaced), steps(plain));
  }
});

const pane = (chat: string, endpoint: string, items: ItemView[]) => (
  <OrcaTranscriptPane turns={orcaTranscript(items, endpoint, { working: false, seenAt: new Map() })} items={items} chatId={chat} labelFor={(e) => e}
    runtimeBySpeaker={{}} notices={[]} progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey={chat} />
);

test('every app’s messages are drawn there: Claude, Codex, OpenCode, Hermes, Orca', () => {
  const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
  const text = 'See [notes](/Volumes/Work/My Project/notes.md) and ![chart](/Volumes/Work/My Project/chart.png)';
  for (const chat of ['claude-code_1', 'codex_1', 'opencode_1', 'hermes_1', 'claude_00000000_0000_0000_0000_000000000001']) {
    const endpoint = `http://127.0.0.1:8848/runtime-doors/${chat}`;
    const items = [{ itemId: 'a', sequence: 1, kind: 'message', role: 'assistant', text, turnItemId: 't',
      orca: { turnScope: { kind: 'turn', turnItemId: 't' }, body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] } } } as ItemView];
    let view!: TestRenderer.ReactTestRenderer;
    act(() => {
      view = TestRenderer.create(pane(chat, endpoint, items), { createNodeMock: (element: { type: unknown }) =>
        element.type === 'section' ? section : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, width: 0, height: 0 }) } });
    });
    assert.deepEqual(view.root.findAllByType('a').map((a) => a.props['data-native-chat-file-link']), ['/Volumes/Work/My Project/notes.md'], chat);
    assert.equal(view.root.findAllByType(NativeChatMarkdownImage).length, 1, chat);
    act(() => view.unmount());
  }
});
