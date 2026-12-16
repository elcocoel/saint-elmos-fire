// The phone's voice comes back with its route (useSwitchBoardVM modification 19; src/phone-voice-recovery.ts).
// On Fire's phone app (the web view's FirePhone marker, iPhone and iPad) a voice session that gives up on a lost route
// leaves the voice on with "Reconnecting…", and the same conversation opens again when the door answers. Stop, voice
// off, a chat change, a door that refuses the phone and the page going away end the wait; a desktop page is unchanged.
// The harness is attachments-voice-vm.test.mts's (a fake fetch, EventSource and AudioSession), with the route switchable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

// ── browser stand-ins ───────────────────────────────────────────────────────
const ORIGIN = 'https://192.0.2.10:8851';
const storage = new Map<string, string>();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const windowEvents = new EventTarget();
(globalThis as Record<string, unknown>).window = Object.assign(globalThis, {
  addEventListener: windowEvents.addEventListener.bind(windowEvents),
  removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
  location: { origin: ORIGIN, protocol: 'https:', host: '192.0.2.10:8851' },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  },
});
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FirePhone/1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FirePhone/1';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
function userAgent(agent: string) {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: agent, platform: 'iPhone' } });
}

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

// The phone's route to the door: what a request meets.
let route: 'up' | 'down' | 'revoked' = 'up';
let probes = 0;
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
  if (call.url === '/api/speech-pipelines' && init?.cache === 'no-store') probes += 1;
  if (route === 'down') throw new TypeError('Load failed');
  const reply = route === 'revoked'
    ? { status: 401, body: { ok: false, code: 'unauthorized' } }
    : call.url === '/api/speech-pipelines'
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
const { inPhoneShell, createRouteWatch, askRoute, VOICE_RECONNECTING } = await import('../src/phone-voice-recovery.ts');

// ── fake AudioSession: the network decides how its start ends ───────────────
type Callbacks = Record<string, ((...args: never[]) => void) | undefined>;
type FakeSession = Record<string, unknown> & { log: string[]; url: string | null; callbacks: Callbacks; started: boolean };
const sessions: FakeSession[] = [];
/** While set, a session's start waits here: the socket is still opening. */
let startGate: { promise: Promise<void>; open: () => void } | null = null;
function holdStarts() {
  let open!: () => void;
  startGate = { promise: new Promise<void>((resolve) => { open = resolve; }), open };
  return () => { const gate = startGate; startGate = null; gate?.open(); };
}
function fakeCreateSession(dial: unknown, endpoint: string, _key?: unknown, callbacks: Callbacks = {}): FakeSession {
  const log: string[] = [];
  const note = (name: string) => () => { log.push(name); };
  const session: FakeSession = {
    log, endpoint, callbacks, started: false,
    url: typeof dial === 'function' ? (dial as (d: string) => string | null)('open') : String(dial),
    capabilities: FULL_VOICE_WIRE_CAPABILITIES,
    voiceSignal: INACTIVE_VOICE_SIGNAL_PORT,
    voiceIdGate: INACTIVE_VOICE_ID_GATE_PORT,
    // Like the real session: a dial the network refuses reports its close (1006), then the start rejects.
    start: async () => {
      log.push('start');
      await startGate?.promise;
      if (route !== 'up') {
        (callbacks.onClose as ((o: unknown) => void) | undefined)?.({ deliberate: false, code: 1006 });
        throw new Error('WebSocket error');
      }
      session.started = true;
    },
    stop: note('stop'),
    interrupt: note('interrupt'),
    deliverAudio: async () => true,
    attachMic: async () => { log.push('attachMic'); return true; },
    detachMic: async () => { log.push('detachMic'); return true; },
    abortMic: note('abortMic'),
    setMicMuted: (muted: boolean) => { log.push(`setMicMuted:${muted}`); },
    setOutputMuted: (muted: boolean) => { log.push(`setOutputMuted:${muted}`); },
    setReplyMuted: (muted: boolean) => { log.push(`setReplyMuted:${muted}`); },
    sendText: () => true,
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
const close = (session: FakeSession, observation: Record<string, unknown>) =>
  act(async () => { (session.callbacks.onClose as (o: unknown) => void)(observation); });
const DROP = { deliberate: false, code: 1006 };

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
/** The network came back, as the browser says it: the page asks the door at once. */
const online = async () => {
  await act(async () => { windowEvents.dispatchEvent(new Event('online')); });
  await tick();
  await tick();
};

async function mount(agent: string) {
  userAgent(agent);
  route = 'up';
  probes = 0;
  calls.length = 0;
  sessions.length = 0;
  respond = (call) => call.url.includes('/speech?') ? { status: 200, body: { speech: [] } }
    : call.url === '/api/chats' ? { status: 200, body: { chats: CHATS, selected: null } }
    : call.url === '/api/chats/select'
      ? { status: 200, body: { ok: true, chat: CHATS.find((c) => c.sessionId === call.body?.sessionId) } }
      : { status: 404, body: { error: 'unrouted' } };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(BabelTokenProvider, { value: async () => 'fire-local' },
      createElement(VoicePreferencesProvider, null, createElement(Harness))));
  });
  await tick();
  return renderer;
}
async function choose(chat: (typeof CHATS)[number]) {
  await sse({ event: 'chat_selected', chat, items: [] });
  await sse({ event: 'chat_state', sessionId: chat.sessionId, working: false, actionablePromptIds: [] });
  await act(async () => { await vm.selectOrcaChat(chat.sessionId); });
}
const dialled = (session: FakeSession) => new URL(String(session.url), 'wss://x').searchParams.get('conversation_id')
  ?? String(session.url);
