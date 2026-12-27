// Companion tests: Orca's turn timing and reasoning headline, the turn
// bar and reasoning rows, and where Orca's row kinds go among Fire's rows, with Orca's fold.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { Turn } from '@/lib/domain/types.ts';
import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import {
  completedStructuredAgentTurnSeconds,
  formatNativeChatDuration,
  nativeChatReasoningHeadline,
  nativeChatReasoningHeadlineText,
  readTurnTiming,
  selectTurnBars,
  turnVerdict,
} from '../src/orca/shared/native-chat-turn-status.ts';
import { orcaTranscriptLayout, type LayoutClassifiers } from '../src/orca/shared/native-chat-transcript-layout.ts';
import { OrcaReasoningRow, OrcaTurnBar } from '../src/orca/components/native-chat/OrcaTurnRows.tsx';

const EP = 'orca://chat/x';
const speaker = { endpoint: EP };

function turnItem(id: string, seq: number, body: Record<string, unknown>): ItemView {
  return { itemId: id, sequence: seq, kind: 'turn', turn: { state: (body.state as string) ?? null, outcome: (body.outcome as string) ?? null }, orca: { body: { kind: 'turn', ...body }, observedAt: (body.startedAt as number) ?? 0 } };
}
function item(id: string, seq: number, kind: string, extra: Partial<ItemView> = {}, body: Record<string, unknown> = {}): ItemView {
  return { itemId: id, sequence: seq, kind, ...extra, orca: { body: { kind, ...body }, observedAt: 1000 + seq } };
}

test('turn status: Orca durations, verdicts and worked time from the host clock', () => {
  assert.equal(formatNativeChatDuration(4.9), '4s');
  assert.equal(formatNativeChatDuration(192), '3m 12s');
  assert.equal(formatNativeChatDuration(3723), '1h 2m 3s');
  assert.equal(turnVerdict('completed', 'cancellation'), 'cancellation');
  assert.equal(turnVerdict('interrupted', undefined), 'interruption');
  // requestedAt + completedAt: from the opening send.
  const sent = readTurnTiming(turnItem('t', 1, { state: 'completed', outcome: 'success', startedAt: 10_000, requestedAt: 8_000, completedAt: 200_000, durationMs: 1 }), undefined);
  assert.equal(completedStructuredAgentTurnSeconds(sent), 192);
  // Queued behind the previous turn: the wait does not count.
  const queued = readTurnTiming(turnItem('t', 1, { state: 'completed', startedAt: 10_000, requestedAt: 2_000, completedAt: 20_000 }), 9_000);
  assert.equal(completedStructuredAgentTurnSeconds(queued), 11);
  // No requestedAt: the provider's own measure.
  assert.equal(completedStructuredAgentTurnSeconds(readTurnTiming(turnItem('t', 1, { state: 'completed', startedAt: 10_000, completedAt: 99_000, durationMs: 14_159 }), undefined)), 14);
  assert.equal(completedStructuredAgentTurnSeconds(readTurnTiming(turnItem('t', 1, { state: 'running', startedAt: 10_000 }), undefined)), null);
});

test('reasoning headline: Reasoning while live, Thought for N once ended', () => {
  assert.equal(nativeChatReasoningHeadlineText(nativeChatReasoningHeadline({ state: 'running', timestamp: 1 }, { live: true })), 'Reasoning');
  assert.equal(nativeChatReasoningHeadlineText(nativeChatReasoningHeadline({ state: 'completed', completedAt: 5_200, timestamp: 1_000 }, { live: false })), 'Thought for 4s');
  assert.equal(nativeChatReasoningHeadlineText(nativeChatReasoningHeadline({ state: 'completed', completedAt: 1_100, timestamp: 1_000 }, { live: false })), 'Thought for 1s');
  assert.equal(nativeChatReasoningHeadlineText(nativeChatReasoningHeadline({ state: 'running', timestamp: 1_000 }, { live: false })), 'Thought');
});

