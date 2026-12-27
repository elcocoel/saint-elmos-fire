// Companion tests: Orca's provider logos for the agent marks, and the side panel's
// optional model line (packages/ui/src/orca/components/agent/AgentIcon.tsx, packages/orca-client/src/chat-facts.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { AgentIcon, agentIconKind, agentIconName } from '@elmo/ui/orca/components/agent/AgentIcon.tsx';
import { chatFactsLine, MODEL_LINE_STORAGE_KEY, readModelLine, writeModelLine } from '@elmo/orca-client/chat-facts.ts';

test('logos: Orca marks per agent, favicons bundled, a letter for the rest', () => {
  assert.equal(agentIconKind('claude'), 'claude');
  assert.equal(agentIconKind('codex'), 'openai');
  assert.equal(agentIconKind('opencode'), 'opencode');
  assert.equal(agentIconKind('omp'), 'omp');
  assert.equal(agentIconKind('grok'), 'favicon');
  assert.equal(agentIconKind('antigravity'), 'favicon');
  assert.equal(agentIconKind('goose'), 'goose');
  assert.equal(agentIconKind('pi'), 'pi');
  assert.equal(agentIconKind('zed'), 'letter');
  assert.equal(agentIconKind(null), 'letter');
  assert.equal(agentIconName('opencode'), 'OpenCode');
  assert.equal(agentIconName('goose'), 'Goose');
  assert.equal(agentIconName('pi'), 'Pi');
  assert.equal(agentIconName('zed'), 'Zed');
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<AgentIcon agent="claude" />);
  });
  assert.equal(renderer.root.findByType('svg').props.width, 14);
  act(() => renderer.update(<AgentIcon agent="grok" size={12} />));
  const img = renderer.root.findByType('img');
  assert.match(String(img.props.src), /grok\.png$/);
  assert.equal(img.props.width, 12);
  act(() => renderer.update(<AgentIcon agent="goose" />));
  assert.equal(renderer.root.findByType('svg').props.fill, 'currentColor');
  assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /"id"|url\(#/, 'many stand on one page: no fixed id');
  act(() => renderer.update(<AgentIcon agent="pi" />));
  assert.equal(renderer.root.findByType('svg').props.fill, 'currentColor');
  assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /"id"|url\(#/, 'many stand on one page: no fixed id');
  act(() => renderer.update(<AgentIcon agent="zed" />));
  assert.match(JSON.stringify(renderer.toJSON()), /"Z"/);
});

test('model line: the label, the short effort and the context; off by default, kept per browser', () => {
  assert.equal(
    chatFactsLine({ model: 'claude-opus-5-5', effort: 'xhigh', context: { kind: 'report', usedTokens: 1, windowTokens: 2, percentage: 47 }, models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }] }),
    'Claude Opus 5.5 · XHigh · 47%',
  );
  assert.equal(chatFactsLine({ model: 'omlx/a', effort: null, context: null }), 'omlx/a');
  assert.equal(chatFactsLine({ model: null, effort: null, context: null }), '');
  const store = new Map<string, string>();
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    assert.equal(readModelLine(), false);
    writeModelLine(true);
    assert.equal(store.get(MODEL_LINE_STORAGE_KEY), 'on');
    assert.equal(readModelLine(), true);
    writeModelLine(false);
    assert.equal(store.has(MODEL_LINE_STORAGE_KEY), false);
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = previous;
  }
});
