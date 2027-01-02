// Companion tests: Orca ItemView -> Fire Turn rows (packages/transcript/src/orca-transcript.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEARD_UNMATCHED_MS,
  endHeardRows,
  expireHeardRows,
  heardOf,
  joinHeldRows,
  latestSequence,
  latestTurnItemId,
  liveHeardRows,
  matchHeardRows,
  nextHeardExpiry,
  openTurnItemId,
  orcaTranscript,
  placeHeardRows,
  renderKeyOf,
  sameMessage,
  settleHeardRows,
  speechTurnIdByReplyRow,
  turnTerminal,
} from '../src/orca-transcript.ts';
import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import type { Turn } from '@/lib/domain/types.ts';

const EP = 'http://127.0.0.1:8848/runtime-doors/opencode_x';
const seenAt = new Map<string, string>();
const at = (id: string, iso: string) => { seenAt.set(id, iso); };

function turnItem(itemId: string, sequence: number, state: string, outcome: string | null): ItemView {
  return { itemId, sequence, kind: 'turn', turnItemId: null, turn: { state, outcome } };
}

test('user and assistant messages become operator and agent rows, in sequence order', () => {
  const items: ItemView[] = [
    { itemId: 'a1', sequence: 3, kind: 'message', role: 'assistant', text: 'Hello.', turnItemId: 't1' },
    { itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'Hi', origin: 'voice', turnItemId: null },
    turnItem('t1', 2, 'completed', 'success'),
  ];
  const rows = orcaTranscript(items, EP, { working: false, seenAt });
  assert.deepEqual(rows.map((row) => row.id), ['u1', 'a1']);
  assert.equal(rows[0].speaker, 'operator');
  assert.equal(rows[0].source, 'voice');
  assert.equal(rows[0].complete, true);
  assert.deepEqual(rows[1].speaker, { endpoint: EP });
  assert.equal(rows[1].content, 'Hello.');
  assert.equal(rows[1].turnId, 't1');
  assert.equal(rows[1].complete, true);
  assert.equal(rows[1].state, undefined);
});

test('a typed user item is source text', () => {
  const rows = orcaTranscript([{ itemId: 'u', sequence: 1, kind: 'message', role: 'user', text: 'x', origin: 'typed' }], EP, { working: false, seenAt });
  assert.equal(rows[0].source, 'text');
});

test('the assistant row of a running turn is open and streaming; a later item in the turn closes it', () => {
  const running = [
    turnItem('t1', 1, 'running', null),
    { itemId: 'a1', sequence: 2, kind: 'message', role: 'assistant', text: 'Work', turnItemId: 't1' },
  ] satisfies ItemView[];
  const open = orcaTranscript(running, EP, { working: true, seenAt })[0];
  assert.equal(open.complete, false);
  assert.equal(open.state, 'streaming');

  const moved = orcaTranscript([
    ...running,
    { itemId: 'tool', sequence: 3, kind: 'tool-call', turnItemId: 't1', tool: { name: 'bash', state: 'running' } },
  ], EP, { working: true, seenAt });
  assert.equal(moved[0].complete, true);
  assert.equal(moved[0].state, undefined);
});

test('a cancelled turn marks its assistant rows interrupted', () => {
  const rows = orcaTranscript([
    turnItem('t1', 1, 'interrupted', 'cancellation'),
    { itemId: 'a1', sequence: 2, kind: 'message', role: 'assistant', text: 'Half', turnItemId: 't1' },
  ], EP, { working: false, seenAt });
  assert.equal(rows[0].state, 'interrupted');
  assert.equal(rows[0].complete, true);
});

test("Codex's plan update through Orca draws no row: the list above the message box is read from it", () => {
  const body = { kind: 'status', text: 'codex · notification:turn/plan/updated', providerFrame: { provider: 'codex', kind: 'notification:turn/plan/updated', payload: { head: '{"plan":[]}', truncated: false } } };
  const items: ItemView[] = [
    { itemId: 'p', sequence: 1, kind: 'status', text: body.text, turnItemId: 't1', orca: { body } },
    { itemId: 's', sequence: 2, kind: 'status', text: 'Compacting', turnItemId: 't1' },
  ];
  assert.deepEqual(orcaTranscript(items, EP, { working: false, seenAt }).map((row) => row.id), ['s']);
});

