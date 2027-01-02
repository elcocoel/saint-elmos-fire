// While an app connects, what is drawn for its chats is true: the empty transcript says when the chat opens, "Send the
// first message…" only where the chat is known to be empty, and a tab without its name yet carries the app's, not an id.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { FloorViewModel } from '../src/ChatFloor.tsx';
import { fakeViewFeed } from '../../ui/test/view-feed.fixture';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const scope = globalThis as Record<string, unknown>;
scope.IS_REACT_ACT_ENVIRONMENT = true;
scope.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
scope.sessionStorage = scope.localStorage;
scope.window = globalThis;
scope.location ??= { origin: 'http://127.0.0.1:8848', href: 'http://127.0.0.1:8848/', search: '' };
const viewFeed = fakeViewFeed(scope);
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
scope.cancelAnimationFrame ??= (id: number) => clearTimeout(id);
scope.addEventListener ??= () => {};
scope.removeEventListener ??= () => {};
scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontSize: '16px' });
scope.document = { documentElement: { dataset: {}, style: { setProperty() {} } }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  visibilityState: 'visible', activeElement: null, body: null, addEventListener() {}, removeEventListener() {} };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', clipboard: { writeText: async () => {} } }, configurable: true });

const home = (id: string, name: string, state: string) => ({ id, name, agent: id, state, reason: '' });
let homes = [home('orca', 'Orca', 'reconnecting'), home('hermes', 'Hermes', 'starting')];
globalThis.fetch = (async (url: string) => (url === '/api/homes'
  ? new Response(JSON.stringify({ homes }), { status: 200, headers: { 'content-type': 'application/json' } })
  : new Response('{}', { status: 404 }))) as typeof fetch;

// The watch feed's streams (openEventStream is a plain EventSource outside a page).
const feeds: FakeStream[] = [];
class FakeStream {
  readyState = 1;
  onmessage: ((message: { data: string }) => void) | null = null;
  constructor() { feeds.push(this); }
  addEventListener() {}
  removeEventListener() {}
  close() {}
}
scope.EventSource = Object.assign(FakeStream, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });

const { ChatPane } = await import('../src/ChatFloor.tsx');
const { chatPaneTab } = await import('../src/ChatTabGroup.tsx');

const ORCA_CHAT = 'codex_11111111_2222_3333_4444_555555555555';
const HERMES_CHAT = 'hermes~s-1';
const FIRST = /No messages yet/;
const noop = () => {};

function vm(selected: string | null): FloorViewModel {
  return {
    selectedOrcaChatId: selected, selectedView: null, agentViews: [], selectedOrcaItems: [], selectedTranscript: [],
    conversationKey: 'c', runtime: { notices: [], progress: null, subagents: [] }, missionsForSelected: [],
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
const pane = (id: string, selected: string | null) => {
  const agent = { endpoint: '', agentId: id, label: 'Codex', profile: { id, label: 'Codex', monogram: 'Co', capabilities: ['text'] } };
  return <ChatPane vm={vm(selected)} sessionId={id} chat={undefined} live liveAgent={agent as never} />;
};
const createNodeMock = () => ({ scrollTop: 0, scrollHeight: 0, clientHeight: 0, addEventListener() {}, removeEventListener() {}, scrollTo() {},
  querySelector: () => null, querySelectorAll: () => [], parentElement: null });

test('a chat whose app is still connecting says when it opens; connected and known empty, it asks for the first message', async () => {
  for (const [id, name] of [[ORCA_CHAT, 'Orca'], [HERMES_CHAT, 'Hermes']]) {
    homes = [home('orca', 'Orca', 'reconnecting'), home('hermes', 'Hermes', 'starting')];
    let r!: TestRenderer.ReactTestRenderer;
    await act(async () => { r = TestRenderer.create(pane(id, null), { createNodeMock }); await new Promise((done) => setTimeout(done, 20)); });
    try {
      await act(async () => { viewFeed.emit('homes'); await new Promise((done) => setTimeout(done, 20)); });
      assert.ok(textOf(r.root).includes(`This chat opens when ${name} is connected.`), textOf(r.root));
      assert.doesNotMatch(textOf(r.root), FIRST);

      homes = homes.map((h) => ({ ...h, state: 'connected' }));
      await act(async () => { viewFeed.emit('homes'); await new Promise((done) => setTimeout(done, 20)); });
      assert.doesNotMatch(textOf(r.root), FIRST, 'connected, its text on the way: nobody has said the chat is empty');
      assert.doesNotMatch(textOf(r.root), /opens when/);

      act(() => r.update(pane(id, id)));
      assert.match(textOf(r.root), FIRST, 'the app gave the chat, and it is empty');
    } finally {
      act(() => r.unmount());
    }
  }
});

test('an app that is connected and still slow to give its chat: the same line, never an empty page, until the chat comes', async () => {
  homes = [home('hermes', 'Hermes', 'connected')];
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => { r = TestRenderer.create(<ChatPane vm={vm(null)} sessionId={HERMES_CHAT} chat={undefined} live={false} />, { createNodeMock }); await new Promise((done) => setTimeout(done, 20)); });
  try {
    await act(async () => { viewFeed.emit('homes'); await new Promise((done) => setTimeout(done, 20)); });
    assert.doesNotMatch(textOf(r.root), /opens when/, 'the feed has said nothing yet');
    const send = (frame: object) => act(() => feeds.at(-1)!.onmessage?.({ data: JSON.stringify({ sessionId: HERMES_CHAT, ...frame }) }));
    send({ event: 'watch_snapshot', items: [], working: false, error: null, read: false });
    assert.match(textOf(r.root), /This chat opens when Hermes is connected\./);
    assert.doesNotMatch(textOf(r.root), FIRST);
    send({ event: 'watch_error', error: 'Hermes didn’t answer' });
    assert.match(textOf(r.root), /Not live · Hermes didn’t answer/);
    assert.doesNotMatch(textOf(r.root), /opens when/, 'said once');
    send({ event: 'watch_error', error: null });
    send({ event: 'watch_state', working: false, actionablePromptIds: [] });
    assert.match(textOf(r.root), FIRST, 'read, and it is empty');
    assert.doesNotMatch(textOf(r.root), /opens when|Not live/);
  } finally {
    act(() => r.unmount());
  }
});

test("a tab without its chat's name yet carries the app's name, never the chat's id", () => {
  assert.equal(chatPaneTab(ORCA_CHAT, undefined, null).title, 'Orca');
  assert.equal(chatPaneTab(HERMES_CHAT, undefined, null).title, 'Hermes');
  assert.equal(chatPaneTab('claude-code~s-2', undefined, null).title, 'Claude Code', 'an app the list does not name yet');
  // Its icon is the app's, the one on the rail, not the "?" of an unknown agent.
  const iconOf = (id: string) => (chatPaneTab(id, undefined, null).glyph as { props: { agent: string } }).props.agent;
  assert.equal(iconOf(ORCA_CHAT), 'orca');
  assert.equal(iconOf(HERMES_CHAT), 'hermes');
});
