// Three Orca item kinds as Orca v1.4.301 draws them: a subagent's own rows (Orca's `agentId`) are not the chat's rows;
// an image operation ("Viewed image", presentation `image-operation`) is work with its image, never a reply; a message
// this chat handed another chat (status presentation `sent-session-request`) is Orca's event row, not a plain line.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import type { Turn } from '@/lib/domain/types.ts';
import { isImageOperationItem, isSubagentOwnItem, orcaTranscript, type OrcaTurn } from '../src/orca-transcript.ts';
import { orcaTranscriptLayout } from '../src/orca/shared/native-chat-transcript-layout.ts';
import { noticeOfItem } from '../src/orca/shared/native-chat-notice.ts';
import { OrcaNoticeRow } from '../src/orca/components/native-chat/OrcaNoticeRow.tsx';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaTranscriptPane, ORCA_CLASSIFIERS } = await import('../src/OrcaConversationTranscript.tsx');

const TURN = 'turn-1';
const EP = 'orca://chat/x';

const message = (id: string, seq: number, role: string, text: string, extra: Partial<ItemView> = {}, turn: string | null = TURN): ItemView => ({
  itemId: id, sequence: seq, kind: 'message', role, text, turnItemId: turn,
  orca: { body: { kind: 'message', role, blocks: [{ type: 'text', text }], state: 'completed' }, turnScope: turn ? { kind: 'turn', turnItemId: turn } : { kind: 'thread' } },
  ...extra,
});
/** A subagent's own row: Orca writes it with the subagent's id and no turn of the parent's. */
const own = (id: string, seq: number, role: string, text: string): ItemView => {
  const item = message(id, seq, role, text, {}, null);
  return { ...item, orca: { ...item.orca!, agentId: 'a722f7e5379760d92' } };
};
const ownTool = (id: string, seq: number): ItemView => ({
  itemId: id, sequence: seq, kind: 'tool-call', turnItemId: null, tool: { name: 'Bash', state: 'completed', summary: 'ls' },
  orca: { body: { kind: 'tool-call', name: 'Bash', input: '{"command":"ls"}', state: 'completed', outputChars: 4 }, turnScope: { kind: 'thread' }, agentId: 'a722f7e5379760d92' },
});
const tool = (id: string, seq: number): ItemView => ({
  itemId: id, sequence: seq, kind: 'tool-call', turnItemId: TURN, tool: { name: 'Bash', state: 'completed', summary: 'ls' },
  orca: { body: { kind: 'tool-call', name: 'Bash', input: '{"command":"ls"}', state: 'completed', outputChars: 4 }, turnScope: { kind: 'turn', turnItemId: TURN } },
});
/** Codex's image view, as Orca writes it (codexImageItemBody). */
const viewed = (id: string, seq: number, path = '/tmp/shot.png'): ItemView => ({
  itemId: id, sequence: seq, kind: 'message', role: 'assistant', text: 'Viewed image', turnItemId: TURN,
  orca: { body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Viewed image', presentation: 'image-operation' }, { type: 'image-ref', path }] }, turnScope: { kind: 'turn', turnItemId: TURN } },
});
const turnItem = (state: 'running' | 'completed', seq = 2): ItemView => ({
  itemId: TURN, sequence: seq, kind: 'turn', turn: { state, outcome: state === 'completed' ? 'success' : null },
  orca: { body: { kind: 'turn', state, startedAt: 1_000, ...(state === 'completed' ? { completedAt: 15_000, outcome: 'success' } : {}) }, observedAt: 1_000 },
});
const sent = (seq: number, request: Record<string, unknown> | null, text: string): ItemView => ({
  itemId: `orca:sent-session-request%3Amsg_${seq}`, sequence: seq, kind: 'status', turnItemId: null, text,
  orca: { body: { kind: 'status', presentation: 'sent-session-request', text, ...(request ? { sentSessionRequest: request } : {}) }, turnScope: { kind: 'thread' } },
});

const prompt = message('u1', 1, 'user', 'look into it');
const rows = (items: ItemView[], working = false) => orcaTranscript(items, EP, { working, seenAt: new Map() });
const layoutOf = (items: ItemView[], working: boolean, expanded: ReadonlySet<string> = new Set()) =>
  orcaTranscriptLayout(rows(items, working), items, { expanded, classify: ORCA_CLASSIFIERS });
const shape = (entries: ReturnType<typeof layoutOf>) => entries.map((entry) =>
  entry.kind === 'row' ? `row:${entry.turn.id}` : entry.kind === 'image-op' || entry.kind === 'notice' ? `${entry.kind}:${entry.item.itemId}` : entry.kind);

const flat = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : flat(child))).join('');
const render = (element: React.ReactElement, options?: TestRenderer.TestRendererOptions) => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(element, options); });
  return renderer;
};
const pane = (items: ItemView[], turns: Turn[] = rows(items)) => {
  const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
  return render(
    <OrcaTranscriptPane turns={turns} items={items} chatId="chat-1" labelFor={() => 'Claude'} runtimeBySpeaker={{}} notices={[]}
      progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey="chat-1" />,
    { createNodeMock: (element) => (element.type === 'section' ? section : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }) },
  );
};