test('rows: the settled turn bar is a toggle; the running one counts; reasoning opens', () => {
  let toggled = 0;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaTurnBar startedAt={0} workedSeconds={192} verdict="success" onToggleExpanded={() => toggled++} />);
  });
  const button = renderer.root.findByType('button');
  assert.match(String(button.props['aria-label']), /^Worked for 3m 12s/);
  act(() => button.props.onClick());
  assert.equal(toggled, 1);
  act(() => renderer.update(<OrcaTurnBar startedAt={0} workedSeconds={5} verdict="cancellation" />));
  assert.equal(renderer.root.findAllByType('button').length, 0);
  assert.match(JSON.stringify(renderer.toJSON()), /Interrupted after 5s/);
  act(() => renderer.update(<OrcaTurnBar startedAt={Date.now() - 12_000} workedSeconds={null} />));
  assert.match(JSON.stringify(renderer.toJSON()), /Working for 1[23]s/);
  act(() => renderer.update(<OrcaReasoningRow markdown="pondering" facts={{ state: 'completed', completedAt: 5_000, timestamp: 1_000 }} />));
  assert.match(JSON.stringify(renderer.toJSON()), /Thought for 4s/);
  assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /pondering/);
  act(() => renderer.root.findByType('button').props.onClick());
  assert.match(JSON.stringify(renderer.toJSON()), /pondering/);
  act(() => renderer.unmount());
});

// ── the layout and Orca's fold ──────────────────────────────────────────────

const classify: LayoutClassifiers = {
  isNotice: (i) => i.kind === 'status' || (i.kind === 'message' && i.role === 'system'),
  isAgentMessage: (i) => Boolean((i.orca?.body as Record<string, unknown> | undefined)?.from),
  // Stand-in for Orca's rule: thoughts alone stay items; anything with a call is one run.
  toolSegments: (items) => items.some((i) => i.kind === 'tool-call') ? [{ kind: 'run', items: [...items] }] : items.map((item) => ({ kind: 'item' as const, item })),
};

const ITEMS: ItemView[] = [
  item('u1', 1, 'message', { role: 'user', text: 'do it', turnItemId: 'T1' }),
  turnItem('T1', 2, { state: 'completed', outcome: 'success', userItemId: 'u1', startedAt: 10_000, requestedAt: 9_000, completedAt: 21_000 }),
  item('r1', 3, 'message', { role: 'reasoning', text: 'hmm', turnItemId: 'T1' }, { state: 'completed', completedAt: 1_005 }),
  item('a1', 4, 'message', { role: 'assistant', text: 'checking', turnItemId: 'T1' }),
  item('k1', 5, 'tool-call', { turnItemId: 'T1' }, { name: 'Bash' }),
  item('k2', 6, 'tool-call', { turnItemId: 'T1' }, { name: 'Read' }),
  item('s1', 7, 'message', { role: 'system', text: 'Context compacted', turnItemId: 'T1' }),
  item('a2', 8, 'message', { role: 'assistant', text: 'done', turnItemId: 'T1' }),
  item('u2', 9, 'message', { role: 'user', text: 'again', turnItemId: 'T2' }),
  turnItem('T2', 10, { state: 'running', userItemId: 'u2', startedAt: 30_000 }),
  item('k3', 11, 'tool-call', { turnItemId: 'T2' }, { name: 'Grep' }),
];
const TURNS: Turn[] = [
  { id: 'u1', createdAt: 'a', turnId: 'T1', speaker: 'operator', content: 'do it', complete: true },
  { id: 'r1', createdAt: 'a', turnId: 'T1', speaker, content: '', activity: { kind: 'thinking' } },
  { id: 'a1', createdAt: 'a', turnId: 'T1', speaker, content: 'checking', complete: true },
  { id: 'k1', createdAt: 'a', turnId: 'T1', speaker, content: '', activity: { kind: 'tool_use', label: 'Bash' } },
  { id: 'k2', createdAt: 'a', turnId: 'T1', speaker, content: '', activity: { kind: 'tool_use', label: 'Read' } },
  { id: 'a2', createdAt: 'a', turnId: 'T1', speaker, content: 'done', complete: true },
  { id: 'u2', createdAt: 'b', turnId: 'T2', speaker: 'operator', content: 'again', complete: true },
  { id: 'k3', createdAt: 'b', turnId: 'T2', speaker, content: '', activity: { kind: 'tool_use', label: 'Grep' } },
] as Turn[];

