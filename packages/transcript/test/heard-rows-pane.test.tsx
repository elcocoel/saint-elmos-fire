// The pane's side: a spoken row is drawn as in progress (its state word, its words in the
// secondary tone), becomes the sent message in place when Orca's row settles it (the same element: no remount), and a
// row that did not go out says Not sent, why, and offers Send and Discard as round icon buttons.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import type { Turn } from '@/lib/domain/types.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript.tsx');

const CHAT = 'codex_542c9df4_2a03_4681_957d_491bf043aa2b';
const EP = `http://127.0.0.1:8848/runtime-doors/${CHAT}`;
const seenAt = new Map<string, string>();
const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
const NODES = {
  createNodeMock: (element: { type: unknown; props: Record<string, unknown> }) =>
    element.type === 'section' ? section : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) },
};
const flat = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : flat(child))).join('');

function heard(id: string, content: string, state: string, extra: Record<string, unknown> = {}): Turn {
  return { id, speaker: 'operator', content, createdAt: '2026-12-09T15:55:00.000Z', source: 'voice', complete: state !== 'listening',
    heard: { state, ...extra } } as unknown as Turn;
}

function pane(turns: Turn[], items: ItemView[], onSendHeard?: (rowId: string) => Promise<unknown>,
  onDiscardHeard?: (rowId: string) => Promise<unknown>) {
  return <OrcaTranscriptPane turns={turns} items={items} chatId={CHAT} labelFor={(e) => e} runtimeBySpeaker={{}} notices={[]}
    progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey="chat-1" onSendHeard={onSendHeard}
    onDiscardHeard={onDiscardHeard} />;
}

test('a row still being heard says so, in its own eyebrow word, and is not drawn as a sent message', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(pane([heard('optimistic:a', 'please refactor the', 'listening')], []), NODES); });
  const row = renderer.root.find((n) => n.props['data-rail-item'] === 'optimistic:a' && typeof n.type === 'string');
  assert.equal(row.props['data-heard'], 'listening');
  assert.match(row.props.className, /fm-heard-row/);
  assert.equal(flat(row.find((n) => n.props['data-row-status'] === true)), '· listening');
  assert.equal(row.findAll((n) => n.props.className === 'fm-message-copy').length, 0, 'no message actions on words not sent');
});

test('the heard row becomes Orca\'s sent row in place: the same element, no remount (and without the key it would remount)', () => {
  const items: ItemView[] = [{ itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'run the tests', turnItemId: null } as ItemView];
  const orcaRow = orcaTranscript(items, EP, { working: false, seenAt })[0]!;
  for (const keyed of [true, false]) {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => { renderer = TestRenderer.create(pane([heard('optimistic:k', 'run the tests', 'sent')], []), NODES); });
    const before = renderer.root.find((n) => n.props['data-rail-item'] === 'optimistic:k' && typeof n.type === 'string');
    const settled = keyed ? { ...orcaRow, renderKey: 'optimistic:k' } as Turn : orcaRow;
    act(() => { renderer.update(pane([settled], items)); });
    const after = renderer.root.find((n) => n.props['data-rail-item'] === 'u1' && typeof n.type === 'string');
    assert.equal(after.props['data-heard'], undefined, 'drawn as the sent message');
    assert.equal(after === before, keyed, keyed ? 'kept: the same element' : 'control: a new key remounts');
    renderer.unmount();
  }
});

const label = (button: TestRenderer.ReactTestInstance) => button.props['aria-label'] as string;
/** The speech controls' round button (SpeakerTurn's SpeechButton): its classes, the same on every one. */
const ROUND = /rounded-\[var\(--radius-full\)\]/;

test('Not sent (12 Dec): why, and two round icon buttons, Send and Discard, into this pane\'s chat; no Copy', async () => {
  const sent: string[] = [];
  const discarded: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(pane([heard('optimistic:n', 'maybe later?', 'unsent', { reason: 'Approval open', key: 'voice-input:n' })], [],
      async (rowId) => { sent.push(rowId); }, async (rowId) => { discarded.push(rowId); }), NODES);
  });
  const row = renderer.root.find((n) => n.props['data-rail-item'] === 'optimistic:n' && typeof n.type === 'string');
  assert.equal(row.props['data-heard'], 'unsent');
  assert.equal(flat(row.find((n) => n.props['data-row-status'] === true)), '· not sent', 'its state word as before');
  const line = row.find((n) => n.props.className === 'fm-heard-unsent');
  assert.equal(flat(line.find((n) => n.props.className === 'fm-heard-reason')), 'Approval open');
  const buttons = line.findAll((n) => n.type === 'button');
  assert.deepEqual(buttons.map(label), ['Send', 'Discard']);
  assert.deepEqual(buttons.map((button) => flat(button)), ['', ''], 'icons, no words');
  assert.ok(buttons.every((button) => ROUND.test(button.props.className)), 'the round icon button');
  await act(async () => { await buttons[0]!.props.onClick(); });
  await act(async () => { await buttons[1]!.props.onClick(); });
  assert.deepEqual([sent, discarded], [['optimistic:n'], ['optimistic:n']]);
  renderer.unmount();
});

