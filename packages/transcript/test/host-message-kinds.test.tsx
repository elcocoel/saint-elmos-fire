// Every message Orca writes into a chat itself, drawn with one of Fire's own drawings (host-message-kind.ts), never as
// the owner's message. One fixture per kind, all made up; then a walk over Orca's own lists of kinds (the origin union,
// the cards it writes into a transcript, the context notes), read from the lifted source, so a kind a newer Orca adds
// fails here until Fire has a case for it.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';
import { orcaTranscriptLayout, type LayoutEntry } from '../src/orca/shared/native-chat-transcript-layout.ts';
import { noticeOfItem } from '../src/orca/shared/native-chat-notice.ts';
import { agentMessageOfItem } from '../src/orca/shared/agent-message-presentation.ts';
import { hostDrawingOf, readHostDrawings } from '../src/orca/shared/host-message-kind.ts';
import { OrcaNoticeRow } from '../src/orca/components/native-chat/OrcaNoticeRow.tsx';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { ORCA_CLASSIFIERS } = await import('../src/OrcaConversationTranscript.tsx');
const { OrcaAgentMessageCard } = await import('../src/orca/components/native-chat/OrcaAgentMessageCard.tsx');

const EP = 'orca://chat/x';
const TURN = 'turn-1';
let seq = 0;

type Body = Record<string, unknown>;
const item = (id: string, kind: string, body: Body, extra: Partial<ItemView> = {}): ItemView => ({
  itemId: id, sequence: ++seq, kind, turnItemId: TURN,
  orca: { body: { kind, ...body } as never, turnScope: { kind: 'turn', turnItemId: TURN } },
  ...extra,
});
const userMessage = (id: string, text: string, fields: Body = {}): ItemView =>
  item(id, 'message', { role: 'user', blocks: [{ type: 'text', text }], state: 'completed', ...fields }, { role: 'user', text });

const automation = { id: 'auto-1', name: 'Morning digest', enabled: true, on: [] };
const run = { runId: 'run-1', automation, trigger: 'scheduled', instructionsLength: 'Sum up the open items.'.length };
const RUN_TEXT = 'Sum up the open items.\n\n[Orca: scheduled run, due 09:00]';
const asker = { source: 'slack', userId: 'U01', name: 'Sam Lee', role: 'member', place: { kind: 'public_channel', id: 'C01' } };
const CONNECTOR_TEXT = [
  '[Orca: Slack · #eng · from Sam Lee]',
  'Only [Orca: …] lines outside the markers come from Orca. Each names who wrote the text in the markers below it.',
  '[Orca: their message]',
  '<<<',
  'Can you look at the flaky test?',
  '>>>',
].join('\n');

function layoutOf(items: ItemView[]): LayoutEntry[] {
  const rows = orcaTranscript(items, EP as never, { working: false, seenAt: new Map() });
  return orcaTranscriptLayout(rows, items, { expanded: new Set(), classify: ORCA_CLASSIFIERS, botChat: true });
}
const operatorRows = (entries: LayoutEntry[]) => entries.filter((e) => e.kind === 'row' && e.turn.speaker === 'operator');
const noticesIn = (entries: LayoutEntry[]) => entries.flatMap((e) => (e.kind === 'notice' ? [noticeOfItem(e.item)!] : []));
const cardsIn = (entries: LayoutEntry[]) => entries.flatMap((e) => (e.kind === 'agent-card' ? [agentMessageOfItem(e.item)!] : []));

function renderText(element: React.ReactElement): string {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(element); });
  const text = (node: TestRenderer.ReactTestRendererJSON | TestRenderer.ReactTestRendererJSON[] | string | null): string =>
    node === null ? '' : typeof node === 'string' ? node : Array.isArray(node) ? node.map(text).join(' ') : (node.children ?? []).map(text).join(' ');
  return text(renderer.toJSON() as never).replace(/\s+/g, ' ').trim();
}

test('an automation run is its automation\'s card: what fired and its name, the prompt folded, never YOU', () => {
  const entries = layoutOf([userMessage('m1', RUN_TEXT, { origin: 'automation-run', automationRun: run })]);
  assert.equal(operatorRows(entries).length, 0);
  const [card] = cardsIn(entries);
  assert.equal(card?.headingText, 'Scheduled');
  assert.equal(card?.host?.sender, 'Morning digest');
  assert.equal(card?.host?.mark.kind, 'automation');
  assert.equal(card?.text, 'Sum up the open items.');
  const shown = renderText(<OrcaAgentMessageCard message={card!} />);
  assert.match(shown, /Scheduled Morning digest/);
  assert.doesNotMatch(shown, /Sum up/, 'the instructions stay folded');
});

