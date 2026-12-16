// Path links: a local path in a reply (`/Users/someone/…/SHEET.md` in backticks) opens the file. Orca 1.4.255 (stablyai/orca @ ccd4592, native-chat-file-link-tree.ts)
// links a path in an agent's words, as plain text or inline code, once the chat's host finds it: absolute, `~/`,
// relative to the chat's folder, `file:line`, a bare filename in inline code; never a version, a model name or a URL.
// The link is the same one a markdown link to the file is: a plain click opens it with the Mac's default app.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { fromMarkdown } from 'mdast-util-from-markdown';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';
import { linkNativeChatFilePaths } from '../src/orca/components/native-chat/links/native-chat-file-link-tree.ts';
import { nativeChatFileLinkTarget } from '../src/orca/shared/native-chat-href-routing.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { MarkdownView, MarkdownViewHostContext } = await import('@/shared/transcript-widgets/MarkdownView.tsx');
const { NATIVE_CHAT_MARKDOWN_IMAGE_HOST } = await import('../src/orca/components/native-chat/media/images/NativeChatMarkdownImage.tsx');
const { NativeChatScopeContext } = await import('../src/orca/components/native-chat/media/text/NativeChatTextAttachments.tsx');
const { NativeChatFileLinkExistenceProvider, NativeChatFilePathLinks } = await import(
  '../src/orca/components/native-chat/links/NativeChatFilePathLinks.tsx'
);
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript.tsx');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const CHAT = 'claude_00000000_0000_0000_0000_00000000path';
const EP = `http://127.0.0.1:8848/runtime-doors/${CHAT}`;
const SHEET = '/Users/someone/code/fire/.gate/first-run-mockups/SHEET.md';
/** A coordinator's reply whose path didn't open, word for word. */
const CORDINATOR_REPLY = `The sheet is at \`${SHEET}\`.`;

