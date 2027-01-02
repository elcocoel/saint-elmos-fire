// Companion tests: the VM shim's consent, stop and send paths
// (src/viewmodels/useSwitchBoardVM.ts), with a fake fetch, a fake EventSource and a
// fake AudioSession. Nothing here touches a microphone, a socket or a server.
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
    ? { status: 200, body: { default: 'kitten_unified_pvad', pipelines: [{ id: 'kitten_unified_pvad', label: 'Nemotron Unified + KittenTTS 2 mini', description: 'x', components: [] }, { id: 'unified_pvad', label: 'Nemotron Unified + pVAD', description: 'x', components: [] }, { id: 'nemotron_pvad_candidate', label: 'Nemotron + Faithful pVAD', description: 'x', components: [] }] } }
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
  wire?: { encodeOutbound?(frame: Record<string, unknown>): unknown; decodeInbound?(frame: Record<string, unknown>): unknown };
  callbacks: Record<string, ((...args: never[]) => void) | undefined>;
};
const sessions: FakeSession[] = [];
function fakeCreateSession(dial: unknown, endpoint: string, _key?: unknown, callbacks: FakeSession['callbacks'] = {}, options?: { wire?: FakeSession['wire'] }): FakeSession {
  const log: string[] = [];
  const sent: string[] = [];
  const note = (name: string) => () => { log.push(name); };
  const session: FakeSession = {
    log, sent, endpoint, callbacks, wire: options?.wire,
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

test('the floor starts empty even when the server already holds a chat', async () => {
  const renderer = await mount(() => undefined);
  await sse({ event: 'chat_selected', chat: CHATS[0], items: [] });
  assert.equal(vm.selectedView, null);
  assert.equal(vm.selectedOrcaChatId, null);
  assert.equal(vm.orcaChats.length, 2);
  await act(async () => { await vm.selectOrcaChat(TEST); });
  assert.equal(vm.selectedEndpoint, EP);
  assert.equal(vm.selectedView?.profile?.label, 'OpenCode');
  assert.deepEqual(vm.selectedView?.profile?.capabilities, ['text', 'audio']);
  renderer.unmount();
});

test('a refused chat is said in the attention row and selects nothing', async () => {
  const renderer = await mount((call) => call.url === '/api/chats/select'
    ? { status: 403, body: { ok: false, error: 'That chat is outside FIRE_ALLOWED_CHATS.' } } : undefined);
  await act(async () => { await vm.selectOrcaChat(OTHER); });
  assert.equal(vm.selectedView, null);
  assert.equal(vm.error, 'That chat is outside FIRE_ALLOWED_CHATS.');
  assert.equal(vm.errorDismissible, true);
  await act(async () => { vm.dismissSelectedError(); });
  assert.equal(vm.error, null);
  renderer.unmount();
});

test('a chat whose app has not answered yet is asked for again, with no line in the message box\'s place', async () => {
  const renderer = await mount((call) => call.url === '/api/chats/select'
    ? { status: 504, body: { ok: false, error: 'Mango didn’t answer' } } : undefined);
  await act(async () => { assert.equal(await vm.selectOrcaChat(OTHER), true); });
  assert.equal(vm.error, null, 'the chat itself says it: "Not live"');
  renderer.unmount();
});

test('consent: the SSE card is Fire\'s shape, a tap posts Fire\'s body, and the card clears', async () => {
  const renderer = await mount((call) => call.url === '/api/consent' ? { status: 200, body: { ok: true } } : undefined);
  await chooseTestChat([], true, ['ap1']);
  await sse({ event: 'hermes', data: { type: 'consent', requestId: 'ap1', command: 'rm -rf build', description: 'Delete build', options: [{ value: 'once', label: 'Allow once' }, { value: 'always', label: 'Always allow' }, { value: 'reject', label: 'Reject' }] } });
  assert.equal(vm.pendingConsent?.requestId, 'ap1');
  assert.equal(vm.pendingConsent?.command, 'rm -rf build');
  assert.deepEqual(vm.pendingConsent?.options?.map((o) => o.value), ['once', 'always', 'reject']);
  await act(async () => { await vm.answerConsent('always'); });
  const post = calls.find((c) => c.url === '/api/consent');
  assert.deepEqual(post?.body, { endpoint: EP, requestId: 'ap1', choice: 'always', canonicalSessionId: TEST });
  assert.equal(vm.pendingConsent, null);
  renderer.unmount();
});

test('consent: an approval answered elsewhere leaves with actionablePromptIds; a stale answer says so', async () => {
  const renderer = await mount((call) => call.url === '/api/consent' ? { status: 409, body: { ok: false, error: 'That request is no longer waiting.' } } : undefined);
  await chooseTestChat([], true, ['ap2']);
  await sse({ event: 'hermes', data: { type: 'consent', requestId: 'ap2', command: 'x', description: 'x', options: [] } });
  assert.equal(vm.pendingConsent?.requestId, 'ap2');
  await act(async () => { await vm.answerConsent('once'); });
  assert.equal(vm.pendingConsent, null);
  assert.equal(vm.error, 'This approval request expired. Send a new message to continue.');

  await sse({ event: 'hermes', data: { type: 'consent', requestId: 'ap3', command: 'y', description: 'y', options: [] } });
  assert.equal(vm.pendingConsent?.requestId, 'ap3');
  await sse({ event: 'chat_state', sessionId: TEST, working: true, actionablePromptIds: [] });
  assert.equal(vm.pendingConsent, null);
  renderer.unmount();
});

test('send: with no live voice session a typed turn is POST /api/turn; a refusal returns the words', async () => {
  let refuse = false;
  const renderer = await mount((call) => call.url === '/api/turn'
    ? (refuse ? { status: 502, body: { ok: false, error: 'Orca refused' } } : { status: 200, body: { ok: true } }) : undefined);
  await chooseTestChat();
  let accepted = false;
  await act(async () => { accepted = await vm.sendMessage('  hello orca  '); });
  assert.equal(accepted, true);
  assert.deepEqual(calls.find((c) => c.url === '/api/turn')?.body, { text: 'hello orca' });
  refuse = true;
  await act(async () => { accepted = await vm.sendMessage('again'); });
  assert.equal(accepted, false);
  assert.equal(vm.error, 'Orca refused');
  // The steer is its own function now (Orca's alternate send); unmarked it is this same send (queue-vm.test.mts).
  assert.equal(typeof vm.steerMessage, 'function');
  renderer.unmount();
});

// Modification 37: with the conversation off nothing read a chat's speech after it was opened, so an answer to typed words
// that came while it stayed open had no Play until the chat was opened again.
test('an answer to typed words gets its Play as it ends, and nothing plays by itself; a voice session reads its own', async () => {
  let spoken: unknown[] = [];
  const phrase = (turn: number) => ({ speechId: `t${turn}#0`, turnId: `t${turn}`, sequence: turn * 100_000, mime: 'audio/ogg', bytes: 0, messageId: `m${turn}` });
  const renderer = await mount((call) => call.url.includes(`/api/sessions/${TEST}/speech?`)
    ? { status: 200, body: { sessionId: TEST, speech: spoken } }
    : call.url === '/api/turn' ? { status: 200, body: { ok: true } } : undefined);
  const reads = () => calls.filter((call) => call.url.includes(`/api/sessions/${TEST}/speech?`)).length;
  const audio = () => calls.filter((call) => call.url.includes(`/api/sessions/${TEST}/speech/`)).length;
  const working = (now: boolean) => sse({ event: 'chat_state', sessionId: TEST, working: now, actionablePromptIds: [] });
  const play = (turn: number) => vm.speechPlaybackByTurn[`m${turn}`]?.state;
  await chooseTestChat();
  await tick();
  const opened = reads();
  await act(async () => { assert.equal(await vm.sendMessage('a typed question'), true); });
  await working(true);
  await tick();
  assert.equal(reads(), opened, 'nothing is read while it answers');
  spoken = [phrase(1)];
  await working(false);
  await tick();
  assert.equal(reads(), opened + 1, 'once');
  assert.equal(play(1), 'ready');
  assert.equal(audio(), 0, 'nothing is played or fetched until it is pressed');
  await working(false);
  await tick();
  assert.equal(reads(), opened + 1, 'a chat at rest is not read again');

  await act(async () => { await vm.startListening(); });
  await tick();
  const listening = reads();
  await working(true);
  spoken = [phrase(1), phrase(2)];
  await working(false);
  await tick();
  assert.equal(reads(), listening, "the voice session's own end of output reads it");
  await act(async () => { sessions.at(-1)!.callbacks.onOutputEnd?.(); });
  await tick();
  assert.equal(play(2), 'ready');
  await act(async () => { vm.stopListening(); renderer.unmount(); });
});

test('send: with a live voice session typed words go through session.sendText, never HTTP', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  assert.equal(vm.isListening, true);
  assert.equal(sessions.length, 1);
  assert.match(sessions[0].url ?? '', /\/api\/ws\?instance=opencode_e8b19957_606b_4cdb_9b15_d72fc6ae1fad&conversation_id=opencode_e8b19957_606b_4cdb_9b15_d72fc6ae1fad&speech_pipeline=kitten_unified_pvad/);  // v1's ears with Kitten: the default where nobody picked (default-pipeline.test.tsx)
  calls.length = 0;
  let accepted = false;
  await act(async () => { accepted = await vm.sendMessage('typed while live'); });
  assert.equal(accepted, true);
  assert.deepEqual(sessions[0].sent, ['typed while live']);
  assert.equal(calls.filter((c) => c.url === '/api/turn').length, 0);
  await act(async () => { vm.stopListening(); });
  assert.ok(sessions[0].log.includes('stop'));
  renderer.unmount();
});

test('stop the work: drop local output, POST Fire\'s /api/cancel, and wait for Orca\'s own terminal', async () => {
  const renderer = await mount((call) => call.url === '/api/cancel' ? { status: 200, body: { cancelled: true } } : undefined);
  const running = [
    { itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'go', turnItemId: null },
    { itemId: 't1', sequence: 2, kind: 'turn', turnItemId: null, turn: { state: 'running', outcome: null } },
    { itemId: 'a1', sequence: 3, kind: 'message', role: 'assistant', text: 'Working on', turnItemId: 't1' },
  ];
  await chooseTestChat(running, true);
  await act(async () => { await vm.startListening(); });
  assert.equal(vm.stopTarget, true);
  assert.equal(vm.liveState, 'started');
  let ack: Awaited<ReturnType<VM['stopSelectedTurn']>> | undefined;
  let stopping: Promise<unknown> | undefined;
  await act(async () => { stopping = vm.stopSelectedTurn().then((a) => { ack = a; }); await new Promise((r) => setTimeout(r, 0)); });
  assert.ok(sessions[0].log.includes('interrupt'), 'local output dropped through the session');
  assert.deepEqual(calls.find((c) => c.url === '/api/cancel')?.body, { endpoint: EP, conversationId: TEST, turnId: 't1' });
  assert.equal(vm.stoppingTurn, true);
  // Orca records the cancel: the durable terminal of exactly that turn.
  await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 't1', sequence: 2, kind: 'turn', turnItemId: null, turn: { state: 'interrupted', outcome: 'cancellation' } } });
  await sse({ event: 'chat_state', sessionId: TEST, working: false, actionablePromptIds: [] });
  await act(async () => { await stopping; });
  assert.equal(ack?.outcome, 'applied');
  assert.ok(ack?.effects.includes('reasoning_cancelled'));
  assert.equal(vm.stoppingTurn, false);
  assert.equal(vm.stopTarget, false);
  assert.ok(vm.runtime.notices.some((n) => n.text === 'Stopped'));
  assert.equal(vm.selectedTranscript.find((row) => row.id === 'a1')?.state, 'interrupted');
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

