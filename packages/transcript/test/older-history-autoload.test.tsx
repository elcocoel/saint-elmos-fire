// Older history loads by itself as you near the top, Orca's way (use-native-chat-older-history-
// autoload.ts @ ccd4592: a sentinel at the top of the scroller, a 600 px prefetch margin, reobserved after each page),
// instead of Fire's "Load earlier" button. The button stays only where Orca keeps it: after a load that brought nothing
// (no progress) or without IntersectionObserver. Every automatic load keeps your place (M's rule).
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

type Observed = { callback: IntersectionObserverCallback; options?: IntersectionObserverInit; targets: unknown[]; live: boolean };
const observers: Observed[] = [];
class FakeIntersectionObserver {
  record: Observed;
  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.record = { callback, options, targets: [], live: true };
    observers.push(this.record);
  }
  observe(target: unknown) { this.record.targets.push(target); }
  unobserve() {}
  disconnect() { this.record.live = false; }
  takeRecords() { return []; }
}

function liveObservers() { return observers.filter((o) => o.live && o.targets.length > 0); }
function intersect(observed: Observed, isIntersecting = true) {
  act(() => {
    observed.callback([{ isIntersecting } as IntersectionObserverEntry], observed as unknown as IntersectionObserver);
  });
}

function rows(count: number, from = 0) {
  const items: ItemView[] = [];
  for (let i = from; i < from + count; i += 1) {
    items.push({ itemId: `u${i}`, sequence: i * 2 + 1, kind: 'message', role: 'user', text: `q${i}`, turnItemId: null });
    items.push({ itemId: `a${i}`, sequence: i * 2 + 2, kind: 'message', role: 'assistant', text: `a${i}`, turnItemId: null });
  }
  return { items, turns: orcaTranscript(items, EP, { working: false, seenAt: new Map() }) };
}

// A fake scroll element: the pane reads scrollHeight/scrollTop/clientHeight from the section, and parentElement from the content.
function nodeMocks() {
  const listeners = new Set<() => void>();
  const section = {
    scrollHeight: 2000,
    scrollTop: 0,
    clientHeight: 800,
    addEventListener(type: string, listener: () => void) { if (type === 'scroll') listeners.add(listener); },
    removeEventListener(type: string, listener: () => void) { listeners.delete(listener); },
    scrollTo() {},
  };
  const content = { parentElement: section };
  return {
    section,
    /** The reader scrolls: the position, then the scroll event (which tells Fire's follow policy the reader left the foot). */
    readerScrollsTo(top: number) {
      section.scrollTop = top;
      for (const listener of listeners) listener();
    },
    createNodeMock: (element: { type: unknown; props: Record<string, unknown> }) => {
      if (element.type === 'section') return section;
      if (typeof element.props.className === 'string' && element.props.className.includes('compact-transcript-content')) return content;
      return { parentElement: section };
    },
  };
}

function renderPane(props: { turns: ReturnType<typeof rows>['turns']; items: readonly ItemView[]; loadEarlier: { load: () => void; loading: boolean } | null; conversationKey?: string }) {
  return (
    <OrcaTranscriptPane
      turns={props.turns}
      items={props.items}
      labelFor={(endpoint) => endpoint}
      runtimeBySpeaker={{}}
      notices={[]}
      progress={null}
      missions={[]}
      emptyState={null}
      loadEarlier={props.loadEarlier}
      conversationKey={props.conversationKey ?? 'chat-1'}
    />
  );
}

function withObserver<T>(run: () => T): T {
  const scope = globalThis as { IntersectionObserver?: unknown };
  const was = scope.IntersectionObserver;
  scope.IntersectionObserver = FakeIntersectionObserver;
  observers.length = 0;
  const restore = () => { scope.IntersectionObserver = was; };
  let result: T;
  try {
    result = run();
  } catch (error) {
    restore();
    throw error;
  }
  if (result instanceof Promise) return result.finally(restore) as T;
  restore();
  return result;
}