/** Voice on in the test chat, then the route goes and the session's own redials run out. */
async function voiceLostPastTheWindow(agent: string) {
  const renderer = await mount(agent);
  await choose(CHATS[0]);
  await act(async () => { await vm.startListening(); });
  assert.equal(sessions.length, 1);
  route = 'down';
  await close(sessions[0], { ...DROP, recovery: 'redialling' });
  return renderer;
}

// ── the shell marker ────────────────────────────────────────────────────────
test('the phone app is told by its web view marker, iPhone and iPad alike; nothing else is the phone', () => {
  assert.equal(inPhoneShell(IPHONE), true);
  assert.equal(inPhoneShell(IPAD), true, 'an iPad is wider than the phone layout, and still the phone app');
  assert.equal(inPhoneShell(DESKTOP), false);
  assert.equal(inPhoneShell('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1'), false);
});

// ── the view model ──────────────────────────────────────────────────────────
for (const [device, agent] of [['iPhone', IPHONE], ['iPad', IPAD]] as const) {
  test(`${device}: past the redial window the voice stays on, says one line, and the same conversation opens again with the route`, async () => {
    const renderer = await voiceLostPastTheWindow(agent);
    assert.equal(vm.error, VOICE_RECONNECTING, 'while the session redials: one short line, not a close code');
    await act(async () => { vm.toggleMicMuted(); });
    await close(sessions[0], { ...DROP, recovery: 'abandoned' });
    assert.equal(vm.isListening, true, 'the conversation is interrupted, not ended');
    assert.equal(vm.error, VOICE_RECONNECTING);
    assert.equal(sessions.length, 1, 'nothing dials while the route is gone');

    await online(); // a network that still can't reach the door
    assert.ok(probes >= 1, 'the page asks the door');
    assert.equal(sessions.length, 1);
    assert.equal(vm.error, VOICE_RECONNECTING);

    route = 'up';
    await online();
    assert.equal(sessions.length, 2, 'one new session');
    const reopened = sessions[1];
    assert.equal(dialled(reopened), dialled(sessions[0]), 'on the same conversation');
    assert.equal(reopened.url, sessions[0].url);
    assert.equal(reopened.started, true);
    const muted = reopened.log.indexOf('setMicMuted:true');
    assert.ok(muted >= 0 && muted < reopened.log.indexOf('start'), 'the operator\'s mute holds on the new session before it opens');
    assert.ok(reopened.log.indexOf('attachMic') > muted, 'the microphone attaches as on any start, already muted');
    assert.equal(vm.isListening, true);
    assert.equal(vm.micMuted, true);
    assert.equal(vm.error, null, 'the line goes when the voice is back');
    const asked = probes;
    await online();
    assert.equal(probes, asked, 'the wait is over: nothing asks again');
    assert.equal(sessions.length, 2);
    renderer.unmount();
  });
}