test('reasoning, tool calls and status are Fire native-work rows; approvals and turns draw nothing', () => {
  const rows = orcaTranscript([
    turnItem('t1', 1, 'completed', 'success'),
    { itemId: 'r', sequence: 2, kind: 'message', role: 'reasoning', text: 'thinking hard', turnItemId: 't1' },
    { itemId: 'c', sequence: 3, kind: 'tool-call', turnItemId: 't1', tool: { name: 'read', state: 'completed', exitCode: 0, summary: 'README.md' } },
    { itemId: 's', sequence: 4, kind: 'status', text: 'Compacting', turnItemId: 't1' },
    { itemId: 'p', sequence: 5, kind: 'approval', turnItemId: 't1', approval: { title: 'rm', options: [] } },
  ], EP, { working: false, seenAt });
  assert.deepEqual(rows.map((row) => row.id), ['r', 'c', 's']);
  assert.deepEqual(rows[0].activity, { kind: 'thinking' });
  assert.deepEqual(rows[0].record, { text: 'thinking hard' });
  assert.equal(rows[0].content, '');
  assert.deepEqual(rows[1].activity, { kind: 'tool_use', label: 'read' });
  assert.deepEqual(rows[1].record, { state: 'completed', exitCode: 0, summary: 'README.md' });
  assert.deepEqual(rows[2].activity, { kind: 'status', label: 'Compacting' });
  for (const row of rows) assert.deepEqual(row.speaker, { endpoint: EP });
});

test('createdAt comes from Orca observedAt, else from first sight', () => {
  at('seen', '2026-11-15T10:00:00.000Z');
  const rows = orcaTranscript([
    { itemId: 'obs', sequence: 1, kind: 'message', role: 'user', text: 'a', observedAt: Date.UTC(2026, 10, 15, 9) },
    { itemId: 'seen', sequence: 2, kind: 'message', role: 'user', text: 'b' },
  ], EP, { working: false, seenAt });
  assert.equal(rows[0].createdAt, '2026-11-15T09:00:00.000Z');
  assert.equal(rows[1].createdAt, '2026-11-15T10:00:00.000Z');
});

test('open, latest and terminal turn readers', () => {
  const items = [turnItem('t1', 1, 'completed', 'success'), turnItem('t2', 5, 'running', null)];
  assert.equal(openTurnItemId(items), 't2');
  assert.equal(latestTurnItemId(items), 't2');
  assert.equal(turnTerminal(items, 't2'), null);
  assert.equal(turnTerminal(items, 't1'), 'completed');
  assert.equal(turnTerminal([turnItem('t3', 1, 'interrupted', 'cancellation')], 't3'), 'cancelled');
  assert.equal(openTurnItemId([turnItem('t1', 1, 'completed', 'success')]), null);
});

test('a heard voice row is settled once Orca records the same words, later', () => {
  const heard: Turn[] = [
    { id: 'optimistic:k1', speaker: 'operator', content: 'turn on  the lights', createdAt: '2026-11-15T11:00:00.000Z', source: 'voice', complete: true, pending: true },
    { id: 'optimistic:k2', speaker: 'operator', content: 'still talking', createdAt: '2026-11-15T11:00:01.000Z', source: 'voice', pending: true },
  ];
  // An older identical item does not settle it.
  at('old', '2026-11-15T10:59:00.000Z');
  const old: ItemView = { itemId: 'old', sequence: 1, kind: 'message', role: 'user', text: 'turn on the lights' };
  assert.equal(settleHeardRows(heard, [old], seenAt), heard);
  at('new', '2026-11-15T11:00:02.000Z');
  const fresh: ItemView = { itemId: 'new', sequence: 2, kind: 'message', role: 'user', text: 'turn on the lights', origin: 'voice' };
  const settled = settleHeardRows(heard, [old, fresh], seenAt);
  assert.deepEqual(settled.map((row) => row.id), ['optimistic:k2']); // partial rows stay until complete
});

// A background noise heard as a one-word turn must not stay stuck at the transcript's bottom, under the next real
// message. The engine shows each partial as a spoken row; when
// it then drops the utterance (one word, an exit phrase, a repeat) it sends an empty final, and nothing else comes.
const noise: Turn = { id: 'optimistic:n1', speaker: 'operator', content: 'Yeah.', createdAt: '2026-11-18T09:00:00.000Z', source: 'voice', pending: true };