const shape = (entries: ReturnType<typeof orcaTranscriptLayout>) =>
  entries.map((e) => (e.kind === 'row' || e.kind === 'work' ? `${e.kind}:${e.turn.id}` : e.kind === 'agent-card' ? `agent:${e.item.itemId}` : e.kind === 'tool-run' ? `tools:${e.items.map((i) => i.itemId).join('+')}` : e.kind === 'turn-bar' ? `bar:${e.bar.turnItemId}${e.foldable ? (e.expanded ? ':open' : ':folded') : ''}` : `${e.kind}:${e.key.replace(/^notice:/, '')}`));

test('layout: the bar under its prompt; a settled turn folds to prompt, notices and answer', () => {
  const folded = orcaTranscriptLayout(TURNS, ITEMS, { expanded: new Set(), classify });
  assert.deepEqual(shape(folded), ['row:u1', 'bar:T1:folded', 'notice:s1', 'row:a2', 'row:u2', 'bar:T2', 'tools:k3']);
  const open = orcaTranscriptLayout(TURNS, ITEMS, { expanded: new Set(['T1']), classify });
  assert.deepEqual(shape(open), ['row:u1', 'bar:T1:open', 'reasoning:r1', 'row:a1', 'tools:k1+k2', 'notice:s1', 'row:a2', 'row:u2', 'bar:T2', 'tools:k3']);
});

test("layout: the words that went with the user's no stay when the turn folds", () => {
  const answered = [...ITEMS, item('p1', 5.5, 'approval', { turnItemId: 'T1' }), item('p2', 5.6, 'approval', { turnItemId: 'T1' })];
  const kept = { ...classify, isNotice: (i: ItemView) => i.itemId === 'p1' || classify.isNotice(i) };
  assert.deepEqual(shape(orcaTranscriptLayout(TURNS, answered, { expanded: new Set(), classify: kept })).slice(0, 4), ['row:u1', 'bar:T1:folded', 'notice:p1', 'notice:s1']);
  // Orca names the turn's opening message by the agent's own id, which is no row here: the bar still stands above the words.
  const unnamed = answered.map((i) => (i.itemId === 'T1' ? { ...i, orca: { ...i.orca, body: { ...i.orca!.body, userItemId: 'claude:u1' } } } as ItemView : i.itemId === 'p1' ? { ...i, sequence: 2.5 } : i));
  assert.deepEqual(shape(orcaTranscriptLayout(TURNS, unnamed, { expanded: new Set(), classify: kept })).slice(0, 4), ['row:u1', 'bar:T1:folded', 'notice:p1', 'notice:s1']);
});

test('layout: words sent to the user while the turn went on (a question it does not wait for) stay when it settles', () => {
  const sent = ITEMS.map((i) => (i.itemId === 'a1' ? { ...i, orca: { ...i.orca, body: { kind: 'message', role: 'assistant', delivery: 'async' } } } as ItemView : i));
  const folded = orcaTranscriptLayout(TURNS, sent, { expanded: new Set(), classify });
  assert.deepEqual(shape(folded).slice(0, 5), ['row:u1', 'bar:T1:folded', 'row:a1', 'notice:s1', 'row:a2']);
});

test('layout: a turn that ended before a word of an answer says so under its prompt', () => {
  const user = (id: string, seq: number, turn: string) => item(id, seq, 'message', { role: 'user', text: id, turnItemId: turn });
  const items = [
    turnItem('T1', 1, { state: 'interrupted', outcome: 'cancellation', startedAt: 10_000, completedAt: 12_000 }), user('u1', 2, 'T1'),
    turnItem('T2', 3, { state: 'completed', outcome: 'success', startedAt: 20_000, completedAt: 21_000 }), user('u2', 4, 'T2'),
    turnItem('T3', 5, { state: 'running', startedAt: 30_000 }), user('u3', 6, 'T3'),
  ];
  const turns = ['T1', 'T2', 'T3'].map((turnId, index) => ({ id: `u${index + 1}`, createdAt: 'a', turnId, speaker: 'operator', content: 'do it', complete: true })) as Turn[];
  assert.deepEqual(shape(orcaTranscriptLayout(turns, items, { expanded: new Set(), classify, unansweredBars: true })), ['row:u1', 'bar:T1', 'row:u2', 'row:u3']);
  assert.deepEqual(shape(orcaTranscriptLayout(turns, items, { expanded: new Set(), classify })), ['row:u1', 'row:u2', 'row:u3'], "Orca's chats stay as they are");
});

