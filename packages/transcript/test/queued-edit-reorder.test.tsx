// Orca's reorder and edit in place for queued cards (packages/transcript/src/orca/components/
// native-chat/queue/use-orca-queued-reorder.ts, use-orca-queued-edit.ts, OrcaQueuedMessageRows.tsx and the card's
// editor), ported from stablyai/orca @ ccd4592.
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatQueue, QueuedMessage } from '@elmo/orca-client/companion-api.ts';
import { queuedCardsOf } from '../src/orca/shared/queued-cards.ts';
import { useOrcaQueuedReorder, QUEUE_MOVE_CHANGED } from '../src/orca/components/native-chat/queue/use-orca-queued-reorder.ts';
import {
  QUEUED_EDIT_LEASE_RENEW_MS,
  QUEUED_EDIT_NOTICE_COPY,
  useOrcaQueuedEdit,
  type OrcaQueueEditActions,
} from '../src/orca/components/native-chat/queue/use-orca-queued-edit.ts';
import { OrcaQueuedMessageList } from '../src/orca/components/native-chat/queue/OrcaQueuedMessageList.tsx';
import { useOrcaQueuedMessages, type OrcaQueueActions } from '../src/orca/components/native-chat/queue/use-orca-queued-messages.ts';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as Record<string, unknown>).document ??= { activeElement: null, body: null };

const message = (messageId: string, text: string, position: number, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  messageId, position, state: 'waiting', body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }, ...extra,
});
const queue = (queuedMessages: QueuedMessage[]): ChatQueue => ({ queuedMessages, queuePause: null, nextQueuedMessageId: null });
const settle = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });

// ── reorder ──────────────────────────────────────────────────────────────────────────────────────────────

let reordered: ReturnType<typeof useOrcaQueuedReorder>;
function Reorder({ q, write, notice }: { q: ChatQueue; write: Parameters<typeof useOrcaQueuedReorder>[2]; notice: (t: string) => void }) {
  const cards = React.useMemo(() => queuedCardsOf(q, true), [q]);
  reordered = useOrcaQueuedReorder(cards, 'queue', write, notice);
  return null;
}

test('reorder: the new order shows at once; Orca\'s "stale" answer puts it back and says so; no answer says nothing more', async () => {
  const q = queue([message('a', 'one', 1), message('b', 'two', 2), message('c', 'three', 3)]);
  const notices: string[] = [];
  let answer: (value: Record<string, unknown> | null) => void = () => {};
  const calls: unknown[] = [];
  const write = (id: string, anchor: unknown) => { calls.push([id, anchor]); return new Promise<Record<string, unknown> | null>((resolve) => { answer = resolve; }); };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<Reorder q={q} write={write} notice={(t) => notices.push(t)} />); });
  let moving!: Promise<void>;
  await act(async () => { moving = reordered.reorder!.move('c', { beforeMessageId: 'a' }); });
  assert.deepEqual(reordered.cards.map((c) => c.messageId), ['c', 'a', 'b'], 'optimistic');
  assert.equal(reordered.reorder!.pending, true);
  await act(async () => { answer({ messageId: 'c', status: 'stale' }); await moving; });
  assert.deepEqual(reordered.cards.map((c) => c.messageId), ['a', 'b', 'c'], 'put back');
  assert.deepEqual(notices, [QUEUE_MOVE_CHANGED]);
  await act(async () => { moving = reordered.reorder!.move('a', { afterMessageId: 'b' }); });
  assert.deepEqual(reordered.cards.map((c) => c.messageId), ['b', 'a', 'c']);
  await act(async () => { answer({ messageId: 'a', status: 'moved' }); await moving; });
  assert.deepEqual(reordered.cards.map((c) => c.messageId), ['b', 'a', 'c'], 'held until the host publishes');
  await act(async () => { renderer.update(<Reorder q={queue([message('b', 'two', 1), message('a', 'one', 2), message('c', 'three', 3)])} write={write} notice={(t) => notices.push(t)} />); });
  assert.deepEqual(reordered.cards.map((c) => c.messageId), ['b', 'a', 'c'], 'the publication supersedes the preview');
  await act(async () => { moving = reordered.reorder!.move('c', { beforeMessageId: null }); answer(null); await moving; });
  assert.deepEqual(notices, [QUEUE_MOVE_CHANGED], 'no answer: the host already said why');
  assert.deepEqual(calls.map((c) => (c as unknown[])[1]), [{ beforeMessageId: 'a' }, { afterMessageId: 'b' }, { beforeMessageId: null }]);
  renderer.unmount();
});

// ── edit in place ────────────────────────────────────────────────────────────────────────────────────────

