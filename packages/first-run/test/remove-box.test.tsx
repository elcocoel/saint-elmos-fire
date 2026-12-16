// An installed box's Remove on setup's page one: its own button, then one plain line with
// Keep and Remove; nothing is removed without that second, deliberate press; the engine is asked with {confirm: true}.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

register('data:text/javascript,' + encodeURIComponent("export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"), import.meta.url);
const { RemoveBox, REMOVE_COPY, CONSENT_GUARD_MS } = await import('../src/frames.tsx');
const { removeBox } = await import('../src/downloads.ts');

const text = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
const buttons = (root: TestRenderer.ReactTestInstance) => root.findAll((n) => n.type === 'button');
const press = (root: TestRenderer.ReactTestInstance, words: string) =>
  act(async () => { await buttons(root).find((b) => text(b) === words)!.props.onClick(); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('Remove asks first, in one line; Keep and a carried-over press remove nothing', async () => {
  const removed: string[] = [];
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    view = TestRenderer.create(<RemoveBox label="Chatterbox" kind="voice" onRemove={async () => { removed.push('chatterbox'); }} />);
  });
  const root = view.root;
  assert.deepEqual(buttons(root).map(text), ['Remove']);
  await press(root, 'Remove');
  assert.equal(text(root.findByType('p')), REMOVE_COPY.ask('Chatterbox', 'voice'));
  assert.equal(REMOVE_COPY.ask('Chatterbox', 'voice'), 'Remove Chatterbox from this machine?');
  assert.deepEqual(buttons(root).filter((b) => b.props['aria-label'] !== 'Close').map(text), ['Remove']);
  await press(root, 'Remove'); // the same press again, at once: ignored
  assert.deepEqual(removed, []);
  act(() => buttons(root).find((b) => b.props['aria-label'] === 'Close')!.props.onClick()); // its × is the way back
  assert.deepEqual(buttons(root).map(text), ['Remove']);
  assert.deepEqual(removed, []);

  await press(root, 'Remove');
  await act(async () => { await wait(CONSENT_GUARD_MS + 50); });
  await press(root, 'Remove');
  assert.deepEqual(removed, ['chatterbox']);
});

test('what the engine says when it can’t remove the box stays on the row', async () => {
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    view = TestRenderer.create(<RemoveBox label="Nemotron Unified" kind="ears" onRemove={async () => { throw new Error('Required by Whisper (turbo).'); }} />);
  });
  await press(view.root, 'Remove');
  await act(async () => { await wait(CONSENT_GUARD_MS + 50); });
  await press(view.root, 'Remove');
  assert.equal(text(view.root.find((n) => n.props.role === 'alert')), 'Required by Whisper (turbo).');
});

test('the engine is asked to remove a box only with the person’s confirmation in the request', async () => {
  const asked: { url: string; body: unknown }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    asked.push({ url, body: JSON.parse(String(init?.body)) });
    return { ok: true, status: 200, json: async () => ({ id: 'kitten', removed: [] }) } as unknown as Response;
  };
  await removeBox('kitten', fetcher);
  assert.deepEqual(asked, [{ url: '/api/voice-boxes/kitten/remove', body: { confirm: true } }]);
});
