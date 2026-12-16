// Performance fix 1: a streaming reply's Markdown is drawn in blocks, Orca's way, and parsed again only from
// its last blocks. These tests hold it to the old path: at every step of a stream, the page it draws is the page the
// whole message draws (MarkdownView without `growing`, react-markdown over the whole text, as before), for the hard
// cases (open fences, lists that continue, tables, math, definitions that come later, setext headings, HTML, indented
// blocks) and for real agent-written documents from this repository. Unchanged blocks are not drawn again, a code
// block keeps its Wrap and Copy state while the reply streams, and a growing message is drawn at most once a frame.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer, type ReactTestRendererJSON } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { MarkdownView, MarkdownViewHostContext } = await import('../lift/src/shared/transcript-widgets/MarkdownView.tsx');
const { SpeakerTurn } = await import('../lift/src/shared/transcript-widgets/SpeakerTurn.tsx');
const { splitMarkdown } = await import('../src/markdown-blocks.ts');
type Host = React.ContextType<typeof MarkdownViewHostContext>;

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/** The page a render draws: every element with its attributes (not its handlers) and every text node on its own. */
function page(node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null): string {
  if (node === null) return '';
  if (typeof node === 'string') return `[${node}]`;
  if (Array.isArray(node)) return node.map(page).join('');
  const attributes = Object.entries(node.props)
    .filter(([, value]) => typeof value !== 'function')
    .map(([name, value]) => ` ${name}=${JSON.stringify(value)}`)
    .join('');
  return `<${node.type}${attributes}>${(node.children ?? []).map(page).join('')}</${node.type}>`;
}

const view = (text: string, growing: boolean, host: Host = null) => (
  <MarkdownViewHostContext.Provider value={host}>
    <MarkdownView growing={growing}>{text}</MarkdownView>
  </MarkdownViewHostContext.Provider>
);

function mount(element: React.ReactElement): ReactTestRenderer {
  let made: ReactTestRenderer | undefined;
  act(() => { made = TestRenderer.create(element); });
  return made!;
}

/** The old path: the whole message at once. */
function whole(text: string, host: Host = null): string {
  const renderer = mount(view(text, false, host));
  const drawn = page(renderer.toJSON());
  act(() => renderer.unmount());
  return drawn;
}

/** Streams `chunks` into one growing view; at every step its page must be the whole message's. Then it completes. */
function streamMatchesWhole(name: string, chunks: readonly string[], host: Host = null): number {
  let text = '';
  const renderer = mount(view(text, true, host));
  for (const chunk of chunks) {
    text += chunk;
    act(() => renderer.update(view(text, true, host)));
    const expected = whole(text, host);
    const drawn = page(renderer.toJSON());
    if (drawn !== expected) assert.equal(drawn, expected, `${name}: differs after ${text.length} characters: ${JSON.stringify(text.slice(-80))}`);
  }
  act(() => renderer.update(view(text, false, host)));
  assert.equal(page(renderer.toJSON()), whole(text, host), `${name}: differs once complete`);
  act(() => renderer.unmount());
  return chunks.length;
}

const everyCharacter = (text: string) => Array.from(text);
/** Deltas of 1 to 40 characters, the same ones every run (a small seeded generator). */
function deltas(text: string, seed = 7): string[] {
  const out: string[] = [];
  let state = seed;
  for (let at = 0; at < text.length;) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const size = 1 + (state % 40);
    out.push(text.slice(at, at + size));
    at += size;
  }
  return out;
}

// The hard cases, each as an agent might write it.
const HARD: Record<string, string> = {
  'an open code fence that closes': 'Here is the fix:\n\n```ts\nconst a = 1;\n\nconst b = `two`;\n```\n\nThat is all.\n\n~~~\nplain\n~~~\nAfter.',
  'lists that continue': 'Steps:\n\n1. Build\n2. Test\n\n3. Ship\n\n- a\n- b\n  continued\n\n  more of b\n- c\n\n* other\n\nDone.\n\n10. ten\n11. eleven',
  'a table': 'Sizes:\n\n| name | size |\n| --- | ---: |\n| a | 1 |\n| `b` | **2** |\n\nAfter the table.\ntext\n| x |\n| - |\n| y |',
  'math': 'Inline $x^2$ and prices $5 and $10.\n\n$$\n\\int_0^1 x\\,dx\n\n= \\frac12\n$$\n\nAfter, $$a+b$$ inline.',
  'definitions that come later': 'See [the docs][d] and this[^1].\n\nMore text.\n\n[d]: https://example.com/docs\n\n[^1]: A note.\n\nAnd [d] again.',
  'setext headings': 'Title\n=====\n\nSub\n---\n\ntext\nmore\n---\n\n- - -\n\nend',
  'HTML': '<details>\n<summary>More</summary>\n\nInside.\n\n</details>\n\n<!-- a\n\ncomment -->\n\ntext <b>bold</b> and <br> a break\n\n<div>\nblock\n</div>\nafter',
  'indented blocks': 'para\n\n   ```js\n   code\n     deeper\n   ```\n\n  - item\n\n        indented code in item\n\n    > quoted in item\n\n    plain\n',
  'quotes and lazy lines': '> quote\nlazy\n\n> second\n> > nested\n\nout',
  'headings, rules, tasks, links': '# H1\n\n## H2\n\n- [ ] todo\n- [x] done\n\n~~gone~~ www.example.com and <https://example.com>\n\n***\n\n### H3\n\nA `path/to/file.ts:12` here.',
  'paths and line breaks': 'Changed `packages/a.ts`  \nand packages/b.ts.\n\n\n\nThree blank lines above.\r\nA CRLF line.',
};

