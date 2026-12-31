// Road item A11: a chat's state stays visible in a pane that isn't selected: its queued messages
// "and anything related to the state of that chat". Orca (stablyai/orca @ ccd4592, the build of 1.4.255) draws every
// split pane's whole chat, dimmed a little when unfocused, and a press on its controls acts on that pane's own chat.
// The watched pane (ChatFloor.tsx WatchedPane) now draws, from its own watch feed, Orca's queued cards and the approval
// card as the live pane does, each acting on its own chat through the engine's card routes, and says its own errors.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatQueue, ItemView, QueuedMessage } from '@elmo/orca-client/companion-api.ts';
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const {
  answerWatchedApproval,
  PaneAttentionRow,
  WatchedPaneFoot,
  watchedApproval,
  WATCHED_QUEUE_FAILED,
} = await import('../src/WatchedPaneState.tsx');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as Record<string, unknown>).document ??= { activeElement: null, body: null };

const CHAT = 'codex_11111111_2222_3333_4444_555555555555';
const card = (messageId: string, text: string, position: number): QueuedMessage => ({
  messageId, position, state: 'waiting', body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
});
const queue = (...cards: QueuedMessage[]): ChatQueue => ({ queuedMessages: cards, queuePause: null, nextQueuedMessageId: cards[0]?.messageId ?? null });
const EMPTY = queue();
const approvalItem = (itemId: string, sequence: number, extra: Partial<NonNullable<ItemView['approval']>> = {}): ItemView => ({
  itemId, sequence, revision: 3, kind: 'approval',
  approval: { title: 'Run a command?', detail: 'touch /tmp/x', options: [{ id: 'accept', label: 'Allow' }, { id: 'decline', label: 'Deny' }], state: 'pending', ...extra },
});
const settle = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });

type Call = { url: string; method: string; body: unknown };
function stubFetch(answer: (call: Call) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const { status, body } = answer(call);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = before; } };
}

const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
const buttonNamed = (root: TestRenderer.ReactTestInstance, name: string) =>
  root.findAll((n) => n.type === 'button' && (n.props['aria-label'] === name || textOf(n).trim() === name))[0];

// ── the approval waiting in this chat ───────────────────────────────────────

test('watchedApproval: the oldest approval Orca still waits on, as Fire\'s consent request', () => {
  const items = [approvalItem('late', 9), approvalItem('done', 2, { state: 'resolved' }), approvalItem('first', 4)];
  assert.deepEqual(watchedApproval(items, ['late', 'first']), {
    requestId: 'first', command: 'Run a command?', description: 'touch /tmp/x',
    options: [{ value: 'accept', label: 'Allow' }, { value: 'decline', label: 'Deny' }],
  });
  assert.equal(watchedApproval(items, []), null, 'nothing actionable: no card');
  assert.equal(watchedApproval(items, ['done']), null, 'a resolved approval is not drawn');
  assert.equal(watchedApproval([{ itemId: 'm', kind: 'message', text: 'hi' }], ['m']), null, 'only approvals');
  const bare = watchedApproval([{ itemId: 'a', kind: 'approval', approval: { title: 'Edit a file?', options: [] } }], ['a']);
  assert.equal(bare?.description, 'Edit a file?', 'the title stands in for a missing detail, as the engine does for the live card');
});

test('answerWatchedApproval: posts the choice to the chat\'s own approval route; says why when it was refused', async () => {
  const net = stubFetch(({ url }) => (url.endsWith('/ap2') ? { status: 409, body: { ok: false, error: 'That request is no longer waiting.' } } : { status: 200, body: { ok: true } }));
  try {
    assert.deepEqual(await answerWatchedApproval(CHAT, 'ap1', 'accept'), { ok: true });
    assert.deepEqual(net.calls[0], { url: `/api/chats/${CHAT}/approvals/ap1`, method: 'POST', body: { optionId: 'accept' } });
    assert.deepEqual(await answerWatchedApproval(CHAT, 'ap2', 'accept'), { ok: false, error: 'That request is no longer waiting.' });
  } finally {
    net.restore();
  }
});

// ── the pane's foot: the approval card, then Orca's queued cards ───────────

function renderFoot(props: Partial<React.ComponentProps<typeof WatchedPaneFoot>> = {}) {
  const errors: (string | null)[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <WatchedPaneFoot sessionId={CHAT} queue={EMPTY} working items={[]} actionable={[]} onError={(e) => errors.push(e)} {...props} />,
    );
  });
  return { root: renderer.root, errors, renderer };
}

