// Dictated words go to one message box, once. The engine names the whole utterance so far in every partial and again in
// its final, seconds after the last word; the message may be sent, edited, or left for another pane meanwhile. Here the
// window's real view model drives the real composer (one per pane, as the floor mounts it) over a scripted
// voice session, in three panes: words sent never come back to any box, a sentence stays in the pane it began in, and
// nothing unsent is lost. Nothing touches a microphone, a socket or a server.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

// ── browser stand-ins ───────────────────────────────────────────────────────
const ORIGIN = 'http://127.0.0.1:8848';
const store = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
const events = new EventTarget();
scope.IS_REACT_ACT_ENVIRONMENT = true;
scope.window = globalThis;
scope.addEventListener = events.addEventListener.bind(events);
scope.removeEventListener = events.removeEventListener.bind(events);
scope.dispatchEvent = events.dispatchEvent.bind(events);
scope.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
scope.sessionStorage = scope.localStorage;
scope.location = { origin: ORIGIN, protocol: 'http:', host: '127.0.0.1:8848', href: `${ORIGIN}/`, search: '' };
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
scope.cancelAnimationFrame ??= (id: number) => clearTimeout(id);
scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontSize: '16px' });
class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
scope.ResizeObserver = Observer;
scope.MutationObserver = Observer;
scope.HTMLElement = class {};
scope.document = Object.assign(new EventTarget(), {
  documentElement: { dataset: {}, style: { setProperty() {} } }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  visibilityState: 'visible', activeElement: null, body: null,
});
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', userAgent: '' }, configurable: true });

class FakeEventSource {
  static last: FakeEventSource | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeEventSource.last = this; }
  close() {}
}
scope.EventSource = FakeEventSource;
// Node has a WebSocket of its own: with it the page dials the address above, and Node 22 never says that it failed (no
// `close`), so the page never opens the stream above. Without one it opens it at once.
scope.WebSocket = undefined;

const UNHEARD = "Part of that wasn't heard.";
const PANES = ['one', 'two', 'three'].map((name, n) => ({
  sessionId: `claude_${n}1111111_2222_3333_4444_555555555555`, title: name, agent: 'claude', worktree: 'w', state: 'idle',
}));
/** The chats the page read when it opened. It reads them once: a chat started later is not among them. */
let listed = PANES;
scope.fetch = async (input: string, init?: RequestInit) => {
  const url = String(input);
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
  const reply = url === '/api/chats' ? { chats: listed, selected: null }
    : url === '/api/chats/select' ? { ok: true, chat: PANES.find((chat) => chat.sessionId === body?.sessionId) }
      : url === '/api/speech-pipelines' ? { default: 'unified_pvad', pipelines: [{ id: 'unified_pvad', label: 'x', description: 'x', components: [] }] }
        : null;
  return { ok: !!reply, status: reply ? 200 : 404, json: async () => reply ?? {}, text: async () => JSON.stringify(reply ?? {}) } as Response;
};

const { BabelTokenProvider } = await import('@/lib/auth/babel-token.tsx');
const { VoicePreferencesProvider } = await import('@/lib/voice/voice-preferences.tsx');
const { useSwitchBoardWindow } = await import('@/viewmodels/useSwitchBoardVM.ts');
const { INACTIVE_VOICE_ID_GATE_PORT, INACTIVE_VOICE_SIGNAL_PORT } = await import('@/lib/voice/voice-signal.ts');
const { FULL_VOICE_WIRE_CAPABILITIES } = await import('@/lib/voice/conversation-voice-controls.ts');
const { AgentConversationComposer } = await import('@/components/AgentConversationComposer.tsx');
const { useWithSelectedDraft } = await import('../src/draft-store.ts');
const { withVoiceHome } = await import('../src/voice-home.ts');
const { tentativeOf } = await import('../src/composer-tail.ts');
const { wordsAfterSeen } = await import('../src/dictation-claims.ts');

// ── the scripted voice session ──────────────────────────────────────────────
type Session = { sent: string[]; log: string[]; flushed?: () => void; callbacks: Record<string, (...args: unknown[]) => void>;
  wire?: { decodeInbound?: (frame: Record<string, unknown>) => unknown } };
const sessions: Session[] = [];
let accepts = true;
function createSession(_dial: unknown, _endpoint: string, _key: unknown, callbacks: Session['callbacks'], options?: { wire?: Session['wire'] }) {
  const session: Session = { sent: [], log: [], callbacks, wire: options?.wire };
  sessions.push(session);
  const quiet = () => {};
  return Object.assign(session, {
    capabilities: FULL_VOICE_WIRE_CAPABILITIES, voiceSignal: INACTIVE_VOICE_SIGNAL_PORT, voiceIdGate: INACTIVE_VOICE_ID_GATE_PORT,
    start: async () => {}, stop: () => { session.log.push('stop'); }, interrupt: quiet, deliverAudio: async () => true,
    attachMic: async () => true, abortMic: () => { session.log.push('abortMic'); },
    // A flush: the engine hears out the words still being transcribed, sends the final, then the receipt.
    detachMic: () => {
      session.log.push('flush');
      return new Promise<boolean>((resolve) => { session.flushed = () => resolve(true); });
    },
    setMicMuted: quiet, setOutputMuted: quiet, setReplyMuted: quiet, setVoiceMode: quiet, setDispatchManual: quiet,
    setDispatchOnFlush: quiet, setPermissionMode: quiet, setInferenceSourceIntent: quiet, setWorkspaceResources: quiet,
    setOperatorOrigin: quiet, enrollStart: quiet, enrollFinish: quiet, enrollCancel: quiet, enrollClear: quiet,
    sendText: (text: string) => { if (accepts) session.sent.push(text); return accepts; },
  });
}

