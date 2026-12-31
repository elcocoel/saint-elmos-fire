// Local links: a model's link to a local file was an ordinary web link, so a click took Fire's own tab to
// http://127.0.0.1:<port>/<path> and the voice page was gone. Now every href is routed as Orca routes it: a web link
// stays Fire's own (a new tab); a file link never navigates the page. File handling (a file opens on
// the computer, not in Orca): a plain click opens it with the Mac's default app (the engine never runs a script; one shows
// in Fire's viewer); ⌘-click is Orca's "Open file", in Fire's viewer where the door has one, else Orca's editor; ⇧⌘ the
// default app; the right-click is Orca's actions popover (drawn in the browser check, as test-renderer has no portals).
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { nativeChatFileLinkTarget, parseFileLinkLocation, routeNativeChatHref } from '../src/orca/shared/native-chat-href-routing.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { MarkdownView, MarkdownViewHostContext } = await import('@/shared/transcript-widgets/MarkdownView.tsx');
const { NATIVE_CHAT_MARKDOWN_IMAGE_HOST } = await import('../src/orca/components/native-chat/media/images/NativeChatMarkdownImage.tsx');
const { NativeChatScopeContext } = await import('../src/orca/components/native-chat/media/text/NativeChatTextAttachments.tsx');
const { FileOpenContext } = await import('../src/file-open-context.ts');
const { nativeChatFileLinkRows, openNativeChatFileLink, resolveNativeChatFileLink } = await import(
  '../src/orca/components/native-chat/links/NativeChatMarkdownLink.tsx'
);

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const CHAT = 'codex_00000000_0000_0000_0000_00000000link';
const WS = '/Users/someone/code/Fire';

const REPLY = [
  `1. [README.md](${WS}/README.md)`,
  `2. [file URL](file://${WS}/README.md)`,
  '3. [from home](~/code/Fire/README.md)',
  '4. [relative](docs/notes/STATUS.md)',
  '5. [with a line](docs/notes/STATUS.md#L10)',
  '6. [path:line](docs/notes/STATUS.md:10)',
  `7. [a folder](${WS}/docs/)`,
  '8. [web](https://example.com)',
].join('\n');

test('Orca’s reading of where a chat link points: a file (with its place), or not a file', () => {
  assert.deepEqual(nativeChatFileLinkTarget(`${WS}/README.md`), { pathText: `${WS}/README.md`, line: null, column: null });
  assert.deepEqual(nativeChatFileLinkTarget(`file://${WS}/a%20b.md#L3`), { pathText: `${WS}/a b.md`, line: 3, column: null });
  assert.deepEqual(nativeChatFileLinkTarget('~/notes.md'), { pathText: '~/notes.md', line: null, column: null });
  assert.deepEqual(nativeChatFileLinkTarget('docs/s.md#L10'), { pathText: 'docs/s.md', line: 10, column: null });
  assert.deepEqual(nativeChatFileLinkTarget('app.py:42:7'), { pathText: 'app.py', line: 42, column: 7 });
  assert.deepEqual(nativeChatFileLinkTarget('README.md:5'), { pathText: 'README.md', line: 5, column: null });
  for (const href of ['https://example.com', 'mailto:a@b.c', '#top', 'data:text/plain,x', '', undefined]) {
    assert.equal(nativeChatFileLinkTarget(href), null, String(href));
  }
  assert.equal(parseFileLinkLocation('a.py:0'), null);
});

test('Orca’s rows: without a viewer the default app is the click and Orca the ⌘-click; with Fire’s viewer the viewer is the click and the default app the ⌘-click', () => {
  const labels = (target: { directory: boolean; inWorkspace: boolean; readable?: boolean }, viewer = false) =>
    nativeChatFileLinkRows(target, viewer).map((r) => `${r.label}${r.shortcut ? ` (${r.shortcut})` : ''}`);
  assert.deepEqual(labels({ directory: false, inWorkspace: true }), ['Open with default app (click)', 'Open in Orca (primary)', 'Reveal in Finder']);
  assert.deepEqual(labels({ directory: false, inWorkspace: false }), ['Open with default app (click)', 'Reveal in Finder']);
  assert.deepEqual(labels({ directory: true, inWorkspace: true }), ['Open in Finder (click)', 'Reveal in Finder']);
  // With Fire's viewer: a plain click opens the file beside the chat; ⌘-click is the default app.
  assert.deepEqual(labels({ directory: false, inWorkspace: true, readable: true }, true),
    ['Open file (click)', 'Open with default app (primary)', 'Open in Orca', 'Reveal in Finder']);
  assert.deepEqual(labels({ directory: false, inWorkspace: false, readable: true }, true), ['Open file (click)', 'Open with default app (primary)', 'Reveal in Finder']);
  assert.deepEqual(labels({ directory: false, inWorkspace: false, readable: false }, true), ['Open with default app (click)', 'Reveal in Finder']);
  assert.deepEqual(labels({ directory: true, inWorkspace: true, readable: false }, true), ['Open in Finder (click)', 'Reveal in Finder']);
});