test('layout: Fire rows with no Orca item stay Fire rows; a turn that hides nothing offers no toggle', () => {
  const heard: Turn = { id: 'heard-1', createdAt: 'c', speaker: 'operator', content: 'spoken', complete: true } as Turn;
  const items: ItemView[] = [
    item('u1', 1, 'message', { role: 'user', text: 'hi', turnItemId: 'T1' }),
    turnItem('T1', 2, { state: 'completed', userItemId: 'u1', startedAt: 1, completedAt: 5_001 }),
    item('a1', 3, 'message', { role: 'assistant', text: 'hello', turnItemId: 'T1' }),
  ];
  const turns = [TURNS[0]!, { ...TURNS[5]!, id: 'a1', content: 'hello' }, heard] as Turn[];
  assert.deepEqual(shape(orcaTranscriptLayout(turns, items, { expanded: new Set(), classify })), ['row:u1', 'bar:T1', 'row:a1', 'row:heard-1']);
  const result = selectTurnBars(items).get('T1');
  assert.equal(result?.workedSeconds, 5);
});

test('live interruption uses a notice after its reply, and a host reason takes its place', () => {
  const user = item('prompt', 1, 'message', { role: 'user', turnItemId: 'cut' });
  const cut = { ...turnItem('cut', 2, { state: 'interrupted', startedAt: 1000, completedAt: 2000 }), liveTurn: true };
  const reply = item('reply', 3, 'message', { role: 'assistant', turnItemId: 'cut' });
  const turns: Turn[] = [
    { id: user.itemId, speaker: 'operator', content: 'Continue', createdAt: 'a', complete: true },
    { id: reply.itemId, speaker, turnId: 'cut', content: 'I started', createdAt: 'b', complete: true },
  ];
  const entries = orcaTranscriptLayout(turns, [user, cut, reply], { expanded: new Set(), classify });
  assert.equal(entries.at(-2)?.key, 'reply');
  const notice = entries.at(-1);
  assert.equal(notice?.kind, 'notice');
  assert.equal(notice?.kind === 'notice' && notice.item.text, 'Conversation interrupted');
  const reason = item('provider-exit', 4, 'status', { text: 'The agent exited', turnItemId: 'cut' },
    { text: 'The agent exited', tone: 'error', failure: { kind: 'providerExited' } });
  const statusTurn: Turn = { id: reason.itemId, turnId: 'cut', speaker, content: '', createdAt: 'c', activity: { kind: 'status' } };
  assert.deepEqual(
    orcaTranscriptLayout([...turns, statusTurn], [user, cut, reply, reason], { expanded: new Set(), classify })
      .filter((entry) => entry.kind === 'notice').map((entry) => entry.item.itemId),
    ['provider-exit'],
  );
  assert.equal(
    orcaTranscriptLayout(turns, [user, { ...cut, liveTurn: false }, reply], { expanded: new Set(), classify })
      .some((entry) => entry.kind === 'notice'),
    false,
  );
});