// ── the window ──────────────────────────────────────────────────────────────
type VM = ReturnType<typeof useSwitchBoardWindow>;
let vm: VM;
let audioFocused = true;
/** A number that remounts the dock in the same pane, as the chat's live journal arriving does. */
let dock = 0;
/** One pane's composer, bound as ChatFloor's dock binds it. */
function Dock({ vm }: { vm: VM }) {
  return <AgentConversationComposer vm={useWithSelectedDraft(withVoiceHome(vm)) as never} />;
}
function Window() {
  vm = useSwitchBoardWindow({ createSession: createSession as never, audioFocused });
  return vm.selectedOrcaChatId ? <Dock key={`${vm.selectedOrcaChatId}:${dock}`} vm={vm} /> : null;
}
const tree = () => (
  <BabelTokenProvider value={async () => 'fire-local'}><VoicePreferencesProvider><Window /></VoicePreferencesProvider></BabelTokenProvider>
);
const settle = async () => { for (let n = 0; n < 3; n += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

async function open() {
  sessions.length = 0;
  accepts = true;
  audioFocused = true;
  dock = 0;
  const fields = new Set<Record<string, unknown>>();
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(tree(), {
      createNodeMock: (element) => {
        const node: Record<string, unknown> = {
          style: { setProperty() {}, removeProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
          addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ width: 800, height: 100, top: 0, left: 0, right: 800, bottom: 100 }),
          querySelector: () => null, querySelectorAll: () => [], closest: () => null, contains: () => false, setAttribute() {}, removeAttribute() {},
          getAttribute: () => null, focus() {}, scrollHeight: 0, clientHeight: 0, offsetHeight: 0,
        };
        if (element.type === 'textarea') {
          // As a browser's: the initial text leaves the caret at the start, a later write puts it at the end.
          let value = '';
          const field = { selectionStart: 0, selectionEnd: 0 };
          Object.defineProperty(node, 'value', { get: () => value, set: (next: string) => { if (next !== value) { value = next; Object.assign(field, { selectionStart: next.length, selectionEnd: next.length }); } } });
          Object.defineProperty(node, 'defaultValue', { set: (next: string) => { value = next; } });
          for (const end of ['selectionStart', 'selectionEnd'] as const) Object.defineProperty(node, end, { get: () => field[end] });
          node.setSelectionRange = (start: number, finish: number) => { Object.assign(field, { selectionStart: start, selectionEnd: finish }); };
          fields.add(node);
        }
        return node;
      },
    });
  });
  await settle();
  const field = () => renderer.root.findByType('textarea' as never);
  const scopeOf = (pane: number) => vm.draftScope.replace(encodeURIComponent(vm.selectedOrcaChatId!), encodeURIComponent(PANES[pane]!.sessionId))
    .replaceAll(vm.selectedOrcaChatId!, PANES[pane]!.sessionId);
  const page = {
    /** Click a pane: the lane selects its chat. */
    async pane(n: number) {
      await act(async () => { FakeEventSource.last!.onmessage!({ data: JSON.stringify({ event: 'chat_selected', chat: PANES[n], items: [] }) }); });
      await act(async () => { await vm.selectOrcaChat(PANES[n]!.sessionId); });
      await settle();
    },
    get voice() { return sessions.at(-1)!; },
    /** What the engine says it heard: the whole utterance so far, or its final. */
    hear: (session: Session, text: string, final = false, utterance = 'voice-input:a') => act(async () => {
      session.callbacks.onText!('operator', text, final, { correlationKey: utterance });
    }),
    /** Live words, as the engine sends them: the settled words and the light end of the phrase being spoken. */
    live: (session: Session, settled: string, tail: string, utterance = 'voice-input:a') => act(async () => {
      const text = [settled, tail].filter(Boolean).join(' ');
      session.wire!.decodeInbound!({ event: 'text', role: 'user', text, partial: true, correlationKey: utterance, ...(tail ? { tentative: tail } : {}) });
      session.callbacks.onText!('operator', text, false, { correlationKey: utterance });
    }),
    /** The words drawn lighter in the box in front, '' for none. */
    light: () => {
      const node = [...fields].at(-1) as unknown as HTMLTextAreaElement;
      const at = tentativeOf(node);
      return at ? node.value.slice(at.start, at.end) : '';
    },
    field: () => [...fields].at(-1) as unknown as HTMLTextAreaElement,
    /** The user selects from `start` to `end` in the field. */
    select: (start: number, end: number) => act(async () => {
      const node = [...fields].at(-1) as unknown as HTMLTextAreaElement;
      node.setSelectionRange(start, end);
      field().props.onSelect({ currentTarget: node });
    }),
    /** The user changes the text as a field does: `text` whole, the caret after what was typed. */
    press(text: string, caret: number) {
      const node = [...fields].at(-1) as unknown as HTMLTextAreaElement;
      node.value = text;
      node.setSelectionRange(caret, caret);
      field().props.onChange({ currentTarget: node, target: node });
    },
    edit: (text: string, caret: number) => act(async () => { page.press(text, caret); }),
    /** The engine's word that a stretch wasn't heard: the words that were, for the chat's box (none in dictation). */
    unheard: (session: Session, text: string, pane = 0, utterance = 'voice-input:a') => act(async () => {
      session.wire!.decodeInbound!({ event: 'utterance', correlationKey: utterance, chat: PANES[pane]!.sessionId, outcome: 'draft', text, reason: UNHEARD });
    }),
    rows: (pane = 0) => vm.heardRowsFor(PANES[pane]!.sessionId).map((row) => row.content),
    /** The detector: `speaking`, `stopping` in a pause (the last words may still be being transcribed), `quiet` when
     *  the turn has ended. */
    state: (session: Session, state: 'speaking' | 'stopping' | 'quiet') => act(async () => { session.callbacks.onState!(state); }),
    flushed: (session: Session) => act(async () => { session.flushed?.(); }),
    type: (text: string) => act(async () => {
      field().props.onChange({ currentTarget: { value: text, selectionStart: text.length, selectionEnd: text.length }, target: { value: text } });
    }),
    enter() { field().props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {}, stopPropagation() {}, nativeEvent: {}, currentTarget: {} }); },
    async send() {
      await act(async () => { page.enter(); });
      await settle();
    },
    async update() { await act(async () => { renderer.update(tree()); }); await settle(); },
    boxes: () => PANES.map((_, n) => vm.drafts.selected(scopeOf(n)).value),
    /** Another speaking mode, its session's log starting clean. */
    async mode(mode: 'conversation' | 'push-to-talk') {
      await act(async () => { vm.setVoiceMode(mode); });
      await settle();
      sessions.at(-1)!.log.length = 0;
    },
    /** Space held or released over the page, or the page losing the keyboard. */
    async key(name: 'keydown' | 'keyup' | 'blur') {
      await act(async () => { events.dispatchEvent(Object.assign(new Event(name, { cancelable: true }), { code: 'Space', repeat: false })); });
      await settle();
    },
    /** The ring under a finger: pressed, let go (a browser clicks it then too). */
    ring: () => renderer.root.find((node) => node.type === 'button' && String(node.props.className).includes('se-voice-orb')).props,
    pressRing: () => act(async () => { page.ring().onPointerDown({ pointerId: 1, isPrimary: true, pointerType: 'touch', button: 0, currentTarget: { setPointerCapture() {} } }); }),
    letGo: () => act(async () => { page.ring().onPointerUp({ pointerId: 1 }); page.ring().onClick({}); }),
    close: () => act(async () => { vm.stopListening(); renderer.unmount(); }),
  };
  await page.pane(0);
  await act(async () => { vm.setVoiceMode('dictation'); await vm.startListening(); });
  await settle();
  page.voice.log.length = 0;
  return page;
}
const scenario = (name: string, run: (page: Awaited<ReturnType<typeof open>>) => Promise<void>, chats: readonly (typeof PANES)[number][] = PANES) => test(name, async () => {
  listed = [...chats];
  const page = await open();
  try { await run(page); } finally { await page.close(); }
});