test('a spoken row the engine dropped (its empty final) leaves the transcript at once', () => {
  const dropped: Turn = { ...noise, content: '', complete: true };
  assert.deepEqual(liveHeardRows([dropped]), []);
  assert.deepEqual(settleHeardRows([dropped], [], seenAt), []);
});

test('an unfinished spoken row that never got its final stays, Not sent, once the next utterance starts', () => {
  // Nothing the person said leaves silently.
  const next: Turn = { id: 'optimistic:n2', speaker: 'operator', content: 'what does the build say', createdAt: '2026-11-18T09:00:05.000Z', source: 'voice', pending: true };
  assert.deepEqual(liveHeardRows([noise]).map((row) => row.id), ['optimistic:n1'], 'still being heard');
  const live = liveHeardRows([noise, next]);
  assert.deepEqual(live.map((row) => row.id), ['optimistic:n1', 'optimistic:n2']);
  assert.equal(heardOf(live[0]!)?.state, 'unsent');
  assert.equal(live[0]!.content, 'Yeah.');
  assert.deepEqual(settleHeardRows([noise, next], [], seenAt).map((row) => row.id), ['optimistic:n1', 'optimistic:n2']);
  const kept = [next];
  assert.equal(liveHeardRows(kept), kept, 'nothing to drop: the same array');
});

test('D: a spoken turn that carried a chip settles against Orca\'s "words @path" message', () => {
  const heard: Turn[] = [{ id: 'optimistic:d1', speaker: 'operator', content: 'what is in this screenshot', createdAt: '2026-11-18T09:02:00.000Z', source: 'voice', complete: true }];
  const recorded: ItemView = { itemId: 'u10', sequence: 10, kind: 'message', role: 'user', observedAt: Date.parse('2026-11-18T09:02:01.000Z'),
    text: 'what is in this screenshot @/store/att/shot.png @"/store/att/my notes.txt"' };
  assert.deepEqual(settleHeardRows(heard, [recorded], seenAt), []);
  assert.equal(sameMessage('what is in this screenshot and more', 'what is in this screenshot'), false);
  assert.equal(sameMessage('what is in this @not a ref list', 'what is in this'), false);
});

test('a settled row hands its key to Orca\'s row: matchHeardRows names it', () => {
  const heard: Turn[] = [{ id: 'optimistic:m1', speaker: 'operator', content: 'run the tests', createdAt: '2026-11-18T09:03:00.000Z', source: 'voice', complete: true }];
  const recorded: ItemView = { itemId: 'u11', sequence: 11, kind: 'message', role: 'user', text: 'run the tests', observedAt: Date.parse('2026-11-18T09:03:01.000Z') };
  const { kept, matched } = matchHeardRows(heard, [recorded], seenAt);
  assert.deepEqual(kept, []);
  assert.deepEqual([...matched], [['u11', 'optimistic:m1']]);
  assert.equal(renderKeyOf({ ...orcaTranscript([recorded], EP, { working: false, seenAt })[0]!, renderKey: 'optimistic:m1' } as Turn), 'optimistic:m1');
});

test('a finished row no Orca row matches within ten seconds waits, Not sent; a queued card\'s words wait', () => {
  const sending = { id: 'optimistic:x', speaker: 'operator', content: 'deploy it', createdAt: '2026-11-18T09:04:00.000Z', source: 'voice', complete: true,
    heard: { state: 'sending', finishedAt: 1_000 } } as Turn;
  const queued = { ...sending, id: 'optimistic:q', heard: { state: 'sent', queued: true, finishedAt: 1_000 } } as Turn;
  const rows = [sending, queued];
  assert.equal(expireHeardRows(rows, 1_000 + HEARD_UNMATCHED_MS - 1), rows, 'not yet');
  assert.equal(nextHeardExpiry(rows), 1_000 + HEARD_UNMATCHED_MS);
  const expired = expireHeardRows(rows, 1_000 + HEARD_UNMATCHED_MS, HEARD_UNMATCHED_MS);
  assert.deepEqual(expired.map((row) => heardOf(row)?.state), ['unsent', 'sent']);
  // Its words wait for the next message, at the live edge: a key, no place in history.
  assert.equal(heardOf(expired[0]!)?.key, 'x');
  assert.equal(heardOf(expired[0]!)?.after, undefined);
  // A late Orca row still settles a Not sent row.
  const late: ItemView = { itemId: 'u12', sequence: 12, kind: 'message', role: 'user', text: 'deploy it', observedAt: Date.parse('2026-11-18T09:04:30.000Z') };
  assert.deepEqual(settleHeardRows([expired[0]!], [late], seenAt), []);
});