type Log = string[];
function editActions(log: Log, answers: { hold?: Record<string, unknown> | null; update?: Record<string, unknown> | null } = {}): OrcaQueueEditActions {
  return {
    editHold: async (id, editId, action) => { log.push(`hold ${action} ${id}`); return action === 'release' ? { status: 'released' } : answers.hold === undefined ? { status: 'held', fingerprint: 'f'.repeat(64) } : answers.hold; },
    update: async (id, text, fingerprint) => { log.push(`update ${id} ${JSON.stringify(text)} ${fingerprint.slice(0, 4)}`); return answers.update === undefined ? { status: 'updated' } : answers.update; },
    notice: (text) => { log.push(`notice ${text}`); },
    handBack: (text) => { log.push(`handBack ${JSON.stringify(text)}`); return true; },
  };
}
let editing: ReturnType<typeof useOrcaQueuedEdit>;
function Edit({ q, actions }: { q: ChatQueue; actions: OrcaQueueEditActions }) {
  const cards = React.useMemo(() => queuedCardsOf(q, true), [q]);
  editing = useOrcaQueuedEdit({ enabled: true, messages: q.queuedMessages, cards, actions });
  return null;
}
async function editRender(q: ChatQueue, actions: OrcaQueueEditActions) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<Edit q={q} actions={actions} />); });
  return renderer;
}

test('edit: Edit holds Orca\'s lease, Save sends the text against the held body, and the lease is released', async () => {
  const log: Log = [];
  const q = queue([message('a', 'run the tests', 1)]);
  const renderer = await editRender(q, editActions(log));
  await act(async () => { editing.begin('a'); });
  await settle();
  assert.equal(editing.editor?.text, 'run the tests');
  assert.equal(editing.editor?.acquiring, false);
  assert.equal(editing.editor?.canSave, true);
  await act(async () => { editing.editor!.change('run the tests, then the docs'); });
  await act(async () => { editing.editor!.save(); });
  await settle();
  assert.equal(editing.editor, undefined, 'saved: the editor closes');
  assert.deepEqual(log, ['hold acquire a', 'update a "run the tests, then the docs" ffff', 'hold release a']);
  renderer.unmount();
});

test('edit: a Save Orca answers "changed" or "gone" puts the words in the chat box, in Orca\'s words', async () => {
  for (const [status, notice] of [['changed', QUEUED_EDIT_NOTICE_COPY.editChanged], ['gone', QUEUED_EDIT_NOTICE_COPY.editGone]] as const) {
    const log: Log = [];
    const renderer = await editRender(queue([message('a', 'one', 1)]), editActions(log, { update: { status } }));
    await act(async () => { editing.begin('a'); });
    await settle();
    await act(async () => { editing.editor!.change('one, edited'); });
    await act(async () => { editing.editor!.save(); });
    await settle();
    assert.equal(editing.editor, undefined);
    assert.ok(log.includes('handBack "one, edited"'), status);
    assert.ok(log.includes(`notice ${notice}`), status);
    renderer.unmount();
  }
});

test('edit: the card leaving the queue while edited hands the words back; Cancel and an unchanged Save just close', async () => {
  const log: Log = [];
  const renderer = await editRender(queue([message('a', 'one', 1), message('b', 'two', 2)]), editActions(log));
  await act(async () => { editing.begin('a'); });
  await settle();
  await act(async () => { editing.begin('b'); });
  assert.equal(editing.editor?.messageId, 'a', 'one editor per pane');
  await act(async () => { editing.editor!.change('one, edited'); });
  await act(async () => { renderer.update(<Edit q={queue([message('b', 'two', 2)])} actions={editActions(log)} />); });
  await settle();
  assert.equal(editing.editor, undefined);
  assert.ok(log.includes('handBack "one, edited"') && log.includes(`notice ${QUEUED_EDIT_NOTICE_COPY.editGone}`));
  log.length = 0;
  await act(async () => { editing.begin('b'); });
  await settle();
  await act(async () => { editing.editor!.cancel(); });
  await settle();
  assert.deepEqual(log, ['hold acquire b', 'hold release b']);
  log.length = 0;
  await act(async () => { editing.begin('b'); });
  await settle();
  await act(async () => { editing.editor!.save(); });
  await settle();
  assert.deepEqual(log, ['hold acquire b', 'hold release b'], 'nothing changed: no Update');
  renderer.unmount();
});