// ── sent words ──────────────────────────────────────────────────────────────
scenario('sent mid-sentence: the same words, partial and final, do not come back', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'the first part');
  await page.hear(voice, 'the first part and the second');
  assert.deepEqual(page.boxes(), ['the first part and the second', '', '']);
  await page.send();
  assert.deepEqual(voice.sent, ['the first part and the second']);
  assert.deepEqual(page.boxes(), ['', '', '']);
  await page.hear(voice, 'the first part and the second');
  await page.hear(voice, 'the first part and the second', true);
  assert.deepEqual(page.boxes(), ['', '', '']);
});

scenario('sent after an edit mid-sentence: they do not come back either', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'the first part');
  await page.type('The first part:');
  await page.send();
  assert.deepEqual(voice.sent, ['The first part:']);
  await page.hear(voice, 'the first part', true);
  assert.deepEqual(page.boxes(), ['', '', '']);
});

scenario('sent, then other panes with no final ever coming: no pane shows them again', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'already on its way');
  await page.send();
  await page.state(voice, 'quiet');
  for (const pane of [1, 2, 0, 1]) {
    await page.pane(pane);
    assert.deepEqual(page.boxes(), ['', '', ''], `pane ${pane}`);
  }
});

scenario('sent, then another pane while the sentence is still open: its final fills neither box', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'already on its way');
  await page.send();
  await page.pane(1);
  await page.hear(voice, 'already on its way');
  await page.hear(voice, 'already on its way', true);
  await settle();
  assert.deepEqual(page.boxes(), ['', '', '']);
  await page.pane(2);
  assert.deepEqual(page.boxes(), ['', '', '']);
});

// ── unsent words ────────────────────────────────────────────────────────────
scenario('another pane mid-sentence, unsent: the whole sentence is in its own box, once', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'a note');
  await page.pane(1);
  await page.hear(voice, 'a note for the parser');
  await page.hear(voice, 'a note for the parser', true);
  await settle();
  assert.deepEqual(page.boxes(), ['a note for the parser', '', '']);
});

scenario('another pane with no final ever coming, unsent: the words stay in their box and reach no other', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'a note for the parser');
  await page.state(voice, 'quiet');
  for (const pane of [1, 2, 1]) await page.pane(pane);
  assert.deepEqual(page.boxes(), ['a note for the parser', '', '']);
  await page.hear(page.voice, 'said here', false, 'voice-input:b');
  await page.hear(page.voice, 'said here', true, 'voice-input:b');
  assert.deepEqual(page.boxes(), ['a note for the parser', 'said here', '']);
});

scenario('quick pane changes mid-sentence, and back: in order, once, in the pane it began in', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'one');
  await page.pane(1);
  await page.pane(2);
  await page.hear(voice, 'one two');
  await page.pane(1);
  await page.pane(0);
  await page.hear(voice, 'one two three');
  await page.hear(voice, 'one two three', true);
  await settle();
  assert.deepEqual(page.boxes(), ['one two three', '', '']);
});

scenario('the dock mounted again mid-sentence (the chat\'s journal arrived): the words are not written twice', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'one two');
  dock += 1;
  await page.update();
  assert.deepEqual(page.boxes(), ['one two', '', '']);
  await page.hear(voice, 'one two three');
  await page.hear(voice, 'one two three', true);
  assert.deepEqual(page.boxes(), ['one two three', '', '']);
});

scenario('the same chat selected again mid-sentence (the lane asks once more when its app connects): nothing changes', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'one two');
  await page.pane(0);
  await page.hear(voice, 'one two three', true);
  assert.deepEqual(page.boxes(), ['one two three', '', '']);
});

scenario('an edit mid-sentence: the next words follow it, and the ones before it are not written again', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'one two');
  await page.type('One, two');
  await page.hear(voice, 'one two three');
  assert.deepEqual(page.boxes(), ['One, two three', '', '']);
  await page.hear(voice, 'one two three four', true);
  assert.deepEqual(page.boxes(), ['One, two three four', '', '']);
});

// The final comes, and before the box has written it a key is pressed: both in one go, as the page has them then.
/** The final of 'voice-input:a' and, before the page has drawn it, the field changed to `text` with its caret there. */
const finalUnderAKey = (page: Awaited<ReturnType<typeof open>>, final: string, text: string, caret: number) => act(async () => {
  page.voice.callbacks.onText!('operator', final, true, { correlationKey: 'voice-input:a' });
  page.press(text, caret);
});
scenario('a key as the final comes: the words stand once, with the letter where it was typed', async (page) => {
  await page.hear(page.voice, 'the hall lamp');
  await finalUnderAKey(page, 'The hall lamp.', 'the hall lampX', 14);
  assert.equal(page.boxes()[0], 'the hall lampX');
  await page.hear(page.voice, 'and then', true, 'voice-input:b');
  assert.equal(page.boxes()[0], 'the hall lampX and then', 'the next sentence is whole');
});
scenario('a key as the final comes, inside the words: the same', async (page) => {
  await page.hear(page.voice, 'the hall lamp');
  await finalUnderAKey(page, 'the hall lamp', 'the Xhall lamp', 5);
  assert.equal(page.boxes()[0], 'the Xhall lamp');
});
scenario('a key as a final with more words comes: only the ones after those shown are added', async (page) => {
  await page.hear(page.voice, 'the hall');
  await finalUnderAKey(page, 'the hall lamp on', 'the hall, ', 10);
  assert.equal(page.boxes()[0], 'the hall, lamp on');
});
scenario('a key as the final comes, beside live words: they settle in their place, and the ones before them stand', async (page) => {
  await page.live(page.voice, 'one two', 'there for');
  await finalUnderAKey(page, 'One two. Therefore we go.', '1 two there for', 1);
  assert.equal(page.boxes()[0], '1 two Therefore we go.');
});
scenario('Send as the final comes: nothing of it is left in the box', async (page) => {
  await page.hear(page.voice, 'the hall lamp');
  await act(async () => {
    page.voice.callbacks.onText!('operator', 'the hall lamp', true, { correlationKey: 'voice-input:a' });
    page.enter();
  });
  await settle();
  assert.deepEqual([page.voice.sent, page.boxes()[0]], [['the hall lamp'], '']);
});

scenario('a sentence that never got its final keeps its words when the next one begins', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'left in the middle');
  await page.hear(voice, 'and a new one', false, 'voice-input:b');
  await page.hear(voice, 'and a new one', true, 'voice-input:b');
  assert.deepEqual(page.boxes(), ['left in the middle and a new one', '', '']);
});