test('retry attempts update one stable row and keep notes beside it', () => {
  const retry = (id: string, sequence: number, turnItemId: string) => item(id, sequence, 'status', { turnItemId },
    { tone: 'warning', failure: { kind: 'providerRetrying' } });
  const first = retry('retry-2', 1, 't1');
  const other = item('other', 2, 'message', { role: 'system' });
  const latest = retry('retry-3', 3, 't1');
  const next = retry('retry-2-next-turn', 4, 't2');
  const row = (entry: ItemView): Turn => ({
    id: entry.itemId, turnId: entry.turnItemId ?? undefined, speaker, content: '', createdAt: 'a', activity: { kind: 'status' },
  });
  const notices = (rows: ItemView[]) => orcaTranscriptLayout(rows.filter((entry) => entry.kind === 'status').map(row), rows,
    { expanded: new Set(), classify }).flatMap((entry) => entry.kind === 'notice' ? [[entry.key, entry.item.itemId]] : []);
  assert.deepEqual(notices([first]), [['retry-2', 'retry-2']]);
  assert.deepEqual(notices([first, other, latest, next]), [
    ['retry-2', 'retry-3'], ['notice:other', 'other'], ['retry-2-next-turn', 'retry-2-next-turn'],
  ]);
});

test('a settled turn replaces the live retry state with the outcome notice', () => {
  const stopped = { ...turnItem('t', 1, { state: 'completed', outcome: 'failure', startedAt: 1000, completedAt: 2000 }), liveTurn: true };
  const retry = item('retry', 2, 'status', { turnItemId: 't' }, { tone: 'warning', failure: { kind: 'providerRetrying' } });
  const row: Turn = { id: retry.itemId, turnId: 't', speaker, content: '', createdAt: 'a', activity: { kind: 'status' } };
  const notices = orcaTranscriptLayout([row], [stopped, retry], { expanded: new Set(), classify })
    .flatMap((entry) => entry.kind === 'notice' ? [entry.item.text] : []);
  assert.deepEqual(notices, ['Turn failed.']);
});

test('a settled provider error explains the failure without a duplicate fallback', () => {
  const stopped = { ...turnItem('t', 1, { state: 'completed', outcome: 'failure', startedAt: 1000, completedAt: 2000 }), liveTurn: true };
  const error = item('error', 2, 'status', { turnItemId: 't' }, {
    tone: 'error', text: 'The service is temporarily unavailable.',
    providerFrame: { provider: 'codex', kind: 'notification:error', payload: {} },
  });
  const row: Turn = { id: error.itemId, turnId: 't', speaker, content: '', createdAt: 'a', activity: { kind: 'status' } };
  const notices = orcaTranscriptLayout([row], [stopped, error], { expanded: new Set(), classify })
    .flatMap((entry) => entry.kind === 'notice' ? [entry.item.itemId] : []);
  assert.deepEqual(notices, [error.itemId]);
});

// ─── Orca's quiet bot answers (NO_REPLY), v1.4.301 native-chat-quiet-turns.ts ───

const mail = { kind: 'agent', senders: [{ party: { address: 'orca:items', terminalHandle: 'orca:items', orcaSessionId: null }, name: null }], orchestration: null };
const quietLayout = (reply: string, { typed = false, settled = true, botChat = true, more = '' } = {}) => {
  const opener = typed
    ? item('u1', 1, 'message', { role: 'user', text: 'check', turnItemId: 'T1' })
    : item('m1', 1, 'message', { role: 'user', text: 'mail', turnItemId: 'T1' }, { role: 'user', from: mail });
  const items: ItemView[] = [
    opener,
    turnItem('T1', 2, { state: settled ? 'completed' : 'running', outcome: settled ? 'success' : undefined, userItemId: opener.itemId, startedAt: 1, ...(settled ? { completedAt: 30_001 } : {}) }),
    item('k1', 3, 'tool-call', { turnItemId: 'T1' }, { name: 'Task' }),
    ...(more ? [item('a0', 4, 'message', { role: 'assistant', text: more, turnItemId: 'T1' })] : []),
    item('a1', 5, 'message', { role: 'assistant', text: reply, turnItemId: 'T1' }),
  ];
  const turns = [
    typed ? { id: 'u1', createdAt: 'a', turnId: 'T1', speaker: 'operator', content: 'check', complete: true } : { id: 'm1', createdAt: 'a', turnId: 'T1', speaker, content: 'mail', complete: true },
    { id: 'k1', createdAt: 'a', turnId: 'T1', speaker, content: '', activity: { kind: 'tool_use', label: 'Task' } },
    ...(more ? [{ id: 'a0', createdAt: 'a', turnId: 'T1', speaker, content: more, complete: true }] : []),
    { id: 'a1', createdAt: 'a', turnId: 'T1', speaker, content: reply, complete: settled },
  ] as Turn[];
  return orcaTranscriptLayout(turns, items, { expanded: new Set(), classify, botChat });
};

