// The floor reads the window's view model by selector (floor-vm-store.tsx): a commit of the view model draws the pane
// bodies that show the chat, never the tab strips or the pane wrappers around them, unless what they show changed.
// Counted per component, per commit, through React's devtools hook (as the perf suite counts renders in a page).
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { installRenderCounter } from '../../../packages/ui/test/render-counter.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { if (url.endsWith('.css')) return { format: 'module', source: 'export default {};', shortCircuit: true }; if (url.endsWith('.json')) return next(url, { ...context, importAttributes: { type: 'json' } }); const loaded = await next(url, context); if (loaded.source && !url.includes('/node_modules/') && /\\/(apps|packages)\\//.test(url)) { return { ...loaded, source: String(loaded.source).replaceAll('import.meta.env.', 'import.meta.env?.') }; } return loaded; }",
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
scope.dispatchEvent ??= () => true;
scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontSize: '16px' });
scope.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
scope.MutationObserver ??= class { observe() {} disconnect() {} takeRecords() { return []; } };
scope.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} };
scope.document = { documentElement: { dataset: {}, style: { setProperty() {} } }, getElementById: () => null, querySelector: () => null,
  querySelectorAll: () => [], visibilityState: 'visible', activeElement: null, body: null, addEventListener() {}, removeEventListener() {},
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), head: { appendChild() {} } };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', userAgent: 'node', clipboard: { writeText: async () => {} } }, configurable: true });
scope.CSS ??= { escape: (s: string) => s, supports: () => false };
scope.EventSource ??= class { readyState = 1; onmessage = null; onerror = null; close() {} addEventListener() {} removeEventListener() {} };
globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;

// Which components drew in each commit: installed before React's renderer loads.
const counter = installRenderCounter();

const React = (await import('react')).default;
const { default: TestRenderer, act } = await import('react-test-renderer');
const { FloorVMProvider } = await import('@elmo/composer-voice/floor-vm-store.tsx');
const { FloorConversation } = await import('@elmo/fire-floor/CompanionFloor.tsx');
const { useSplitStore } = await import('@elmo/transcript/orca/store/split-store.ts');
type FloorViewModel = import('@elmo/composer-voice/ChatFloor.tsx').FloorViewModel;

const A = 'codex_aaaaaaaa_0000_0000_0000_000000000001';
const B = 'codex_bbbbbbbb_0000_0000_0000_000000000002';
const workspace = { id: 'w', name: 'main', chats: [] };
const project = { id: 'p', name: 'repo', workspaces: [workspace] };
const placed = (sessionId: string, title: string) => ({ sessionId, title, agent: 'codex', state: 'idle', selectable: true, project, workspace, parents: [] });
const CHATS = new Map([[A, placed(A, 'Left')], [B, placed(B, 'Right')]]) as never;

const noop = () => {};
const drafts = { selected: () => ({ value: '', attachments: [] }), subscribe: () => () => {} };
const baseVM = {
  selectedOrcaChatId: A, selectedView: null, liveState: null, agentViews: [], selectedOrcaItems: [], selectedTranscript: [],
  selectedQueue: { queuedMessages: [], queuePause: null, nextQueuedMessageId: null }, drafts, draftScope: 'a', setSelectedDraft: noop,
  conversationKey: 'k', runtime: { notices: [], progress: null, subagents: [] }, missionsForSelected: [], pendingConsent: null,
  speechPlaybackByTurn: {}, heardRowsFor: () => [], forgetHeard: noop, sendHeard: async () => true, discardHeard: async () => true, addDraftAttachment: noop,
  selectedRowHolding: new Map(), selectedDeviceNotices: [], sendMessage: async () => true, steerMessage: async () => true,
} as unknown as FloorViewModel;

test('a commit of the view model that changes nothing a strip shows draws no strip; a lane change does', () => {
  useSplitStore.setState({
    groups: {
      g1: { id: 'g1', activeTabId: A, tabOrder: [A], recentTabIds: [A] },
      g2: { id: 'g2', activeTabId: B, tabOrder: [B], recentTabIds: [B] },
    } as never,
    layout: { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'g1' }, second: { type: 'leaf', groupId: 'g2' }, ratio: 0.5 } as never,
    focusedGroupId: null,
  });
  const floor = (vm: FloorViewModel) => (
    <FloorVMProvider vm={vm}>
      <FloorConversation orcaFiles={false} chatsById={CHATS} onHandedOff={noop} explorerOpen={null} />
    </FloorVMProvider>
  );
  let renderer!: TestRenderer.ReactTestRenderer;
  const element = (): Record<string, unknown> => ({
    getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600, x: 0, y: 0 }),
    addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    contains: () => false, focus() {}, setAttribute() {}, removeAttribute() {}, toggleAttribute() {}, getAttribute: () => null,
    style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, clientWidth: 800, offsetWidth: 800, offsetHeight: 600,
    parentElement: null, ownerDocument: globalThis.document, getContext: () => null, appendChild() {}, removeChild() {} });
  const createNodeMock = () => element();
  try {
    act(() => { renderer = TestRenderer.create(floor(baseVM), { createNodeMock }); });
    let drawn = counter.take();
    assert.ok((drawn.ChatTabGroup ?? 0) >= 2, `both strips drew at first (${JSON.stringify(drawn)})`);

    // The view model commits for something no strip shows: a reply's playback, the runtime's notices.
    act(() => renderer.update(floor({ ...baseVM, speechPlaybackByTurn: { t: { state: 'played' } }, runtime: { notices: [], progress: 'x', subagents: [] } } as never)));
    drawn = counter.take();
    for (const piece of ['FloorConversation', 'PaneLeaf', 'ChatTabGroup', 'TabGroupPanel', 'SortableTab']) {
      assert.equal(drawn[piece] ?? 0, 0, `${piece} drew for a change it does not show: ${JSON.stringify(drawn)}`);
    }
    assert.ok((drawn.FloorPaneBody ?? 0) >= 1, `the pane bodies, which show the chat, drew (${JSON.stringify(drawn)})`);

    // The lane moves to the right pane's chat: what the strips show (the voice's chat, its working sign) changed.
    act(() => renderer.update(floor({ ...baseVM, selectedOrcaChatId: B, selectedView: { endpoint: 'e' }, liveState: 'working' } as never)));
    drawn = counter.take();
    assert.ok((drawn.PaneLeaf ?? 0) >= 1, `a lane change draws the strips (${JSON.stringify(drawn)})`);
  } finally {
    act(() => renderer?.unmount());
  }
});
