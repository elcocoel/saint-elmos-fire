// Fire (new): a chat's browser page as a tab beside it, one a chat, for every app.
//   - It opens beside its chat as a file does (split-model.ts), from the "+" menu, or by itself when the chat's agent
//     opens a page (the engine says so on the view feed, topic `browser`). Focus and the voice stay with the chat.
//   - Its ✕ closes the page too, so nothing goes on playing behind a tab that is gone. The agent's next call opens it again.
import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from 'react';
import { CircleNotch, Globe } from '@phosphor-icons/react';
import type { PaneTab } from '@elmo/transcript/orca/components/tab-bar/SortableTab';
import { browserTabId, chatOfBrowserTab, groupOfTab } from '@elmo/transcript/orca/store/split-model';
import { allLayouts, useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { onViewChange } from '@elmo/ui/view-changes';
import { AGENT_CURSOR_GLYPH_PATH } from '@elmo/orca-browser/generated/cursor.js';
import './browser-pane.css';
import type { Pointed } from './pointed';

const BrowserPane = lazy(() => import('./BrowserPane'));

type PageFacts = { title: string | null; loading: boolean; waits: boolean; agent: boolean };
const pages = new Map<string, PageFacts>();
const listeners = new Set<() => void>();
let version = 0;

/** What a tab says of the page a chat's browser shows; kept while the window lives. */
export function saveBrowserPage(chat: string, facts: Partial<PageFacts>) {
  const before = pages.get(chat);
  const after = { title: null, loading: false, waits: false, agent: false, ...before, ...facts };
  if (before && before.title === after.title && before.loading === after.loading && before.waits === after.waits
    && before.agent === after.agent) return;
  pages.set(chat, after);
  version += 1;
  for (const listener of listeners) listener();
}

/** Draws the strip again when a page's name or state changes. */
export function useBrowserTitles(): number {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => version, () => version);
}

/** The page's name; Orca's for an empty one. A page not looked at yet since the window opened has none known. */
export const browserTabTitle = (id: string): string => {
  const title = pages.get(chatOfBrowserTab(id) ?? '')?.title;
  return title || (title === '' ? 'New Tab' : 'Browser');
};

const WAITS = 'Page is waiting for a response';
export function browserPaneTab(id: string): PaneTab {
  const title = browserTabTitle(id);
  const page = pages.get(chatOfBrowserTab(id) ?? '');
  return { id, title, agent: '', closeVerb: 'Close', hint: title,
    // The agent on the page: Orca's arrow over the page's mark, as in Orca's tab.
    glyph: page?.agent ? <><Globe aria-hidden="true" />
      <svg className="fm-browser-arrow" viewBox="0 0 22 24" aria-hidden="true"><path d={AGENT_CURSOR_GLYPH_PATH} /></svg></>
      : page?.loading ? <CircleNotch className="fm-handoff-spin" aria-hidden="true" /> : <Globe aria-hidden="true" />,
    status: page?.waits ? <span className="fm-dot" data-s="waiting" role="img" title={WAITS} aria-label={WAITS} /> : undefined };
}

/** The pane a chat is in, in whichever workspace's group. */
export function paneOfChat(state: ReturnType<typeof useSplitStore.getState>, chat: string): string | null {
  for (const layout of allLayouts(state)) {
    const pane = groupOfTab(layout, chat);
    if (pane) return pane;
  }
  return null;
}

/** Chats whose browser the person opened themselves: an empty page then takes the keys for its address. */
export const openedByHand = new Set<string>();

/** Shows a chat's browser beside it; false while the chat is in no pane here. */
export function openBrowserTab(chat: string): boolean {
  const split = useSplitStore.getState();
  const pane = paneOfChat(split, chat);
  if (!pane) return false;
  split.openFile(browserTabId(chat), pane);
  return true;
}

/** The address a link asked for, until its chat's page hears of it. */
const wanted = new Map<string, string>();
const going = new Map<string, () => void>();

/** A link opened in Fire's own browser: beside its chat, on the page that chat has. */
export function openInBrowser(chat: string, url: string) {
  wanted.set(chat, url);
  if (openBrowserTab(chat)) going.get(chat)?.();
}

/** The chat's page hears where a link sends it: what waits already, once its line is open, and what comes later. */
export function hearWanted(chat: string, go: (url: string) => void): () => void {
  const now = () => {
    const url = wanted.get(chat);
    if (wanted.delete(chat)) go(url!);
  };
  going.set(chat, now);
  now();
  return () => { if (going.get(chat) === now) going.delete(chat); };
}

export function closeBrowserTab(id: string) {
  const chat = chatOfBrowserTab(id);
  useSplitStore.getState().closeTab(id);
  if (!chat) return;
  pages.delete(chat);
  void fetch(`/api/browser/close?chat=${encodeURIComponent(chat)}`, { method: 'POST' }).catch(() => {});
}

/** The tab of a chat whose agent began to use the browser: now, or once that chat is on screen. */
export function useAgentsBrowserTabs() {
  const waiting = useRef(new Set<string>());
  const groups = useSplitStore((state) => state.groups);
  const others = useSplitStore((state) => state.others);
  useEffect(() => {
    for (const chat of waiting.current) if (openBrowserTab(chat)) waiting.current.delete(chat);
  }, [groups, others]);
  useEffect(() => onViewChange('browser', (value) => {
    const { chat, waits, agent } = (value ?? {}) as { chat?: unknown; waits?: unknown; agent?: unknown };
    if (typeof chat !== 'string') return;
    if (typeof waits === 'boolean') saveBrowserPage(chat, { waits });
    else if (typeof agent === 'boolean') saveBrowserPage(chat, { agent });
    else if (!openBrowserTab(chat)) waiting.current.add(chat);
  }), []);
}

export function BrowserTabBody({ id, working, onPoint }: { id: string; working: boolean; onPoint: (chat: string, pointed: Pointed) => void }) {
  const chat = chatOfBrowserTab(id);
  if (!chat) return null;
  return <Suspense fallback={null}><BrowserPane key={chat} chat={chat} working={working} onPoint={onPoint} /></Suspense>;
}