test('a session ending mid-utterance leaves its row Not sent with the reason; finished rows are left alone', () => {
  const listening = { ...noise, content: 'please refactor the', heard: { state: 'listening' } } as Turn;
  const sent = { ...noise, id: 'optimistic:s', complete: true, heard: { state: 'sent', finishedAt: 5 } } as Turn;
  const ended = endHeardRows([listening, sent], 'Voice off');
  assert.deepEqual(ended.map((row) => [heardOf(row)?.state, heardOf(row)?.reason ?? null]), [['unsent', 'Voice off'], ['sent', null]]);
  assert.equal(ended[0]!.content, 'please refactor the');
  assert.equal(endHeardRows([sent], 'Voice off')[0], sent);
});

test('an answered row stays where it was answered; waiting rows and a row still being heard are drawn last', () => {
  const items: ItemView[] = [
    { itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'hi' },
    { itemId: 'a1', sequence: 2, kind: 'message', role: 'assistant', text: 'hello' },
    { itemId: 'a2', sequence: 5, kind: 'message', role: 'assistant', text: 'later' },
  ];
  const rows = orcaTranscript(items, EP, { working: false, seenAt });
  const answered = { ...noise, id: 'optimistic:n', complete: true, heard: { state: 'answered', after: 2 } } as Turn;
  // A waiting row lives only at the live edge: an old `after` never puts it into history.
  const unsent = { ...noise, id: 'optimistic:u', complete: true, heard: { state: 'unsent', key: 'u', after: 2 } } as Turn;
  const live = { ...noise, id: 'optimistic:l', heard: { state: 'listening' } } as Turn;
  assert.deepEqual(placeHeardRows(rows, [answered, unsent, live], items).map((row) => row.id),
    ['u1', 'a1', 'optimistic:n', 'a2', 'optimistic:u', 'optimistic:l']);
  assert.equal(placeHeardRows(rows, [], items), rows);
  assert.equal(latestSequence(items), 5);
});

test('a spoken row settles when Orca timestamps the words a moment before the page drew the row', () => {
  // Push-to-Talk sends no partials, and a mid-turn delivery reaches Orca before the final reaches the page.
  const heard: Turn[] = [{ id: 'optimistic:p1', speaker: 'operator', content: 'also check the logs', createdAt: '2026-11-18T09:01:00.040Z', source: 'voice', complete: true, pending: true }];
  const recorded: ItemView = { itemId: 'u9', sequence: 9, kind: 'message', role: 'user', text: 'also check the logs', observedAt: Date.parse('2026-11-18T09:01:00.000Z') };
  assert.deepEqual(settleHeardRows(heard, [recorded], seenAt), []);
  // Still: the same words said a while ago do not settle a new row.
  const earlier: ItemView = { ...recorded, itemId: 'u3', sequence: 3, observedAt: Date.parse('2026-11-18T08:59:00.000Z') };
  assert.equal(settleHeardRows(heard, [earlier], seenAt), heard);
});

test('audio replay: an Orca turn gets one speech control row, on its last reply', () => {
  const rows = orcaTranscript([
    { itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'check the build', turnItemId: null },
    turnItem('t1', 2, 'completed', 'success'),
    { itemId: 'a1', sequence: 3, kind: 'message', role: 'assistant', text: 'Let me check:', turnItemId: 't1' },
    { itemId: 'c1', sequence: 4, kind: 'tool-call', turnItemId: 't1', tool: { name: 'bash', state: 'completed', exitCode: 0, summary: 'npm test' } },
    { itemId: 'a2', sequence: 5, kind: 'message', role: 'assistant', text: 'It is green.', turnItemId: 't1' },
    { itemId: 'u2', sequence: 6, kind: 'message', role: 'user', text: 'thanks', turnItemId: null },
    turnItem('t2', 7, 'completed', 'success'),
    { itemId: 'a3', sequence: 8, kind: 'message', role: 'assistant', text: 'Any time.', turnItemId: 't2' },
    { itemId: 'r3', sequence: 9, kind: 'message', role: 'reasoning', text: 'done', turnItemId: 't2' },
  ], EP, { working: false, seenAt });
  assert.deepEqual([...speechTurnIdByReplyRow(rows)], [['a2', 't1'], ['a3', 't2']]);
});

