// The transcript takes a `foot`, drawn as
// the last thing in its scroll content, below the latest turn and the hints after it (ChatFloor.tsx puts the live
// pane's queued messages there). It sits inside the content, so the stay-at-foot observer sees it grow.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';

// The pane draws Markdown, whose module imports KaTeX's stylesheet; ESM has no CSS, so it loads as an empty module here.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript.tsx');

const EP = 'http://127.0.0.1:8848/runtime-doors/codex_x';

function rows(count: number) {
  const items: ItemView[] = [];
  for (let i = 0; i < count; i += 1) {
    items.push({ itemId: `u${i}`, sequence: i * 2 + 1, kind: 'message', role: 'user', text: `q${i}`, turnItemId: null });
    items.push({ itemId: `a${i}`, sequence: i * 2 + 2, kind: 'message', role: 'assistant', text: `a${i}`, turnItemId: null });
  }
  return { items, turns: orcaTranscript(items, EP, { working: false, seenAt: new Map() }) };
}

const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
const createNodeMock = (element: { type: unknown }) => (element.type === 'section' ? section : { parentElement: section });

function render(foot: React.ReactNode, extra: { notices?: { text: string }[]; progress?: string | null } = {}) {
  const { items, turns } = rows(3);
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <OrcaTranscriptPane
        turns={turns}
        items={items}
        labelFor={(endpoint) => endpoint}
        runtimeBySpeaker={{}}
        notices={extra.notices ?? []}
        progress={extra.progress ?? null}
        missions={[]}
        emptyState={null}
        loadEarlier={null}
        conversationKey="chat-1"
        foot={foot}
      />,
      { createNodeMock },
    );
  });
  return renderer;
}

/** The scroll content's direct children, as kinds (strings only in asserts: a React node's fiber graph has no end). */
function contentChildren(renderer: TestRenderer.ReactTestRenderer): string[] {
  const content = renderer.root.find((node) => typeof node.props.className === 'string' && node.props.className.includes('compact-transcript-content'));
  return content.children.map((child) => {
    if (typeof child === 'string') return 'text';
    if (child.props['data-test-foot'] !== undefined) return 'foot';
    return String(typeof child.type === 'string' ? child.type : (child.type as { name?: string }).name ?? 'component');
  });
}

test('the foot is the last thing in the scroll content, after the latest turn', () => {
  const renderer = render(<div data-test-foot="">queued</div>);
  const kinds = contentChildren(renderer);
  assert.equal(kinds.at(-1), 'foot', kinds.join(','));
  assert.equal(kinds.filter((k) => k === 'foot').length, 1);
  const section = renderer.root.find((node) => node.type === 'section');
  assert.equal(section.findAll((node) => node.props['data-test-foot'] !== undefined).length, 1, 'inside the scroll section');
  act(() => renderer.unmount());
});

test('the foot stays last after the turn hints (notices, progress)', () => {
  const renderer = render(<div data-test-foot="">queued</div>, { notices: [{ text: 'a notice' }], progress: 'working on it' });
  const kinds = contentChildren(renderer);
  assert.equal(kinds.at(-1), 'foot', kinds.join(','));
  act(() => renderer.unmount());
});

test('without a foot nothing is added', () => {
  const withFoot = contentChildren(render(<div data-test-foot="">queued</div>));
  const without = contentChildren(render(null));
  assert.equal(without.length, withFoot.length - 1, `${without.join(',')} | ${withFoot.join(',')}`);
  assert.ok(!without.includes('foot'));
});

test('a view made smaller keeps a reader at the newest line, and leaves one who scrolled up', () => {
  const observers: ((changed: { target: unknown }[]) => void)[] = [];
  const watched: unknown[] = [];
  const before = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { constructor(run: (changed: { target: unknown }[]) => void) { observers.push(run); } observe(node: unknown) { watched.push(node); } unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  const view = section as typeof section & { parentElement?: { hasAttribute(): boolean } };
  view.parentElement = { hasAttribute: () => false };
  try {
    const renderer = render(null);
    assert.ok(watched.includes(section), 'the view itself is watched');
    section.scrollTop = 1200; // at the foot: 2000 - 800
    section.clientHeight = 620; // the message box came
    observers.forEach((run) => run([{ target: section }]));
    assert.equal(section.scrollTop, 2000, 'put at the foot (the browser clamps it)');
    section.scrollTop = 1360; // at the foot of the smaller view, then pulled up by a finger
    section.clientHeight = 640;
    observers.forEach((run) => run([{ target: section }]));
    section.scrollTop = 1340;
    section.clientHeight = 700;
    observers.forEach((run) => run([{ target: section }]));
    assert.equal(section.scrollTop, 1340, 'pulled up a little while the view changes: the place it was pulled to');
    section.scrollTop = 400;
    section.clientHeight = 500;
    observers.forEach((run) => run([{ target: section }]));
    assert.equal(section.scrollTop, 400, 'someone reading further up stays there');
    act(() => renderer.unmount());
  } finally {
    globalThis.ResizeObserver = before;
    delete view.parentElement;
    Object.assign(section, { scrollTop: 0, clientHeight: 800 });
  }
});