// ── speech right after a send ───────────────────────────────────────────────
scenario('a new sentence right after a send, heard as one with the sent words: all of it, and only it', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'Send this, please.');
  await page.send();
  await page.hear(voice, 'Send this, please. Now look');
  assert.deepEqual(page.boxes(), ['Now look', '', '']);
  await page.hear(voice, 'Send this, please. Now look at at the tests.');
  // The engine's final folds a word said twice into one.
  await page.hear(voice, 'Send this, please. Now look at the tests.', true);
  assert.deepEqual(page.boxes(), ['Now look at the tests.', '', '']);
  await page.send();
  assert.deepEqual(voice.sent, ['Send this, please.', 'Now look at the tests.']);
  await page.hear(voice, 'And the next.', false, 'voice-input:b');
  assert.deepEqual(page.boxes(), ['And the next.', '', '']);
});

scenario('new words after a send, then another pane before the final: they stay in the pane they began in', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'sent words');
  await page.send();
  await page.hear(voice, 'sent words new');
  await page.pane(1);
  await page.hear(voice, 'sent words new ones');
  await page.hear(voice, 'sent words new ones', true);
  await settle();
  assert.deepEqual(page.boxes(), ['new ones', '', '']);
});

scenario('a send that is refused gives the words back, and the final does not add them a second time', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'try this');
  accepts = false; // the socket takes nothing and the route answers 404
  await page.send();
  await page.hear(voice, 'try this', true);
  assert.deepEqual(page.boxes(), ['try this', '', '']);
});

// ── another pane right after the last word ──────────────────────────────────
/** The clock, ahead by so much for the rest of the scenario. */
let ahead = 0;
const now = Date.now;
Date.now = () => now() + ahead;
test.afterEach(() => { ahead = 0; });
const later = (ms: number) => { ahead += ms; };
for (const [which, chats] of [['a chat the page listed', PANES], ['a chat started after the page opened', []]] as const) {
  scenario(`${which}: another pane while the last words are still being transcribed: they reach its box, once, and the mic moves`, async (page) => {
    const { voice } = page;
    await page.hear(voice, 'the first words');
    await page.state(voice, 'stopping');
    await page.pane(1);
    assert.deepEqual(voice.log, ['flush'], 'the words are heard out at once, not discarded, and not waited for until the turn would end');
    await page.hear(voice, 'the first words and the last');
    await page.hear(voice, 'the first words and the last', true);
    await page.flushed(voice);
    await settle();
    assert.deepEqual(page.boxes(), ['the first words and the last', '', '']);
    assert.notEqual(page.voice, voice, 'the voice is the new pane\'s');
    assert.equal(vm.isListening, true);
    await page.hear(page.voice, 'for the second pane', true, 'voice-input:b');
    assert.deepEqual(page.boxes(), ['the first words and the last', 'for the second pane', '']);
  }, chats);

  scenario(`${which}: another pane as the last word ends, before the detector hears the pause: the same`, async (page) => {
    const { voice } = page;
    await page.hear(voice, 'the last');
    await page.state(voice, 'speaking');
    await page.pane(1);
    assert.deepEqual(voice.log, [], 'still speaking, as far as anyone knows');
    later(400);
    await page.state(voice, 'stopping');
    assert.deepEqual(voice.log, ['flush']);
    await page.hear(voice, 'the last word', true);
    await page.flushed(voice);
    await settle();
    assert.deepEqual(page.boxes(), ['the last word', '', '']);
    assert.notEqual(page.voice, voice);
  }, chats);

  scenario(`${which}: another pane while still talking: the sentence ends where it began, with no flush`, async (page) => {
    const { voice } = page;
    await page.hear(voice, 'still');
    await page.state(voice, 'speaking');
    await page.pane(1);
    later(1000);
    await page.state(voice, 'stopping');
    assert.deepEqual(voice.log, [], 'a pause in a sentence that went on after the click ends nothing');
    await page.hear(voice, 'still talking', true);
    await settle();
    assert.deepEqual(page.boxes(), ['still talking', '', '']);
  }, chats);
}

scenario('the Dictate shortcut, then another pane: the last words reach their box, then the voice is off', async (page) => {
  await act(async () => { vm.stopListening(); vm.setVoiceMode('conversation'); });
  await act(async () => { vm.toggleComposerDictation(); });
  await settle();
  const { voice } = page;
  voice.log.length = 0;
  await page.hear(voice, 'the first words');
  await page.state(voice, 'stopping');
  const opened = sessions.length;
  await page.pane(1);
  assert.deepEqual(voice.log, ['flush']);
  await page.hear(voice, 'the first words and the last', true);
  await page.flushed(voice);
  await settle();
  assert.deepEqual(page.boxes(), ['the first words and the last', '', '']);
  assert.equal(vm.isListening, false);
  assert.equal(sessions.length, opened, 'the voice does not open in the other pane');
});

scenario('the Dictate shortcut tapped to finish, then another pane before the final: the words are kept', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'the first words');
  await page.state(voice, 'stopping');
  await act(async () => { vm.toggleComposerDictation(); });
  await page.pane(1);
  assert.deepEqual(voice.log, ['flush'], 'asked for once, and not discarded');
  await page.hear(voice, 'the first words and the last', true);
  await page.flushed(voice);
  await settle();
  assert.deepEqual(page.boxes(), ['the first words and the last', '', '']);
  assert.equal(vm.isListening, false);
});

scenario('voice turned off in a pause is a cancel: discarded, nothing flushed', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'the first words');
  await page.state(voice, 'stopping');
  await act(async () => { vm.stopListening(); });
  assert.deepEqual(voice.log, ['stop'], 'the session\'s own stop discards');
  assert.deepEqual(page.boxes(), ['the first words', '', '']);
});