test('edit: a card that can\'t be edited says so; the lease is renewed every 30 s and acquired again once expired', async () => {
  const log: Log = [];
  const refused = await editRender(queue([message('a', 'one', 1)]), editActions(log, { hold: { status: 'not-editable' } }));
  await act(async () => { editing.begin('a'); });
  await settle();
  assert.equal(editing.editor, undefined);
  assert.ok(log.includes(`notice ${QUEUED_EDIT_NOTICE_COPY.editFailed}`));
  refused.unmount();

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const renewLog: Log = [];
    let next: Record<string, unknown> = { status: 'held', fingerprint: 'f'.repeat(64) };
    const actions = editActions(renewLog);
    const holding: OrcaQueueEditActions = { ...actions, editHold: async (id, editId, action) => { renewLog.push(`hold ${action} ${id}`); return action === 'release' ? { status: 'released' } : next; } };
    const renderer = await editRender(queue([message('a', 'one', 1)]), holding);
    await act(async () => { editing.begin('a'); });
    await settle();
    next = { status: 'expired' };
    await act(async () => { mock.timers.tick(QUEUED_EDIT_LEASE_RENEW_MS); });
    await settle();
    next = { status: 'held', fingerprint: 'e'.repeat(64) };
    await act(async () => { mock.timers.tick(QUEUED_EDIT_LEASE_RENEW_MS); });
    await settle();
    assert.deepEqual(renewLog, ['hold acquire a', 'hold renew a', 'hold acquire a']);
    renderer.unmount();
    await settle();
    assert.equal(renewLog.at(-1), 'hold release a', 'the pane going away frees the card');
  } finally {
    mock.timers.reset();
  }
});

// ── the list: the grip and the editor ────────────────────────────────────────────────────────────────────

type Node = TestRenderer.ReactTestInstance;
function List({ q, actions }: { q: ChatQueue; actions: OrcaQueueActions }) {
  const controller = useOrcaQueuedMessages({ enabled: true, queue: q, isWorking: true, actions });
  return <OrcaQueuedMessageList controller={controller} />;
}

test('the list: each card has Orca\'s grip; Up and Down on it move the card past its neighbour', async () => {
  const log: Log = [];
  const actions: OrcaQueueActions = {
    send: async () => true, remove: async () => true, resume: async () => true,
    move: async (id, anchor) => { log.push(`${id} ${JSON.stringify(anchor)}`); return { status: 'moved' }; },
    edit: editActions(log), notice: (t) => log.push(`notice ${t}`),
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<List q={queue([message('a', 'one', 1), message('b', 'two', 2)])} actions={actions} />, { createNodeMock: () => ({ getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }), addEventListener() {}, removeEventListener() {} }) }); });
  const grips = renderer.root.findAll((n: Node) => n.type === 'button' && n.props['aria-label'] === 'Reorder message');
  assert.equal(grips.length, 2);
  assert.equal(grips[0].props.title, 'Drag to reorder, or use the Up and Down arrow keys.');
  await act(async () => { grips[1].props.onKeyDown({ key: 'ArrowUp', preventDefault() {} }); });
  const order = () => renderer.root.findAll((n: Node) => n.type === 'li').map((n) => n.props['data-queued-message-id']);
  assert.deepEqual(order(), ['b', 'a'], 'the new order shows at once');
  const head = renderer.root.findAll((n: Node) => n.type === 'button' && n.props['aria-label'] === 'Reorder message')[0];
  await act(async () => { head.props.onKeyDown({ key: 'ArrowUp', preventDefault() {} }); });
  assert.deepEqual(log.join(' | '), 'b {"beforeMessageId":"a"}', 'the head has nothing above it');
  renderer.unmount();
});

test('the list: an edited card shows Orca\'s "Editing message" with its text; Enter saves and Escape cancels', async () => {
  const log: Log = [];
  let controllerOf!: ReturnType<typeof useOrcaQueuedMessages>;
  function Editing({ q }: { q: ChatQueue }) {
    controllerOf = useOrcaQueuedMessages({ enabled: true, queue: q, isWorking: true, actions: { send: async () => true, remove: async () => true, resume: async () => true, edit: editActions(log) } });
    return <OrcaQueuedMessageList controller={controllerOf} />;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<Editing q={queue([message('a', 'one', 1)])} />, { createNodeMock: () => ({ focus() {}, closest: () => null, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }) }); });
  assert.equal(controllerOf.editCapable, true);
  await act(async () => { controllerOf.edit('a'); });
  await settle();
  const field = renderer.root.find((n: Node) => n.type === 'textarea');
  assert.equal(field.props.value, 'one');
  const textOf = (node: Node | string): string => (typeof node === 'string' ? node : node.children.map((child) => textOf(child as Node | string)).join(''));
  assert.match(textOf(renderer.root.find((n: Node) => n.props.className === 'fm-queue-editor-head')), /Editing message/);
  await act(async () => { field.props.onChange({ target: { value: 'one more' } }); });
  await act(async () => { renderer.root.find((n: Node) => n.type === 'textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: {}, preventDefault() {}, stopPropagation() {} }); });
  await settle();
  assert.ok(log.includes('update a "one more" ffff'));
  assert.equal(renderer.root.findAll((n: Node) => n.type === 'textarea').length, 0);
  await act(async () => { controllerOf.edit('a'); });
  await settle();
  await act(async () => { renderer.root.find((n: Node) => n.type === 'textarea').props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} }); });
  await settle();
  assert.equal(renderer.root.findAll((n: Node) => n.type === 'textarea').length, 0);
  assert.equal(log.at(-1), 'hold release a');
  renderer.unmount();
});