// Codex's turn item can arrive after the chat already reads working, so a quick Stop
// goes out as `orca:<chat>`. Orca's terminal then belongs to the turn item that arrived after the Stop.
test('stop the work before the turn item arrives: the newer turn item\'s terminal answers it', async () => {
  const renderer = await mount((call) => call.url === '/api/cancel' ? { status: 200, body: { cancelled: true } } : undefined);
  const earlier = [
    { itemId: 'u0', sequence: 1, kind: 'message', role: 'user', text: 'hi', turnItemId: null },
    { itemId: 't0', sequence: 2, kind: 'turn', turnItemId: null, turn: { state: 'completed', outcome: 'success' } },
  ];
  await chooseTestChat(earlier, true);
  let ack: Awaited<ReturnType<VM['stopSelectedTurn']>> | undefined;
  let stopping: Promise<unknown> | undefined;
  await act(async () => { stopping = vm.stopSelectedTurn().then((a) => { ack = a; }); await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(calls.find((c) => c.url === '/api/cancel')?.body?.turnId, `orca:${TEST}`);
  await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u1', sequence: 3, kind: 'message', role: 'user', text: 'count to fifty', turnItemId: null } });
  await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 't1', sequence: 4, kind: 'turn', turnItemId: null, turn: { state: 'interrupted', outcome: 'cancellation' } } });
  await sse({ event: 'chat_state', sessionId: TEST, working: false, actionablePromptIds: [] });
  await act(async () => { await stopping; });
  assert.equal(ack?.outcome, 'applied', JSON.stringify(ack));
  assert.ok(ack?.effects.includes('reasoning_cancelled'));
  assert.ok(vm.runtime.notices.some((n) => n.text === 'Stopped'), JSON.stringify(vm.runtime.notices));
  renderer.unmount();
});