// ── the same, in an open conversation and in Push to Talk ───────────────────
// Both send what they hear: the words belong to the session of the chat they began in, which must end them itself.
for (const [which, chats] of [['a chat the page listed', PANES], ['a chat started after the page opened', []]] as const) {
  scenario(`conversation, ${which}: another pane in a pause waits for the turn to end there, then the voice moves`, async (page) => {
    await page.mode('conversation');
    const { voice } = page;
    await page.hear(voice, 'the first words');
    await page.state(voice, 'stopping');
    await page.pane(1);
    assert.deepEqual(voice.log, [], 'neither discarded nor cut short: half a message would be sent');
    await page.hear(voice, 'the first words and the last', true);
    await settle();
    assert.notEqual(page.voice, voice);
    assert.equal(vm.isListening, true);
  }, chats);

  scenario(`push to talk, ${which}: another pane while holding: the release still sends it where it began`, async (page) => {
    await page.mode('push-to-talk');
    const { voice } = page;
    await page.key('keydown');
    await page.pane(1);
    assert.deepEqual(voice.log, []);
    await page.key('keyup');
    assert.deepEqual(voice.log, ['flush']);
    await page.hear(voice, 'held words', true);
    await page.flushed(voice);
    await settle();
    assert.notEqual(page.voice, voice);
    assert.equal(vm.isListening, true);
    assert.equal(sessions.length, 2, 'one voice, on the new pane');
    const next = page.voice;
    await page.key('keydown');
    await page.key('keyup');
    assert.deepEqual(next.log, ['flush'], 'a second hold is the new pane\'s');
  }, chats);

  scenario(`push to talk, ${which}: another pane right after the release: its words end where they began`, async (page) => {
    await page.mode('push-to-talk');
    const { voice } = page;
    await page.key('keydown');
    await page.key('keyup');
    await page.pane(1);
    assert.deepEqual(voice.log, ['flush']);
    await page.hear(voice, 'held words', true);
    await page.flushed(voice);
    await settle();
    assert.notEqual(page.voice, voice);
  }, chats);
}

scenario('push to talk: a hold cancelled after its pane was left is discarded', async (page) => {
  await page.mode('push-to-talk');
  const { voice } = page;
  await page.key('keydown');
  await page.pane(1);
  await page.key('blur');
  assert.ok(!voice.log.includes('flush'));
  assert.equal(voice.log[0], 'abortMic');
  await page.key('keyup');
  assert.ok(!voice.log.includes('flush'), 'and the key coming up later sends nothing');
});

scenario('push to talk: a typed send right after the release leaves the hold alone, and a second hold sends too', async (page) => {
  await page.mode('push-to-talk');
  const { voice } = page;
  await page.key('keydown');
  await page.key('keyup');
  await page.type('typed');
  await page.send();
  assert.deepEqual(voice.sent, ['typed']);
  assert.deepEqual(voice.log, ['flush']);
  await page.hear(voice, 'held words', true);
  await page.flushed(voice);
  await settle();
  assert.deepEqual(page.boxes(), ['', '', '']);
  await page.key('keydown');
  await page.key('keyup');
  assert.deepEqual(voice.log, ['flush', 'flush']);
});

// ── a hold begun while a finished dictation still waits for its line ────────
// Tapping a dictation finished turns the voice off once the engine has the last words. On a slow line that is late.
async function holdAfterDictation(page: Awaited<ReturnType<typeof open>>) {
  const { voice } = page;
  await page.hear(voice, 'the note', true);
  await act(async () => { vm.toggleComposerDictation(); });
  assert.deepEqual(voice.log, ['flush'], 'asked for its last words');
  const answer = voice.flushed!; // the hold's own release asks again
  await act(async () => { vm.setVoiceMode('push-to-talk'); });
  await page.key('keydown');
  voice.log.length = 0;
  return { voice, late: () => act(async () => { answer(); }) };
}

scenario('push to talk right after a dictation, on a slow line: the hold goes on, and its words are sent', async (page) => {
  const { voice, late } = await holdAfterDictation(page);
  await late();
  await settle();
  assert.equal(vm.isListening, true, 'the hold is still being held');
  assert.deepEqual(voice.log, [], 'nothing discarded, nothing stopped');
  await page.key('keyup');
  assert.deepEqual(voice.log, ['flush'], 'released: sent, as any hold');
  await page.hear(voice, 'held words', true, 'voice-input:b');
  await page.flushed(voice);
  await settle();
  assert.equal(vm.isListening, true, 'and the voice stays, as after any hold');
  assert.deepEqual(voice.log, ['flush']);
  assert.deepEqual(page.boxes(), ['the note', '', ''], 'the held words went to the chat, the note stayed');
  await page.key('keydown');
  await page.key('keyup');
  assert.deepEqual(voice.log, ['flush', 'flush'], 'the next hold works too');
});

scenario('push to talk right after a dictation: let go before the slow line answers, it is sent, and the late answer stops nothing', async (page) => {
  const { voice, late } = await holdAfterDictation(page);
  await page.key('keyup');
  assert.deepEqual(voice.log, ['flush']);
  await late();
  await settle();
  assert.deepEqual(voice.log, ['flush']);
  assert.equal(vm.isListening, true);
});

for (const [when, first] of [['before', false], ['after', true]] as const) {
  scenario(`push to talk right after a dictation: cancelled ${when} the slow line answers, it is discarded and the voice goes off`, async (page) => {
    const { voice, late } = await holdAfterDictation(page);
    if (first) await late();
    await page.key('blur');
    if (!first) await late();
    await settle();
    assert.ok(!voice.log.includes('flush'), 'nothing sent');
    assert.equal(voice.log[0], 'abortMic');
    assert.equal(voice.log.at(-1), 'stop');
    assert.equal(vm.isListening, false, 'the dictation was finished: the voice goes off, as without a hold');
  });
}

// The same with Push to Talk as the chosen mode and the dictation started by its shortcut: the mode is still dictation
// until the last words are in.
async function holdAfterShortcut(page: Awaited<ReturnType<typeof open>>, voiceOn: boolean) {
  await page.mode('push-to-talk');
  if (!voiceOn) await act(async () => { vm.stopListening(); });
  await act(async () => { vm.toggleComposerDictation(); });
  await settle();
  const { voice } = page;
  await page.hear(voice, 'the last');
  voice.log.length = 0;
  await act(async () => { vm.toggleComposerDictation(); });
  assert.deepEqual(voice.log, ['flush']);
  const answer = voice.flushed!;
  return { voice, late: async () => {
    await page.hear(voice, 'the last words', true);
    await act(async () => { answer(); });
    await settle();
  } };
}