for (const [name, text] of Object.entries(HARD)) {
  test(`streamed character by character, ${name} draws as the whole message at every step`, () => {
    streamMatchesWhole(name, everyCharacter(text));
  });
}

// Real agent-written Markdown from this repository, streamed in deltas: two public files, so the public export runs it too.
const ROOT = new URL('../../../', import.meta.url);
for (const file of ['AGENTS.md', 'packages/saint-elmo-contract/connect/GUIDE.md']) {
  test(`a real document (${file}) streamed in deltas draws as the whole document at every step`, () => {
    const text = fs.readFileSync(new URL(file, ROOT), 'utf8');
    assert.ok(text.length > 5000, `${file} is there`);
    streamMatchesWhole(file, deltas(text));
  });
}

test('with a host (a remark plugin, its own link), the stream still draws as the whole message', () => {
  const host: Host = Object.freeze({
    remarkPlugins: [() => (tree: { children: unknown[] }) => { void tree.children.length; }],
    components: { a: ({ href, children }: { href?: string; children?: React.ReactNode }) => <a data-host="" href={href}>{children}</a> },
  });
  streamMatchesWhole('host', deltas(HARD['definitions that come later']! + '\n\n' + HARD['headings, rules, tasks, links']!, 3), host);
});

test('the split: blocks are the message, and blocks before the last two are kept as they were', () => {
  const first = splitMarkdown('# A\n\npara one\n\n- x\n- y\n\nlast', null);
  assert.equal(first.blocks.map((block) => block.text).join(''), first.source);
  assert.deepEqual(first.blocks.map((block) => block.start), [0, 5, 15, 24]);
  const grown = splitMarkdown(first.source + ' grows\n\n- z', first);
  assert.equal(grown.blocks.map((block) => block.text).join(''), grown.source);
  assert.equal(grown.blocks[0], first.blocks[0]);
  assert.equal(grown.blocks[1], first.blocks[1]);
  assert.equal(grown.blocks[2], first.blocks[2], 'the list is unchanged, so its block is the same object');
  const edited = splitMarkdown('# B\n\npara one', grown);
  assert.equal(edited.blocks.map((block) => block.text).join(''), '# B\n\npara one', 'an edit, not growth, is split again');
});

test('the split: a definition keeps the message whole, and it stays whole as it grows', () => {
  const defined = splitMarkdown('[a][x]\n\n[x]: https://example.com', null);
  assert.equal(defined.whole, true);
  assert.equal(defined.blocks.length, 1);
  assert.equal(splitMarkdown(defined.source + '\n\nmore', defined).whole, true);
  assert.equal(splitMarkdown('[^1] and\n\n[^1]: note', null).whole, true);
  assert.equal(splitMarkdown('> [x]: https://example.com', null).whole, true, 'a definition inside a quote');
});

test('the split: an indented block starts at its line, so it keeps its indent', () => {
  const split = splitMarkdown('para\n\n   ```js\n   code\n   ```\n', null);
  assert.equal(split.blocks[1]!.text, '   ```js\n   code\n   ```\n');
});

// What draws again.
let paragraphsDrawn = 0;
const COUNTING: Host = Object.freeze({ components: { p: ({ children }: { children?: React.ReactNode }) => { paragraphsDrawn += 1; return <p>{children}</p>; } } });
const PARAGRAPHS = Array.from({ length: 20 }, (_, index) => `Paragraph ${index} has some words in it.`).join('\n\n');

test('as a reply grows, only its last block is drawn again', () => {
  const renderer = mount(view(PARAGRAPHS, true, COUNTING));
  paragraphsDrawn = 0;
  act(() => renderer.update(view(PARAGRAPHS + ' More', true, COUNTING)));
  assert.equal(paragraphsDrawn, 1);
  paragraphsDrawn = 0;
  act(() => renderer.update(view(PARAGRAPHS + ' More\n\nA new one', true, COUNTING)));
  assert.equal(paragraphsDrawn, 2, 'the last paragraph, then the new one');
  act(() => renderer.unmount());
});

