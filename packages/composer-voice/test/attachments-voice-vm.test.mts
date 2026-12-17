// A spoken turn carries the chips. The VM (useSwitchBoardVM.ts header modification 14) hands the voice
// session a wire adapter: the engine's `attachments_consumed` takes those files out of that chat's draft and goes no
// further; every other frame passes through as it was. The host's stager (voice-staging.ts) posts each change.
// The harness is queue-vm.test.mts's (a fake fetch, EventSource and AudioSession), copied.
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
const sessionOptions: Record<string, unknown>[] = [];
function fakeCreateSession(dial: unknown, endpoint: string, _key?: unknown, callbacks: FakeSession['callbacks'] = {}, options: Record<string, unknown> = {}): FakeSession {
  sessionOptions.push(options);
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


const STORE = '/Users/someone/Library/Application Support/orca/agent-session-attachments/0123abcd-4567-89ef-0123-456789abcdef';
const SHOT = { path: `${STORE}/shot.png`, name: 'shot.png' };
const NOTES = { path: `${STORE}/notes.txt`, name: 'notes.txt' };

test('voice: the wire adapter takes the consumed chips out of the chat\'s draft and passes other frames through', async () => {
  const renderer = await mount(() => undefined);
  await chooseTestChat();
  await act(async () => { vm.addDraftAttachment(TEST, SHOT); vm.addDraftAttachment(TEST, NOTES); });
  await act(async () => { await vm.startListening(); });
  assert.equal(sessions.length, 1);
  const wire = sessionOptions[0]!.wire as { decodeInbound: (p: Record<string, unknown>) => Record<string, unknown> | null };
  assert.equal(typeof wire.decodeInbound, 'function');
  assert.equal(sessionOptions[0]!.recoverTransport, true, 'the options the VM gave before are all still there');
  const text = { event: 'text', role: 'user', text: 'hello', complete: true };
  assert.equal(wire.decodeInbound(text), text, 'any other frame passes through as it was');
  let out: unknown = 'unset';
  await act(async () => { out = wire.decodeInbound({ event: 'attachments_consumed', paths: [SHOT.path], correlationKey: 'k' }); });
  assert.equal(out, null, 'the session never sees it');
  assert.deepEqual(vm.selectedDraft.attachments.map((a) => a.path), [NOTES.path], 'only the consumed chip leaves');
  await act(async () => { wire.decodeInbound({ event: 'attachments_consumed', paths: 'nonsense' }); });
  assert.deepEqual(vm.selectedDraft.attachments.map((a) => a.path), [NOTES.path]);
  renderer.unmount();
});

test('voice: the stager posts what the focused chat holds, once per change', async () => {
  const { stageChips, stageUrl, stagedKey } = await import('../src/voice-staging.ts');
  const posted: { url: string; body: unknown }[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    posted.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response('{"ok":true}', { status: 200 });
  }) as typeof fetch;
  assert.equal(stageUrl('codex_1'), '/api/chats/codex_1/attachments/stage');
  assert.equal(await stageChips('codex_1', { paths: [SHOT.path], pending: 1 }, fake), true);
  assert.deepEqual(posted, [{ url: '/api/chats/codex_1/attachments/stage', body: { paths: [SHOT.path], pending: 1 } }]);
  assert.equal(await stageChips('codex_1', { paths: [], pending: 0 }, (async () => { throw new Error('down'); }) as typeof fetch), false);
  assert.notEqual(stagedKey({ paths: [SHOT.path], pending: 1 }), stagedKey({ paths: [SHOT.path], pending: 0 }));
  assert.equal(stagedKey({ paths: [SHOT.path, NOTES.path], pending: 0 }), stagedKey({ paths: [SHOT.path, NOTES.path], pending: 0 }));
});

test('voice: the stager posts only once the chips have settled, never the in-between state of a finishing upload', async () => {
  const { useVoiceStaging } = await import('../src/voice-staging.ts');
  calls.length = 0;
  respond = () => ({ status: 200, body: { ok: true } });
  function Stager({ paths, pending }: { paths: string[]; pending: number }) {
    useVoiceStaging(TEST, paths, pending, 0, 30);
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(createElement(Stager, { paths: [SHOT.path], pending: 1 })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  // The upload finishes: one render with nothing pending and the new file not yet in the draft, then the draft.
  await act(async () => { renderer.update(createElement(Stager, { paths: [SHOT.path], pending: 0 })); });
  await act(async () => { renderer.update(createElement(Stager, { paths: [SHOT.path, NOTES.path], pending: 0 })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  const stages = calls.filter((c) => c.url.endsWith('/attachments/stage')).map((c) => c.body);
  assert.deepEqual(stages, [{ paths: [SHOT.path], pending: 1 }, { paths: [SHOT.path, NOTES.path], pending: 0 }]);
  renderer.unmount();
});


test('a file that failed to upload holds the typed send and the Cmd/Ctrl+Enter one; the words stay', async () => {
  const { addNativeChatPendingAttachment, clearNativeChatPendingAttachmentsForTests, failNativeChatPendingAttachment, removeNativeChatPendingAttachment } =
    await import('../src/orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache.ts');
  clearNativeChatPendingAttachmentsForTests();
  const renderer = await mount((call) => call.url === '/api/turn' ? { status: 200, body: { ok: true } } : undefined);
  await chooseTestChat([], true);
  addNativeChatPendingAttachment(TEST, { id: 'a', path: '', name: 'shot.png' });
  failNativeChatPendingAttachment(TEST, 'a', () => new AbortController());
  const sent: boolean[] = [];
  await act(async () => { sent.push(await vm.sendMessage('what is this')); });
  await act(async () => { vm.markAlternateSend(); sent.push(await vm.steerMessage('what is this')); });
  assert.deepEqual(sent, [false, false], 'not accepted, so the message box keeps the words');
  assert.equal(calls.filter((c) => c.url === '/api/turn').length, 0);
  removeNativeChatPendingAttachment(TEST, 'a');
  await act(async () => { sent.push(await vm.sendMessage('what is this')); });
  assert.equal(sent[2], true);
  renderer.unmount();
});