for (const voiceOn of [false, true]) {
  const was = `the voice ${voiceOn ? 'on' : 'off'} before`;
  for (const by of ['the ring', 'Space']) {
    const down = (page: Awaited<ReturnType<typeof open>>) => (by === 'Space' ? page.key('keydown') : page.pressRing());
    const up = (page: Awaited<ReturnType<typeof open>>) => (by === 'Space' ? page.key('keyup') : page.letGo());
    scenario(`the Dictate shortcut in push to talk, ${was}: a hold of ${by} right after waits for the last words, then is heard`, async (page) => {
      const { voice, late } = await holdAfterShortcut(page, voiceOn);
      await down(page);
      assert.equal(page.ring()['data-state'], 'arming', 'as any hold whose line is opening');
      await late();
      assert.deepEqual(page.boxes(), ['the last words', '', ''], 'the dictation is in its box');
      assert.equal(vm.voiceMode, 'push-to-talk');
      assert.equal(page.ring()['data-state'], 'transmitting');
      assert.equal(page.voice, voice);
      assert.ok(!voice.log.includes('stop'), voice.log.join(' '));
      voice.log.length = 0;
      await up(page);
      assert.deepEqual(voice.log, ['flush'], 'let go: sent');
      await page.hear(voice, 'held words', true, 'voice-input:b');
      await page.flushed(voice);
      await settle();
      assert.deepEqual(page.boxes(), ['the last words', '', ''], 'the held words went to the chat');
      assert.equal(vm.isListening, true, 'the voice stays, as after any hold');
    });

    scenario(`the Dictate shortcut in push to talk, ${was}: a hold of ${by} let go too early sends nothing and mutes nothing`, async (page) => {
      const { voice, late } = await holdAfterShortcut(page, voiceOn);
      await down(page);
      await up(page);
      await late();
      assert.deepEqual(voice.log.filter((entry) => entry === 'flush'), ['flush'], 'only the dictation\'s own');
      assert.deepEqual(page.boxes(), ['the last words', '', '']);
      assert.equal(vm.micMuted, false);
      assert.equal(vm.voiceMode, 'push-to-talk');
      assert.equal(vm.isListening, voiceOn, 'the voice is as it was before the dictation');
    });
  }

  scenario(`the Dictate shortcut in push to talk, ${was}: a hold cancelled after the last words came is discarded`, async (page) => {
    const { voice, late } = await holdAfterShortcut(page, voiceOn);
    await page.key('keydown');
    await late();
    voice.log.length = 0;
    await page.key('blur');
    assert.deepEqual(voice.log, voiceOn ? ['abortMic'] : ['abortMic', 'stop']);
    assert.equal(vm.isListening, voiceOn);
  });

  scenario(`the Dictate shortcut in push to talk, ${was}: another pane while the hold waits: nothing is held there`, async (page) => {
    const { voice, late } = await holdAfterShortcut(page, voiceOn);
    await page.key('keydown');
    await page.pane(1);
    await late();
    assert.deepEqual(page.boxes(), ['the last words', '', '']);
    await page.key('keyup');
    assert.deepEqual(voice.log.filter((entry) => entry === 'flush'), ['flush']);
    assert.ok(sessions.every((session) => session === voice || !session.log.includes('flush')), 'and nothing is sent there');
  });
}

// ── a stretch that wasn't heard ─────────────────────────────────────────────
for (const mode of ['conversation', 'push-to-talk'] as const) {
  scenario(`${mode}: part of it wasn't heard: the rest waits in the message box, said once, and is sent once`, async (page) => {
    await page.mode(mode);
    const { voice } = page;
    if (mode === 'push-to-talk') { await page.key('keydown'); await page.key('keyup'); }
    await page.hear(voice, 'what was heard', true);
    await page.unheard(voice, 'what was heard');
    await settle();
    assert.deepEqual(page.boxes(), ['what was heard', '', '']);
    assert.deepEqual(page.rows(), [], 'no row says it is on its way');
    assert.equal(vm.error, UNHEARD);
    assert.deepEqual(voice.sent, [], 'nothing goes by itself');
    await page.send();
    assert.deepEqual(voice.sent, ['what was heard']);
    assert.deepEqual(page.boxes(), ['', '', '']);
    await page.pane(1);
    await page.pane(0);
    assert.deepEqual(page.boxes(), ['', '', ''], 'sent words do not come back');
    assert.notEqual(vm.error, UNHEARD, 'nor does the reason');
  });

  scenario(`${mode}: part of it wasn't heard, with another pane in front: the words are in the box of the pane it began in`, async (page) => {
    await page.mode(mode);
    const { voice } = page;
    if (mode === 'push-to-talk') await page.key('keydown');
    else await page.hear(voice, 'what was');
    await page.pane(1);
    if (mode === 'push-to-talk') await page.key('keyup');
    await page.hear(voice, 'what was heard', true);
    await settle();
    assert.notEqual(page.voice, voice);
    await page.unheard(page.voice, 'what was heard'); // the door's next socket brings it
    await settle();
    assert.deepEqual(page.boxes(), ['what was heard', '', '']);
    assert.notEqual(vm.error, UNHEARD, 'and it is said there, not here');
    await page.pane(0);
    assert.equal(vm.error, UNHEARD);
  });
}

scenario('dictation: part of it wasn\'t heard: its words stay as they are, and it is said', async (page) => {
  const { voice } = page;
  await page.hear(voice, 'what was heard');
  await page.hear(voice, 'what was heard', true);
  await page.unheard(voice, '');
  await settle();
  assert.deepEqual(page.boxes(), ['what was heard', '', '']);
  assert.equal(vm.error, UNHEARD);
  await page.send();
  await page.pane(1);
  assert.deepEqual(page.boxes(), ['', '', '']);
});

scenario('the Dictate shortcut: part of it wasn\'t heard: the same', async (page) => {
  await act(async () => { vm.stopListening(); vm.setVoiceMode('conversation'); });
  await act(async () => { vm.toggleComposerDictation(); });
  await settle();
  const { voice } = page;
  await page.hear(voice, 'what was heard');
  await act(async () => { vm.toggleComposerDictation(); });
  await page.hear(voice, 'what was heard', true);
  await page.unheard(voice, '');
  await page.flushed(voice);
  await settle();
  assert.deepEqual(page.boxes(), ['what was heard', '', '']);
  assert.equal(vm.error, UNHEARD);
});

// ── live words: the light end of the phrase being spoken ────────────────────
const LATER = 1500; // after the last key: live words wait while the user types

scenario('live words: the phrase grows in the box, its end light, and the pause settles it in place', async (page) => {
  const { voice } = page;
  await page.live(voice, '', 'what is');
  assert.deepEqual([page.boxes()[0], page.light()], ['what is', 'what is']);
  await page.live(voice, '', 'what is a mew tex');
  assert.deepEqual([page.boxes()[0], page.light()], ['what is a mew tex', 'what is a mew tex']);
  await page.live(voice, 'what is a mutex', '');
  assert.deepEqual([page.boxes()[0], page.light()], ['what is a mutex', '']);
  await page.live(voice, 'what is a mutex', 'and a');
  assert.deepEqual([page.boxes()[0], page.light()], ['what is a mutex and a', 'and a']);
  await page.live(voice, 'what is a mutex and a', '');
  assert.deepEqual([page.boxes()[0], page.light()], ['what is a mutex and a', ''], 'the same words, no longer light');
  await page.hear(voice, 'what is a mutex and a lock.', true);
  assert.deepEqual([page.boxes()[0], page.light()], ['what is a mutex and a lock.', '']);
});

