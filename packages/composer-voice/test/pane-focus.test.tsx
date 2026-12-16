// Focusing the other pane of a split must not remount either transcript. ChatFloorPane drew the focused pane's chat as
// LivePane and every other pane's as WatchedPane: two component types, so a focus change unmounted both transcripts and
// mounted them again (9,400 component renders for two clicks, a 330 ms frame in
// WebKit), and the reader's scroll, folds and selection went with them. Both data sources also restarted empty: the
// lane names a newly focused chat before its items come, and the pane that lost focus opens its watch feed again.
// ChatPane is one component for both; the transcript keeps its scroll element, its place and its rows through
// live > watched > live, while the watch feed hands over to the lane.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '@elmo/transcript/orca-transcript.ts';
import type { FloorViewModel } from '../src/ChatFloor.tsx';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const store = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
scope.IS_REACT_ACT_ENVIRONMENT = true;
scope.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
scope.sessionStorage = scope.localStorage;
scope.window = globalThis;
scope.location ??= { origin: 'http://127.0.0.1:8848', href: 'http://127.0.0.1:8848/', search: '' };
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
scope.cancelAnimationFrame ??= (id: number) => clearTimeout(id);
scope.addEventListener ??= () => {};
scope.removeEventListener ??= () => {};
scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontSize: '16px' });
scope.document = { documentElement: { dataset: {}, style: { setProperty() {} } }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  visibilityState: 'visible', activeElement: null, body: null, addEventListener() {}, removeEventListener() {} };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', clipboard: { writeText: async () => {} } }, configurable: true });
const { ChatPane } = await import('../src/ChatFloor.tsx');
const { orcaChatEndpoint } = await import('../lift/src/viewmodels/useSwitchBoardVM.ts');

const CHAT = 'codex_11111111_2222_3333_4444_555555555555';
const EP = orcaChatEndpoint(CHAT);
const ITEMS: ItemView[] = [
  { itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'Is the build green?', turnItemId: 't1' },
  { itemId: 't1', sequence: 2, kind: 'turn', turnItemId: null, turn: { state: 'completed', outcome: 'success' } },
  { itemId: 'a1', sequence: 3, kind: 'message', role: 'assistant', text: 'The tests pass.', turnItemId: 't1' },
] as ItemView[];
const AGENT = { endpoint: EP, agentId: CHAT, label: 'Codex', profile: { id: CHAT, label: 'Codex', monogram: 'Co', capabilities: ['text'] } };

// The watch feed's streams (openEventStream is a plain EventSource outside a page).
class FakeStream {
  static open: FakeStream[] = [];
  readyState = 1;
  onmessage: ((message: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeStream.open.push(this); }
  addEventListener() {}
  removeEventListener() {}
  close() { this.closed = true; this.readyState = 2; }
  send(frame: object) { act(() => this.onmessage?.({ data: JSON.stringify(frame) })); }
}
(globalThis as Record<string, unknown>).EventSource = Object.assign(FakeStream, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;

// The transcript's scroll element: counted, so a remount shows; its scroll listener kept, so the reader can scroll up.
const sections: { scrollTop: number; scrollHeight: number; clientHeight: number; onScroll?: () => void }[] = [];
const createNodeMock = (element: { type: unknown }) => {
  if (element.type !== 'section') return { parentElement: sections.at(-1) ?? null, querySelector: () => null, querySelectorAll: () => [] };
  const section = {
    scrollTop: 0, scrollHeight: 2000, clientHeight: 800, onScroll: undefined as undefined | (() => void),
    addEventListener(type: string, listener: () => void) { if (type === 'scroll') section.onScroll = listener; },
    removeEventListener() {}, scrollTo() {}, querySelector: () => null, querySelectorAll: () => [], parentElement: null,
  };
  sections.push(section);
  return section;
};

const noop = () => {};
function vmWith(lane: readonly ItemView[]): FloorViewModel {
  return {
    selectedOrcaChatId: CHAT, selectedView: AGENT, agentViews: [AGENT],
    selectedOrcaItems: lane, selectedTranscript: lane.length ? orcaTranscript(lane, EP, { working: false, seenAt: new Map() }) : [],
    conversationKey: `${EP}::${CHAT}`, runtime: { notices: [], progress: null, subagents: [] }, missionsForSelected: [],
    pendingConsent: null, freshSessionId: null, hasEarlierTranscript: false, loadEarlierTranscript: noop, loadingEarlierTranscript: false,
    resendUnwitnessedTurn: noop, dismissUnwitnessedTurn: noop, speechPlaybackByTurn: {}, playMessageSpeech: noop, pauseMessageSpeech: noop,
    resumeMessageSpeech: noop, skipMessageSpeech: noop, selectedRowHolding: new Map(), selectedDeviceNotices: [], setSelectedDraft: noop,
    selectedQueue: { queuedMessages: [], queuePause: null, nextQueuedMessageId: null }, steerTarget: false, sendQueued: noop, deleteQueued: noop,
    resumeQueue: noop, markAlternateSend: noop, stoppingTurn: false, readSelectedDraft: () => ({ value: '', attachments: [] }),
    heardRowsFor: () => [], forgetHeard: noop, sendHeard: async () => {}, discardHeard: async () => {},
  } as unknown as FloorViewModel;
}

const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('');

test('focus moving away and back keeps the transcript mounted, the reader where they were, and the rows drawn', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  const draw = (live: boolean, vm: FloorViewModel) => act(() => {
    const pane = <ChatPane vm={vm} sessionId={CHAT} chat={undefined} live={live} liveAgent={live ? AGENT as never : undefined} />;
    if (renderer) renderer.update(pane);
    else renderer = TestRenderer.create(pane, { createNodeMock });
  });
  const drawn = () => textOf(renderer.root);

  try {
    draw(true, vmWith(ITEMS));
    assert.equal(sections.length, 1);
    assert.match(drawn(), /The tests pass\./);
    assert.equal(FakeStream.open.length, 0, 'a live pane reads the lane, not a watch feed');
    // The reader scrolls up.
    const viewport = sections[0];
    viewport.scrollTop = 300;
    viewport.onScroll?.();

    // Focus moves to the other pane: this one is watched. Its feed opens; until the snapshot it keeps the rows it drew.
    draw(false, vmWith([]));
    assert.equal(FakeStream.open.length, 1);
    const feed = FakeStream.open[0];
    assert.match(feed.url, new RegExp(`/api/chats/${CHAT}/watch$`));
    assert.match(drawn(), /The tests pass\./, 'no empty transcript while the watch feed opens');
    feed.send({ event: 'watch_snapshot', sessionId: CHAT, items: ITEMS, working: false });
    assert.match(drawn(), /The tests pass\./);

    // Focus comes back: the lane names the chat before its items come; the watch feed keeps drawing until they do.
    draw(true, vmWith([]));
    assert.equal(feed.closed, false, 'the watch feed stays while the lane catches up');
    assert.match(drawn(), /The tests pass\./, 'no empty transcript while the lane catches up');
    draw(true, vmWith(ITEMS));
    assert.equal(feed.closed, true, 'the lane has the chat: the watch feed closes');
    assert.match(drawn(), /The tests pass\./);

    assert.equal(sections.length, 1, `the transcript mounted ${sections.length} times across live > watched > live`);
    assert.equal(viewport.scrollTop, 300, 'the reader stays where they scrolled to');
  } finally {
    act(() => renderer?.unmount());
  }
});

test('a pane live from the start never opens a watch feed, even while its lane is empty (a new chat)', () => {
  FakeStream.open.length = 0;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<ChatPane vm={vmWith([])} sessionId={CHAT} chat={undefined} live liveAgent={AGENT as never} />, { createNodeMock }); });
  assert.equal(FakeStream.open.length, 0);
  act(() => renderer.unmount());
});