// ── a subagent's own rows ──────────────────────────────────────────────────

test("a subagent's own rows are not the chat's rows: no row, no work, no notice", () => {
  const items = [prompt, turnItem('completed'), tool('t1', 3), message('a', 4, 'assistant', 'Started a helper.'),
    own('s-think', 5, 'reasoning', 'Reading the brief first.'), ownTool('s-t1', 6), own('s-say', 7, 'assistant', "Now I'll copy the types."),
    own('s-sys', 8, 'system', 'Conversation interrupted')];
  assert.equal(isSubagentOwnItem(items[4]!), true);
  assert.equal(isSubagentOwnItem(items[3]!), false);
  assert.deepEqual(rows(items).map((row) => row.id), ['u1', 't1', 'a']);
  assert.deepEqual(shape(layoutOf(items, false)), ['row:u1', 'turn-bar', 'row:a']);
  // Opened, the turn's own work comes back; the subagent's never does.
  assert.deepEqual(shape(layoutOf(items, false, new Set([TURN]))), ['row:u1', 'turn-bar', 'tool-run', 'row:a']);
});

test("a subagent's words never settle the parent's reply or count as later work", () => {
  // A reply with no turn item is open while the chat works and nothing follows it; a subagent writing after it is
  // not the chat moving on.
  const items = [message('u0', 1, 'user', 'look', {}, null), message('a', 4, 'assistant', 'Started a helper.', {}, null),
    own('s-say', 5, 'assistant', 'Working on it.')];
  const reply = rows(items, true).find((row) => row.id === 'a')!;
  assert.equal(reply.complete, false);
  assert.equal(reply.state, 'streaming');
});

test("the pane: the subagent's words and its CLAUDE header are nowhere", () => {
  const items = [prompt, turnItem('completed'), message('a', 4, 'assistant', 'Started a helper.'), own('s-say', 7, 'assistant', "Now I'll copy the types.")];
  const renderer = pane(items);
  const text = flat(renderer.root);
  assert.match(text, /Started a helper\./);
  assert.doesNotMatch(text, /copy the types/);
  assert.equal(text.match(/CLAUDE|Claude/g)?.length ?? 0, 1);
  renderer.unmount();
});

// ── image operations ───────────────────────────────────────────────────────

test('an image operation is an activity row with its image, never prose', () => {
  const item = viewed('v1', 4);
  assert.equal(isImageOperationItem(item), true);
  assert.equal(isImageOperationItem(message('a', 5, 'assistant', 'Viewed image')), false);
  const row = rows([prompt, turnItem('completed'), item]).find((r) => r.id === 'v1') as OrcaTurn;
  assert.equal(row.content, '');
  assert.equal(row.activity?.kind, 'status');
  assert.deepEqual(row.images, [{ type: 'image-ref', path: '/tmp/shot.png' }]);
});

test("settled turn: the image operation folds with the work and is never the turn's answer", () => {
  const items = [prompt, turnItem('completed'), tool('t1', 3), message('a', 4, 'assistant', 'The chat is populated.'), viewed('v1', 5), tool('t2', 6)];
  // The words are the answer even though the image came after them; the image folds away with the calls.
  assert.deepEqual(shape(layoutOf(items, false)), ['row:u1', 'turn-bar', 'row:a']);
  assert.deepEqual(shape(layoutOf(items, false, new Set([TURN]))), ['row:u1', 'turn-bar', 'tool-run', 'row:a', 'image-op:v1', 'tool-run']);
});