test('the old path draws every paragraph again; a memoised view draws nothing when its text is the same', () => {
  const renderer = mount(view(PARAGRAPHS, false, COUNTING));
  paragraphsDrawn = 0;
  act(() => renderer.update(view(PARAGRAPHS + ' More', false, COUNTING)));
  assert.equal(paragraphsDrawn, 20, 'a message that is not growing is parsed whole, as before');
  paragraphsDrawn = 0;
  act(() => renderer.update(view(PARAGRAPHS + ' More', false, COUNTING)));
  assert.equal(paragraphsDrawn, 0);
  act(() => renderer.unmount());
});

test('a growing reply is drawn at most once a frame, with its newest text', () => {
  const frames: FrameRequestCallback[] = [];
  const global = globalThis as Record<string, unknown>;
  global.requestAnimationFrame = (callback: FrameRequestCallback) => frames.push(callback);
  global.cancelAnimationFrame = (id: number) => { frames[id - 1] = () => {}; };
  try {
    const renderer = mount(view('One.', true, COUNTING));
    paragraphsDrawn = 0;
    act(() => renderer.update(view('One. Two.', true, COUNTING)));
    act(() => renderer.update(view('One. Two. Three.', true, COUNTING)));
    assert.equal(paragraphsDrawn, 0, 'nothing drawn before the frame');
    assert.match(page(renderer.toJSON()), /\[One\.\]/);
    act(() => { frames.splice(0).forEach((callback) => callback(0)); });
    assert.equal(paragraphsDrawn, 1, 'one drawing for the frame');
    assert.match(page(renderer.toJSON()), /\[One\. Two\. Three\.\]/);
    act(() => renderer.update(view('One. Two. Three. Done.', false, COUNTING)));
    assert.match(page(renderer.toJSON()), /\[One\. Two\. Three\. Done\.\]/, 'a complete reply is drawn at once');
    act(() => renderer.unmount());
  } finally {
    delete global.requestAnimationFrame;
    delete global.cancelAnimationFrame;
  }
});

test('a code block keeps its Wrap and Copy state while the reply streams and when it completes', async () => {
  const global = globalThis as Record<string, unknown>;
  const clipboard: string[] = [];
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { clipboard.push(text); } } });
  global.window = { setTimeout: () => 0 };
  try {
    let text = 'Try this:\n\n```ts\nconst a = 1;\n';
    const renderer = mount(view(text, true));
    const button = (word: string) => renderer.root.findAll((node) => node.type === 'button' && (node.children.includes(word) || node.children.includes(word === 'Copy' ? 'Copied' : word)))[0]!;
    act(() => button('Wrap').props.onClick({ currentTarget: { closest: () => null } }));
    await act(async () => { button('Copy').props.onClick(); });
    assert.equal(button('Wrap').props['aria-pressed'], true);
    assert.deepEqual(clipboard, ['const a = 1;\n']);
    for (const more of ['const b = 2;\n', '```\n', '\nAfter the code.', ' More words.', '\n\n```py\nprint(1)\n```\n']) {
      text += more;
      act(() => renderer.update(view(text, true)));
      assert.equal(button('Wrap').props['aria-pressed'], true, `Wrap kept after ${JSON.stringify(more)}`);
      assert.ok(button('Copy').children.includes('Copied'), `Copied kept after ${JSON.stringify(more)}`);
    }
    act(() => renderer.update(view(text, false)));
    assert.equal(button('Wrap').props['aria-pressed'], true, 'Wrap kept once complete');
    assert.equal(renderer.root.findAll((node) => node.type === 'button' && node.props['aria-pressed'] === true).length, 1, 'the second block has its own choice');
    act(() => renderer.unmount());
  } finally {
    delete global.window;
    delete (globalThis.navigator as unknown as Record<string, unknown>).clipboard;
  }
});

test('SpeakerTurn streams a reply that is not complete, and draws the complete one as before', () => {
  const reply = HARD['an open code fence that closes']! + '\n\n' + HARD['lists that continue']!;
  const turn = (content: string, complete: boolean) => ({
    id: 'reply-1', speaker: { endpoint: 'http://127.0.0.1:8848/runtime-doors/codex', label: 'Codex' }, content, complete, createdAt: '2026-12-10T00:00:00.000Z',
  });
  const labelFor = () => 'Codex';
  const draw = (content: string, complete: boolean) => <SpeakerTurn turn={turn(content, complete) as never} labelFor={labelFor} />;
  let text = '';
  const renderer = mount(draw(text, false));
  for (const chunk of deltas(reply, 11)) {
    text += chunk;
    act(() => renderer.update(draw(text, false)));
  }
  act(() => renderer.update(draw(text, true)));
  const fresh = mount(draw(text, true));
  assert.equal(page(renderer.toJSON()), page(fresh.toJSON()));
  act(() => { renderer.unmount(); fresh.unmount(); });
});
