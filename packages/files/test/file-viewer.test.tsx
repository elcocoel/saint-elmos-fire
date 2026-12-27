// The file viewer's pure parts. Where a link inside a rendered markdown file points (its own
// folder), Orca's language for a file (editor-language-detect.ts), and the engine client (files-api.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

const { resolveFileRelative } = await import('../src/FileViewer.tsx');
const { detectLanguage } = await import('../src/orca/shared/editor-language/editor-language-detect.ts');
const { fileRawUrl, isFileProblem, statFile } = await import('../src/files-api.ts');
const { getFileTypeIcon } = await import('../src/orca/components/FileTypeIcon.tsx');

const FILE = '/ws/docs/guide/intro.md';

test('a link inside a markdown file resolves from that file’s folder; web links and anchors are not files', () => {
  assert.deepEqual(resolveFileRelative(FILE, 'setup.md'), { path: '/ws/docs/guide/setup.md', line: null });
  assert.deepEqual(resolveFileRelative(FILE, './img/a%20b.png'), { path: '/ws/docs/guide/img/a b.png', line: null });
  assert.deepEqual(resolveFileRelative(FILE, '../STATUS.md#L12'), { path: '/ws/docs/STATUS.md', line: 12 });
  assert.deepEqual(resolveFileRelative(FILE, '../../app.py:40'), { path: '/ws/app.py', line: 40 });
  assert.deepEqual(resolveFileRelative(FILE, '/abs/x.ts'), { path: '/abs/x.ts', line: null });
  assert.deepEqual(resolveFileRelative(FILE, 'file:///abs/y.md'), { path: '/abs/y.md', line: null });
  // Windows: a file: URL's path has a slash before the drive, and the file's own folder begins with the drive.
  assert.deepEqual(resolveFileRelative(FILE, 'file:///C:/work/a%20b/y.md'), { path: 'C:/work/a b/y.md', line: null });
  assert.deepEqual(resolveFileRelative('C:/ws/docs/intro.md', '../img/a.png'), { path: 'C:/ws/img/a.png', line: null });
  for (const href of ['https://example.com', 'mailto:a@b.c', '#top', 'data:text/plain,x', 'javascript:alert(1)', '~/home.md', '']) {
    assert.equal(resolveFileRelative(FILE, href), null, href);
  }
});

test('Orca’s language for a file: exact names, extensions, dotenv, a shebang for an extensionless file', () => {
  assert.equal(detectLanguage('/a/app.tsx'), 'typescript');
  assert.equal(detectLanguage('/a/run.py'), 'python');
  assert.equal(detectLanguage('/a/Dockerfile'), 'dockerfile');
  assert.equal(detectLanguage('/a/.env.local'), 'dotenv');
  assert.equal(detectLanguage('/a/notes.md'), 'markdown');
  assert.equal(detectLanguage('/a/tool', '#!/usr/bin/env python3\nprint(1)'), 'python');
  assert.equal(detectLanguage('/a/tool', '#!/bin/zsh\n'), 'shell');
  assert.equal(detectLanguage('/a/notes.txt', '#!/bin/sh'), 'plaintext'); // an unmapped extension stays plain text
  assert.equal(detectLanguage('/a/x.weird', undefined, (name) => (name.endsWith('.weird') ? 'weird' : undefined)), 'weird');
});

test('the engine client: the raw URL carries the version; a stat names the problem in the engine’s words', async () => {
  assert.equal(fileRawUrl('codex_1', '/a b/c.md', '12-34'), '/api/chats/codex_1/files/raw?path=%2Fa+b%2Fc.md&v=12-34');
  const missing = (async () => new Response(JSON.stringify({ ok: false, error: 'File not found: /x' }), { status: 404 })) as unknown as typeof fetch;
  const problem = await statFile('codex_1', '/x', missing);
  assert.ok(isFileProblem(problem) && problem.missing && problem.error === 'File not found: /x');
  const ok = (async () => new Response(JSON.stringify({ ok: true, path: '/x', name: 'x', kind: 'text', version: '1-2' }))) as unknown as typeof fetch;
  const facts = await statFile('codex_1', '/x', ok);
  assert.ok(!isFileProblem(facts) && facts.kind === 'text' && facts.version === '1-2');
  const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  assert.ok(isFileProblem(await statFile('codex_1', '/x', down)));
});