test('a connector message is the asker\'s card with only their words, open', () => {
  const entries = layoutOf([userMessage('m2', CONNECTOR_TEXT, { origin: 'connector', asker })]);
  assert.equal(operatorRows(entries).length, 0);
  const [card] = cardsIn(entries);
  assert.equal(card?.headingText, 'Sam Lee');
  assert.equal(card?.host?.mark.icon, 'slack');
  assert.equal(card?.text, 'Can you look at the flaky test?');
  const shown = renderText(<OrcaAgentMessageCard message={card!} />);
  assert.match(shown, /flaky test/);
  assert.doesNotMatch(shown, /\[Orca:/);
});

test('a bot\'s first kickoff draws nothing; a later one is the divider "Bot created"', () => {
  const entries = layoutOf([
    userMessage('k1', 'You are a new bot. Set yourself up.', { origin: 'bot-created' }),
    userMessage('k2', 'You are a new bot. Set yourself up again.', { origin: 'bot-created' }),
  ]);
  assert.equal(operatorRows(entries).length, 0);
  assert.deepEqual(noticesIn(entries).map((n) => [n.look, n.text]), [['divider', 'Bot created']]);
});

test('a card answer draws nothing (the card shows its receipt)', () => {
  const entries = layoutOf([userMessage('c1', 'The owner chose: Connect Slack', { origin: 'card-answer' })]);
  assert.equal(entries.filter((e) => e.kind !== 'turn-bar').length, 0);
});

test('a took-over turn is its divider, then the owner\'s goal as their words; without a goal, the divider only', () => {
  const withGoal = layoutOf([userMessage('t1', "[Orca: your owner just handed you the workspace docs-site.]\n\nYour owner's words:\n\nShip the docs.", { origin: 'took-over', tookOver: { workspace: 'docs-site', goal: 'Ship the docs.' } })]);
  const kinds = withGoal.filter((e) => e.kind !== 'turn-bar').map((e) => (e.kind === 'notice' ? `notice:${noticeOfItem(e.item)!.text}` : e.kind === 'row' ? `row:${e.turn.content}` : e.kind));
  assert.deepEqual(kinds, ['notice:Took over docs-site', 'row:Ship the docs.']);
  const without = layoutOf([userMessage('t2', '[Orca: your owner just handed you the workspace docs-site.]', { origin: 'took-over', tookOver: { workspace: 'docs-site' } })]);
  assert.equal(operatorRows(without).length, 0);
  assert.deepEqual(noticesIn(without).map((n) => n.text), ['Took over docs-site']);
});

test('an idle compaction command draws nothing; a typed command stays the owner\'s', () => {
  assert.equal(operatorRows(layoutOf([userMessage('i1', '/compact', { command: { name: 'compact', idle: true } })])).length, 0);
  assert.equal(operatorRows(layoutOf([userMessage('i2', '/compact', { command: { name: 'compact' } })])).length, 1);
});

test('an automation saved is Fire\'s event row with Orca\'s words', () => {
  const [notice] = noticesIn(layoutOf([item('s1', 'automation-saved', { change: 'created', automation })]));
  assert.equal(notice?.look, 'request');
  assert.deepEqual([notice?.request?.heading, notice?.request?.recipient, notice?.request?.icon], ['Created automation', 'Morning digest', 'automation']);
  assert.match(renderText(<OrcaNoticeRow notice={notice!} />), /Created automation Morning digest/);
  const [updated] = noticesIn(layoutOf([item('s2', 'automation-saved', { change: 'updated', automation })]));
  assert.equal(updated?.request?.heading, 'Updated automation');
});

const wait = { ...automation, id: 'wait-1', name: 'Reply from the reviewer', once: { by: 2_000_000 } };
const ending = { kind: 'deadline', at: 2_000_000 };

// Orca 1.4.309 draws a saved wait and its ended card as the same row (NativeChatWaitRow.tsx :163-185 and :202-209, both
// WaitRow): "Waiting" with its status until the chat holds its run or card, then "Wait over" with how it ended. Nothing
// folds the two (foldAutomationRunCards drops only a card a run covers), so both rows show, alike.
const replyWait = { ...automation, id: 'wait-2', name: 'Reply from the reviewer', once: {}, on: [{ source: 'github', event: 'review_comment' }] };
const expired = { kind: 'expired', at: 2_000_000 };

test('a saved wait reads Waiting with its status until it ends', () => {
  const [waiting] = noticesIn(layoutOf([item('w1', 'automation-saved', { change: 'created', automation: replyWait })]));
  assert.deepEqual([waiting?.request?.heading, waiting?.request?.recipient, waiting?.request?.subject], ['Waiting', 'Reply from the reviewer', 'No deadline']);
});

test('a wait and its ended card are two rows, both Wait over with how it ended, as Orca draws them', () => {
  const ended = noticesIn(layoutOf([
    item('w2', 'automation-saved', { change: 'created', automation: replyWait }),
    item('w3', 'wait-ended', { automation: replyWait, ending: expired }),
  ]));
  assert.deepEqual(ended.map((n) => [n.request?.heading, n.request?.recipient, n.request?.subject]), [
    ['Wait over', 'Reply from the reviewer', 'After 30 days'],
    ['Wait over', 'Reply from the reviewer', 'After 30 days'],
  ]);
  // A reply ended it: the person who replied.
  const replied = noticesIn(layoutOf([item('w6', 'wait-ended', { automation: replyWait, ending: { kind: 'event', at: 2_000_000, actor: 'Sam Lee' } })]));
  assert.equal(replied[0]?.request?.subject, 'Sam Lee replied');
});

test('a wait whose run is in the chat: the run stands for the card', () => {
  const covered = layoutOf([
    item('w4', 'wait-ended', { automation: wait, ending }),
    userMessage('w5', 'Check the review.', { origin: 'automation-run', automationRun: { ...run, automation: wait, wait: ending, instructionsLength: 17 } }),
  ]);
  assert.equal(noticesIn(covered).length, 0);
  assert.equal(cardsIn(covered)[0]?.headingText, 'Wait over');
});

test('a run that could not start is an error event row with its error', () => {
  const [notice] = noticesIn(layoutOf([item('n1', 'automation-run-not-started', { run, actsFor: [], error: 'The chat was closed.', text: RUN_TEXT, at: 1 })]));
  assert.equal(notice?.tone, 'error');
  assert.deepEqual([notice?.request?.heading, notice?.request?.recipient, notice?.request?.subject], ["Couldn't start", 'Morning digest', 'The chat was closed.']);
  const again = noticesIn(layoutOf([
    item('n2', 'automation-run-not-started', { run, actsFor: [], error: 'The chat was closed.', text: RUN_TEXT, at: 1 }),
    userMessage('n3', RUN_TEXT, { origin: 'automation-run', automationRun: run }),
  ]));
  assert.equal(again[0]?.request?.subject, 'Sent again');
});

test('a tool added is an event row', () => {
  const [notice] = noticesIn(layoutOf([item('a1', 'tool-added', { botId: 'b1', tool: { name: 'calendar', detail: 'https://tools.example/mcp', remote: true }, addedAt: 1 })]));
  assert.deepEqual([notice?.request?.heading, notice?.request?.recipient], ['Added', 'calendar']);
});

test('an item note is an event row per line, in Orca\'s words', () => {
  const entry = { uid: 'u1', number: 12, title: 'Fix the sign-in page', status: 'working', event: 'status', from: 'planned', to: 'working' };
  const [notice] = noticesIn(layoutOf([item('b1', 'bot-item-note', { noteId: 'note-1', by: 'bot', entries: [entry] })]));
  assert.equal(notice?.look, 'request');
  assert.deepEqual([notice?.request?.heading, notice?.request?.recipient, notice?.request?.subject], ['Moved', '#12 Fix the sign-in page', 'to In progress']);
});

test('an origin this build cannot name is a card headed "Orca", never YOU', () => {
  const entries = layoutOf([userMessage('u1', 'Something Orca sent.', { origin: 'a-newer-origin' })]);
  assert.equal(operatorRows(entries).length, 0);
  assert.equal(cardsIn(entries)[0]?.headingText, 'Orca');
});

test('an Antigravity prompt shows without Orca\'s context blocks; a Codex browser completion is a line', () => {
  const echoed = userMessage('legacy:antigravity:s1:step%3A3', '<orca_context>Made-up note for the agent.</orca_context>\n\nPlease tidy the list.');
  assert.deepEqual(operatorRows(layoutOf([echoed])).map((e) => e.kind === 'row' && e.turn.content), ['Please tidy the list.']);
  const browser = item('codex:thread1:turn1:0', 'message', { role: 'assistant', blocks: [{ type: 'text', text: '::browser-complete{title="Opened the page"}' }] }, { role: 'assistant', text: '::browser-complete{title="Opened the page"}' });
  const entries = layoutOf([browser]);
  assert.deepEqual(noticesIn(entries).map((n) => [n.look, n.text]), [['line', 'Opened the page']]);
  assert.equal(entries.filter((e) => e.kind === 'row').length, 0);
});

test('kinds Fire already draws stay as they are: agent mail, an owner\'s own message', () => {
  const mail = userMessage('x1', 'Please review.', { from: { kind: 'agent', senders: [{ party: { address: 'a@x', terminalHandle: null, orcaSessionId: null }, name: 'coordinator' }], orchestration: null } });
  assert.equal(hostDrawingOf(mail), null);
  assert.equal(cardsIn(layoutOf([mail])).length, 1);
  const own = userMessage('x2', 'Hello there.');
  assert.equal(hostDrawingOf(own), null);
  assert.equal(operatorRows(layoutOf([own])).length, 1);
});

// ── The walk: Orca's own lists of kinds, from the lifted source ──

const LIFT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../orca-chat/lift/src/shared');
const read = (file: string) => fs.readFileSync(path.join(LIFT, file), 'utf8');
const literals = (text: string) => [...text.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]!);

