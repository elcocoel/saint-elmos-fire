// The view model's side: an utterance belongs to the pane it began in until it ends (a click
// on another pane waits for it; nothing is discarded), the live line grows in place and becomes the sent message in
// place, and anything that did not go out stays, Not sent, with why (at the live edge, Send or Discard, or it
// goes in front of the next message: unsent-edge-vm.test.mts). The harness is
// companion-vm.test.mts's: a fake fetch, a fake EventSource and a fake AudioSession; nothing touches a microphone,
// a socket or a server.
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
/** The page's audio focus (ChatFloor: this tab elected among the door's windows, the engine's mic lease held). */
let audioFocused = true;
function Harness() {
  vm = useSwitchBoardVM({ createSession: fakeCreateSession as never, audioFocused });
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

const tree = () => createElement(BabelTokenProvider, { value: async () => 'fire-local' },
  createElement(VoicePreferencesProvider, null, createElement(Harness)));
/** The page loses or takes back the voice focus: another window of this door is clicked, the page hides or shows. */
async function focus(renderer: TestRenderer.ReactTestRenderer, focused: boolean) {
  audioFocused = focused;
  await act(async () => { renderer.update(tree()); });
}

async function mount(route: (call: Call) => { status: number; body: unknown } | undefined) {
  audioFocused = true;
  calls.length = 0;
  sessions.length = 0;
  respond = (call) => route(call)
    ?? (call.url === '/api/chats' ? { status: 200, body: { chats: CHATS, selected: null } }
      : call.url === '/api/chats/select'
        ? { status: 200, body: { ok: true, chat: CHATS.find((c) => c.sessionId === call.body?.sessionId) } }
        : { status: 404, body: { error: 'unrouted' } });
  let renderer: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(tree());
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

test('1: a click on another pane mid-utterance: the words finish where they began, whole, once; then the voice moves', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const origin = sessions[0]!;
    await say(origin, 'please refactor', false);
    // The person clicks the other pane while still talking.
    await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
    await act(async () => { await vm.selectOrcaChat(OTHER); });
    await tick();
    await tick();
    assert.ok(!origin.log.includes('abortMic') && !origin.log.includes('stop'), `nothing discarded: ${origin.log.join(' ')}`);
    assert.equal(sessions.length, 1, 'the voice waits for the utterance to end');
    // The line keeps growing in the pane it began in (the engine sends the whole utterance so far).
    await say(origin, 'please refactor the parser', false);
    assert.deepEqual(vm.heardRowsFor(TEST).map((row) => row.content), ['please refactor the parser']);
    assert.deepEqual(vm.heardRowsFor(OTHER), [], 'nothing lands in the pane clicked since');
    // Its final and the engine's outcome arrive on its own socket: sent to the origin chat.
    await say(origin, 'please refactor the parser', true);
    await outcome(origin, { outcome: 'sent', text: 'please refactor the parser' });
    await tick();
    await tick();
    const rows = vm.heardRowsFor(TEST);
    assert.equal(rows.length, 1, 'once');
    assert.equal(rows[0]!.content, 'please refactor the parser', 'whole');
    assert.equal(heardState(rows[0] as never), 'sent');
    // Only now does the voice move to the pane in front.
    assert.ok(origin.log.includes('stop'), 'the origin session ends after its final');
    assert.equal(sessions.length, 2);
    assert.match(sessions[1]!.url ?? '', /conversation_id=claude_2da42bce_a95d_4a3b_a4b6_cdf3c0bff40e/);
    assert.equal(vm.isListening, true);
    // The next utterance goes to the pane focused now.
    await say(sessions[1]!, 'and the lexer', false, 'voice-input:b');
    assert.deepEqual(vm.heardRowsFor(OTHER).map((row) => row.content), ['and the lexer']);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('1: however long the person talks after the click, no timer ends the wait: only the turn ending moves the voice', async (t) => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const origin = sessions[0]!;
    await say(origin, 'let me walk you through the whole plan', false);
    await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
    await act(async () => { await vm.selectOrcaChat(OTHER); });
    await tick();
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    // Five minutes of talking (5 minutes is 5 minutes): the line keeps growing on the session it began in.
    for (let minute = 1; minute <= 5; minute += 1) {
      await act(async () => { t.mock.timers.tick(60_000); });
      await say(origin, `let me walk you through the whole plan, minute ${minute}`, false);
    }
    assert.ok(!origin.log.includes('detachMic') && !origin.log.includes('abortMic') && !origin.log.includes('stop'),
      `nothing flushed or discarded early: ${origin.log.join(' ')}`);
    assert.equal(sessions.length, 1, 'the voice still waits');
    assert.equal(heardState(vm.heardRowsFor(TEST)[0] as never), 'listening');
    t.mock.timers.reset();
    // The turn ends: the whole utterance is its pane's, and only now does the voice move.
    await say(origin, 'let me walk you through the whole plan, minute 5, done', true);
    await tick();
    await tick();
    assert.ok(origin.log.includes('stop'));
    assert.equal(sessions.length, 2);
    assert.deepEqual(vm.heardRowsFor(TEST).map((row) => row.content), ['let me walk you through the whole plan, minute 5, done']);
  } finally {
    t.mock.timers.reset();
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('1: a click back on the pane it began in before the utterance ends moves nothing', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const origin = sessions[0]!;
    await say(origin, 'one moment', false);
    await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
    await act(async () => { await vm.selectOrcaChat(OTHER); });
    await sse({ event: 'chat_selected', chat: CHATS[0], items: [] });
    await act(async () => { await vm.selectOrcaChat(TEST); });
    await say(origin, 'one moment please', true);
    await tick();
    await tick();
    assert.equal(sessions.length, 1);
    assert.ok(!origin.log.includes('stop'));
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

// the same rule in every door. Clicking another window of this door (or the page going to the background)
// takes the voice focus away from this page; mid-sentence, that used to discard the message (the focus loss's
// abortMic). Now the mic stays with the message until it ends, in the chat it began in; then it lets go. Across doors
// the engine's mic lease waits the same way (engine/tests/test_voice_stays_every_door.py).
test('every door: the voice focus lost mid-sentence: the words finish where they began, whole, once; then the mic lets go', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const origin = sessions[0]!;
    await say(origin, 'so if we could make sure that', false);
    await focus(renderer, false);
    await tick();
    assert.ok(!origin.log.includes('abortMic') && !origin.log.includes('stop'), `nothing discarded: ${origin.log.join(' ')}`);
    await say(origin, 'so if we could make sure that the parser keeps', false);
    assert.deepEqual(vm.heardRowsFor(TEST).map((row) => row.content), ['so if we could make sure that the parser keeps']);
    await say(origin, 'so if we could make sure that the parser keeps its tests', true);
    await outcome(origin, { outcome: 'sent', text: 'so if we could make sure that the parser keeps its tests' });
    await tick();
    const rows = vm.heardRowsFor(TEST);
    assert.equal(rows.length, 1, 'once');
    assert.equal(rows[0]!.content, 'so if we could make sure that the parser keeps its tests', 'whole');
    assert.equal(heardState(rows[0] as never), 'sent');
    assert.equal(origin.log.filter((entry) => entry === 'abortMic').length, 1, 'the mic lets go once the message ended');
    assert.equal(vm.isListening, true, 'the voice stays on, for when this page has the focus again');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('every door: the focus back before the message ends: nothing to let go, nothing attached twice', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const origin = sessions[0]!;
    const attached = origin.log.filter((entry) => entry === 'attachMic').length;
    await say(origin, 'one moment', false);
    await focus(renderer, false);
    await focus(renderer, true);
    await say(origin, 'one moment please', true);
    await tick();
    assert.ok(!origin.log.includes('abortMic'), origin.log.join(' '));
    assert.equal(origin.log.filter((entry) => entry === 'attachMic').length, attached, 'the mic never left');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('every door: the focus lost with no message being spoken lets the mic go at once', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const origin = sessions[0]!;
    await focus(renderer, false);
    assert.equal(origin.log.filter((entry) => entry === 'abortMic').length, 1);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('the voice at work: from the end of speech until the words are out, and while the answer waits for its voice', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    const told = (frame: Record<string, unknown>) => act(async () => { session.wire?.decodeInbound?.(frame); });
    assert.equal(vm.voiceWorking, false);
    await told({ event: 'speech_end' });
    assert.equal(vm.voiceWorking, true);
    await told({ event: 'state', state: 'quiet' });
    assert.equal(vm.voiceWorking, false, 'also when nothing was heard: no final comes then');
    await told({ event: 'voice_loading', on: true });
    await told({ event: 'state', state: 'quiet' });
    assert.equal(vm.voiceWorking, true);
    await told({ event: 'voice_loading', on: false });
    assert.equal(vm.voiceWorking, false);
    await told({ event: 'voice_loading', on: true });
    await act(async () => { vm.stopListening(); });
    assert.equal(vm.voiceWorking, false, 'voice off');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('2: the live line grows in place: one row, its words never replaced by the latest pause', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await say(session, 'first part', false);
    const id = vm.selectedTranscript.at(-1)!.id;
    assert.equal(heardState(vm.selectedTranscript.at(-1) as never), 'listening');
    await say(session, 'first part second part', false);
    assert.deepEqual(vm.selectedTranscript.map((row) => [row.id, row.content]), [[id, 'first part second part']]);
    await say(session, 'First part, second part.', true);
    assert.deepEqual(vm.selectedTranscript.map((row) => row.id), [id]);
    assert.equal(heardState(vm.selectedTranscript.at(-1) as never), 'sending');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('2: when Orca records the words, its row takes the heard row\'s key in the same render (no remount, no double)', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat([{ itemId: 'a0', sequence: 1, kind: 'message', role: 'assistant', text: 'Hello.', turnItemId: null }]);
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await say(session, 'run the tests', true);
    await outcome(session, { outcome: 'sent', text: 'run the tests' });
    const heardId = vm.selectedTranscript.at(-1)!.id;
    await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u1', sequence: 2, kind: 'message', role: 'user', text: 'run the tests', turnItemId: null, observedAt: Date.now() } });
    const rows = vm.selectedTranscript;
    assert.deepEqual(rows.map((row) => row.id), ['a0', 'u1'], 'the heard row is gone the moment Orca\'s is here');
    const settled = rows[1] as unknown as { renderKey?: string; heard?: unknown };
    assert.equal(settled.renderKey, heardId, 'Orca\'s row keeps the heard row\'s key');
    assert.equal(settled.heard, undefined, 'drawn as the sent message');
    await tick();
    assert.equal((vm.selectedTranscript[1] as unknown as { renderKey?: string }).renderKey, heardId, 'and keeps it');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('3: a finished row no Orca row matches within ten seconds says Not sent, and a late Orca row still settles it', async (t) => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    await say(session, 'deploy the staging build', true);
    assert.equal(heardState(vm.selectedTranscript.at(-1) as never), 'sending');
    await act(async () => { t.mock.timers.tick(HEARD_UNMATCHED_MS - 1); });
    assert.equal(heardState(vm.selectedTranscript.at(-1) as never), 'sending', 'not before ten seconds');
    await act(async () => { t.mock.timers.tick(2); });
    assert.equal(heardState(vm.selectedTranscript.at(-1) as never), 'unsent', 'never stuck as if sent');
    assert.equal(vm.selectedTranscript.at(-1)!.content, 'deploy the staging build');
    await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u7', sequence: 7, kind: 'message', role: 'user', text: 'deploy the staging build', turnItemId: null, observedAt: Date.now() } });
    assert.deepEqual(vm.selectedTranscript.map((row) => row.id), ['u7']);
  } finally {
    t.mock.timers.reset();
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('3 (A, B): an utterance that did not go out stays, Not sent with why; Send here sends it into this pane\'s chat', async () => {
  let refuse = true;
  const renderer = await mount((call) => call.url === '/api/turn'
    ? (refuse ? { status: 502, body: { ok: false, error: 'Orca is not reachable' } } : { status: 200, body: { ok: true } }) : undefined);
  try {
    await chooseTestChat([{ itemId: 'a0', sequence: 3, kind: 'message', role: 'assistant', text: 'Shall I?', turnItemId: null }]);
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    // (C, a one-word reply held back, has its own tests below: Send alone, or it goes in front of the next message.)
    for (const [key, words, reason] of [
      ['voice-input:a', 'maybe later?', 'Approval open'],           // A: an approval was open
      ['voice-input:b', 'please ship it', 'Orca is not reachable'],  // B: the engine's send was refused
    ] as const) {
      await say(session, words, false, key);
      await say(session, words, true, key);
      await act(async () => { session.wire?.decodeInbound?.({ event: 'utterance', correlationKey: key, chat: TEST, outcome: 'unsent', text: words, reason }); });
    }
    const unsent = vm.selectedTranscript.filter((row) => heardState(row as never) === 'unsent') as unknown as { id: string; content: string; heard: { reason: string; key?: string } }[];
    assert.deepEqual(unsent.map((row) => [row.content, row.heard.reason, row.heard.key]), [
      ['maybe later?', 'Approval open', 'voice-input:a'], ['please ship it', 'Orca is not reachable', 'voice-input:b']]);
    // Send here, refused: it stays Not sent, now with that reason.
    let sent = true;
    await act(async () => { sent = await vm.sendHeard(TEST, unsent[1]!.id); });
    assert.equal(sent, false);
    assert.deepEqual(calls.filter((call) => call.url === '/api/turn').map((call) => call.body), [{ text: 'please ship it', sessionId: TEST, resend: true, held: 'voice-input:b' }]);
    assert.equal(heardState(vm.selectedTranscript.find((row) => row.id === unsent[1]!.id) as never), 'unsent');
    // Send here: the row becomes the sending message, and Orca's row settles it.
    refuse = false;
    await act(async () => { sent = await vm.sendHeard(TEST, unsent[1]!.id); });
    assert.equal(sent, true);
    assert.equal(heardState(vm.selectedTranscript.find((row) => row.id === unsent[1]!.id) as never), 'sent');
    await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u9', sequence: 9, kind: 'message', role: 'user', text: 'please ship it', turnItemId: null, observedAt: Date.now() } });
    assert.equal(vm.selectedTranscript.some((row) => row.id === unsent[1]!.id), false);
    assert.equal((vm.selectedTranscript.find((row) => row.id === 'u9') as unknown as { renderKey?: string }).renderKey, unsent[1]!.id);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

// ── a one-word reply held back ──────────────────────────────────────
type HeldRow = { id: string; content: string; heard?: { state: string; reason?: string; held?: string } };
const hold = async (session: FakeSession, key: string, word: string) => {
  await say(session, word, false, key);
  await say(session, word, true, key);
  await act(async () => { session.wire?.decodeInbound?.({ event: 'utterance', correlationKey: key, chat: TEST, outcome: 'unsent', text: word, reason: 'One word', held: true }); });
};
const rowOf = (key: string) => vm.selectedTranscript.find((row) => row.id === `optimistic:${key}`) as unknown as HeldRow | undefined;

test('C: a one-word reply waits, Not sent; Send sends the word alone, naming it, and the row settles as a sent message', async () => {
  const renderer = await mount((call) => call.url === '/api/turn' ? { status: 200, body: { ok: true } } : undefined);
  try {
    await chooseTestChat([{ itemId: 'a0', sequence: 3, kind: 'message', role: 'assistant', text: 'Shall I?', turnItemId: null }]);
    await act(async () => { await vm.startListening(); });
    await hold(sessions[0]!, 'voice-input:w', 'Yeah.');
    assert.deepEqual([rowOf('voice-input:w')?.heard?.state, rowOf('voice-input:w')?.heard?.held], ['unsent', 'voice-input:w']);
    let sent = false;
    await act(async () => { sent = await vm.sendHeard(TEST, 'optimistic:voice-input:w'); });
    assert.equal(sent, true);
    assert.deepEqual(calls.filter((call) => call.url === '/api/turn').map((call) => call.body),
      [{ text: 'Yeah.', sessionId: TEST, resend: true, held: 'voice-input:w' }]);
    assert.equal(rowOf('voice-input:w')?.heard?.state, 'sent');
    await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u4', sequence: 4, kind: 'message', role: 'user', text: 'Yeah.', turnItemId: null, observedAt: Date.now() } });
    assert.deepEqual(vm.selectedTranscript.map((row) => row.id), ['a0', 'u4'], 'one row: the sent message');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('C: the next spoken message carries the held words in front; their rows leave in the same render the joined words show', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat([{ itemId: 'a0', sequence: 3, kind: 'message', role: 'assistant', text: 'Shall I?', turnItemId: null }]);
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await hold(session, 'voice-input:w1', 'Yeah.');
    await hold(session, 'voice-input:w2', 'Okay.');
    await say(session, "Let's do the lists", false, 'voice-input:l');
    const before = vm.selectedTranscript.map((row) => `${row.id}=${row.content}`);
    assert.deepEqual(before, ['a0=Shall I?', 'optimistic:voice-input:w1=Yeah.', 'optimistic:voice-input:w2=Okay.', "optimistic:voice-input:l=Let's do the lists"]);
    const joined = "Yeah, okay, let's do the lists.";
    const after = ['a0=Shall I?', `optimistic:voice-input:l=${joined}`];
    renders = [];
    await act(async () => { session.wire?.decodeInbound?.({ event: 'held_joined', correlationKey: 'voice-input:l', chat: TEST, text: joined, held: ['voice-input:w1', 'voice-input:w2'] }); });
    const seen = renders;
    renders = null;
    assert.ok(seen.length > 0);
    assert.ok(seen.every((rows) => JSON.stringify(rows) === JSON.stringify(after)), `no flash, no double: ${JSON.stringify(seen)}`);
    // Its final, the engine's sent, and Orca's row: one row, the joined message.
    await say(session, joined, true, 'voice-input:l');
    await act(async () => { session.wire?.decodeInbound?.({ event: 'utterance', correlationKey: 'voice-input:l', chat: TEST, outcome: 'sent', text: joined }); });
    assert.deepEqual(vm.selectedTranscript.map((row) => `${row.id}=${row.content}`), after);
    await sse({ event: 'chat_item', sessionId: TEST, item: { itemId: 'u5', sequence: 5, kind: 'message', role: 'user', text: joined, turnItemId: null, observedAt: Date.now() } });
    assert.deepEqual(vm.selectedTranscript.map((row) => `${row.id}=${row.content}`), ['a0=Shall I?', `u5=${joined}`]);
  } finally {
    renders = null;
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('C: Push to Talk draws no row before its final: the joined row is drawn as the held row leaves', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await hold(session, 'voice-input:w', 'Yeah.');
    renders = [];
    await act(async () => { session.wire?.decodeInbound?.({ event: 'held_joined', correlationKey: 'voice-input:p', chat: TEST, text: "Yeah, let's go.", held: ['voice-input:w'] }); });
    const seen = renders;
    renders = null;
    assert.ok(seen.every((rows) => JSON.stringify(rows) === JSON.stringify(["optimistic:voice-input:p=Yeah, let's go."])), JSON.stringify(seen));
  } finally {
    renders = null;
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('C: a socket\'s redraw changes nothing already drawn, and draws what is not', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat([{ itemId: 'a0', sequence: 3, kind: 'message', role: 'assistant', text: 'Shall I?', turnItemId: null }]);
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    await hold(session, 'voice-input:w', 'Yeah.');
    const drawn = rowOf('voice-input:w');
    const again = (key: string, word: string) => act(async () => { session.wire?.decodeInbound?.({ event: 'utterance', correlationKey: key, chat: TEST, outcome: 'unsent', text: word, reason: 'One word', held: true, again: true }); });
    await again('voice-input:w', 'Yeah.');
    assert.equal(rowOf('voice-input:w'), drawn, 'a redraw leaves the row where it is');
    await again('voice-input:x', 'Sure.');
    assert.deepEqual([rowOf('voice-input:x')?.content, rowOf('voice-input:x')?.heard?.held], ['Sure.', 'voice-input:x']);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('C: Send on a word that already went in front of a message (another page spoke it) leaves; nothing sent twice', async () => {
  const renderer = await mount((call) => call.url === '/api/turn' ? { status: 200, body: { ok: true, joined: true } } : undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    await hold(sessions[0]!, 'voice-input:w', 'Yeah.');
    let sent = false;
    await act(async () => { sent = await vm.sendHeard(TEST, 'optimistic:voice-input:w'); });
    assert.equal(sent, true);
    assert.equal(rowOf('voice-input:w'), undefined);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('C: a refused Send becomes a refused send\'s row: why, still waiting by its key', async () => {
  const renderer = await mount((call) => call.url === '/api/turn' ? { status: 502, body: { ok: false, error: 'Orca is not reachable' } } : undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    await hold(sessions[0]!, 'voice-input:w', 'Yeah.');
    await act(async () => { await vm.sendHeard(TEST, 'optimistic:voice-input:w'); });
    const row = rowOf('voice-input:w');
    assert.deepEqual([row?.heard?.state, row?.heard?.reason, row?.heard?.held, (row?.heard as { key?: string })?.key],
      ['unsent', 'Orca is not reachable', undefined, 'voice-input:w']);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('3: voice turned off mid-utterance leaves the words, Not sent', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    await say(sessions[0]!, 'remember to', false);
    await act(async () => { vm.stopListening(); });
    await act(async () => { (sessions[0]!.callbacks.onClose as unknown as (o: object) => void)({ deliberate: true }); });
    const row = vm.heardRowsFor(TEST)[0] as unknown as { content: string; heard: { state: string; reason: string } };
    assert.deepEqual([row.content, row.heard.state, row.heard.reason], ['remember to', 'unsent', 'Voice off']);
  } finally {
    renderer.unmount();
  }
});

test('B: typed words the engine refuses on the voice socket are said in their chat and come back to its draft', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const session = sessions[0]!;
    let key = '';
    session.sendText = (_text: string, _images?: string[], correlationKey?: string) => { key = correlationKey ?? ''; return true; };
    await act(async () => { await vm.sendMessage('also add a test'); });
    assert.match(key, /^typed:/);
    await act(async () => { (session.callbacks.onEnvelopeEvent as unknown as (d: object) => void)({ type: 'error', message: 'Say yes or no', correlationKey: key }); });
    assert.equal(vm.error, 'Say yes or no');
    assert.equal(vm.drafts.selected(vm.draftScope).value, 'also add a test');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('F: a notice on a voice socket is said in that socket\'s chat, not the one selected since', async () => {
  // The chats' speech lists answer (empty), so the only line either chat says is the notice.
  const renderer = await mount((call) => call.url.includes('after_sequence=') ? { status: 200, body: { speech: [] } } : undefined);
  try {
    await chooseTestChat();
    await act(async () => { await vm.startListening(); });
    const origin = sessions[0]!;
    await say(origin, 'yes', false);
    await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
    await act(async () => { await vm.selectOrcaChat(OTHER); });
    await act(async () => { (origin.callbacks.onEnvelopeEvent as unknown as (d: object) => void)({ type: 'notice', level: 'error', code: 'consent', text: 'Orca refused the answer.' }); });
    assert.equal(vm.selectedEndpoint, OTHER_EP);
    assert.notEqual(vm.error, 'Orca refused the answer.', 'not in the pane in front');
    await sse({ event: 'chat_selected', chat: CHATS[0], items: [] });
    await act(async () => { await vm.selectOrcaChat(TEST); });
    assert.equal(vm.error, 'Orca refused the answer.', 'in the pane the words began in');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

test('dictation: words dictated in a pane, finished after another pane was clicked, land in that pane\'s draft', async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { vm.setVoiceMode('dictation'); await vm.startListening(); });
    const origin = sessions[0]!;
    await say(origin, 'a note for the', false);
    await sse({ event: 'chat_selected', chat: CHATS[1], items: [] });
    await act(async () => { await vm.selectOrcaChat(OTHER); });
    assert.equal(sessions.length, 1, 'the dictation finishes on its own session');
    await say(origin, 'a note for the parser', true);
    await tick();
    await tick();
    assert.equal(vm.dictationFinal, null, 'not into the composer in front');
    const originScope = vm.draftScope.replace(encodeURIComponent(OTHER), encodeURIComponent(TEST)).replace(OTHER, TEST);
    assert.equal(vm.drafts.selected(originScope).value, 'a note for the parser');
    assert.equal(vm.drafts.selected(vm.draftScope).value, '');
    assert.equal(sessions.length, 2, 'then the voice moves');
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});

for (const mode of ['conversation', 'push-to-talk'] as const) test(`live words (${mode}): the tentative tail rides on the listening row, is replaced in place, and the sent row is the line shown`, async () => {
  const renderer = await mount(() => undefined);
  try {
    await chooseTestChat();
    await act(async () => { vm.setVoiceMode(mode); await vm.startListening(); });
    const origin = sessions[0]!;
    // What the engine sends and the session reads: the wire adapter sees the tail, the session the words.
    const partial = (text: string, tentative?: string) => act(async () => {
      const frame = { event: 'text', role: 'user', text, partial: true, correlationKey: 'voice-input:a', ...(tentative ? { tentative } : {}) };
      assert.deepEqual(origin.wire?.decodeInbound?.(frame), frame, 'the frame goes on to the session unchanged');
      (origin.callbacks.onText as unknown as OnText)('operator', text, false, { correlationKey: 'voice-input:a' });
    });
    const shown = () => vm.heardRowsFor(TEST).map((row) => [row.content, (row as { heard?: { tentative?: string } }).heard?.tentative]);
    await partial('what is', 'what is');
    assert.deepEqual(shown(), [['what is', 'what is']]);
    const id = vm.heardRowsFor(TEST)[0]!.id;
    await partial('what is a mew', 'what is a mew');
    assert.deepEqual(shown(), [['what is a mew', 'what is a mew']]);
    await partial('what is a mutex');                       // the pause: the settled pass replaces the tail
    assert.deepEqual(shown(), [['what is a mutex', undefined]]);
    await partial('what is a mutex and the', 'and the');
    assert.deepEqual(shown(), [['what is a mutex and the', 'and the']]);
    await partial('what is a mutex and a lock');
    const lastShown = vm.heardRowsFor(TEST)[0]!.content;
    await say(origin, 'what is a mutex and a lock', true);
    await outcome(origin, { outcome: 'sent', text: 'what is a mutex and a lock' });
    await tick();
    const rows = vm.heardRowsFor(TEST);
    assert.equal(rows.length, 1, 'one row, grown in place');
    assert.equal(rows[0]!.id, id);
    assert.equal(rows[0]!.content, lastShown, 'sent equals shown');
    assert.equal(heardState(rows[0] as never), 'sent');
    assert.equal((rows[0] as { heard?: { tentative?: string } }).heard?.tentative, undefined);
  } finally {
    await act(async () => { vm.stopListening(); renderer.unmount(); });
  }
});