test('a one-word reply held back: Not sent, no reason, the same two buttons', async () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(pane([heard('optimistic:w', 'Yeah.', 'unsent', { reason: 'One word', held: 'voice-input:w' })], [],
      async () => {}, async () => {}), NODES);
  });
  const row = renderer.root.find((n) => n.props['data-rail-item'] === 'optimistic:w' && typeof n.type === 'string');
  assert.equal(flat(row.find((n) => n.props['data-row-status'] === true)), '· not sent');
  const line = row.find((n) => n.props.className === 'fm-heard-unsent');
  assert.equal(line.findAll((n) => n.props.className === 'fm-heard-reason').length, 0, 'no "One word"');
  assert.deepEqual(line.findAll((n) => n.type === 'button').map(label), ['Send', 'Discard']);
  renderer.unmount();
});

test('an answered row says it answered, with no actions', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(pane([heard('optimistic:y', 'yes please', 'answered', { reason: 'Approved.' })], []), NODES); });
  const row = renderer.root.find((n) => n.props['data-rail-item'] === 'optimistic:y' && typeof n.type === 'string');
  assert.equal(flat(row.find((n) => n.props['data-row-status'] === true)), '· answered');
  assert.equal(row.findAll((n) => n.props.className === 'fm-heard-unsent').length, 0);
  renderer.unmount();
});

test('live words: a heard row\'s tentative tail is drawn in its own span, and the same paragraph when the pause settles it', () => {
  const tails = (node: TestRenderer.ReactTestInstance) =>
    node.findAll((n) => n.type === 'span' && n.props.className === 'fm-heard-tentative').map(flat);
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(pane([heard('optimistic:t', 'what is a mutex and the', 'listening', { tentative: 'and the' })], []), NODES);
  });
  const row = renderer.root.find((n) => n.props['data-rail-item'] === 'optimistic:t' && typeof n.type === 'string');
  const paragraph = row.find((n) => n.type === 'p');
  assert.equal(flat(paragraph), 'what is a mutex and the', 'one line: the settled words, then the tail');
  assert.deepEqual(tails(row), ['and the']);
  act(() => { renderer.update(pane([heard('optimistic:t', 'what is a mutex and the lock', 'listening', { tentative: 'and the lock' })], [])); });
  assert.deepEqual(tails(row), ['and the lock'], 'the tail grows in place');
  act(() => { renderer.update(pane([heard('optimistic:t', 'what is a mutex and a lock', 'listening')], [])); });
  assert.deepEqual(tails(row), [], 'settled: no tail');
  assert.equal(flat(row.find((n) => n.type === 'p')), 'what is a mutex and a lock');
  assert.equal(renderer.root.find((n) => n.props['data-rail-item'] === 'optimistic:t' && typeof n.type === 'string'), row, 'the same row');
  // A tail is only ever drawn while the row is heard.
  act(() => { renderer.update(pane([heard('optimistic:t', 'what is a mutex and a lock', 'sending', { tentative: 'a lock' })], [])); });
  assert.deepEqual(tails(row), []);
  renderer.unmount();
});

test('live words: the tail step wraps only the end that matches, the tail before it while the words are a frame behind', async () => {
  const { tentativeTail } = await import('../src/OrcaConversationTranscript.tsx');
  type Node = { type: string; value?: string; tagName?: string; children?: Node[] };
  const tree = (...texts: string[]): Node => ({ type: 'root', children: [{ type: 'element', tagName: 'p', children: texts.map((value) => ({ type: 'text', value })) }] });
  const drawn = (node: Node): string => node.type === 'text' ? node.value! : node.tagName === 'span' ? `[${(node.children ?? []).map(drawn).join('')}]` : (node.children ?? []).map(drawn).join('');
  const run = (source: string, tails: string[], node: Node) => { tentativeTail(tails)(node as never, { value: source }); return drawn(node); };
  assert.equal(run('what is a mutex and the', ['and the'], tree('what is a mutex and the')), 'what is a mutex [and the]');
  assert.equal(run('what is a mutex and', ['and the', 'and'], tree('what is a mutex and')), 'what is a mutex [and]', 'a frame behind');
  assert.equal(run('a b c', ['b c'], tree('a ', 'b', ' c')), 'a [b][ c]', 'across text nodes');
  assert.equal(run('a *b c*', ['b c'], tree('a ', 'b c')), 'a b c', 'markup in the tail: one tone, as before');
  assert.equal(run('what is a mutex', ['and the'], tree('what is a mutex')), 'what is a mutex', 'no match: as before');
});