test("a folder's menu off the Mac: Linux says both rows alike, so it has one", () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
  try {
    for (const [platform, want] of [['Win32', ['Open folder', 'Reveal in Explorer']], ['Linux x86_64', ['Open folder']]] as const) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform, userAgent: '' } });
      assert.deepEqual(nativeChatFileLinkRows({ directory: true, inWorkspace: true }).map((row) => row.label), want);
    }
  } finally { Object.defineProperty(globalThis, 'navigator', real); }
});

function render(notices: string[] = [], viewer: ((request: unknown) => void) | null = null) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <FileOpenContext.Provider value={viewer}>
        <NativeChatScopeContext.Provider value={{ sessionId: CHAT, onNotice: (text: string) => notices.push(text) }}>
          <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
            <MarkdownView>{REPLY}</MarkdownView>
          </MarkdownViewHostContext.Provider>
        </NativeChatScopeContext.Provider>
      </FileOpenContext.Provider>,
    );
  });
  return renderer;
}

test('in the transcript every local link is a file link that keeps the page; a web link stays Fire’s, in a new tab', () => {
  const links = render().root.findAllByType('a');
  assert.equal(links.length, 8);
  const files = links.slice(0, 7);
  for (const link of files) {
    assert.match(String(link.props.href), /^#orca-native-chat-file=/); // a fragment: nothing to navigate to
    assert.equal(link.props.target, undefined);
  }
  assert.deepEqual(files.map((link) => link.props['data-native-chat-file-link']), [
    `${WS}/README.md`, `${WS}/README.md`, '~/code/Fire/README.md', 'docs/notes/STATUS.md',
    'docs/notes/STATUS.md', 'docs/notes/STATUS.md', `${WS}/docs/`,
  ]);
  const web = links[7]!;
  assert.equal(web.props.href, 'https://example.com');
  assert.equal(web.props.target, '_blank');
  assert.equal(web.props.className, files[0]!.props.className); // one look: Fire's link
});

/** A fake engine: resolve answers from `where`, open records its body and answers `outcome`. */
function engine(where: Record<string, { path: string; exists: boolean; directory?: boolean; inWorkspace?: boolean; readable?: boolean } | string>, outcome = 'opened') {
  const opened: unknown[] = [];
  const resolved: string[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    if (url.includes('/files/resolve')) {
      const path = new URL(url, 'http://x').searchParams.get('path') ?? '';
      resolved.push(path);
      const answer = where[path];
      if (typeof answer === 'string') return new Response(JSON.stringify({ ok: false, error: answer }), { status: 404 });
      return new Response(JSON.stringify({ ok: true, directory: false, inWorkspace: false, readable: false, ...answer }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body));
    opened.push(body);
    return new Response(JSON.stringify({ ok: true, outcome: body.textInViewer && outcome === 'view-as-text' ? outcome : 'opened' }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fake, opened, resolved };
}

const EVENT = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, detail: 1, clientX: 10, clientY: 20 };

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function click(link: TestRenderer.ReactTestInstance, modifiers: Partial<Record<'metaKey' | 'shiftKey', boolean>> = {}) {
  let prevented = false;
  await act(async () => {
    link.props.onClick({ preventDefault() { prevented = true; }, stopPropagation() {}, ...EVENT,
      currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }) }, ...modifiers });
    await settle();
  });
  return prevented;
}

async function withEngine(fake: typeof fetch, run: () => Promise<void>) {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
}

const STATUS = { path: `${WS}/docs/notes/STATUS.md`, exists: true, inWorkspace: true, readable: true };