test('Orca’s file icon rules: exact names, then .env / Dockerfile names, then the extension, compound ones first', () => {
  const name = (path: string) => (getFileTypeIcon(path) as { displayName?: string }).displayName ?? String(getFileTypeIcon(path));
  assert.equal(name('/a/README.md'), name('/a/x.md'));
  assert.notEqual(name('/a/x.ts'), name('/a/x.py'));
  assert.equal(name('/a/types.d.ts'), name('/a/x.ts'));
  assert.equal(name('/a/.env.production'), name('/a/package-lock.json'));
  assert.equal(name('/a/no-extension'), name(''));
});

// Path links: a rendered markdown file shows its images (`![](1-hello.png)` beside it). The engine reads such
// an image `via` the file, which names it, even where the chat's own words don't (a `.gate/` folder, another workspace).
test('a rendered markdown file’s images are read via that file, from its own folder', async () => {
  const React = (await import('react')).default;
  const TestRenderer = (await import('react-test-renderer')).default;
  const { MarkdownView, MarkdownViewHostContext } = await import('@/shared/transcript-widgets/MarkdownView.tsx');
  const { markdownFileHost } = await import('../src/FileViewer.tsx');
  const sheet = '/ws/.gate/first-run-mockups/SHEET.md';
  assert.equal(fileRawUrl('codex_1', '/ws/a.png', undefined, sheet), `/api/chats/codex_1/files/raw?path=%2Fws%2Fa.png&via=${encodeURIComponent(sheet).replace(/%20/g, '+')}`);
  let view!: TestRenderer.ReactTestRenderer;
  TestRenderer.act(() => {
    view = TestRenderer.create(
      React.createElement(MarkdownViewHostContext.Provider, { value: markdownFileHost('codex_1', sheet) },
        React.createElement(MarkdownView, null, '# Sheet\n\n![1 · Hello](1-hello.png)\n\n![icon](./assets/icon.png)\n\n![web](https://example.com/x.png) ![](//example.com/y.png)')),
    );
  });
  const srcs = view.root.findAll((n) => n.type === 'img').map((n) => String(n.props.src));
  assert.deepEqual(srcs, [
    fileRawUrl('codex_1', '/ws/.gate/first-run-mockups/1-hello.png', undefined, sheet),
    fileRawUrl('codex_1', '/ws/.gate/first-run-mockups/assets/icon.png', undefined, sheet),
  ]);
  // A web picture is a link, never loaded, as in a chat.
  const links = view.root.findAll((n) => n.type === 'a').map((n) => [String(n.props.href), n.children.join(''), String(n.props.target)]);
  assert.deepEqual(links, [['https://example.com/x.png', 'web', '_blank'], ['http://example.com/y.png', 'example.com', '_blank']]);
});

test('an open file re-stats when its server watch changes and releases the stream on close', async () => {
  const React = (await import('react')).default;
  const { create, act } = await import('react-test-renderer');
  const { FileViewer } = await import('../src/FileViewer.tsx');
  let source: Source | undefined;
  class Source {
    onmessage?: (event: { data: string }) => void;
    closed = false;
    constructor(public url: string) { source = this; }
    close() { this.closed = true; }
  }
  const original = globalThis.fetch;
  const calls: string[] = [];
  Object.assign(globalThis, { EventSource: Source, window: new EventTarget(), document: new EventTarget() });
  globalThis.fetch = async (input) => {
    calls.push(String(input));
    if (String(input).includes('/raw?')) return new Response('# Read me');
    return new Response(JSON.stringify({ ok: true, watch: true, path: '/server/sample.md',
      version: '1-2', kind: 'markdown', name: 'sample.md' }));
  };
  let view: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { view = create(React.createElement(FileViewer, { sessionId: 'codex_1', path: 'sample.md' })); });
    assert.equal(source?.url, '/api/chats/codex_1/files/watch?path=%2Fserver%2Fsample.md');
    await act(async () => source!.onmessage!({ data: 'changed' }));
    const raw = calls.filter(url => url.includes('/raw?'));
    assert.equal(raw.length, 2);
    assert.notEqual(raw[0], raw[1], 'same size and mtime still reloads the bytes');

  } finally {
    act(() => view?.unmount());
    globalThis.fetch = original;
    for (const key of ['window', 'document', 'EventSource']) Reflect.deleteProperty(globalThis, key);
  }
  assert.equal(source?.closed, true);
});
