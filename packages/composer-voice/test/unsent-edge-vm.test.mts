// Unsent words live only at the live edge, the view model's side. Every way words fail to go out becomes the
// same waiting row, after the last item of its chat: Send sends it alone, Discard forgets it (here and in the
// engine), and left alone it goes in front of the next message in its chat, typed or spoken, several in order; its
// row leaves in the same render that shows the joined message. The first case: the mic muted mid-sentence ("What are
// the best"), then a typed message. The harness is voice-origin-vm.test.mts's: a fake fetch, a fake EventSource and a
// fake AudioSession; nothing touches a microphone, a socket or a server.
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
/** Every render's transcript, while a test watches (one change must never show an in-between state). */
let renders: string[][] | null = null;
function Harness() {
  vm = useSwitchBoardVM({ createSession: fakeCreateSession as never });
  renders?.push(vm.selectedTranscript.map((row) => `${row.id}=${row.content}`));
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
const { HEARD_UNMATCHED_MS } = await import('@elmo/transcript/orca-transcript.ts');

const OTHER_EP = orcaChatEndpoint(OTHER, ORIGIN);
type OnText = (role: string, text: string, complete: boolean, identity?: object) => void;
const say = (session: FakeSession, text: string, complete: boolean, key = 'voice-input:a') =>
  act(async () => { (session.callbacks.onText as unknown as OnText)('operator', text, complete, { correlationKey: key }); });
const outcome = (session: FakeSession, frame: Record<string, unknown>) =>
  act(async () => { session.wire?.decodeInbound?.({ event: 'utterance', correlationKey: 'voice-input:a', chat: TEST, ...frame }); });
const heardState = (row: { heard?: { state: string; reason?: string } } | undefined) => row?.heard?.state;

const { HEARD_STALL_MS } = await import('@elmo/transcript/orca-transcript.ts');
type Row = { id: string; content: string; source?: string; heard?: { state: string; reason?: string; held?: string; key?: string } };
const rows = () => vm.selectedTranscript as unknown as Row[];
const rowOf = (key: string) => rows().find((row) => row.id === `optimistic:${key}`);
const frame = (session: FakeSession, data: Record<string, unknown>) => act(async () => { session.wire?.decodeInbound?.(data); });
/** An utterance the engine did not send: its partial, final and outcome. */
async function unsent(session: FakeSession, key: string, words: string, extra: Record<string, unknown> = {}) {
  await say(session, words, false, key);
  await say(session, words, true, key);
  await frame(session, { event: 'utterance', correlationKey: key, chat: TEST, outcome: 'unsent', text: words, ...extra });
}
const heardCalls = () => calls.filter((call) => call.url === '/api/heard').map((call) => call.body);
const turnCalls = () => calls.filter((call) => call.url === '/api/turn').map((call) => call.body);
const ok = (call: Call) => (call.url === '/api/heard' || call.url === '/api/turn' ? { status: 200, body: { ok: true } } : undefined);
const A0 = { itemId: 'a0', sequence: 3, kind: 'message', role: 'assistant', text: 'Shall I?', turnItemId: null };

test('the first case: the mic muted mid-sentence, then a typed message: the half sentence goes in front of it', async () => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat([A0]);
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await say(session, 'What are the best', false, 'voice-input:best');
    // Muting tells the engine to end the utterance (muting stops the frames: it would otherwise never end).
    await act(async () => { vm.toggleMicMuted(); });
    assert.deepEqual(heardCalls(), [{ sessionId: TEST, action: 'mute' }]);
    await frame(session, { event: 'utterance', correlationKey: 'voice-input:best', chat: TEST, outcome: 'unsent', text: 'What are the best' });
    assert.deepEqual([rowOf('voice-input:best')?.heard?.state, rowOf('voice-input:best')?.heard?.key], ['unsent', 'voice-input:best']);
    // The typed message takes the words in front; the waiting row leaves in the same render that shows the joined one.
    const joined = 'What are the best, how do I cache this?';
    renders = [];
    await act(async () => { await vm.sendMessage('How do I cache this?'); });
    const seen = renders;
    renders = null;
    assert.deepEqual(session.sent, [], 'not the typed words alone, over the socket');
    assert.deepEqual(turnCalls(), [{ text: joined, joins: ['voice-input:best'] }]);
    for (const drawn of seen) {
      const waiting = drawn.some((entry) => entry.startsWith('optimistic:voice-input:best='));
      const message = drawn.some((entry) => entry.endsWith(`=${joined}`));
      assert.ok(waiting !== message, `one of them, never both or neither: ${JSON.stringify(drawn)}`);
    }
    assert.ok(seen.at(-1)!.some((entry) => entry.endsWith(`=${joined}`)));
    // Orca records it: one row, the joined message.
    await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u5', sequence: 5, kind: 'message', role: 'user', text: joined, turnItemId: null, observedAt: Date.now() } });
    assert.deepEqual(rows().map((row) => `${row.id}=${row.content}`), ['a0=Shall I?', `u5=${joined}`]);
  } finally {
    renders = null;
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('a refused typed message gives the waiting rows back, as they were, and the typed words to the draft', async () => {
  const renderer = await mount((call) => call.url === '/api/turn' ? { status: 502, body: { ok: false, error: 'Orca is not reachable' } } : ok(call));
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await unsent(session, 'voice-input:best', 'What are the best');
    const before = rows().map((row) => `${row.id}=${row.content}=${row.heard?.state}`);
    let sent = true;
    await act(async () => { sent = await vm.sendMessage('How do I cache this?'); });
    assert.equal(sent, false);
    assert.deepEqual(rows().map((row) => `${row.id}=${row.content}=${row.heard?.state}`), before);
    assert.equal(vm.error, 'Orca is not reachable');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('every way words fail to go out is the same waiting row, at the live edge, after later items too', async () => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat([A0]);
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await unsent(session, 'voice-input:a', 'maybe later?', { reason: 'Approval open' });
    await unsent(session, 'voice-input:w', 'Yeah.', { reason: 'One word', held: true });
    for (const key of ['voice-input:a', 'voice-input:w']) {
      assert.equal(rowOf(key)?.heard?.state, 'unsent');
      assert.equal(rowOf(key)?.heard?.key, key);
    }
    // A later item: the waiting rows stay after it, never in history.
    await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'a9', sequence: 9, kind: 'message', role: 'assistant', text: 'Still here.', turnItemId: null } });
    assert.deepEqual(rows().map((row) => row.id), ['a0', 'a9', 'optimistic:voice-input:a', 'optimistic:voice-input:w']);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('Send sends the words alone, naming them, into that row\'s chat', async () => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    await unsent(sessions[0]!, 'voice-input:a', 'please ship it', { reason: 'Orca is not reachable' });
    let sent = false;
    await act(async () => { sent = await vm.sendHeard(TEST, 'optimistic:voice-input:a'); });
    assert.equal(sent, true);
    assert.deepEqual(turnCalls(), [{ text: 'please ship it', sessionId: TEST, resend: true, held: 'voice-input:a' }]);
    assert.equal(rowOf('voice-input:a')?.heard?.state, 'sent');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('Discard removes the row at once and the engine forgets the words, so they never join later', async () => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await unsent(session, 'voice-input:a', 'What are the best');
    await act(async () => { await vm.discardHeard(TEST, 'optimistic:voice-input:a'); });
    assert.equal(rowOf('voice-input:a'), undefined, 'nothing stays behind');
    assert.deepEqual(heardCalls().filter((body) => body?.action === 'discard'), [{ sessionId: TEST, action: 'discard', key: 'voice-input:a' }]);
    await act(async () => { await vm.sendMessage('a typed message'); });
    assert.deepEqual(session.sent, ['a typed message'], 'nothing in front');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('several waiting rows join the next typed message in order', async () => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await unsent(session, 'voice-input:a', 'What are the best', {});
    await unsent(session, 'voice-input:w', 'Yeah.', { reason: 'One word', held: true });
    await act(async () => { await vm.sendMessage('How do I cache this?'); });
    assert.deepEqual(turnCalls(), [{ text: 'What are the best, yeah, how do I cache this?', joins: ['voice-input:a', 'voice-input:w'] }]);
    assert.deepEqual(rows().map((row) => [row.content, row.source, row.heard?.state]),
      [['What are the best, yeah, how do I cache this?', 'text', 'sent']]);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('several waiting rows join the next spoken message, every kind, and leave in the same render', async () => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await unsent(session, 'voice-input:a', 'maybe later?', { reason: 'Approval open' });
    await unsent(session, 'voice-input:w', 'Yeah.', { reason: 'One word', held: true });
    await say(session, 'and the docs', false, 'voice-input:n');
    const joined = 'Maybe later? Yeah, and the docs';
    renders = [];
    await frame(session, { event: 'held_joined', correlationKey: 'voice-input:n', chat: TEST, text: joined, held: ['voice-input:a', 'voice-input:w'] });
    const seen = renders;
    renders = null;
    assert.ok(seen.every((drawn) => JSON.stringify(drawn) === JSON.stringify([`optimistic:voice-input:n=${joined}`])), JSON.stringify(seen));
  } finally {
    renders = null;
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('a line still listening after the engine said the speech ended is Not sent after the stall wait, and waits', async (t) => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    await say(session, 'What are the best', false, 'voice-input:best');
    // Speech without a pause for a long time: no clock runs while the engine hears speech.
    await act(async () => { t.mock.timers.tick(HEARD_STALL_MS * 6); });
    assert.equal(rowOf('voice-input:best')?.heard?.state, 'listening');
    await frame(session, { event: 'speech_end' });
    await act(async () => { t.mock.timers.tick(HEARD_STALL_MS - 1); });
    assert.equal(rowOf('voice-input:best')?.heard?.state, 'listening', 'not before the stall wait');
    await act(async () => { t.mock.timers.tick(2); });
    assert.equal(rowOf('voice-input:best')?.heard?.state, 'unsent');
    t.mock.timers.reset();
    await tick();
    // The page's own Not sent rows wait in the engine too, so a spoken message takes them.
    assert.deepEqual(heardCalls().filter((body) => body?.action === 'wait'),
      [{ sessionId: TEST, action: 'wait', key: 'voice-input:best', text: 'What are the best' }]);
  } finally {
    t.mock.timers.reset();
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('speech again after the engine said it ended stops the stall clock', async (t) => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    await say(session, 'What are the best', false, 'voice-input:best');
    await frame(session, { event: 'speech_end' });
    await frame(session, { event: 'speech_start' });
    await act(async () => { t.mock.timers.tick(HEARD_STALL_MS * 3); });
    assert.equal(rowOf('voice-input:best')?.heard?.state, 'listening');
  } finally {
    t.mock.timers.reset();
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('a waiting row a late Orca row settles leaves, and the engine forgets its words', async () => {
  const renderer = await mount(ok);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    await unsent(sessions[0]!, 'voice-input:a', 'deploy the staging build', { reason: 'Connection lost' });
    await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u7', sequence: 7, kind: 'message', role: 'user', text: 'deploy the staging build', turnItemId: null, observedAt: Date.now() } });
    await tick();
    assert.deepEqual(rows().map((row) => row.id), ['u7']);
    assert.deepEqual(heardCalls().filter((body) => body?.action === 'discard'), [{ sessionId: TEST, action: 'discard', key: 'voice-input:a' }]);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});