test('a brief break: the session redials inside its window, and nothing else happens', async () => {
  const renderer = await voiceLostPastTheWindow(IPHONE);
  route = 'up';
  await act(async () => { (sessions[0].callbacks.onTransportRestored as () => void)(); });
  assert.equal(vm.error, null);
  assert.equal(vm.isListening, true);
  await online();
  assert.equal(probes, 0, 'the page never waited');
  assert.equal(sessions.length, 1, 'the same session carries on');
  renderer.unmount();
});

test('a reopening that still can\'t reach the door goes back to waiting, then comes back', async () => {
  const renderer = await voiceLostPastTheWindow(IPHONE);
  await close(sessions[0], { ...DROP, recovery: 'abandoned' });
  // The door answers the question, then the route flaps before the voice socket opens.
  let flap = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const answer = await realFetch(input, init);
    if (flap && init?.cache === 'no-store') { flap = false; route = 'down'; }
    return answer;
  }) as typeof fetch;
  route = 'up';
  try {
    await online();
    assert.equal(sessions.length, 2, 'it tried');
    assert.equal(vm.isListening, true, 'and is still on');
    assert.equal(vm.error, VOICE_RECONNECTING, 'still one line, no error');
    route = 'up';
    await online();
    assert.equal(sessions.length, 3);
    assert.equal(sessions[2].started, true);
    assert.equal(dialled(sessions[2]), dialled(sessions[0]));
    assert.equal(vm.error, null);
  } finally {
    globalThis.fetch = realFetch;
    renderer.unmount();
  }
});

test('Stop while offline ends the wait: the route comes back and nothing opens', async () => {
  for (const phase of ['redialling', 'waiting'] as const) {
    const renderer = await voiceLostPastTheWindow(IPHONE);
    if (phase === 'waiting') await close(sessions[0], { ...DROP, recovery: 'abandoned' });
    await act(async () => { await vm.stopSelectedTurn(); });
    assert.equal(vm.isListening, false, `${phase}: the voice is off`);
    assert.notEqual(vm.error, VOICE_RECONNECTING, `${phase}: the line goes with the wait`);
    if (phase === 'redialling') assert.ok(sessions[0].log.includes('stop'), 'the redialling session is stopped');
    route = 'up';
    await online();
    assert.equal(sessions.length, 1, `${phase}: nothing opens`);
    assert.equal(probes, 0, `${phase}: nothing asks`);
    renderer.unmount();
  }
});

for (const how of ['Stop', 'voice off'] as const) {
  test(`${how} after the door answered but before the new socket opens: it stays off, the microphone never opens`, async () => {
    const renderer = await voiceLostPastTheWindow(IPHONE);
    await close(sessions[0], { ...DROP, recovery: 'abandoned' });
    route = 'up';
    const openSockets = holdStarts();
    await online();
    assert.equal(sessions.length, 2, 'the reopening started');
    assert.equal(sessions[1].started, false, 'its socket is not open yet');
    assert.equal(vm.error, VOICE_RECONNECTING);
    if (how === 'Stop') await act(async () => { await vm.stopSelectedTurn(); });
    else await act(async () => { vm.stopListening(); });
    assert.equal(vm.isListening, false);
    assert.ok(sessions[1].log.includes('stop'), 'the reopening session is stopped');
    assert.notEqual(vm.error, VOICE_RECONNECTING, 'the line goes');
    await act(async () => { openSockets(); });
    await tick();
    assert.ok(!sessions[1].log.includes('attachMic'), 'the late open never attaches the microphone');
    assert.equal(vm.isListening, false, 'and never turns the voice back on');
    await online();
    assert.equal(sessions.length, 2, 'nothing else opens');
    renderer.unmount();
  });
}

test('voice off while offline ends the wait', async () => {
  const renderer = await voiceLostPastTheWindow(IPHONE);
  await close(sessions[0], { ...DROP, recovery: 'abandoned' });
  await act(async () => { vm.stopListening(); });
  assert.equal(vm.isListening, false);
  assert.equal(vm.error, null, 'the line goes with the wait');
  route = 'up';
  await online();
  assert.equal(sessions.length, 1);
  assert.equal(probes, 0);
  renderer.unmount();
});

test('a door that no longer knows the phone ends the wait, as a lost connection always ended', async () => {
  const renderer = await voiceLostPastTheWindow(IPHONE);
  await close(sessions[0], { ...DROP, recovery: 'abandoned' });
  route = 'revoked';
  await online();
  assert.equal(probes, 1);
  assert.equal(vm.isListening, false);
  assert.equal(vm.error, 'Voice connection lost (1006)');
  route = 'up';
  await online();
  assert.equal(sessions.length, 1, 'nothing opens');
  assert.equal(probes, 1, 'nothing asks');
  renderer.unmount();
});