test('with no viewer a plain click opens the file with the Mac’s default app (a folder in Finder), never Orca; misses are Orca’s words', async () => {
  const notices: string[] = [];
  const { fake, opened } = engine({
    'docs/notes/STATUS.md': STATUS,
    [`${WS}/docs/`]: { path: `${WS}/docs`, exists: true, directory: true, inWorkspace: true },
    [`${WS}/README.md`]: { path: `${WS}/README.md`, exists: false, inWorkspace: true },
    '~/code/Fire/README.md': "That file isn't one this chat names.",
  });
  await withEngine(fake, async () => {
    const links = render(notices).root.findAllByType('a');
    assert.equal(await click(links[5]!), true); // path:line: the page never moves
    assert.deepEqual(opened.at(-1), { path: 'docs/notes/STATUS.md', how: 'default', line: 10 });
    await click(links[6]!); // a folder
    assert.deepEqual(opened.at(-1), { path: `${WS}/docs/`, how: 'default' });
    await click(links[0]!); // gone
    await click(links[2]!); // not named
    assert.deepEqual(notices, [`File not found: ${WS}/README.md`, "That file isn't one this chat names."]);
    assert.equal(opened.length, 2);
  });
});

test('without a viewer ⌘-click is Orca’s editor at the line, ⇧⌘ the default app', async () => {
  const { fake, opened } = engine({ 'docs/notes/STATUS.md': STATUS });
  await withEngine(fake, async () => {
    const links = render().root.findAllByType('a');
    await click(links[5]!, { metaKey: true });
    assert.deepEqual(opened.at(-1), { path: 'docs/notes/STATUS.md', how: 'orca', line: 10 });
    await click(links[5]!, { metaKey: true, shiftKey: true });
    assert.deepEqual(opened.at(-1), { path: 'docs/notes/STATUS.md', how: 'default', line: 10 });
  });
});

test('with Fire’s viewer: a plain click opens it beside the chat at its line; ⌘-click is the default app (a script shows as text there), ⇧⌘ the default app', async () => {
  const asked: unknown[] = [];
  const { fake, opened } = engine({ 'docs/notes/STATUS.md': STATUS }, 'view-as-text');
  await withEngine(fake, async () => {
    const links = render([], (request) => asked.push(request)).root.findAllByType('a');
    await click(links[5]!);
    assert.deepEqual(asked, [{ sessionId: CHAT, path: `${WS}/docs/notes/STATUS.md`, line: 10, column: null }]);
    assert.equal(opened.length, 0); // nothing asked of the engine beyond where it points: a click never runs anything
    await click(links[5]!, { metaKey: true }); // the job the plain click had; the engine says: a script, show it as text
    assert.deepEqual(opened.at(-1), { path: 'docs/notes/STATUS.md', how: 'default', line: 10, textInViewer: true });
    assert.equal(asked.length, 2);
    await click(links[5]!, { metaKey: true, shiftKey: true });
    assert.equal(opened.length, 2);
    assert.deepEqual(opened.at(-1), { path: 'docs/notes/STATUS.md', how: 'default', line: 10, textInViewer: true });
  });
});

test('a right-click asks where the link points and never opens anything or navigates (its menu: the browser check)', async () => {
  // A missing file, so no menu is drawn: test-renderer can't draw the menu's portal.
  const notices: string[] = [];
  const { fake, opened, resolved } = engine({ 'docs/notes/STATUS.md': { ...STATUS, exists: false } });
  await withEngine(fake, async () => {
    const link = render(notices).root.findAllByType('a')[5]!;
    let prevented = false;
    await act(async () => {
      link.props.onContextMenu({ preventDefault() { prevented = true; }, stopPropagation() {}, ...EVENT,
        currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } });
      await settle();
    });
    assert.equal(prevented, true);
    assert.deepEqual(resolved, ['docs/notes/STATUS.md']);
    assert.equal(opened.length, 0);
    assert.deepEqual(notices, [`File not found: ${WS}/docs/notes/STATUS.md`]);
  });
});