type Node = { type: string; value?: string; url?: string; children?: Node[] };
/** Each link the pass made: where it points (decoded as the click reads it) and what it wraps. */
function linksIn(markdown: string, existing: readonly string[] | ((path: string) => boolean)): { target: string; label: string; code: boolean }[] {
  const tree = fromMarkdown(markdown) as unknown as Node;
  const found = typeof existing === 'function' ? existing : (path: string) => existing.includes(path);
  linkNativeChatFilePaths(tree as never, (link) => found(link.pathText));
  const out: { target: string; label: string; code: boolean }[] = [];
  const visit = (node: Node) => {
    if (node.type === 'link') {
      const where = nativeChatFileLinkTarget(node.url);
      const child = node.children?.[0];
      out.push({ target: where ? `${where.pathText}${where.line ? `:${where.line}` : ''}` : `web ${node.url}`, label: child?.value ?? '', code: child?.type === 'inlineCode' });
      return;
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  return out;
}

test('Orca links the coordinator’s backticked path once the host finds it, and leaves it as code while it doesn’t', () => {
  assert.deepEqual(linksIn(CORDINATOR_REPLY, [SHEET]), [{ target: SHEET, label: SHEET, code: true }]);
  assert.deepEqual(linksIn(CORDINATOR_REPLY, []), []);
});

test('which paths count, in inline code and in prose (Orca’s rules)', () => {
  const exists = ['/Users/someone/a.md', '~/notes/today.md', 'docs/STATUS.md', 'src/app.py', 'README.md', 'Makefile', '/tmp/My Docs/plan.md'];
  // Inline code: the whole code is one path, or a bare filename.
  assert.deepEqual(linksIn('`~/notes/today.md` `README.md` `Makefile` `docs/STATUS.md:12`', exists), [
    { target: '~/notes/today.md', label: '~/notes/today.md', code: true },
    { target: 'README.md', label: 'README.md', code: true },
    { target: 'Makefile', label: 'Makefile', code: true },
    { target: 'docs/STATUS.md:12', label: 'docs/STATUS.md:12', code: true },
  ]);
  // Prose: a path needs a separator; its line rides along; sentence punctuation stays outside.
  assert.deepEqual(linksIn('See /Users/someone/a.md, then src/app.py:42. Also "/tmp/My Docs/plan.md".', exists), [
    { target: '/Users/someone/a.md', label: '/Users/someone/a.md', code: false },
    { target: 'src/app.py:42', label: 'src/app.py:42', code: false },
    { target: '/tmp/My Docs/plan.md', label: '/tmp/My Docs/plan.md', code: false },
  ]);
  // Never: a bare word in prose, a version or model name in code, a URL's path, an unknown path, a code block.
  const everything = () => true;
  assert.deepEqual(linksIn('README.md is here; `v1.2.3` and `gpt-5.6-luna`; https://example.com/a/b.md', everything), []);
  assert.deepEqual(linksIn('```\n/Users/someone/a.md\n```', everything), []);
  assert.deepEqual(linksIn('`docs/missing.md`', exists), []);
  // A markdown link stays the link it was; its destination is read the same way.
  assert.deepEqual(linksIn('[the status](docs/STATUS.md#L10)', []), [{ target: 'docs/STATUS.md:10', label: 'the status', code: false }]);
});

// ── drawn: the per-chat checker asks the engine; the link is the markdown link's ────────────────────────────────

type Call = { url: string; init?: RequestInit };
function engine(existing: readonly string[], calls: Call[]) {
  return async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    calls.push({ url: href, init });
    const path = new URL(href, 'http://door').searchParams.get('path') ?? '';
    if (href.includes('/files/resolve')) {
      return new Response(JSON.stringify(existing.includes(path)
        ? { ok: true, path, exists: true, directory: false, inWorkspace: true, readable: true }
        : { ok: false, error: "That file isn't one this chat names." }), { status: existing.includes(path) ? 200 : 404 });
    }
    return new Response(JSON.stringify({ ok: true, outcome: 'opened' }));
  };
}

async function settle() {
  for (let round = 0; round < 6; round += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

function anchors(root: TestRenderer.ReactTestInstance) {
  return root.findAll((n) => n.type === 'a' && typeof n.props['data-native-chat-file-link'] === 'string');
}

test('drawn: the backticked path becomes the same link a markdown link is, and a click opens it with the default app', async () => {
  const calls: Call[] = [];
  const saved = globalThis.fetch;
  globalThis.fetch = engine([SHEET], calls) as typeof fetch;
  try {
    let view!: TestRenderer.ReactTestRenderer;
    const tree = (streaming: boolean) => (
      <NativeChatScopeContext.Provider value={{ sessionId: CHAT, onNotice: () => {} }}>
        <MarkdownViewHostContext.Provider value={NATIVE_CHAT_MARKDOWN_IMAGE_HOST}>
          <NativeChatFileLinkExistenceProvider sessionId={CHAT}>
            <NativeChatFilePathLinks streaming={streaming}>
              <MarkdownView>{`${CORDINATOR_REPLY} Not this one: \`/Users/someone/gone.md\`.`}</MarkdownView>
            </NativeChatFilePathLinks>
          </NativeChatFileLinkExistenceProvider>
        </MarkdownViewHostContext.Provider>
      </NativeChatScopeContext.Provider>
    );
    act(() => { view = TestRenderer.create(tree(true)); });
    await settle();
    assert.equal(calls.length, 0, 'nothing is asked while the text still streams');
    assert.equal(anchors(view.root).length, 0);
    act(() => view.update(tree(false)));
    await settle();
    assert.deepEqual(calls.map((c) => new URL(c.url, 'http://door').searchParams.get('path')).sort(), ['/Users/someone/gone.md', SHEET].sort());
    const links = anchors(view.root);
    assert.equal(links.length, 1, 'only the path the host found');
    const link = links[0]!;
    assert.equal(link.props['data-native-chat-file-link'], SHEET);
    assert.equal(link.props.title, SHEET);
    assert.equal(link.findByType('code').children.join(''), SHEET, 'the code is the link’s label');
    assert.equal(view.root.findAll((n) => n.type === 'code').length, 2, 'the missing path stays code');
    calls.length = 0;
    await act(async () => {
      link.props.onClick({ preventDefault() {}, stopPropagation() {}, metaKey: false, ctrlKey: false, shiftKey: false });
    });
    await settle();
    const open = calls.find((c) => c.url.endsWith('/files/open'));
    assert.ok(open, 'the click asks the engine to open it');
    assert.deepEqual(JSON.parse(String(open!.init?.body)), { path: SHEET, how: 'default' });
  } finally {
    globalThis.fetch = saved;
  }
});

// ── in the pane: the agent's words link paths, as in Orca; the person's own words don't ─────────────────────────

let sequence = 0;
function message(role: string, text: string): ItemView {
  sequence += 1;
  return { itemId: `msg-${sequence}`, sequence, kind: 'message', role, text, turnItemId: 'turn-1',
    orca: { turnScope: { kind: 'turn', turnItemId: 'turn-1' }, body: { kind: 'message', role, blocks: [{ type: 'text', text }] } } } as ItemView;
}
const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
const NODES = {
  createNodeMock: (element: { type: unknown }) =>
    element.type === 'section' ? section : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, width: 0, height: 0 }) },
};

test('in the pane: the agent’s reply links its path; the person’s message keeps theirs as words', async () => {
  const calls: Call[] = [];
  const saved = globalThis.fetch;
  globalThis.fetch = engine([SHEET], calls) as typeof fetch;
  try {
    const items = [message('user', `Where is \`${SHEET}\`?`), message('assistant', CORDINATOR_REPLY)];
    const turns = orcaTranscript(items, EP, { working: false, seenAt: new Map() });
    let pane!: TestRenderer.ReactTestRenderer;
    act(() => {
      pane = TestRenderer.create(
        <OrcaTranscriptPane turns={turns} items={items} chatId={CHAT} labelFor={(e) => e} runtimeBySpeaker={{}} notices={[]}
          progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey="paths" />,
        NODES,
      );
    });
    await settle();
    const links = anchors(pane.root);
    assert.equal(links.length, 1, 'one link: the agent’s');
    assert.equal(links[0]!.props['data-native-chat-file-link'], SHEET);
    assert.equal(pane.root.findAll((n) => n.type === 'code').length, 2);
  } finally {
    globalThis.fetch = saved;
  }
});