// What was in the box when Send was pressed is what was sent; the pause hears it again, in as many words as it likes.
for (const [seen, settled, left] of [
  ['hello there', 'Hello there.', ''],
  ['hello there how', 'Hello there, how are you?', 'are you?'],
  ['there for', 'Therefore, we go.', 'we go.'], // fewer words
  ['therefore', 'There for us.', 'us.'], // more words
  ['a note for the par', 'A note for the parser, please.', 'please.'], // the last word was not finished
  ['what is a mew', 'What is a mutex and a lock', 'and a lock'],
  ['it costs twenty five', 'It costs 25 today', 'today'],
  ['hello there thank you', 'Hello there.', ''], // words that were none
  ['no no', 'No no no, wait', 'no, wait'],
] as const) {
  scenario(`live words, sent: "${seen}" settles as "${settled}": ${left ? `only "${left}" is left` : 'nothing comes back'}`, async (page) => {
    const { voice } = page;
    await page.live(voice, 'First.', '');
    await page.live(voice, 'First.', seen);
    await page.send();
    assert.deepEqual(voice.sent, [`First. ${seen}`], 'what the box showed');
    assert.deepEqual([page.boxes()[0], page.light()], ['', '']);
    await page.live(voice, 'First.', `${seen} and`);
    assert.equal(page.boxes()[0], '', 'the rest of that phrase waits for its pause');
    await page.live(voice, `First. ${settled}`, '');
    assert.equal(page.boxes()[0], left);
    await page.live(voice, `First. ${settled}`, 'then more');
    assert.deepEqual([page.boxes()[0], page.light()], [`${left} then more`.trim(), 'then more'], 'the next phrase is live again');
    await page.hear(voice, `First. ${settled} Then more.`, true);
    assert.equal(page.boxes()[0], `${left} Then more.`.trim());
    await page.hear(voice, 'next one', true, 'voice-input:b');
    assert.equal(page.boxes()[0], `${left} Then more. next one`.trim());
  });
}

scenario('live words, sent: the final comes with no settled partial before it', async (page) => {
  const { voice } = page;
  await page.live(voice, 'One one two.', 'there for');
  await page.send();
  await page.hear(voice, 'One two. Therefore we go.', true); // the final folds a word said twice
  assert.deepEqual([voice.sent, page.boxes()[0]], [['One one two. there for'], 'we go.']);
});

scenario('live words, sent: a phrase that was no words at all takes none of the next one', async (page) => {
  const { voice } = page;
  await page.live(voice, '', 'thank you');
  await page.send();
  await page.live(voice, '', '');
  await page.live(voice, '', 'now look at');
  await page.hear(voice, 'Now look at this.', true);
  assert.deepEqual([voice.sent, page.boxes()[0]], [['thank you'], 'Now look at this.']);
});

scenario('live words, a send that is refused gives them back, and the settled ones are not added', async (page) => {
  const { voice } = page;
  await page.live(voice, '', 'try this');
  accepts = false;
  await page.send();
  await page.hear(voice, 'Try this.', true);
  assert.equal(page.boxes()[0], 'try this');
});

scenario('live words that were none go away, and the words they replaced come back', async (page) => {
  const { voice } = page;
  await page.type('keep THIS here');
  later(LATER);
  await page.select(5, 9);
  await page.live(voice, '', 'uh');
  assert.equal(page.boxes()[0], 'keep uh here');
  await page.live(voice, '', '');
  assert.deepEqual([page.boxes()[0], page.light()], ['keep THIS here', '']);
  await page.live(voice, '', 'uh', 'voice-input:b');
  await page.hear(voice, '', true, 'voice-input:b');
  assert.deepEqual([page.boxes()[0], page.light()], ['keep THIS here', '']);
});

scenario('live words, an edit after the light words: both stand, and the pause settles the words in their place', async (page) => {
  const { voice } = page;
  await page.live(voice, 'One two.', 'there for');
  await page.edit('One two. there for, ok', 22);
  assert.equal(page.light(), 'there for');
  await page.live(voice, 'One two.', 'there for we');
  assert.equal(page.boxes()[0], 'One two. there for, ok', 'nothing is written while the user types');
  await page.live(voice, 'One two. Therefore', '');
  assert.deepEqual([page.boxes()[0], page.light()], ['One two. Therefore, ok', '']);
  await page.hear(voice, 'One two. Therefore we go', true);
  assert.equal(page.boxes()[0], 'One two. Therefore, ok we go', 'the next words are at the caret, as after any edit');
});

scenario('live words, an edit before them: it stands, and they settle behind it', async (page) => {
  const { voice } = page;
  await page.live(voice, 'one two', 'there for');
  await page.edit('1 two there for', 1);
  later(LATER);
  await page.live(voice, 'one two', 'therefore we');
  assert.deepEqual([page.boxes()[0], page.light()], ['1 two therefore we', 'therefore we']);
  await page.hear(voice, 'One two. Therefore we go.', true);
  assert.equal(page.boxes()[0], '1 two Therefore we go.');
});

scenario('live words, an edit in them: they stand as edited, and only what was said after them is added', async (page) => {
  const { voice } = page;
  await page.live(voice, 'one', 'there for');
  await page.edit('one There for', 5);
  assert.equal(page.light(), '');
  await page.live(voice, 'one', 'there for us all');
  await page.live(voice, 'one therefore us', '');
  assert.equal(page.boxes()[0], 'one There us for', 'at the caret, as after any edit, and never inside the word');
});

scenario('live words, the caret moved while they grow: it stays where it was put, and no word is lost', async (page) => {
  const { voice } = page;
  const doc = scope.document as { activeElement: unknown };
  try {
    await page.live(voice, '', 'one two');
    doc.activeElement = page.field();
    page.field().setSelectionRange(3, 3);
    await page.live(voice, '', 'one two three');
    assert.deepEqual([page.boxes()[0], page.field().selectionStart], ['one two three', 3]);
    await page.live(voice, '', 'one two three four');
    await page.hear(voice, 'one two three four', true);
    assert.deepEqual([page.boxes()[0], page.field().selectionStart, page.field().selectionEnd], ['one two three four', 3, 3]);
  } finally { doc.activeElement = null; }
});

scenario('live words never take the focus back; the settled ones do, as before', async (page) => {
  const { voice } = page;
  let focused = 0;
  await page.live(voice, '', 'one');
  page.field().focus = () => { focused += 1; };
  await page.live(voice, '', 'one two');
  assert.equal(focused, 0);
  await page.live(voice, 'one two', '');
  await page.live(voice, 'one two', 'three');
  await page.hear(voice, 'one two three', true);
  assert.ok(focused > 0);
});

