// The files an answer hands over (ResultFiles.tsx): which ones get a card, what a card says, and how a command's tests
// went in its row.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { madeIn, resultFiles } from '../src/orca/components/native-chat/media/results/result-files.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { ResultFiles } = await import('../src/orca/components/native-chat/media/results/ResultFiles.tsx');
const { NativeChatFileLinkExistenceProvider } = await import('../src/orca/components/native-chat/links/NativeChatFilePathLinks.tsx');
const { NativeChatScopeContext } = await import('../src/orca/components/native-chat/media/text/NativeChatTextAttachments.tsx');
const { OrcaToolRun } = await import('../src/orca/components/native-chat/OrcaToolRun.tsx');
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const THERE = new Set(['out/report.md', '/tmp/cover.png', 'src/app.ts', 'notes.md', 'old.md']);
const there = ({ pathText }: { pathText: string }) => THERE.has(pathText);
const paths = (words: string) => resultFiles(words, there).map((file) => file.path);

test('documents, pictures and videos count however they are named, once, in the order of the words', () => {
  assert.deepEqual(paths('The report is `out/report.md`, the film [here](/tmp/film.mp4), and /tmp/cover.png. Again: `out/report.md`'),
    ['out/report.md', '/tmp/film.mp4', '/tmp/cover.png']);
});

test('code counts only as a link to the file; a place in a file, a drawn picture, a web page and a code block never', () => {
  assert.deepEqual(resultFiles('I changed `src/app.ts` and made [the script](tools/run.py).', there), [{ path: 'tools/run.py', code: true, linked: true }]);
  assert.deepEqual(paths('See `notes.md:12`, [there](notes.md#L4), ![cover](cover.png), https://example.com/a.pdf\n\n```\nold.md\n```'), []);
  assert.deepEqual(paths('Nothing here.'), []);
});

test('a turn made what its edits name, and what was written while it ran', () => {
  const turn = { edits: [], from: 100_000, to: 200_000 };
  const at = (mtimeMs: number | null, edited: string[] = []) => madeIn(turn, edited, { path: '/w/a.md', mtimeMs });
  assert.deepEqual([at(150_000), at(99_500), at(50_000), at(250_000), at(null)], [true, true, false, false, false]);
  assert.equal(at(50_000, ['a.md']), true);
  assert.equal(madeIn({ ...turn, from: null }, [], { path: '/w/a.md', mtimeMs: 150_000 }), false);
});

const text = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(text).join(''));

test('a card for each file that is there, with its name and one fact; a changed code file keeps its own row', async () => {
  const asked: string[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: string) => {
    const url = new URL(input, 'http://127.0.0.1');
    const path = url.searchParams.get('path')!;
    if (url.pathname.endsWith('/stat')) asked.push(path);
    return path === 'gone.pdf' ? Response.json({ ok: false, error: 'File not found: gone.pdf' }, { status: 404 })
      : url.pathname.endsWith('/resolve') ? Response.json({ ok: true, exists: true, path: `/w/${path}` })
      : Response.json({ ok: true, path: `/w/${path}`, name: path.split('/').at(-1), size: 2048, mtimeMs: path === 'README.md' ? 5_000 : 15_000, version: '1', kind: 'binary', mimeType: '', tooLarge: false });
  }) as typeof fetch;
  const edits = [{ itemId: 'd', sequence: 1, kind: 'diff', orca: { body: { kind: 'diff', path: '/w/tools/run.py', patch: { head: '+++ b/tools/run.py\n@@ -0,0 +1 @@\n+x', truncated: false } } } }] as unknown as ItemView[];
  const draw = () => (
    <NativeChatScopeContext.Provider value={{ sessionId: 'chat' } as never}>
      <NativeChatFileLinkExistenceProvider sessionId="chat"><ResultFiles words="I read `README.md`. Made `deck.pptx`, `gone.pdf` and [the script](tools/run.py)." made={{ edits, from: 10_000, to: 20_000 }} /></NativeChatFileLinkExistenceProvider>
    </NativeChatScopeContext.Provider>
  );
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(draw()); });
  const cards = () => tree.root.findAll((node) => node.type === 'div' && node.props.className === 'fm-result-card').map(text);
  assert.deepEqual(cards(), ['deck.pptx2.0 KB']);
  assert.deepEqual([...new Set(asked)].sort(), ['README.md', 'deck.pptx', 'tools/run.py']);
  act(() => tree.unmount());
  // The chat comes back: the card stands at once, before the engine answers.
  globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
  act(() => { tree = TestRenderer.create(draw()); });
  assert.deepEqual(cards(), ['deck.pptx2.0 KB']);
  act(() => tree.unmount());
  globalThis.fetch = before;
});

test('a finished command says how its tests went; one without says nothing', () => {
  const run = (outcome?: string) => {
    const item = { itemId: 'c', sequence: 1, kind: 'tool-call', tool: { name: 'Bash', state: 'completed' },
      orca: { body: { kind: 'tool-call', name: 'Bash', callId: 'c', input: '{"command":"pytest"}', state: 'completed', exitCode: 0, outputChars: 9, ...(outcome ? { outcome } : {}) } } } as unknown as ItemView;
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<OrcaToolRun items={[item]} {...({ live: false } as object)} />); });
    const words = text(tree.root);
    act(() => tree.unmount());
    return words;
  };
  assert.match(run('48 passed'), /pytest · 48 passed/);
  assert.doesNotMatch(run(), /passed/);
});