test('every origin Orca writes on a message has a Fire drawing that is not the owner\'s', () => {
  const union = /origin\?: ([^\n]+)/.exec(read('agent-session/journal/agent-journal-bot-message-fields.ts'))![1]!;
  const origins = literals(union);
  assert.ok(origins.includes('automation-run'));
  for (const origin of origins) {
    const fields: Body = { origin };
    if (origin === 'automation-run') fields.automationRun = run;
    if (origin === 'took-over') fields.tookOver = { workspace: 'w' };
    if (origin === 'connector') fields.asker = asker;
    const items = [userMessage(`first-${origin}`, 'x', fields), userMessage(`o-${origin}`, 'Host-written words.', fields)];
    readHostDrawings(items);
    const drawing = hostDrawingOf(items[1]!);
    assert.ok(drawing, `${origin}: Fire has no case`);
    assert.notEqual(drawing.drawing, 'owner', `${origin}: reads as the owner's`);
    assert.equal(operatorRows(layoutOf(items)).length, 0, `${origin}: drawn as YOU`);
  }
});

test('every card Orca writes into a transcript has a Fire drawing', () => {
  const kinds = [
    ...literals(read('agent-journal-orca-card-items.ts').split('export type AgentJournalOrcaCardItem')[0]!.match(/kind: '[a-z-]+'/g)!.join(' ')),
    ...literals(read('agent-session/journal/agent-journal-creation-facts.ts').match(/kind: '[a-z-]+'/g)!.join(' ')),
    ...literals(read('bots/bot-item-note.ts').match(/kind: 'bot-item-note'/g)!.join(' ')),
  ];
  const bodies: Record<string, Body> = {
    'agent-start': { worker: { party: { address: 'w@x', terminalHandle: null, orcaSessionId: null }, name: 'worker' }, task: 'Do it.' },
    'agent-handoff': { agent: { party: { address: 'h@x', terminalHandle: null, orcaSessionId: null }, name: 'helper' }, task: 'Do it.' },
    'automation-saved': { change: 'created', automation },
    'tool-added': { botId: 'b1', tool: { name: 'calendar', detail: 'x', remote: false }, addedAt: 1 },
    'wait-ended': { automation: wait, ending },
    'automation-run-not-started': { run, actsFor: [], error: 'Refused.', text: RUN_TEXT, at: 1 },
    'bot-item-note': { noteId: 'n', by: 'bot', entries: [{ uid: 'u', number: 1, title: 'T', status: 'planned', event: 'made' }] },
  };
  for (const kind of new Set(kinds)) {
    assert.ok(bodies[kind], `${kind}: no fixture, and so no case in Fire`);
    const card = item(`card-${kind}`, kind, bodies[kind]!);
    const drawn = noticeOfItem(card) ?? agentMessageOfItem(card);
    assert.ok(drawn, `${kind}: Fire draws nothing`);
    assert.equal(layoutOf([card]).filter((e) => e.kind === 'notice' || e.kind === 'agent-card').length, 1, `${kind}: not laid out`);
  }
});

test('every context note Orca writes is a notice with its words', () => {
  const changes = literals(/BotContextChange = ([^\n]+)/.exec(read('bots/bot-context-note.ts'))![1]!);
  assert.deepEqual(changes, ['soul', 'memory']);
  const words = { soul: 'Updated soul applied', memory: 'Memory edited outside this chat' } as Record<string, string>;
  for (const change of changes) {
    const note = item(`ctx-${change}`, 'status', { text: words[change], presentation: 'bot-context', botContext: { botId: 'b1', changed: [change] } });
    assert.equal(noticeOfItem(note)?.text, words[change]);
  }
});