test('running turn: the image operation stands in its place among the work and ends a run of calls', () => {
  const items = [prompt, turnItem('running'), tool('t1', 3), viewed('v1', 4), tool('t2', 5)];
  assert.deepEqual(shape(layoutOf(items, true)), ['row:u1', 'turn-bar', 'tool-run', 'image-op:v1', 'tool-run']);
});

test('the pane: "Viewed image" is a work line with its image, with no reply header', () => {
  const items = [prompt, turnItem('running'), viewed('v1', 4)];
  const renderer = pane(items, rows(items, true));
  const line = renderer.root.find((node) => node.props['data-image-operation'] === '');
  assert.match(flat(line), /Viewed image/);
  assert.ok(line.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('fm-media-strip-run')).length > 0);
  assert.equal(line.findAll((node) => node.type === 'button' && node.props.className === 'fm-tool-run-button').length, 0);
  assert.doesNotMatch(flat(renderer.root), /CLAUDE|Claude/);
  renderer.unmount();
});

// ── handoffs ───────────────────────────────────────────────────────────────

test('a sent session request is the request look: heading, recipient, subject', () => {
  const handoff = noticeOfItem(sent(10, { purpose: 'handoff', recipient: 'Fire on Linux', subject: 'install what you need' }, 'Handed to Fire on Linux · install what you need'));
  assert.equal(handoff?.look, 'request');
  assert.deepEqual(handoff?.request, { heading: 'Handed to', recipient: 'Fire on Linux', subject: 'install what you need' });
  const question = noticeOfItem(sent(11, { purpose: 'question', recipient: 'Hyperdash study', subject: '' }, 'Asked Hyperdash study'));
  assert.deepEqual(question?.request, { heading: 'Asked', recipient: 'Hyperdash study', subject: '' });
  // Without a valid request (Orca's schema fails), the status is its plain line, as in Orca.
  for (const bad of [null, { purpose: 'handoff', recipient: '', subject: '' }, { purpose: 'other', recipient: 'x', subject: '' }]) {
    const line = noticeOfItem(sent(12, bad, 'Handed to x'));
    assert.equal(line?.look, 'line');
    assert.equal(line?.text, 'Handed to x');
  }
});

test('the request row: the send mark, the heading, the chat and its subject, unboxed, each with its whole words', () => {
  const notice = noticeOfItem(sent(10, { purpose: 'handoff', recipient: 'Fire on Linux', subject: 'install what you need' }, ''))!;
  const renderer = render(<OrcaNoticeRow notice={notice} />);
  const row = renderer.root.find((node) => node.props['data-request'] === '');
  assert.equal(flat(row), 'Handed toFire on Linux· install what you need');
  assert.equal(row.find((node) => node.props.className?.includes?.('fm-notice-task-label')).props.title, 'Fire on Linux');
  assert.equal(row.find((node) => node.props.className?.includes?.('fm-notice-request-subject')).props.title, 'install what you need');
  assert.equal(renderer.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('fm-transcript-box')).length, 0);
  // No subject: no separator.
  const bare = render(<OrcaNoticeRow notice={noticeOfItem(sent(11, { purpose: 'question', recipient: 'Study', subject: '' }, ''))!} />);
  assert.equal(flat(bare.root), 'AskedStudy');
  renderer.unmount();
  bare.unmount();
});

test('the pane: a handoff between the turn bar and the reply is the request row, not a plain line', () => {
  const items = [prompt, turnItem('completed'), tool('t1', 3), sent(4, { purpose: 'handoff', recipient: 'Fire on Linux', subject: 'install' }, 'Handed to Fire on Linux · install'),
    message('a', 5, 'assistant', 'Done.')];
  assert.deepEqual(shape(layoutOf(items, false)), ['row:u1', 'turn-bar', `notice:${items[3]!.itemId}`, 'row:a']);
  const renderer = pane(items);
  assert.equal(renderer.root.findAll((node) => node.props['data-request'] === '').length, 1);
  assert.equal(renderer.root.findAll((node) => node.props.className === 'fm-notice-line').length, 0);
  renderer.unmount();
});
