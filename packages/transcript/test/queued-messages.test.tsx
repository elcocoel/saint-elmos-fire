// Orca's queued messages (packages/transcript/src/orca/shared/queued-cards.ts and
// src/orca/components/native-chat/queue/: the list, the card, the controller), ported from stablyai/orca @ ccd4592.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatQueue, QueuedMessage } from '@elmo/orca-client/companion-api.ts';
import {
  headSteerableQueuedMessageCard,
  queuedCardsOf,
  queuedMessageCardCaption,
  queuedMessageCardSendNow,
  structuredAgentSessionFollowUpsQueue,
} from '../src/orca/shared/queued-cards.ts';
import { OrcaQueuedMessageList } from '../src/orca/components/native-chat/queue/OrcaQueuedMessageList.tsx';
import {
  useOrcaQueuedMessages,
  type OrcaQueueActions,
} from '../src/orca/components/native-chat/queue/use-orca-queued-messages.ts';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
// The list refocuses the composer when focus stayed on the queue; nothing has focus here.
(globalThis as Record<string, unknown>).document ??= { activeElement: null, body: null };

type Node = TestRenderer.ReactTestInstance;

const message = (messageId: string, text: string, position: number, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  messageId,
  position,
  state: 'waiting',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
  ...extra,
});
const queue = (queuedMessages: QueuedMessage[], queuePause: ChatQueue['queuePause'] = null): ChatQueue =>
  ({ queuedMessages, queuePause, nextQueuedMessageId: null });

test('cards: in Orca\'s position order, each with its hold; only the head steers, and only into a running turn', () => {
  const cards = queuedCardsOf(queue([message('b', 'second', 2), message('a', 'first', 1)]), true);
  assert.deepEqual(cards.map((c) => [c.messageId, c.text, c.hold]), [['a', 'first', 'turn'], ['b', 'second', 'turn']]);
  assert.equal(headSteerableQueuedMessageCard(cards)?.messageId, 'a');
  assert.deepEqual(queuedMessageCardSendNow(cards[0], true), { steers: true, label: 'Steer', hint: 'Submit without interrupting the model' });
  assert.deepEqual(queuedMessageCardSendNow(cards[0], false), { steers: false, label: 'Send', hint: 'Send this message now' });
  assert.equal(queuedMessageCardCaption(cards[0]), null, 'plainly queued: no caption');
});

test('cards: an app that takes no words into its running turn has no Steer; its cards send once it is idle', () => {
  const working = queuedCardsOf(queue([message('a', 'first', 1), message('b', 'second', 2)]), true, false);
  assert.deepEqual(working.map((c) => c.waitsForAgent), [true, true]);
  assert.equal(headSteerableQueuedMessageCard(working), null, 'the shortcut steers nothing either');
  assert.deepEqual(queuedCardsOf(queue([message('a', 'first', 1)]), false, false).map((c) => c.waitsForAgent), [undefined]);
});

test('cards: a paused queue, a held card, a returned card and a command, in Orca\'s words', () => {
  const cards = queuedCardsOf(queue([
    message('p', 'paused one', 1, { paused: true, pausedReason: 'send_failed' }),
    message('r', 'returned one', 2, { state: 'returned', returnedReason: 'provider_cancelled_before_start' }),
    message('w', 'waiting one', 3),
    message('c', '/compact', 4, { body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/compact' }], command: { name: 'compact' } } }),
  ], { reason: 'stopped' }), true);
  assert.deepEqual(cards.map((c) => c.hold), ['paused', 'returned', 'queue-paused', 'queue-paused']);
  assert.equal(queuedMessageCardCaption(cards[0]), "Couldn't send — press Send to retry.");
  assert.equal(queuedMessageCardCaption(cards[1]), 'Stopped before it was sent');
  assert.equal(queuedMessageCardCaption(cards[2]), null, 'the header carries the queue\'s pause');
  assert.equal(cards[3].waitsForAgent, true, 'a command waits for the agent');
  assert.equal(queuedMessageCardSendNow(cards[0], true).label, 'Send', 'a held card sends, never steers');
  assert.equal(headSteerableQueuedMessageCard(cards), null, 'a held head steers nothing');
  const failed = queuedCardsOf(queue([message('f', 'x', 1, { state: 'returned', returnedReason: 'provider_write_failed' })]), false);
  assert.equal(queuedMessageCardCaption(failed[0]), "Orca couldn't reach the agent. Your message was not sent.");
});

test('the alternate send does the other thing only while the agent works and no Stop is ending its turn', () => {
  assert.equal(structuredAgentSessionFollowUpsQueue(true, { alternate: true, isWorking: true, stopping: false }), false);
  assert.equal(structuredAgentSessionFollowUpsQueue(true, { alternate: true, isWorking: false, stopping: false }), true);
  assert.equal(structuredAgentSessionFollowUpsQueue(true, { alternate: true, isWorking: true, stopping: true }), true);
  assert.equal(structuredAgentSessionFollowUpsQueue(true, { isWorking: true, stopping: false }), true);
});

// ── the list ──────────────────────────────────────────────────────────────────────────────────────────────

type Log = string[];
function actionsLogging(log: Log, answer = true): OrcaQueueActions {
  return {
    send: async (id) => { log.push(`send ${id}`); return answer; },
    remove: async (id) => { log.push(`delete ${id}`); return answer; },
    resume: async () => { log.push('resume'); return answer; },
  };
}

let steerHeadOf: (() => boolean) | undefined;
function List({ q, working, actions }: { q: ChatQueue; working: boolean; actions: OrcaQueueActions }) {
  const controller = useOrcaQueuedMessages({ enabled: true, queue: q, isWorking: working, actions });
  steerHeadOf = controller.steerHead;
  return <OrcaQueuedMessageList controller={controller} />;
}

const textOf = (node: Node | string): string =>
  typeof node === 'string' ? node : node.children.map((child) => textOf(child as Node | string)).join('');
const buttons = (root: Node) => root.findAll((n) => n.type === 'button');
const byText = (root: Node, label: string) => buttons(root).find((b) => textOf(b) === label || b.props['aria-label'] === label);

async function render(q: ChatQueue, working: boolean, actions: OrcaQueueActions) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<List q={q} working={working} actions={actions} />); });
  return renderer;
}

