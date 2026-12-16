// The queue's page half: the view model's queue path (useSwitchBoardVM.ts header
// modification 10 and on): Orca's queued cards from the SSE `chat_queue` frame, their actions through the engine's
// queue routes. The harness is companion-vm.test.mts's (a fake fetch, EventSource and AudioSession), copied.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

// ── browser stand-ins ───────────────────────────────────────────────────────
const ORIGIN = 'http://127.0.0.1:8848';
const storage = new Map<string, string>();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const windowEvents = new EventTarget();
(globalThis as Record<string, unknown>).window = Object.assign(globalThis, {
  addEventListener: windowEvents.addEventListener.bind(windowEvents),
  removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
  location: { origin: ORIGIN, protocol: 'http:', host: '127.0.0.1:8848' },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  },
});

class FakeEventSource {
  static last: FakeEventSource | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeEventSource.last = this; }
  close() { this.closed = true; }
}
(globalThis as Record<string, unknown>).EventSource = FakeEventSource;

type Call = { url: string; method: string; body: Record<string, unknown> | null };
const calls: Call[] = [];
let respond: (call: Call) => { status: number; body: unknown } = () => ({ status: 404, body: {} });
(globalThis as Record<string, unknown>).fetch = async (input: string, init?: RequestInit) => {
  const call: Call = {
    url: String(input),
    method: init?.method ?? 'GET',
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
  };
  calls.push(call);
  const reply = call.url === '/api/speech-pipelines'
    ? { status: 200, body: { default: 'nemotron_pvad_candidate', pipelines: [{ id: 'nemotron_pvad_candidate', label: 'Nemotron + Faithful pVAD', description: 'x', components: [] }] } }
    : respond(call);
  const text = JSON.stringify(reply.body);
  return {
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    json: async () => JSON.parse(text),
    text: async () => text,
  } as Response;
};

const { BabelTokenProvider } = await import('@/lib/auth/babel-token.tsx');
const { VoicePreferencesProvider } = await import('@/lib/voice/voice-preferences.tsx');
const { useSwitchBoardVM, orcaChatEndpoint } = await import('@/viewmodels/useSwitchBoardVM.ts');
const { INACTIVE_VOICE_ID_GATE_PORT, INACTIVE_VOICE_SIGNAL_PORT } = await import('@/lib/voice/voice-signal.ts');
const { FULL_VOICE_WIRE_CAPABILITIES } = await import('@/lib/voice/conversation-voice-controls.ts');

// ── fake AudioSession ───────────────────────────────────────────────────────
type FakeSession = Record<string, unknown> & {
  log: string[]; sent: string[]; endpoint: string; url: string | null;
  callbacks: Record<string, ((...args: never[]) => void) | undefined>;
};
const sessions: FakeSession[] = [];
function fakeCreateSession(dial: unknown, endpoint: string, _key?: unknown, callbacks: FakeSession['callbacks'] = {}): FakeSession {
  const log: string[] = [];
  const sent: string[] = [];
  const note = (name: string) => () => { log.push(name); };
  const session: FakeSession = {
    log, sent, endpoint, callbacks,
    voiceIdPutsBefore: calls.filter((call) => call.url === '/api/voice-id' && call.method === 'PUT').length,
    url: typeof dial === 'function' ? (dial as (d: string) => string | null)('open') : String(dial),
    capabilities: FULL_VOICE_WIRE_CAPABILITIES,
    voiceSignal: INACTIVE_VOICE_SIGNAL_PORT,
    voiceIdGate: INACTIVE_VOICE_ID_GATE_PORT,
    start: async () => { log.push('start'); },
    stop: note('stop'),
    interrupt: note('interrupt'),
    deliverAudio: async () => true,
    attachMic: async () => { log.push('attachMic'); return true; },
    detachMic: async () => { log.push('detachMic'); return true; },
    abortMic: note('abortMic'),
    setMicMuted: (muted: boolean) => { log.push(`setMicMuted:${muted}`); },
    setOutputMuted: (muted: boolean) => { log.push(`setOutputMuted:${muted}`); },
    setReplyMuted: (muted: boolean) => { log.push(`setReplyMuted:${muted}`); },
    sendText: (text: string) => { sent.push(text); return true; },
    setVoiceMode: note('setVoiceMode'),
    setDispatchManual: note('setDispatchManual'),
    setDispatchOnFlush: note('setDispatchOnFlush'),
    setPermissionMode: note('setPermissionMode'),
    setInferenceSourceIntent: note('setInferenceSourceIntent'),
    setWorkspaceResources: note('setWorkspaceResources'),
    setOperatorOrigin: note('setOperatorOrigin'),
    enrollStart: note('enrollStart'),
    enrollFinish: note('enrollFinish'),
    enrollCancel: note('enrollCancel'),
    enrollClear: note('enrollClear'),
  };
  sessions.push(session);
  return session;
}