test('foot: nothing waiting draws no card, only the queue\'s live region (kept mounted, as the live pane\'s is)', () => {
  const { root } = renderFoot();
  assert.equal(root.findAll((n) => n.props?.['data-widget-body'] === 'consent-approval').length, 0);
  assert.equal(root.findAll((n) => n.props?.className === 'fm-queue-card').length, 0);
  assert.equal(root.findByProps({ className: 'fm-queue-region' }).props['aria-live'], 'polite');
});

test('foot: the queued cards show with Steer and Delete; each acts on this pane\'s own chat', async () => {
  const net = stubFetch(() => ({ status: 200, body: { ok: true } }));
  try {
    const { root, errors } = renderFoot({ queue: queue(card('m1', 'then the tests', 0)) });
    assert.match(textOf(root.findByProps({ className: 'fm-queue-card-line' })), /then the tests/);
    assert.equal(buttonNamed(root, 'More actions'), undefined, 'no edit menu here: a click focuses the pane, whose live list edits');
    await act(async () => { buttonNamed(root, 'Steer').props.onClick(); });
    await settle();
    await act(async () => { buttonNamed(root, 'Delete').props.onClick(); });
    await settle();
    assert.deepEqual(net.calls.map((c) => [c.method, c.url]), [
      ['POST', `/api/chats/${CHAT}/queue/m1/send`],
      ['DELETE', `/api/chats/${CHAT}/queue/m1`],
    ]);
    assert.deepEqual(errors.filter(Boolean), []);
  } finally {
    net.restore();
  }
});

test('foot: a card action the engine refuses is said in this pane\'s own words', async () => {
  const net = stubFetch(() => ({ status: 502, body: { ok: false, error: 'Orca didn’t answer' } }));
  try {
    const { root, errors } = renderFoot({ queue: queue(card('m1', 'then the tests', 0)) });
    await act(async () => { buttonNamed(root, 'Delete').props.onClick(); });
    await settle();
    assert.deepEqual(errors.filter(Boolean), ['Orca didn’t answer']);
    assert.equal(WATCHED_QUEUE_FAILED.delete, 'Not deleted', "the live pane's words for a failed write");
  } finally {
    net.restore();
  }
});

test('foot: the approval card comes first, before the queue, and its choice answers this chat', async () => {
  const net = stubFetch(() => ({ status: 200, body: { ok: true } }));
  try {
    const { root, errors } = renderFoot({ queue: queue(card('m1', 'then the tests', 0)), items: [approvalItem('ap1', 4)], actionable: ['ap1'] });
    const cardNode = root.findByProps({ 'data-widget-body': 'consent-approval' });
    assert.match(textOf(cardNode), /Run a command\?/);
    const order = root.findAll((n) => n.props?.['data-widget-body'] === 'consent-approval' || n.props?.className === 'fm-queue-card');
    assert.equal(order[0]?.props['data-widget-body'], 'consent-approval', 'the approval card before the queued card');
    await act(async () => { buttonNamed(cardNode, 'Allow').props.onClick(); });
    await settle();
    assert.deepEqual(net.calls, [{ url: `/api/chats/${CHAT}/approvals/ap1`, method: 'POST', body: { optionId: 'accept' } }]);
    assert.deepEqual(errors.filter(Boolean), []);
  } finally {
    net.restore();
  }
});

test('foot: a refused approval answer is said in this pane, and the card stays to answer again', async () => {
  const net = stubFetch(() => ({ status: 502, body: { ok: false, error: 'Orca didn’t answer' } }));
  try {
    const { root, errors } = renderFoot({ items: [approvalItem('ap1', 4)], actionable: ['ap1'] });
    const cardNode = root.findByProps({ 'data-widget-body': 'consent-approval' });
    await act(async () => { buttonNamed(cardNode, 'Deny').props.onClick(); });
    await settle();
    assert.deepEqual(errors.filter(Boolean), ['Orca didn’t answer']);
    assert.ok(root.findByProps({ 'data-widget-body': 'consent-approval' }), 'still there');
  } finally {
    net.restore();
  }
});

// ── the pane's own errors ──────────────────────────────────────────────────

test('attention: a line with the error; its × clears it; nothing to say draws nothing', () => {
  let dismissed = 0;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<PaneAttentionRow error="Orca didn’t answer" onDismiss={() => dismissed++} />); });
  const row = renderer.root.find((n) => typeof n.type === 'string' && n.props.role === 'alert');
  assert.equal(row.props.className, 'fm-notice-line fm-attention-line');
  assert.equal(textOf(row.findByProps({ className: 'fm-notice-line-text' })), 'Orca didn’t answer');
  act(() => buttonNamed(renderer.root, 'Close').props.onClick());
  assert.equal(dismissed, 1);
  act(() => { renderer.update(<PaneAttentionRow error={null} onDismiss={() => {}} />); });
  assert.equal(renderer.toJSON(), null);
});