test('the engine calls: resolve by path; open with the path, how, line and column; refusals in the engine’s words', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const ok = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(url.includes('resolve') ? { ok: true, path: `${WS}/a.py`, exists: true, directory: false, inWorkspace: true, readable: true } : { ok: true, outcome: 'opened' }));
  }) as unknown as typeof fetch;
  assert.deepEqual(await resolveNativeChatFileLink(CHAT, 'a.py', ok), { path: `${WS}/a.py`, exists: true, directory: false, inWorkspace: true, readable: true });
  assert.equal(calls[0]!.url, `/api/chats/${CHAT}/files/resolve?path=a.py`);
  assert.equal(await openNativeChatFileLink(CHAT, { pathText: 'a.py', line: 4, column: 2 }, 'orca', ok), null);
  assert.equal(calls[1]!.init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), { path: 'a.py', how: 'orca', line: 4, column: 2 });
  const refused = (async () => new Response(JSON.stringify({ ok: false, error: "Couldn't resolve x in this workspace" }), { status: 404 })) as unknown as typeof fetch;
  assert.equal(await resolveNativeChatFileLink(CHAT, 'x', refused), "Couldn't resolve x in this workspace");
  assert.equal(await openNativeChatFileLink(CHAT, { pathText: 'x', line: null, column: null }, 'default', refused), "Couldn't resolve x in this workspace");
});

// File handling: a tool run's file and a stored file's card open beside the chat on a plain click.
const { NativeChatToolFileTarget } = await import('../src/orca/components/native-chat/links/NativeChatToolFileTarget.tsx');
const { NativeChatTextAttachments, NativeChatTextAttachmentOpener: TextOpener } = await import('../src/orca/components/native-chat/media/text/NativeChatTextAttachments.tsx');

test('a tool run’s file is a file link: a plain click Fire’s viewer, ⌘-click the default app; it never toggles its row', async () => {
  const asked: unknown[] = [];
  const target = `${WS}/engine/app.py`;
  const { fake, opened } = engine({ [target]: { path: target, exists: true, inWorkspace: true, readable: true } });
  await withEngine(fake, async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <FileOpenContext.Provider value={(request) => asked.push(request)}>
          <NativeChatScopeContext.Provider value={{ sessionId: CHAT }}>
            <NativeChatToolFileTarget path={target} label="app.py" className="fm-tool-line-target" />
          </NativeChatScopeContext.Provider>
        </FileOpenContext.Provider>,
      );
    });
    const link = renderer.root.find((n) => n.props.role === 'link');
    assert.equal(link.props['aria-label'], target);
    let stopped = false;
    await act(async () => {
      link.props.onClick({ preventDefault() {}, stopPropagation() { stopped = true; }, ...EVENT, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } });
      await settle();
    });
    assert.equal(stopped, true);
    assert.deepEqual(asked.at(-1), { sessionId: CHAT, path: target, line: null, column: null });
    assert.equal(opened.length, 0);
    await act(async () => {
      link.props.onClick({ preventDefault() {}, stopPropagation() {}, ...EVENT, metaKey: true, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } });
      await settle();
    });
    assert.deepEqual(opened.at(-1), { path: target, how: 'default', textInViewer: true });
  });
  // A deleted file stays plain words.
  const plain = TestRenderer.create(<NativeChatToolFileTarget path={target} label="app.py" className="x" openable={false} />);
  assert.equal(plain.root.findAll((n) => n.props.role === 'link').length, 0);
});

test('a stored file’s card: a plain click opens it beside the chat; ⌘-click keeps Orca’s preview', () => {
  const asked: unknown[] = [];
  const opened: string[] = [];
  const store = `${process.env.HOME}/Library/Application Support/orca/agent-session-attachments/1f2f7ee5-5282-4153-8cda-babeec0885dd`;
  const notes = `${store}/notes.txt`;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <FileOpenContext.Provider value={(request) => asked.push(request)}>
        <NativeChatScopeContext.Provider value={{ sessionId: CHAT }}>
          <TextOpener.Provider value={(path: string) => opened.push(path)}>
            <NativeChatTextAttachments content={`see @"${notes}"`} sessionId={CHAT} />
          </TextOpener.Provider>
        </NativeChatScopeContext.Provider>
      </FileOpenContext.Provider>,
    );
  });
  const open = renderer.root.find((n) => n.props.className === 'fm-file-card-open');
  act(() => open.props.onClick({ metaKey: false, ctrlKey: false }));
  assert.deepEqual(asked, [{ sessionId: CHAT, path: notes }]);
  act(() => open.props.onClick({ metaKey: true, ctrlKey: false }));
  assert.deepEqual(opened, [notes]);
});

test('a file: address names the path its system writes: a Windows drive without the address’s own slash', () => {
  const of = (href: string) => { const route = routeNativeChatHref(href); return route.kind === 'file' ? route.pathText : null; };
  assert.equal(of('file:///C:/work/shopping%20list.txt'), 'C:/work/shopping list.txt');
  assert.equal(of('file:///home/someone/a%20b.txt'), '/home/someone/a b.txt');
});