test('a live socket the door closes on a removed phone (1008) is an end, never a wait', async () => {
  const renderer = await mount(IPHONE);
  await choose(CHATS[0]);
  await act(async () => { await vm.startListening(); });
  await close(sessions[0], { deliberate: false, code: 1008, reason: 'removed' });
  assert.equal(vm.isListening, false);
  await online();
  assert.equal(probes, 0);
  renderer.unmount();
});

test('the page going away ends the wait', async () => {
  const renderer = await voiceLostPastTheWindow(IPHONE);
  await close(sessions[0], { ...DROP, recovery: 'abandoned' });
  const before = probes;
  await act(async () => { renderer.unmount(); });
  route = 'up';
  await online();
  assert.equal(probes, before, 'nothing asks after the page is gone');
  assert.equal(sessions.length, 1);
});

test('another chat taking the voice supersedes the wait: the old conversation does not come back', async () => {
  const renderer = await voiceLostPastTheWindow(IPHONE);
  await close(sessions[0], { ...DROP, recovery: 'abandoned' });
  route = 'up';
  await choose(CHATS[1]); // D3: the voice follows the chat selected now
  await tick();
  const dials = sessions.map(dialled);
  await online();
  assert.equal(probes, 0, 'the wait ended with the chat change');
  assert.deepEqual(sessions.map(dialled), dials, 'no further dial for the old conversation');
  assert.ok(!sessions.slice(1).some((session) => dialled(session) === dialled(sessions[0])), 'the old conversation never reopens');
  void orcaChatEndpoint;
  renderer.unmount();
});

test('a desktop page is unchanged: the lost voice ends with its close code', async () => {
  const renderer = await mount(DESKTOP);
  await choose(CHATS[0]);
  await act(async () => { await vm.startListening(); });
  route = 'down';
  await close(sessions[0], { ...DROP, recovery: 'redialling' });
  assert.equal(vm.error, 'Voice connection lost (1006)');
  await close(sessions[0], { ...DROP, recovery: 'abandoned' });
  assert.equal(vm.isListening, false);
  route = 'up';
  await online();
  assert.equal(probes, 0);
  assert.equal(sessions.length, 1);
  renderer.unmount();
});

// ── the route watch ─────────────────────────────────────────────────────────
test('a route that never returns: the watch keeps asking on its pace, says nothing, and stops when told', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let asked = 0;
  const said: string[] = [];
  const watch = createRouteWatch({
    ask: async () => { asked += 1; return 'down'; },
    onUp: () => said.push('up'),
    onRevoked: () => said.push('revoked'),
    every: 3_000,
  });
  const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
  for (let minute = 0; minute < 10; minute += 1) {
    for (let step = 0; step < 20; step += 1) { t.mock.timers.tick(3_000); await settle(); }
  }
  assert.equal(asked, 200, 'one question every three seconds for ten minutes, never two at once');
  assert.deepEqual(said, []);
  watch.stop();
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(asked, 200, 'nothing after stop');
});

test('an answer already on its way after stop is never said', async () => {
  let answer!: (value: 'up') => void;
  const said: string[] = [];
  let wake!: () => void;
  const watch = createRouteWatch({
    ask: () => new Promise((resolve) => { answer = resolve; }),
    onUp: () => said.push('up'),
    onRevoked: () => said.push('revoked'),
    wake: (ask) => { wake = ask; return () => {}; },
  });
  wake();
  watch.stop();
  answer('up');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(said, []);
});

test('the door\'s answers: here, refused, anything else is not yet', async () => {
  const reply = (status: number) => (async () => ({ ok: status === 200, status })) as unknown as typeof fetch;
  assert.equal(await askRoute(reply(200)), 'up');
  assert.equal(await askRoute(reply(401)), 'revoked');
  assert.equal(await askRoute(reply(403)), 'revoked');
  assert.equal(await askRoute(reply(502)), 'down', 'the relay answering for a Mac it can\'t reach');
  assert.equal(await askRoute((async () => { throw new TypeError('Load failed'); }) as unknown as typeof fetch), 'down');
});
