// Subagent rows (Orca v1.4.301): when an agent starts a subagent, Orca writes a system row per subagent, its frozen
// sentence ("Kicked off subagent <name>") beside a `subagent` block. Fire draws Orca's subagent row from the block,
// never the sentence; siblings fold into one row; the row never folds into the turn's work; and a row that would sit
// right on top of its turn's reply is drawn inside that reply, under its header.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import type { Turn } from '@/lib/domain/types.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';
import { orcaTranscriptLayout, type LayoutClassifiers } from '../src/orca/shared/native-chat-transcript-layout.ts';
import {
  disambiguateSubagentLabels,
  subagentEntryStatus,
  subagentFacts,
  subagentFoldKeyOfItem,
  subagentGroupHeader,
  subagentGroupStatus,
  subagentModelLabel,
  subagentResultText,
  subagentRowOfItem,
  subagentRowOfItems,
} from '../src/orca/shared/native-chat-subagents.ts';
import { OrcaSubagentRun } from '../src/orca/components/native-chat/OrcaSubagentRow.tsx';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaTranscriptPane, ORCA_CLASSIFIERS } = await import('../src/OrcaConversationTranscript.tsx');

const TURN = 'turn-1';
const EP = 'orca://chat/x';

function subagentItem(id: string, seq: number, fields: Record<string, unknown>, extraBlocks: unknown[] = [], turn = TURN): ItemView {
  const block = { type: 'subagent', id, groupId: turn, ...fields };
  const twin = fields.state === 'working' ? `Kicked off subagent ${fields.label}` : `Ran subagent ${fields.label}`;
  return {
    itemId: `orca:subagent%3A${id}`, sequence: seq, kind: 'message', role: 'system', text: twin, turnItemId: turn,
    orca: { body: { kind: 'message', role: 'system', blocks: [{ type: 'text', text: twin }, block, ...extraBlocks] }, turnScope: { kind: 'turn', turnItemId: turn } },
  };
}
const system = (id: string, seq: number, blocks: unknown[], turn = TURN): ItemView => ({
  itemId: id, sequence: seq, kind: 'message', role: 'system', turnItemId: turn,
  text: blocks.map((block) => (block as { text?: string }).text ?? '').join(''),
  orca: { body: { kind: 'message', role: 'system', blocks }, turnScope: { kind: 'turn', turnItemId: turn } },
});
const message = (id: string, seq: number, role: string, text: string, turn = TURN): ItemView => ({
  itemId: id, sequence: seq, kind: 'message', role, text, turnItemId: turn,
  orca: { body: { kind: 'message', role, blocks: [{ type: 'text', text }], state: 'completed' }, turnScope: { kind: 'turn', turnItemId: turn } },
});
const tool = (id: string, seq: number, turn = TURN): ItemView => ({
  itemId: id, sequence: seq, kind: 'tool-call', turnItemId: turn, tool: { name: 'Agent', state: 'completed', summary: 'Parser audit' },
  orca: { body: { kind: 'tool-call', name: 'Agent', input: '{"description":"Parser audit"}', state: 'completed', outputChars: 10 }, turnScope: { kind: 'turn', turnItemId: turn } },
});
const turnItem = (state: 'running' | 'completed', seq = 2): ItemView => ({
  itemId: TURN, sequence: seq, kind: 'turn', turn: { state, outcome: state === 'completed' ? 'success' : null },
  orca: { body: { kind: 'turn', state, startedAt: 1_000, ...(state === 'completed' ? { completedAt: 15_000, outcome: 'success' } : {}) }, observedAt: 1_000 },
});

const WORKING = { label: 'Parser audit', state: 'working', tokens: 228_533, startedAt: 1_000, agentType: 'general-purpose', model: 'claude-opus-5-5', operation: { toolName: 'Bash', input: 'ls src' } };
const DONE = { label: 'Schema check', state: 'completed', tokens: 243_476, startedAt: 1_000, settledAt: 532_341, agentType: 'general-purpose', model: 'claude-opus-5-5', lastMessage: '## Findings\nThe schema **holds**; see `schema.json`.' };

const flat = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : flat(child))).join('');
const render = (element: React.ReactElement, options?: TestRenderer.TestRendererOptions) => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(element, options); });
  return renderer;
};

// ── reading Orca's rows ─────────────────────────────────────────────────────

test('a subagent system row is a subagent row; its siblings share a fold key; other system rows are not', () => {
  const working = subagentItem('a1', 10, WORKING);
  assert.equal(subagentRowOfItem(working)?.kind, 'agent');
  assert.equal(subagentFoldKeyOfItem(working), `group:${TURN}`);
  assert.equal(subagentFoldKeyOfItem(subagentItem('a2', 12, DONE)), `group:${TURN}`);
  // A nested helper keeps its own row.
  assert.equal(subagentFoldKeyOfItem(subagentItem('a3', 13, { ...DONE, parentId: 'a1' })), `group:${JSON.stringify([TURN, 'a1'])}`);
  assert.equal(subagentRowOfItem(system('s', 1, [{ type: 'text', text: 'Conversation interrupted' }])), null);
  assert.equal(subagentRowOfItem(message('m', 1, 'assistant', 'Kicked off subagent X')), null, 'only a system row');
  // A row with anything besides its twin is not one subagent's row (Orca's subagentItemBlock).
  assert.equal(subagentRowOfItem(subagentItem('a4', 14, DONE, [{ type: 'background-task', taskId: 't' }])), null);
});