// ── harness ─────────────────────────────────────────────────────────────────
type VM = ReturnType<typeof useSwitchBoardVM>;
let vm: VM;
function Harness() {
  vm = useSwitchBoardVM({ createSession: fakeCreateSession as never });
  return null;
}
const TEST = 'opencode_e8b19957_606b_4cdb_9b15_d72fc6ae1fad';
const OTHER = 'claude_2da42bce_a95d_4a3b_a4b6_cdf3c0bff40e';
const CHATS = [
  { sessionId: TEST, title: 'Throwaway', agent: 'opencode', worktree: 'w', state: 'idle' },
  { sessionId: OTHER, title: 'Other', agent: 'claude', worktree: 'w', state: 'idle' },
];
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const sse = async (frame: unknown) => act(async () => { FakeEventSource.last!.onmessage!({ data: JSON.stringify(frame) }); });

async function mount(route: (call: Call) => { status: number; body: unknown } | undefined) {
  calls.length = 0;
  sessions.length = 0;
  respond = (call) => route(call)
    ?? (call.url === '/api/chats' ? { status: 200, body: { chats: CHATS, selected: null } }
      : call.url === '/api/chats/select'
        ? { status: 200, body: { ok: true, chat: CHATS.find((c) => c.sessionId === call.body?.sessionId) } }
        : { status: 404, body: { error: 'unrouted' } });
  let renderer: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(BabelTokenProvider, { value: async () => 'fire-local' },
      createElement(VoicePreferencesProvider, null, createElement(Harness))));
  });
  await tick();
  return renderer!;
}

async function chooseTestChat(items: unknown[] = [], working = false, actionable: string[] = []) {
  await sse({ event: 'chat_selected', chat: CHATS[0], items });
  await sse({ event: 'chat_state', sessionId: TEST, working, actionablePromptIds: actionable });
  await act(async () => { await vm.selectOrcaChat(TEST); });
}

const EP = orcaChatEndpoint(TEST, ORIGIN);
void EP;

/** One card as Orca's history page publishes it. */
const card = (messageId: string, text: string, position: number, extra: Record<string, unknown> = {}) => ({
  messageId, position, state: 'waiting', body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }, ...extra,
});
const queueFrame = (sessionId: string, queuedMessages: unknown[], queuePause: unknown = null) =>
  ({ event: 'chat_queue', sessionId, queuedMessages, queuePause, nextQueuedMessageId: null });

test('queue: the selected chat\'s chat_queue frame is the VM\'s selectedQueue; another chat\'s is ignored', async () => {
  const renderer = await mount(() => undefined);
  assert.deepEqual(vm.selectedQueue.queuedMessages, [], 'nothing before a chat');
  await chooseTestChat([], true);
  await sse(queueFrame(TEST, [card('q1', 'and then the tests', 1)]));
  assert.deepEqual(vm.selectedQueue.queuedMessages.map((m) => m.messageId), ['q1']);
  await sse(queueFrame(OTHER, [card('x1', 'not this chat', 1)]));
  assert.deepEqual(vm.selectedQueue.queuedMessages.map((m) => m.messageId), ['q1'], 'another chat\'s frame changes nothing');
  await sse(queueFrame(TEST, [card('q1', 'and then the tests', 1)], { reason: 'stopped' }));
  assert.deepEqual(vm.selectedQueue.queuePause, { reason: 'stopped' });
  await sse(queueFrame(TEST, []));
  assert.deepEqual(vm.selectedQueue.queuedMessages, [], 'the card left with the next frame');
  renderer.unmount();
});

test('queue: a new chat starts with no cards', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat([], true);
  await sse(queueFrame(TEST, [card('q1', 'held', 1)]));
  assert.equal(vm.selectedQueue.queuedMessages.length, 1);
  await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
  await act(async () => { await vm.selectOrcaChat(OTHER); });
  assert.deepEqual(vm.selectedQueue.queuedMessages, []);
  renderer.unmount();
});

test('queue: Steer/Send, Delete and Resume are the engine\'s queue routes; a refusal is said in the attention row', async () => {
  let refuse = false;
  const renderer = await mount((call) => call.url.startsWith('/api/chats/') && call.url.includes('/queue')
    ? (refuse ? { status: 404, body: { ok: false, error: 'That message is no longer queued.' } } : { status: 200, body: { ok: true } })
    : undefined);
  await chooseTestChat([], true);
  await sse(queueFrame(TEST, [card('q1', 'first', 1), card('q/2', 'second', 2)]));
  let done = false;
  await act(async () => { done = await vm.sendQueued('q1'); });
  assert.equal(done, true);
  await act(async () => { done = await vm.deleteQueued('q/2'); });
  assert.equal(done, true);
  await act(async () => { done = await vm.resumeQueue(); });
  assert.equal(done, true);
  const queueCalls = calls.filter((c) => c.url.includes('/queue')).map((c) => `${c.method} ${c.url}`);
  assert.deepEqual(queueCalls, [
    `POST /api/chats/${TEST}/queue/q1/send`,
    `DELETE /api/chats/${TEST}/queue/q%2F2`,
    `POST /api/chats/${TEST}/queue/resume`,
  ]);
  assert.notEqual(vm.error, 'That message is no longer queued.');
  refuse = true;
  await act(async () => { done = await vm.sendQueued('q1'); });
  assert.equal(done, false);
  assert.equal(vm.error, 'That message is no longer queued.');
  renderer.unmount();
});