// Text only (never a React node in an assert: its fiber graph has no end).
function textOf(node: TestRenderer.ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

function buttonTexts(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root.findAll((node) => node.type === 'button').map(textOf);
}

test('near the top the older page loads by itself, with a 600 px prefetch margin, and no button', () => {
  withObserver(() => {
    const { section, createNodeMock } = nodeMocks();
    let loads = 0;
    const first = rows(5, 10);
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderPane({ ...first, loadEarlier: { load: () => { loads += 1; }, loading: false } }), { createNodeMock });
    });
    assert.deepEqual(buttonTexts(renderer), [], 'no Load earlier button while auto-loading works');
    const [observed] = liveObservers();
    assert.ok(observed, 'the top sentinel is observed');
    assert.equal(observed.options?.root, section, 'observed in the transcript scroller');
    assert.equal(observed.options?.rootMargin, '600px 0px 0px 0px');
    intersect(observed, false);
    assert.equal(loads, 0, 'not in range: nothing loads');
    intersect(observed);
    assert.equal(loads, 1, 'in range: the older page loads');
    act(() => renderer.unmount());
  });
});

test('each page keeps your place (M) and the sentinel is observed again, so loading goes on while it stays in range', () => {
  withObserver(() => {
    const { section, readerScrollsTo, createNodeMock } = nodeMocks();
    let loads = 0;
    const load = () => { loads += 1; };
    const first = rows(5, 10);
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderPane({ ...first, loadEarlier: { load, loading: false } }), { createNodeMock });
    });
    readerScrollsTo(120);
    intersect(liveObservers()[0]!);
    assert.equal(loads, 1);
    act(() => renderer.update(renderPane({ ...first, loadEarlier: { load, loading: true } })));
    assert.equal(liveObservers().length, 0, 'not observed while a page is loading');
    // The older page lands: 3,000 px more above the row being read.
    const both = rows(10, 5);
    section.scrollHeight = 5000;
    act(() => renderer.update(renderPane({ ...both, loadEarlier: { load, loading: true } })));
    assert.equal(section.scrollTop, 120 + 3000, 'down by exactly what was added');
    act(() => renderer.update(renderPane({ ...both, loadEarlier: { load, loading: false } })));
    const again = liveObservers();
    assert.equal(again.length, 1, 'observed again after the page');
    intersect(again[0]!);
    assert.equal(loads, 2, 'still in range: the next page');
    act(() => renderer.unmount());
  });
});

test("a load that brings nothing stops auto-loading and offers Orca's button; a click loads and resumes", () => {
  withObserver(() => {
    const { createNodeMock } = nodeMocks();
    let loads = 0;
    const load = () => { loads += 1; };
    const first = rows(5, 10);
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderPane({ ...first, loadEarlier: { load, loading: false } }), { createNodeMock });
    });
    intersect(liveObservers()[0]!);
    act(() => renderer.update(renderPane({ ...first, loadEarlier: { load, loading: true } })));
    act(() => renderer.update(renderPane({ ...first, loadEarlier: { load, loading: false } })));
    assert.equal(liveObservers().length, 0, 'no progress: no more automatic loads');
    assert.deepEqual(buttonTexts(renderer), ['Load earlier messages']);
    const button = renderer.root.find((node) => node.type === 'button');
    act(() => (button.props.onClick as () => void)());
    assert.equal(loads, 2, 'the click loads');
    act(() => renderer.update(renderPane({ ...first, loadEarlier: { load, loading: true } })));
    assert.deepEqual(buttonTexts(renderer), [], 'auto-loading again once the click cleared the stop');
    act(() => renderer.unmount());
  });
});

test('a different chat does not inherit the stop', () => {
  withObserver(() => {
    const { createNodeMock } = nodeMocks();
    const load = () => {};
    const first = rows(5, 10);
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderPane({ ...first, loadEarlier: { load, loading: false } }), { createNodeMock });
    });
    intersect(liveObservers()[0]!);
    act(() => renderer.update(renderPane({ ...first, loadEarlier: { load, loading: true } })));
    act(() => renderer.update(renderPane({ ...first, loadEarlier: { load, loading: false } })));
    assert.deepEqual(buttonTexts(renderer), ['Load earlier messages']);
    act(() => renderer.update(renderPane({ ...first, loadEarlier: { load, loading: false }, conversationKey: 'chat-2' })));
    assert.deepEqual(buttonTexts(renderer), []);
    assert.equal(liveObservers().length, 1);
    act(() => renderer.unmount());
  });
});

test('without IntersectionObserver the button stays; with no older history there is no row at all', () => {
  const { createNodeMock } = nodeMocks();
  const first = rows(5, 10);
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(renderPane({ ...first, loadEarlier: { load: () => {}, loading: false } }), { createNodeMock });
  });
  assert.deepEqual(buttonTexts(renderer), ['Load earlier messages']);
  act(() => renderer.update(renderPane({ ...first, loadEarlier: null })));
  assert.deepEqual(buttonTexts(renderer), []);
  assert.equal(renderer.root.findAll((node) => node.props['data-older-history'] !== undefined).length, 0);
  act(() => renderer.unmount());
});