for (const [what, guess, settled] of [['more words', 'there for', 'therefore we go'], ['fewer', 'a mew tex', 'a mutex'], ['none', 'uh', '']] as const) {
  scenario(`live words, another pane mid-phrase, settled as ${what}: the settled words, once, in the box they began in`, async (page) => {
    const { voice } = page;
    await page.live(voice, 'One.', guess);
    await page.pane(1);
    assert.equal(page.boxes()[0], `One. ${guess}`);
    await page.live(voice, 'One.', `${guess} and`);
    assert.equal(page.boxes()[0], `One. ${guess}`, 'a guess is never added to a box that was left');
    const whole = `One. ${settled}`.trim();
    await page.live(voice, whole, '');
    assert.deepEqual(page.boxes(), [whole, '', '']);
    await page.hear(voice, `${whole} The end.`, true);
    await settle();
    assert.deepEqual(page.boxes(), [`${whole} The end.`, '', '']);
  });
}

scenario('live words sent, then another pane: what was said after them reaches their own box', async (page) => {
  const { voice } = page;
  await page.live(voice, '', 'there for');
  await page.send();
  await page.pane(1);
  await page.hear(voice, 'Therefore we go.', true);
  await settle();
  assert.deepEqual([voice.sent, page.boxes()], [['there for'], ['we go.', '', '']]);
});

scenario('live words, the dock mounted again mid-phrase: settled once', async (page) => {
  const { voice } = page;
  await page.live(voice, 'one', 'too');
  dock += 1;
  await page.update();
  await page.live(voice, 'one two', '');
  await page.hear(voice, 'one two three', true);
  assert.deepEqual(page.boxes(), ['one two three', '', '']);
});

scenario('live words, another speaking mode chosen mid-phrase: the sentence ends in the box, then the mode changes', async (page) => {
  const { voice } = page;
  await page.live(voice, 'one', 'there for');
  await act(async () => { vm.setVoiceMode('conversation'); });
  await settle();
  assert.deepEqual([page.boxes()[0], page.light()], ['one there for', 'there for']);
  await page.live(voice, 'one', 'therefore we');
  await page.hear(voice, 'one therefore we go', true);
  await settle();
  assert.deepEqual([page.boxes()[0], page.light(), page.rows(), vm.voiceMode], ['one therefore we go', '', [], 'conversation']);
});

scenario('a final equal to the last words leaves no old caret behind for the next key', async (page) => {
  const { voice } = page;
  await page.live(voice, '', 'one two');
  await page.live(voice, 'one two', '');
  await page.hear(voice, 'one two', true);
  await page.edit('one two!', 8);
  assert.equal(page.field().selectionStart, 8);
});

scenario('live words, the microphone muted mid-phrase and opened again: the phrase goes on in its place', async (page) => {
  const { voice } = page;
  await page.live(voice, 'one', 'there for');
  await act(async () => { vm.toggleMicMuted(); });
  await settle();
  assert.deepEqual([page.boxes()[0], page.light()], ['one there for', 'there for']);
  await act(async () => { vm.toggleMicMuted(); });
  await page.hear(voice, 'one therefore we go', true);
  assert.equal(page.boxes()[0], 'one therefore we go');
});

scenario('live words, sent while muted: they are not written again when the microphone opens', async (page) => {
  const { voice } = page;
  await page.live(voice, 'one', 'there for');
  await act(async () => { vm.toggleMicMuted(); });
  await page.send();
  await act(async () => { vm.toggleMicMuted(); });
  await page.live(voice, 'one', 'therefore we');
  await page.hear(voice, 'one therefore we go', true);
  assert.deepEqual([voice.sent, page.boxes()[0]], [['one there for'], 'we go']);
});

scenario('live words, voice turned off mid-phrase: they stand as they were, and the next dictation begins after them', async (page) => {
  const { voice } = page;
  await page.live(voice, 'one', 'two');
  await act(async () => { vm.stopListening(); });
  await settle();
  assert.deepEqual([page.boxes()[0], page.light()], ['one two', '']);
  await act(async () => { await vm.startListening(); });
  await settle();
  await page.live(page.voice, '', 'three', 'voice-input:b');
  assert.equal(page.boxes()[0], 'one two three');
});

// ── the voice goes off in the redraw that brings the final ──────────────────
/** The final and the end of the voice in one go, then the next dictation. */
async function finishAtOnce(page: Awaited<ReturnType<typeof open>>, final: string) {
  await act(async () => {
    page.voice.callbacks.onText!('operator', final, true, { correlationKey: 'voice-input:a' });
    vm.stopListening();
  });
  await settle();
  const finished = page.boxes()[0];
  assert.equal(page.light(), '');
  await act(async () => { await vm.startListening(); });
  await settle();
  assert.equal(page.boxes()[0], finished, 'the next dictation writes nothing of it again');
  return finished;
}
scenario('finished: the last words are in the box at once, and do not come back with the next dictation', async (page) => {
  await page.hear(page.voice, 'the first words');
  assert.equal(await finishAtOnce(page, 'the first words and the last'), 'the first words and the last');
});
scenario('finished mid-phrase: a final that differs from the light words takes their place', async (page) => {
  await page.live(page.voice, 'one', 'there for');
  assert.equal(await finishAtOnce(page, 'One. Therefore we go.'), 'One. Therefore we go.');
});
scenario('finished after an edit: the edit stands', async (page) => {
  await page.hear(page.voice, 'one two');
  await page.type('One, TWO!');
  assert.equal(await finishAtOnce(page, 'one two'), 'One, TWO!');
});
scenario('finished after an edit of the light words: the edit stands, and only what was said after it is added', async (page) => {
  await page.live(page.voice, 'one', 'there for');
  await page.type('One, THERE for');
  assert.equal(await finishAtOnce(page, 'one therefore we go'), 'One, THERE for we go');
});
scenario('finished right after a send mid-phrase: what was said after it stays in the box', async (page) => {
  await page.live(page.voice, '', 'there for');
  await page.send();
  assert.equal(await finishAtOnce(page, 'Therefore we go.'), 'we go.');
});

test('what follows the words taken is found however the same words were heard', () => {
  const after = (seen: string, whole: string) => wordsAfterSeen(whole, seen);
  assert.equal(after('', 'One two.'), 'One two.');
  assert.equal(after('one two', ''), '');
  assert.equal(after('there how', 'hello there how are you'), 'are you', 'the beginning was missed at first');
  assert.equal(after('a hundred and twenty five', '125 people'), 'people');
  assert.equal(after("it's over", 'Its over, go on'), 'go on');
  assert.equal(after('det är för', 'Det är därför vi går'), 'vi går');
  const long = Array.from({ length: 300 }, (_, n) => `word${'abcdefghij'[n % 10]}${'klmnopq'[n % 7]}`).join(' ');
  const began = performance.now();
  assert.equal(after(long, `${long} and the end`), 'and the end');
  assert.ok(performance.now() - began < 500, 'a long phrase is cheap');
});