// ── Orca's alternate send (Cmd/Ctrl+Enter while the agent works steers at once) ──────────────────────

test('alternate send: a marked steer is POST /api/turn {steer: true}, even with a live voice socket; unmarked it queues as before', async () => {
  const renderer = await mount((call) => call.url === '/api/turn' ? { status: 200, body: { ok: true, notice: { code: 'steer', delivered: true } } } : undefined);
  await chooseTestChat([], true);
  await act(async () => { await vm.startListening(); });
  calls.length = 0;
  let accepted = false;
  // Plain Enter while working: the composer's steer path, which is Fire's ordinary send (the engine queues it).
  await act(async () => { accepted = await vm.steerMessage('queued words'); });
  assert.equal(accepted, true);
  assert.deepEqual(sessions[0].sent, ['queued words'], 'the ordinary path: the live socket');
  // Cmd/Ctrl+Enter: the host hook marks the keypress, then the composer's own steer runs in the same event.
  await act(async () => { vm.markAlternateSend(); accepted = await vm.steerMessage('  steer these now  '); });
  assert.equal(accepted, true);
  assert.deepEqual(calls.filter((c) => c.url === '/api/turn').map((c) => c.body), [{ text: 'steer these now', steer: true }]);
  assert.deepEqual(sessions[0].sent, ['queued words'], 'the alternate never takes the socket\'s queued path');
  // The mark lapses once its event is done.
  await act(async () => { vm.markAlternateSend(); });
  await tick();
  await act(async () => { accepted = await vm.steerMessage('later words'); });
  assert.deepEqual(sessions[0].sent, ['queued words', 'later words']);
  assert.equal(calls.filter((c) => c.url === '/api/turn').length, 1);
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

test('alternate send: a refusal is said in the attention row and the words come back to the composer', async () => {
  const renderer = await mount((call) => call.url === '/api/turn' ? { status: 502, body: { ok: false, error: 'Orca refused' } } : undefined);
  await chooseTestChat([], true);
  let accepted = true;
  await act(async () => { vm.markAlternateSend(); accepted = await vm.steerMessage('steer'); });
  assert.equal(accepted, false);
  assert.equal(vm.error, 'Orca refused');
  renderer.unmount();
});

// ── A queued spoken utterance shows once, as its card ─────────────────────────────────────────────────

test('a spoken utterance Orca holds as a queued card shows once, as the card, until Orca\'s own row settles it', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat([], true);
  await act(async () => { await vm.startListening(); });
  const onText = sessions[0].callbacks.onText as unknown as (role: string, text: string, complete: boolean, identity: object) => void;
  await act(async () => { onText('operator', 'and then run the tests', true, { correlationKey: 'voice-input:q' }); });
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), ['and then run the tests'], 'heard before Orca holds it');
  await sse(queueFrame(TEST, [card('q1', 'and then run the tests', 1)]));
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), [], 'shown once: as the card');
  // The card leaves (its turn starts) before Orca's user row reaches the page: the heard row does not flash back.
  await sse(queueFrame(TEST, []));
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), []);
  await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u-q', sequence: 9, kind: 'message', role: 'user', text: 'and then run the tests', turnItemId: null, observedAt: Date.now() } });
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), ['and then run the tests'], 'Orca\'s own row, once');
  // A heard row with other words is untouched.
  await act(async () => { onText('operator', 'something else', true, { correlationKey: 'voice-input:other' }); });
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), ['and then run the tests', 'something else']);
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

test('13 Dec: a spoken utterance whose queued card is deleted leaves nothing behind, in any pane of its chat', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat([], true);
  await act(async () => { await vm.startListening(); });
  const onText = sessions[0].callbacks.onText as unknown as (role: string, text: string, complete: boolean, identity: object) => void;
  await act(async () => { onText('operator', 'why did they give him a sword?', true, { correlationKey: 'voice-input:tv' }); });
  await sse({ event: 'utterance', correlationKey: 'voice-input:tv', chat: TEST, outcome: 'sent', queued: true, text: 'why did they give him a sword?' });
  await sse(queueFrame(TEST, [card('tv1', 'why did they give him a sword?', 1)]));
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), [], 'shown once: as the card');
  // The card's trash: Orca drops the card; nothing was sent, so no Orca row ever settles the heard row.
  await sse(queueFrame(TEST, []));
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), [], 'gone in the selected pane');
  // Another chat selected: this chat's pane is now a watched pane, drawn from the chat's heard rows.
  await act(async () => { vm.stopListening(); });
  await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
  await act(async () => { await vm.selectOrcaChat(OTHER); });
  assert.deepEqual(vm.heardRowsFor(TEST).map((row) => row.content), [], 'no "sending" ghost left for a watched pane to draw');
  renderer.unmount();
});