test('no structured roster: the frozen sentence alone is still a subagent row, drawn from its words', () => {
  for (const text of ['Kicked off subagent Parser audit', 'Ran subagent Schema check (failed)', 'Kicked off 3 subagents', 'Ran 2 subagents (1 failed)']) {
    assert.deepEqual(subagentRowOfItem(system('s', 1, [{ type: 'text', text }])), { kind: 'fallback', text });
  }
  assert.equal(subagentRowOfItem(system('s', 1, [{ type: 'text', text: 'Ran the subagent tests' }])), null);
  // An older server's item with no Orca body, only its text.
  assert.equal(subagentRowOfItem({ itemId: 'x', kind: 'message', role: 'system', text: 'Kicked off subagent Parser audit' })?.kind, 'fallback');
});

test('a roster block hides only its own twin; the row keeps its other prose', () => {
  const roster = system('r', 5, [
    { type: 'text', text: 'Splitting the review in two.' },
    { type: 'text', text: 'Kicked off 2 subagents' },
    { type: 'subagent-group', groupId: TURN, agents: [{ id: 'a', ...WORKING }, { id: 'b', ...DONE }] },
  ]);
  const row = subagentRowOfItems([roster]);
  assert.equal(row.prose, 'Splitting the review in two.');
  assert.equal(row.groups[0]!.agents.length, 2);
  // An empty roster draws nothing, so it replaces no twin.
  assert.equal(subagentRowOfItem(system('e', 6, [{ type: 'text', text: 'Kicked off 0 subagents' }, { type: 'subagent-group', groupId: TURN, agents: [] }])), null);
});