test('the list: nothing without cards; "Queued · N" over the cards; Steer while working, then Send when idle', async () => {
  const log: Log = [];
  const empty = await render(queue([]), true, actionsLogging(log));
  assert.equal(empty.root.findAll((n) => n.type === 'li').length, 0);
  assert.equal(empty.root.findAll((n) => n.props.className === 'fm-queue').length, 0);
  empty.unmount();

  const q = queue([message('a', 'run the tests next', 1), message('b', 'then the docs', 2)]);
  const renderer = await render(q, true, actionsLogging(log));
  const root = renderer.root;
  const head = root.find((n) => n.props.className === 'fm-queue-head');
  assert.equal(textOf(head).replace(/\s+/g, ''), 'Queued·2');
  const rows = root.findAll((n) => n.type === 'li');
  assert.deepEqual(rows.map((r) => r.props['data-queued-message-id']), ['a', 'b']);
  assert.equal(textOf(rows[0].find((n) => n.props.className === 'fm-queue-card-line')), 'run the tests next');
  const steer = rows[0].findAll((n) => n.type === 'button').find((b) => textOf(b) === 'Steer')!;
  assert.match(String(steer.props.title), /^Submit without interrupting the model {2}(⌘⇧⏎|Ctrl\+Shift\+Enter)$/, 'the head card shows the chord');
  const second = rows[1].findAll((n) => n.type === 'button').find((b) => textOf(b) === 'Steer')!;
  assert.equal(second.props.title, 'Submit without interrupting the model', 'only the head card shows the chord');
  await act(async () => { steer.props.onClick(); });
  await act(async () => { rows[1].findAll((n) => n.type === 'button').find((b) => b.props['aria-label'] === 'Delete')!.props.onClick(); });
  assert.deepEqual(log, ['send a', 'delete b']);
  await act(async () => { renderer.update(<List q={q} working={false} actions={actionsLogging(log)} />); });
  assert.ok(byText(renderer.root, 'Send'), 'idle: Send');
  assert.equal(byText(renderer.root, 'Steer'), undefined);
  renderer.unmount();
});

test('the list: one action at a time per card; the head-card chord steers the head once', async () => {
  const log: Log = [];
  let release!: (value: boolean) => void;
  const slow: OrcaQueueActions = {
    send: (id) => { log.push(`send ${id}`); return new Promise((resolve) => { release = resolve; }); },
    remove: async (id) => { log.push(`delete ${id}`); return true; },
    resume: async () => true,
  };
  const renderer = await render(queue([message('a', 'one', 1), message('b', 'two', 2)]), true, slow);
  let steered = false;
  await act(async () => { steered = steerHeadOf!(); });
  assert.equal(steered, true);
  const head = renderer.root.findAll((n) => n.type === 'li')[0];
  const headButtons = head.findAll((n) => n.type === 'button');
  assert.ok(headButtons.every((b) => b.props.disabled), 'the head card greys while its Steer is on its way');
  assert.equal(steerHeadOf, undefined, 'no second steer of the same head');
  await act(async () => { release(true); });
  assert.deepEqual(log, ['send a']);
  renderer.unmount();
});

test('the list: a paused queue reads "Paused" with Clear all and Resume; Clear all deletes every card', async () => {
  const log: Log = [];
  const renderer = await render(queue([message('a', 'one', 1), message('b', 'two', 2)], { reason: 'stopped' }), false, actionsLogging(log));
  const head = renderer.root.find((n) => n.props.className === 'fm-queue-head');
  assert.equal(head.props['data-paused'], 'true');
  assert.match(textOf(head), /^Paused/);
  await act(async () => { byText(renderer.root, 'Resume')!.props.onClick(); });
  await act(async () => { byText(renderer.root, 'Clear all')!.props.onClick(); });
  assert.deepEqual(log, ['resume', 'delete a', 'delete b']);
  renderer.unmount();
});

test('the list: the toggle collapses and opens the cards (hidden, not unmounted)', async () => {
  const renderer = await render(queue([message('a', 'one', 1)]), true, actionsLogging([]));
  const toggle = () => byText(renderer.root, 'Queued messages')!;
  assert.equal(toggle().props['aria-expanded'], true);
  await act(async () => { toggle().props.onClick(); });
  assert.equal(toggle().props['aria-expanded'], false);
  assert.equal(renderer.root.find((n) => n.type === 'ul').props.hidden, true);
  assert.equal(renderer.root.findAll((n) => n.type === 'li').length, 1);
  renderer.unmount();
});