test("while a page loads, Orca's quiet label shows only after 200 ms", async () => {
  await withObserver(async () => {
    const { createNodeMock } = nodeMocks();
    const first = rows(5, 10);
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderPane({ ...first, loadEarlier: { load: () => {}, loading: true } }), { createNodeMock });
    });
    const status = () => renderer.root.findAll((node) => node.props.role === 'status' && node.type === 'span');
    assert.equal(status().length, 1);
    assert.equal(textOf(status()[0]!), '', 'nothing for a page that lands quickly');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });
    assert.equal(textOf(status()[0]!), 'Loading earlier messages…');
    act(() => renderer.unmount());
  });
});

// The cut: the held window began inside a settled turn whose turn item was older. The page that brings that turn item
// would fold the turn's work (Orca's fold) and take away the rows being read; the pane keeps that turn open instead.
function cutTurn() {
  const orcaItem = (itemId: string, sequence: number, kind: string, extra: Partial<ItemView>, body: Record<string, unknown> = {}): ItemView =>
    ({ itemId, sequence, kind, turnItemId: 'T1', ...extra, orca: { body: { kind, ...body }, observedAt: 1000 + sequence } });
  const older: ItemView[] = [
    orcaItem('u1', 1, 'message', { role: 'user', text: 'do it' }),
    { itemId: 'T1', sequence: 2, kind: 'turn', turnItemId: null, turn: { state: 'completed', outcome: 'success' }, orca: { body: { kind: 'turn', state: 'completed', outcome: 'success', userItemId: 'u1', startedAt: 10_000, requestedAt: 9_000, completedAt: 21_000 }, observedAt: 21_000 } },
  ];
  const held: ItemView[] = [
    orcaItem('a1', 4, 'message', { role: 'assistant', text: 'checking the cut row' }),
    orcaItem('k1', 5, 'tool-call', {}, { name: 'Bash' }),
    orcaItem('a2', 8, 'message', { role: 'assistant', text: 'done' }),
  ];
  const speaker = { endpoint: EP };
  const heldTurns = [
    { id: 'a1', createdAt: 'a', turnId: 'T1', speaker, content: 'checking the cut row', complete: true },
    { id: 'k1', createdAt: 'a', turnId: 'T1', speaker, content: '', activity: { kind: 'tool_use', label: 'Bash' } },
    { id: 'a2', createdAt: 'a', turnId: 'T1', speaker, content: 'done', complete: true },
  ] as unknown as ReturnType<typeof rows>['turns'];
  const allTurns = [{ id: 'u1', createdAt: 'a', turnId: 'T1', speaker: 'operator', content: 'do it', complete: true }, ...heldTurns] as unknown as ReturnType<typeof rows>['turns'];
  return { held, heldTurns, all: [...older, ...held], allTurns };
}

test('an older page that brings a cut turn\'s turn item keeps that turn open: the rows being read stay', () => {
  withObserver(() => {
    const { createNodeMock } = nodeMocks();
    const cut = cutTurn();
    const load = () => {};
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderPane({ turns: cut.heldTurns, items: cut.held, loadEarlier: { load, loading: false } }), { createNodeMock });
    });
    assert.equal(textOf(renderer.root).includes('checking the cut row'), true);
    intersect(liveObservers()[0]!);
    act(() => renderer.update(renderPane({ turns: cut.heldTurns, items: cut.held, loadEarlier: { load, loading: true } })));
    act(() => renderer.update(renderPane({ turns: cut.allTurns, items: cut.all, loadEarlier: { load, loading: true } })));
    act(() => renderer.update(renderPane({ turns: cut.allTurns, items: cut.all, loadEarlier: null })));
    const text = textOf(renderer.root);
    assert.equal(text.includes('Worked for'), true, 'the turn bar came with the page');
    assert.equal(text.includes('checking the cut row'), true, 'its work is still shown');
    act(() => renderer.unmount());
  });
});

test('a turn already held whole folds as Orca folds it (only the cut turn is kept open)', () => {
  withObserver(() => {
    const { createNodeMock } = nodeMocks();
    const cut = cutTurn();
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderPane({ turns: cut.allTurns, items: cut.all, loadEarlier: null }), { createNodeMock });
    });
    const text = textOf(renderer.root);
    assert.equal(text.includes('Worked for'), true);
    assert.equal(text.includes('checking the cut row'), false, 'folded');
    act(() => renderer.unmount());
  });
});