test('words: Orca\'s headline, verdict, alert, run length and tokens; model ids read as names', () => {
  assert.equal(subagentModelLabel('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(subagentModelLabel('claude-haiku-5-5-20261001'), 'Haiku 5.5');
  assert.equal(subagentModelLabel('gpt-5-5'), 'GPT-5.5');
  assert.equal(subagentFacts({ id: 'a', ...WORKING }), 'General purpose · Opus 5.5');
  assert.equal(subagentEntryStatus({ id: 'a', ...WORKING }), 'working · 228.5k tokens');
  assert.equal(subagentEntryStatus({ id: 'b', ...DONE }), 'completed · 8m 51s · 243.5k tokens');
  // Earlier runs count as worked.
  assert.equal(subagentEntryStatus({ id: 'b', ...DONE, tokens: undefined, earlierRunsMs: 60_000 }), 'completed · 9m 51s');
  assert.equal(subagentEntryStatus({ id: 'c', label: 'x', state: 'paused-by-newer-host' }), 'status unavailable');
  const mixed = subagentGroupHeader([{ id: 'a', ...WORKING }, { id: 'b', ...DONE, state: 'failed' }]);
  assert.equal(mixed.headline, 'Kicked off 2 subagents');
  assert.equal(subagentGroupStatus(mixed), '1 working +1 failed · 472k tokens');
  const ran = subagentGroupHeader([{ id: 'a', ...DONE }, { id: 'b', ...DONE, settledAt: 600_000 }]);
  assert.equal(ran.headline, 'Ran 2 subagents');
  assert.equal(subagentGroupStatus(ran), 'completed · 9m 59s · 487k tokens');
  assert.deepEqual(disambiguateSubagentLabels(['Audit', 'Audit', 'Audit 2']), ['Audit', 'Audit 3', 'Audit 2']);
  assert.equal(subagentResultText('## Findings The schema **holds**; see `schema.json`. ## Next'), 'Findings The schema holds; see schema.json. Next');
});

// ── the row ─────────────────────────────────────────────────────────────────

test('the row draws the subagent, never its frozen sentence, and opens to what it does', () => {
  const renderer = render(<OrcaSubagentRun items={[subagentItem('a1', 10, WORKING)]} />);
  const text = flat(renderer.root);
  assert.doesNotMatch(text, /Kicked off/);
  const row = renderer.root.find((n) => n.props['data-subagent-row'] === '' && typeof n.type === 'string');
  assert.equal(row.type, 'details');
  assert.equal(row.props['data-state'], 'working');
  assert.equal(flat(row.find((n) => n.type === 'summary')), 'Parser audit' + 'working · 228.5k tokens' + '›');
  assert.equal(flat(row.find((n) => n.props.className === 'fm-subagent-step')), 'Bash: ls src');
  assert.equal(flat(row.find((n) => n.props.className === 'fm-subagent-facts')), 'General purpose · Opus 5.5');
  // The state mark names the state for a screen reader.
  assert.equal(row.find((n) => n.props.role === 'img').props['aria-label'], 'Working');
  renderer.unmount();
});

test('siblings draw as one roster row that opens to one row each; a settled one opens to its result', () => {
  const renderer = render(<OrcaSubagentRun items={[subagentItem('a1', 10, WORKING), subagentItem('a2', 12, { ...DONE, state: 'failed' })]} />);
  const rows = renderer.root.findAll((n) => n.props['data-subagent-row'] === '' && typeof n.type === 'string');
  assert.equal(rows.length, 3, 'the roster and its two subagents');
  assert.equal(rows[0]!.props['data-subagent-group'], '');
  assert.equal(flat(rows[0]!.findAll((n) => n.type === 'summary')[0]!), 'Kicked off 2 subagents' + '1 working +1 failed · 472k tokens' + '›');
  assert.equal(flat(rows[2]!.find((n) => n.props.className === 'fm-subagent-result')), 'Findings\nThe schema holds; see schema.json.');
  renderer.unmount();
});

test('with no block, the frozen sentence is one quiet row, not raw text', () => {
  const renderer = render(<OrcaSubagentRun items={[system('s', 1, [{ type: 'text', text: 'Kicked off subagent Parser audit' }])]} />);
  const row = renderer.root.find((n) => n.props['data-fallback'] === '' && typeof n.type === 'string');
  assert.equal(flat(row), 'Kicked off subagent Parser audit');
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fm-notice-aside').length, 0);
  renderer.unmount();
});

// ── where it goes ───────────────────────────────────────────────────────────

const classify: LayoutClassifiers = { ...ORCA_CLASSIFIERS, toolSegments: (items) => items.map((item) => ({ kind: 'item' as const, item })) };
const prompt = message('u1', 1, 'user', 'look into it');
const layoutOf = (items: ItemView[], working: boolean, expanded: ReadonlySet<string> = new Set()) =>
  orcaTranscriptLayout(orcaTranscript(items, EP, { working, seenAt: new Map() }), items, { expanded, classify });
const shape = (entries: ReturnType<typeof layoutOf>) => entries.map((entry) =>
  entry.kind === 'row' ? `row:${entry.turn.id}${entry.lead ? `[${entry.lead.map((lead) => lead.items.map((i) => i.itemId).join('+')).join(',')}]` : ''}`
    : entry.kind === 'subagents' ? `subagents:${entry.items.map((i) => i.itemId).join('+')}` : entry.kind);

test('settled turn: the row is drawn inside the reply, under its header, never between the turn bar and the reply', () => {
  const items = [prompt, turnItem('completed'), message('r1', 3, 'reasoning', 'thinking'), tool('t1', 4),
    subagentItem('a1', 5, WORKING), subagentItem('a2', 6, DONE), message('th', 7, 'reasoning', 'more'), message('a', 8, 'assistant', 'Started two helpers.')];
  assert.deepEqual(shape(layoutOf(items, false)),
    ['row:u1', 'turn-bar', 'row:a[orca:subagent%3Aa1+orca:subagent%3Aa2]']);
  // Opened, the turn's work is back in order and the row stands in its place among it.
  assert.deepEqual(shape(layoutOf(items, false, new Set([TURN]))),
    ['row:u1', 'turn-bar', 'reasoning', 'tool-run', 'subagents:orca:subagent%3Aa1+orca:subagent%3Aa2', 'reasoning', 'row:a']);
});

test('running turn: the row stands in its place among the work; it never folds away', () => {
  const items = [prompt, turnItem('running'), tool('t1', 4), subagentItem('a1', 5, WORKING), message('th', 7, 'reasoning', 'more')];
  assert.deepEqual(shape(layoutOf(items, true)), ['row:u1', 'turn-bar', 'tool-run', 'subagents:orca:subagent%3Aa1', 'reasoning']);
  // Spawned after the reply: it stays below the reply, never folded behind the bar.
  const after = [prompt, turnItem('completed'), tool('t1', 3), message('a', 4, 'assistant', 'Done.'), subagentItem('a1', 5, DONE)];
  assert.deepEqual(shape(layoutOf(after, false)), ['row:u1', 'turn-bar', 'row:a', 'subagents:orca:subagent%3Aa1']);
});

test('the pane: the reply header comes first, then the row, then the words; the frozen sentence is nowhere', () => {
  const items = [prompt, turnItem('completed'), tool('t1', 4), subagentItem('a1', 5, WORKING), message('a', 8, 'assistant', 'Started a helper.')];
  const turns: Turn[] = orcaTranscript(items, EP, { working: false, seenAt: new Map() });
  const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
  const renderer = render(
    <OrcaTranscriptPane turns={turns} items={items} chatId="chat-1" labelFor={() => 'Claude'} runtimeBySpeaker={{}} notices={[]}
      progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey="chat-1" />,
    { createNodeMock: (element) => (element.type === 'section' ? section : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }) },
  );
  const text = flat(renderer.root);
  assert.doesNotMatch(text, /Kicked off subagent/);
  const header = text.indexOf('CLAUDE');
  const row = text.indexOf('Parser audit');
  const words = text.indexOf('Started a helper.');
  assert.ok(header >= 0 && header < row && row < words, `header ${header}, row ${row}, words ${words}`);
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fm-reply-lead').length, 1);
  renderer.unmount();
});