// a one-word reply held back waits for Send or the next spoken message in its chat.
const held = (id: string, content: string) => ({ ...noise, id, content, complete: true, pending: undefined,
  heard: { state: 'unsent', reason: 'One word', held: id.replace('optimistic:', ''), after: 2 } }) as Turn;

test('held one-word replies leave as the next spoken row shows them in front, in one change', () => {
  const yeah = held('optimistic:yeah', 'Yeah.');
  const okay = held('optimistic:okay', 'Okay.');
  const other = { ...noise, id: 'optimistic:other', content: 'maybe later?', complete: true, heard: { state: 'unsent', reason: 'Approval open' } } as Turn;
  const speaking = { ...noise, id: 'optimistic:lists', content: "Let's do the lists", heard: { state: 'listening' } } as Turn;
  const joined = joinHeldRows([yeah, other, okay, speaking], 'optimistic:lists', "Yeah, okay, let's do the lists.",
    ['optimistic:yeah', 'optimistic:okay'], 9_000);
  assert.deepEqual(joined.map((row) => [row.id, row.content, heardOf(row)?.state]), [
    ['optimistic:other', 'maybe later?', 'unsent'],   // another Not sent row stays as it was
    ['optimistic:lists', "Yeah, okay, let's do the lists.", 'sending'],
  ]);
  assert.equal(joined[0], other);
  assert.equal(joined[1]!.complete, true);
  assert.equal(heardOf(joined[1]!)?.finishedAt, 9_000);
  // Push to Talk draws no row before its final: the joined row is drawn now, so the word never vanishes first.
  const ptt = joinHeldRows([yeah], 'optimistic:ptt', "Yeah, let's go.", ['optimistic:yeah'], 9_000);
  assert.deepEqual(ptt.map((row) => [row.id, row.content, heardOf(row)?.state]), [['optimistic:ptt', "Yeah, let's go.", 'sending']]);
});

test('a held one-word reply is never settled by another message with its words (a typed "Yeah." is not it)', () => {
  const yeah = { ...held('optimistic:h', 'Yeah.'), createdAt: '2026-11-18T09:05:00.000Z' } as Turn;
  const typed: ItemView = { itemId: 'u13', sequence: 13, kind: 'message', role: 'user', text: 'Yeah.', observedAt: Date.parse('2026-11-18T09:05:10.000Z') };
  const { kept, matched } = matchHeardRows([yeah], [typed], seenAt);
  assert.deepEqual(kept.map((row) => row.id), ['optimistic:h']);
  assert.equal(matched.size, 0);
  // Its Send makes it a sending row (no longer held): Orca's row then settles it, as any.
  const sending = { ...yeah, heard: { state: 'sent', finishedAt: Date.parse('2026-11-18T09:05:09.000Z') } } as Turn;
  assert.deepEqual(matchHeardRows([sending], [typed], seenAt).kept, []);
});

test("another app's message keeps its files beside its picture, and a reply its error repeats is shown without it", () => {
  const body = (blocks: unknown[], more = {}) => ({ body: { kind: 'message', blocks, ...more } }) as ItemView['orca'];
  const items: ItemView[] = [
    { itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'Look', orca: body([{ type: 'text', text: 'Look' },
      { type: 'image-ref', path: '/s/a.png', alt: 'a.png' }, { type: 'file-ref', path: '/s/notes.md', name: 'notes.md' }]) },
    { itemId: 'a1', sequence: 2, kind: 'message', role: 'assistant', text: 'Half. Error: Too low.', orca: body([], { shown: 'Half.' }) },
    { itemId: 'a2', sequence: 3, kind: 'message', role: 'assistant', text: 'Error: Too low.', orca: body([], { shown: '' }) },
  ];
  const rows = orcaTranscript(items, EP, { working: false, seenAt });
  assert.deepEqual(rows.map((row) => [row.id, row.content, row.images?.length ?? 0, row.files ?? []]),
    [['u1', 'Look', 1, ['/s/notes.md']], ['a1', 'Half.', 0, []]]);
});
