// Each chat's context as a
// stroke around its logo (the composer wheel's numbers and threshold, read for the rows on screen), every working light
// breathing in step, and a Key that lists exactly what a row can carry.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';

// Every row is on screen at once: the observer reports each element it is given as intersecting.
const observed: object[] = [];
(globalThis as Record<string, unknown>).IntersectionObserver = class {
  constructor(private readonly callback: (entries: { target: object; isIntersecting: boolean }[]) => void) {}
  observe(target: object) {
    observed.push(target);
    queueMicrotask(() => this.callback([{ target, isIntersecting: true }]));
  }
  unobserve() {}
  disconnect() {}
};

const { OrcaPanel, Dot } = await import('../src/OrcaPanel.tsx');
const { pickHome } = await import('@elmo/orca-client/homes');

const NOW = 1794785437832;
const chat = (sessionId: string, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: 'claude', state: 'done', background: false, outcome: 'success',
  lastActiveAt: NOW - 60_000, selectable: true, ...extra,
});
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [{ id: 'p1', name: 'fire', lastActiveAt: NOW, workspaces: [{
    id: 'w1', name: 'main', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
    chats: [chat('claude_full'), chat('claude_light'), chat('claude_none'), chat('claude_locked', { selectable: false })],
  }] }],
};
const CONTEXT: Record<string, unknown> = {
  claude_full: { kind: 'report', usedTokens: 930_000, windowTokens: 1_000_000, percentage: 93 },
  claude_light: { kind: 'report', usedTokens: 120_000, windowTokens: 1_000_000, percentage: 12 },
  claude_none: null,
  claude_locked: { kind: 'report', usedTokens: 1, windowTokens: 2, percentage: 50 },
};
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

test("each logo wears its chat's context: the wheel's proportion, red past its threshold; none when the chat reports none", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const id = decodeURIComponent(url.split('/')[3]!);
    asked.push(id);
    return new Response(JSON.stringify({ sessionId: id, model: null, effort: null, fastMode: null, models: [], context: CONTEXT[id] }));
  }) as typeof fetch;
  let renderer!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(<OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} />, { createNodeMock: () => ({ querySelectorAll: () => [] }) });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    const row = (id: string) => renderer.root.find((n) => n.type === 'button' && n.props['data-session-id'] === id);
    const ring = (id: string) => row(id).findAll((n) => n.type === 'svg' && n.props.className === 'fm-context-ring');
    assert.deepEqual([...new Set(asked)].sort(), ['claude_full', 'claude_light', 'claude_none'],
      'each row on screen reads its own chat; a chat this door may not open is never asked (the engine would refuse it)');
    assert.equal(ring('claude_full').length, 1);
    assert.equal(ring('claude_full')[0]!.props['data-critical'], '', '93%: past the wheel\'s 90% threshold');
    assert.equal(ring('claude_full')[0]!.props.style['--fm-context-left'], String(1 - 93 / 100));
    assert.equal(ring('claude_light')[0]!.props['data-critical'], undefined);
    assert.equal(ring('claude_none').length, 0, 'no context reported: no stroke');
    assert.match(String(row('claude_full').props.title), /Context 930k of 1M tokens, 93% used/);
  } finally {
    act(() => renderer?.unmount());
    globalThis.fetch = real;
  }
});

test('a light that starts working later breathes in step with the others (its breath starts at the shared origin)', () => {
  const animations: { startTime: number | null }[] = [];
  const nodeMock = () => {
    const animation = { startTime: 1234 as number | null };
    animations.push(animation);
    return { getAnimations: () => [animation] };
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<Dot state="waiting" />, { createNodeMock: nodeMock }); });
  act(() => { renderer.update(<Dot state="working" />); });
  assert.ok(animations.length >= 1);
  assert.ok(animations.every((a) => a.startTime === 0));
  act(() => renderer.unmount());
});

test('the Key lists exactly what a row can carry, and nothing else', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<OrcaPanel tree={null} error={null} selectedId={null} onSelect={() => {}} />); });
  const key = renderer.root.find((n) => n.type === 'details' && n.props.className === 'fm-key');
  const words = () => key.findAll((n) => n.type === 'li' && n.props.className !== 'fm-key-close').map(textOf);
  assert.deepEqual(words(), [
    'working',
    'working, background',
    'needs you',
    'finished with an error',
    'done or idle',
    'unheard reply',
    'context used',
    "a coordinator's workers",
    "not in Orca's sidebar",
  ]);
  // the two "needs you" states share one light: the Key draws the permission one, and the row's own tooltip says which
  assert.deepEqual(key.findAll((n) => n.props.className === 'fm-dot').map((n) => [n.props['data-s'], n.props['data-background'] ?? null]),
    [['working', null], ['working', ''], ['blocked', null], ['failed', null]]);
  // another app's list: no row of it can be missing from Orca's sidebar
  act(() => pickHome('goose'));
  assert.equal(words().at(-1), "a coordinator's workers");
  act(() => pickHome('orca'));
  act(() => renderer.unmount());
});