test('stop the work when nothing runs any more: Fire\'s no_live_turn reading of a 404', async () => {
  const renderer = await mount((call) => call.url === '/api/cancel' ? { status: 404, body: { error: 'no live turn' } } : undefined);
  await chooseTestChat([{ itemId: 't1', sequence: 1, kind: 'turn', turnItemId: null, turn: { state: 'running', outcome: null } }], true);
  let ack: Awaited<ReturnType<VM['stopSelectedTurn']>> | undefined;
  await act(async () => { ack = await vm.stopSelectedTurn(); });
  assert.equal(ack?.outcome, 'no_live_turn');
  assert.ok(vm.runtime.notices.some((n) => n.text === 'Speech stopped'));
  renderer.unmount();
});

test('stop speech is not stop the work: interruptFloor never posts /api/cancel', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat([{ itemId: 't1', sequence: 1, kind: 'turn', turnItemId: null, turn: { state: 'running', outcome: null } }], true);
  await act(async () => { await vm.startListening(); });
  calls.length = 0;
  let ack: ReturnType<VM['interruptFloor']> | undefined;
  await act(async () => { ack = vm.interruptFloor(); });
  assert.ok(sessions[0].log.includes('interrupt'));
  assert.equal(calls.filter((c) => c.url === '/api/cancel').length, 0);
  assert.ok(!ack?.effects.includes('reasoning_cancelled'));
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

test('a chat change while listening ends the voice session and starts it on the new chat', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  assert.equal(sessions.length, 1);
  await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
  await act(async () => { await vm.selectOrcaChat(OTHER); });
  await tick();
  await tick();
  assert.ok(sessions[0].log.includes('stop'), 'the old chat\'s session ended');
  assert.equal(sessions.length, 2);
  assert.match(sessions[1].url ?? '', /conversation_id=claude_2da42bce_a95d_4a3b_a4b6_cdf3c0bff40e/);
  assert.equal(vm.isListening, true);
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

// A pane click must not turn the mic on. A pane click changes the lane's
// chat, and D3 ends the voice session and starts it on the new chat. The mic's mute lives on the shared mic,
// which resets when its last session lets go, and the model's mute lives per chat, so both must be carried.
test('a chat change while listening keeps the mic muted, the model muted and Voice ID as they were', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  const voiceId = { enrolled: true, active: true, encoder: true, enrolling: false };
  await act(async () => { sessions[0].callbacks.onVoiceId?.(voiceId as never); });
  await act(async () => { vm.toggleMicMuted(); });
  await act(async () => { vm.toggleOutputMuted(); });
  assert.equal(vm.micMuted, true);
  assert.equal(vm.outputMuted, true);

  await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
  await act(async () => { await vm.selectOrcaChat(OTHER); });
  await tick();
  await tick();
  assert.equal(sessions.length, 2, 'the session moved to the new chat');
  assert.equal(vm.isListening, true);
  assert.equal(vm.micMuted, true, 'the mic stays muted');
  assert.equal(vm.outputMuted, true, "the model's voice stays muted");
  assert.equal(vm.voiceIdStatus?.active, true, 'Voice ID stays on');
  const log = sessions[1].log;
  assert.ok(log.includes('setMicMuted:true'), `the new session mutes the shared mic: ${log.join(' ')}`);
  assert.ok(log.indexOf('setMicMuted:true') < log.indexOf('attachMic'), `muted before the mic attaches: ${log.join(' ')}`);
  assert.equal(log.filter((entry) => entry.startsWith('setOutputMuted:')).at(-1), 'setOutputMuted:true', `the new chat's output is muted: ${log.join(' ')}`);
  assert.equal(log.filter((entry) => entry.startsWith('setReplyMuted:')).at(-1), 'setReplyMuted:true', `the new chat's engine is told: ${log.join(' ')}`);
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

test('a chat change while listening keeps an open mic open', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
  await act(async () => { await vm.selectOrcaChat(OTHER); });
  await tick();
  await tick();
  assert.equal(vm.isListening, true);
  assert.equal(vm.micMuted, false);
  assert.equal(vm.outputMuted, false);
  const log = sessions[1].log;
  assert.ok(log.includes('attachMic'), `the mic attaches on the new chat: ${log.join(' ')}`);
  assert.ok(!log.includes('setMicMuted:true') && !log.includes('setOutputMuted:true'), log.join(' '));
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

test('two quick chat changes while listening land the voice on the newest chat, and a later click starts nothing', async () => {
  const THIRD = 'claude_25e1e0f9_dc89_4ed0_ad92_4a7e448ad788';
  const third = { sessionId: THIRD, title: 'Third', agent: 'claude', worktree: 'w', state: 'idle' };
  const renderer = await mount((call) => call.url === '/api/chats/select' && call.body?.sessionId === THIRD
    ? { status: 200, body: { ok: true, chat: third } } : undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  await act(async () => { vm.toggleMicMuted(); });
  // Both selections land before the stopped session's render: the second one wins.
  await act(async () => {
    void vm.selectOrcaChat(OTHER);
    await vm.selectOrcaChat(THIRD);
  });
  await tick();
  await tick();
  assert.equal(vm.isListening, true);
  assert.equal(vm.micMuted, true, 'the mic stays muted');
  assert.match(sessions.at(-1)?.url ?? '', /conversation_id=claude_25e1e0f9/);
  await act(async () => { vm.stopListening(); });
  await tick();
  const before = sessions.length;
  await act(async () => { await vm.selectOrcaChat(OTHER); });
  await tick();
  await tick();
  assert.equal(vm.isListening, false, 'a click on another chat never starts the mic');
  assert.equal(sessions.length, before);
  renderer.unmount();
});

test('turning voice off and on again starts clean (Fire: the next session starts unmuted)', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  await act(async () => { vm.toggleMicMuted(); });
  await act(async () => { vm.toggleOutputMuted(); });
  await act(async () => { vm.stopListening(); });
  await tick();
  assert.equal(vm.micMuted, false);
  assert.equal(vm.outputMuted, false);
  await act(async () => { await vm.startListening(); });
  const log = sessions[1].log;
  assert.ok(!log.includes('setMicMuted:true') && !log.includes('setOutputMuted:true'), log.join(' '));
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

test('a spoken partial the engine then dropped leaves the transcript (its empty final)', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  const onText = sessions[0].callbacks.onText as unknown as (role: string, text: string, complete: boolean, identity: object) => void;
  await act(async () => { onText('operator', 'Yeah.', false, { correlationKey: 'voice-input:noise' }); });
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), ['Yeah.'], 'heard while it is being said');
  await act(async () => { onText('operator', '', true, { correlationKey: 'voice-input:noise' }); });
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), [], 'dropped: nothing stays at the bottom');
  await act(async () => { onText('operator', 'what does the build say', false, { correlationKey: 'voice-input:real' }); });
  assert.deepEqual(vm.selectedTranscript.map((row) => row.content), ['what does the build say']);
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

// The user turns Voice ID on or off mid-conversation. The press used to end the session and open another: the reply being
// spoken stopped for good, and the microphone was let go and taken again (on an iPhone or iPad, the whole device's sound).
test('turning Voice ID on and off while talking leaves the session alone; the open session says what is in force', async () => {
  const status = { enrolled: true, enabled: true, active: true, threshold: 0.38, encoder: true, enrolling: false };
  const renderer = await mount((call) => call.url === '/api/voice-id' && call.method === 'PUT'
    ? { status: 200, body: { ...status, enabled: call.body?.enabled, active: call.body?.enabled } } : undefined);
  const says = (active: boolean, error?: string) => act(async () => { sessions[0].callbacks.onVoiceId?.({ ...status, active, error } as never); });
  const puts = () => calls.filter((call) => call.url === '/api/voice-id' && call.method === 'PUT').map((call) => call.body?.enabled);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  await says(false);
  await act(async () => { vm.toggleMicMuted(); });
  await act(async () => { vm.toggleOutputMuted(); });
  const log = [...sessions[0].log];
  await act(async () => { await vm.toggleVoiceId(); });
  assert.deepEqual(puts(), [true]);
  assert.equal(vm.voiceIdStatus?.active, false, 'the setting was saved; the session has not said it is in force');
  await says(true);
  assert.equal(vm.voiceIdStatus?.active, true);
  await act(async () => { await vm.toggleVoiceId(); });
  await says(false);
  await tick();
  assert.deepEqual(puts(), [true, false]);
  assert.equal(vm.voiceIdStatus?.active, false);
  assert.equal(sessions.length, 1, 'no other session opened');
  assert.deepEqual(sessions[0].log, log, 'nothing was asked of the session: no stop, no microphone, no mute');
  assert.equal(vm.isListening, true);
  assert.equal(vm.micMuted, true);
  assert.equal(vm.outputMuted, true);
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

test('turning Voice ID on while voice is off opens nothing', async () => {
  const status = { enrolled: true, enabled: true, active: true, threshold: 0.38, encoder: true, enrolling: false };
  const renderer = await mount((call) => call.url === '/api/voice-id' && call.method === 'PUT'
    ? { status: 200, body: status } : undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  await act(async () => { sessions[0].callbacks.onVoiceId?.({ ...status, active: false } as never); });
  await act(async () => { vm.stopListening(); });
  await act(async () => { await vm.toggleVoiceId(); });
  await tick();
  assert.equal(sessions.length, 1);
  assert.equal(vm.isListening, false);
  assert.equal(vm.voiceIdStatus?.active, true, 'with no session to say it, the saved setting shows');
  renderer.unmount();
});

test('companion notices land once even when they arrive on SSE and the voice socket', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  const notice = { type: 'notice', level: 'info', code: 'consent', text: 'Approved.' };
  await sse({ event: 'hermes', data: notice });
  await sse({ event: 'hermes', data: notice });
  assert.equal(vm.runtime.notices.filter((n) => n.text === 'Approved.').length, 1);
  renderer.unmount();
});

test('a pipeline picked while listening opens the voice again on it, keeping the mutes', async () => {
  // Picking "Parakeet (newest) + Chatterbox" left the open session on the old pipeline until a
  // reload. Fire reconnects the active talker on the new pipeline, same conversation; fire's one session (D3).
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { await vm.startListening(); });
  await act(async () => { vm.toggleMicMuted(); });
  assert.match(sessions[0].url ?? '', /speech_pipeline=kitten_unified_pvad/);

  await act(async () => { vm.setSpeechPipeline('chatterbox_parakeet_pvad'); });
  await tick();
  await tick();
  assert.equal(sessions.length, 2, 'the open session did not move to the new pipeline');
  assert.match(sessions[1].url ?? '', new RegExp(`conversation_id=${TEST}&speech_pipeline=chatterbox_parakeet_pvad`));
  assert.equal(vm.isListening, true);
  assert.equal(vm.micMuted, true, 'the mic stays muted');
  const log = sessions[1].log;
  assert.ok(log.indexOf('setMicMuted:true') < log.indexOf('attachMic'), `muted before the mic attaches: ${log.join(' ')}`);
  await act(async () => { vm.stopListening(); });
  renderer.unmount();
});

test('a pipeline picked with voice off opens nothing; it applies the next time voice starts', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { vm.setSpeechPipeline('chatterbox_parakeet_pvad'); });
  await tick();
  assert.equal(sessions.length, 0);
  await act(async () => { await vm.startListening(); });
  assert.match(sessions[0].url ?? '', /speech_pipeline=chatterbox_parakeet_pvad/);
  await act(async () => { vm.stopListening(); });
  await act(async () => { vm.setSpeechPipeline('nemotron_pvad_candidate'); });
  renderer.unmount();
});

test('a working chat settles the released hold in push-to-talk before switching to dictation', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat([], true);
    await act(async () => { vm.setVoiceMode('push-to-talk'); await vm.startListening(); });
    await act(async () => { assert.equal(await vm.pushToTalkHoldStart(), true); });
    const session = sessions[0];
    let finishFlush!: (sent: boolean) => void;
    session.detachMic = () => new Promise<boolean>(resolve => { finishFlush = resolve; });
    let receipt!: boolean | Promise<boolean>;
    await act(async () => { receipt = vm.pushToTalkCommit(); });
    await act(async () => { vm.setVoiceMode('dictation'); });
    assert.equal(vm.sending, true);
    assert.equal(vm.voiceMode, 'push-to-talk', 'the released words still belong to push-to-talk');
    assert.equal(vm.selectedVoiceMode, 'dictation');
    const text = session.callbacks.onText as (role: string, text: string, final: boolean) => void;
    await act(async () => { text('operator', 'queued follow-up', true); });
    assert.equal(vm.voiceCommitSettledAt, 1);
    assert.equal(vm.dictationFinal, null);
    assert.equal(vm.voiceMode, 'dictation');
    finishFlush(true);
    assert.equal(await receipt, true);
    await act(async () => { vm.setVoiceMode('push-to-talk'); });
    await act(async () => { assert.equal(await vm.pushToTalkHoldStart(), true); });
    assert.equal(session.log.includes('interrupt'), false);
    assert.deepEqual(session.sent, []);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('a dictation final stays a caption when the requested mode changes twice before the words arrive', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat([], true);
    await act(async () => { vm.setVoiceMode('dictation'); await vm.startListening(); });
    const state = sessions[0].callbacks.onState as (value: string) => void;
    const text = sessions[0].callbacks.onText as (role: string, text: string, final: boolean) => void;
    await act(async () => { state('stopping'); });
    await act(async () => { vm.setVoiceMode('push-to-talk'); });
    await act(async () => { vm.setVoiceMode('conversation'); });
    assert.equal(vm.voiceMode, 'dictation');
    assert.equal(vm.selectedVoiceMode, 'conversation');
    await act(async () => { text('operator', 'my draft', true); });
    assert.equal(vm.dictationFinal?.text, 'my draft');
    assert.equal(vm.voiceCommitSettledAt, 0);
    assert.equal(vm.voiceMode, 'conversation');
    assert.equal(vm.sending, true);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});


test('a flush receipt timeout leaves a late final with its released hold until the wire answers', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat([], true);
    await act(async () => { vm.setVoiceMode('push-to-talk'); });
    await act(async () => { await vm.startListening(); });
    const session = sessions[0];
    const frame = { event: 'flush', id: 'late-flush' };
    session.wire?.decodeInbound?.({ event: 'dispatch_state', mode: 'release' });
    session.detachMic = async () => { session.wire?.encodeOutbound?.(frame); return false; };
    await act(async () => { assert.equal(await vm.pushToTalkHoldStart(), true); });
    let receipt!: boolean | Promise<boolean>;
    await act(async () => { receipt = vm.pushToTalkCommit(); });
    await act(async () => { vm.setVoiceMode('dictation'); });
    assert.equal(vm.voiceMode, 'push-to-talk', 'a local timeout cannot reclassify released audio');
    const text = session.callbacks.onText as (role: string, text: string, final: boolean) => void;
    await act(async () => { text('operator', 'late words', true); });
    assert.equal(await receipt, true);
    assert.equal(vm.voiceCommitSettledAt, 1);
    assert.equal(vm.dictationFinal, null);
    assert.equal(vm.voiceMode, 'dictation');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('an empty release and a failed socket both let the next selected mode take effect', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat([], true);
    await act(async () => { vm.setVoiceMode('push-to-talk'); });
    await act(async () => { await vm.startListening(); });
    const session = sessions[0];
    session.wire?.decodeInbound?.({ event: 'dispatch_state', mode: 'release' });
    for (const failure of ['empty', 'throw']) {
      await act(async () => { vm.setVoiceMode('push-to-talk'); });
      await act(async () => { assert.equal(await vm.pushToTalkHoldStart(), true); });
      session.detachMic = () => {
        session.wire?.encodeOutbound?.({ event: 'flush', id: 'empty-release' });
        if (failure === 'throw') throw Error('socket lost during flush');
        return new Promise<boolean>(() => {}); // Deliver the actual wire receipt separately.
      };
      let receipt!: boolean | Promise<boolean>;
      await act(async () => {
        receipt = vm.pushToTalkCommit();
        if (receipt instanceof Promise) receipt.catch(() => {});
        vm.setVoiceMode('dictation');
      });
      if (failure === 'empty') {
        assert.equal(vm.voiceMode, 'push-to-talk');
        assert.equal(await vm.pushToTalkHoldStart(), false, 'one release owns its receipt');
        await act(async () => { session.wire?.decodeInbound?.({ event: 'flush_complete', id: 'older-release' }); });
        assert.equal(vm.voiceMode, 'push-to-talk');
        await act(async () => { session.wire?.decodeInbound?.({ event: 'flush_complete', id: 'empty-release' }); });
      }
      assert.equal(await receipt, false);
      assert.equal(vm.voiceMode, 'dictation');
      assert.equal(vm.voiceCommitSettledAt, 0);
    }
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});