test('a pane taking focus on an empty chat hands over to the lane once its watch feed says the chat is empty', () => {
  FakeStream.open.length = 0;
  let renderer!: TestRenderer.ReactTestRenderer;
  const pane = (live: boolean) => <ChatPane vm={vmWith([])} sessionId={CHAT} chat={undefined} live={live} liveAgent={live ? AGENT as never : undefined} />;
  try {
    act(() => { renderer = TestRenderer.create(pane(false), { createNodeMock }); });
    const feed = FakeStream.open[0];
    act(() => renderer.update(pane(true)));
    assert.equal(feed.closed, false, 'the lane has nothing yet: the watch feed stays');
    feed.send({ event: 'watch_snapshot', sessionId: CHAT, items: [], working: false });
    assert.equal(feed.closed, true, 'the chat is empty: the lane alone, as a pane live from the start');
  } finally {
    act(() => renderer?.unmount());
  }
});

// Drawing again only for the pane's own reasons: the window's view model commits several times as focus moves, and Orca's
// live streams carry every chat's frames; neither may draw a pane's rows when nothing of its own changed. The rows read
// `speechPlaybackByTurn` once each as they draw, so a counting proxy says whether they drew.
test('a pane draws its rows again for its own chat, not for a new view model or another chat\'s frame', async () => {
  const { OrcaLiveContext } = await import('@elmo/orca-client/orca-live.ts');
  FakeStream.open.length = 0;
  let reads = 0;
  const playback = new Proxy({}, { get: (_target, key) => { if (typeof key === 'string') reads += 1; return undefined; } });
  const base = vmWith(ITEMS);
  const vmFor = (extra: Partial<FloorViewModel> = {}) => ({ ...base, speechPlaybackByTurn: playback, ...extra }) as FloorViewModel;
  const live = (journals: Record<string, unknown>) => ({ statuses: new Map(), crew: {}, childWork: {}, journals });
  const draw = (vm: FloorViewModel, streams: ReturnType<typeof live>) => (
    <OrcaLiveContext.Provider value={streams as never}>
      <ChatPane vm={vm} sessionId={CHAT} chat={undefined} live liveAgent={AGENT as never} />
    </OrcaLiveContext.Provider>
  );
  let renderer!: TestRenderer.ReactTestRenderer;
  const streams = live({});
  try {
    act(() => { renderer = TestRenderer.create(draw(vmFor(), streams), { createNodeMock }); });
    assert.ok(reads > 0, 'the rows drew');
    let before = reads;
    act(() => renderer.update(draw(vmFor(), streams)));
    assert.equal(reads, before, 'a new view model with the same values: no row drew');
    act(() => renderer.update(draw(vmFor(), live({ other_chat: { cursor: { epoch: 'e1' } } }))));
    assert.equal(reads, before, 'a frame about another chat: no row drew');
    before = reads;
    act(() => renderer.update(draw(vmFor(), live({ other_chat: { cursor: { epoch: 'e1' } }, [CHAT]: { cursor: { epoch: 'e2' } } }))));
    assert.ok(reads > before, 'a frame about this chat: the rows drew');
  } finally {
    act(() => renderer?.unmount());
  }
});