test('NO_REPLY: a settled bot turn no person typed into draws only what opened it', () => {
  assert.deepEqual(shape(quietLayout('NO_REPLY')), ['agent:m1']);
  // Outside a bot chat the marker is just words, as in Orca.
  assert.deepEqual(shape(quietLayout('NO_REPLY', { botChat: false })), ['agent:m1', 'bar:T1:folded', 'row:a1']);
});

test('NO_REPLY: a turn a person typed into keeps its bar and reads "Nothing to report"', () => {
  assert.deepEqual(shape(quietLayout('NO_REPLY', { typed: true })), ['row:u1', 'bar:T1:folded', 'quiet-answer:a1']);
});

test('NO_REPLY: a report before the marker keeps the turn and drops the marker', () => {
  const laid = quietLayout('NO_REPLY', { more: 'The shortlist is ready.' });
  assert.deepEqual(shape(laid), ['agent:m1', 'bar:T1:folded', 'row:a0']);
  const mixed = quietLayout('All set.\n\nNO_REPLY');
  const row = mixed.find((e) => e.kind === 'row');
  assert.equal(row?.kind === 'row' && row.turn.content, 'All set.');
});

test('NO_REPLY: a working turn holds back the marker as it arrives and draws no "Nothing to report"', () => {
  const laid = quietLayout('NO_REP', { settled: false });
  assert.deepEqual(shape(laid).filter((s) => s.startsWith('row') || s.startsWith('quiet')), []);
  assert.equal(shape(laid).includes('bar:T1'), true);
});

test("Orca 1.4.309: a turn held for an account switch draws no bar, no fold and no limit row; the rest stays", () => {
  const user = item('prompt', 1, 'message', { role: 'user', turnItemId: 'T1' });
  const turn = { ...turnItem('T1', 2, { state: 'completed', outcome: 'failure', userItemId: 'prompt', startedAt: 1000, completedAt: 5000 }), liveTurn: true };
  const work = item('k1', 3, 'tool-call', { turnItemId: 'T1' }, { name: 'Bash' });
  const reply = item('reply', 4, 'message', { role: 'assistant', text: 'partial', turnItemId: 'T1' });
  const limit = item('limit', 5, 'status', { text: 'Codex hit its usage limit.', turnItemId: 'T1' },
    { text: 'Codex hit its usage limit.', tone: 'warning', failure: { kind: 'usageLimitReached', usageLimit: { resetsAt: 9000 } } });
  const turns: Turn[] = [
    { id: 'prompt', speaker: 'operator', turnId: 'T1', content: 'go', createdAt: 'a', complete: true },
    { id: 'k1', speaker, turnId: 'T1', content: '', createdAt: 'b', activity: { kind: 'tool_use', label: 'Bash' } },
    { id: 'reply', speaker, turnId: 'T1', content: 'partial', createdAt: 'c', complete: true },
    { id: 'limit', speaker, turnId: 'T1', content: '', createdAt: 'd', activity: { kind: 'status' } },
  ] as Turn[];
  const items = [user, turn, work, reply, limit];
  assert.deepEqual(shape(orcaTranscriptLayout(turns, items, { expanded: new Set(), classify })),
    ['row:prompt', 'bar:T1:folded', 'row:reply', 'notice:limit']);
  assert.deepEqual(shape(orcaTranscriptLayout(turns, items, { expanded: new Set(), classify, heldTurn: 'T1' })),
    ['row:prompt', 'tools:k1', 'row:reply']);
  // Another turn held: this one draws as before.
  assert.deepEqual(shape(orcaTranscriptLayout(turns, items, { expanded: new Set(), classify, heldTurn: 'T0' })),
    ['row:prompt', 'bar:T1:folded', 'row:reply', 'notice:limit']);
});
