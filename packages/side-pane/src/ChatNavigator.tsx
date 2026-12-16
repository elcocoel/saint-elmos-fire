// Fire host file: the chat navigator in each pane's transcript area.
// Orca's message rail (orca/components/native-chat/viewport/rail/): a tick per user message at the right
// edge of the transcript, a hover preview, and a click that scrolls the message to the top. A message older
// than what the pane holds (known from Orca's conversation outline) is paged in first, 200 items a call,
// as Orca's history jump does, its tick pulsing meanwhile; the same pages back "Load earlier".
// Lives inside the transcript area only: the composer and the voice bay are outside it.
'use client';

import { surfaceActions } from '@elmo/surface/actions';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { fetchOlder, fetchOutline, mergeItems, olderOutline, oldestHeld, outlineRead, type OutlineEntry, type OutlineRead } from './chat-navigator';
import { ChatFindBar } from './ChatFindBar';
import { NativeChatMessageRail } from './orca/components/native-chat/viewport/rail/NativeChatMessageRail';
import { useNativeChatMessageRail } from './orca/components/native-chat/viewport/rail/use-native-chat-message-rail';
import { useNativeChatRailWake } from './orca/components/native-chat/viewport/rail/use-native-chat-rail-wake';
import type { NativeChatRailItem, NativeChatRailOutlineEntry } from './orca/components/native-chat/viewport/rail/native-chat-message-rail-items';
import './orca/components/native-chat/viewport/rail/native-chat-message-rail.css';

export const ChatFindOpenContext = createContext(false);

export type ChatNavigator = {
  /** The pane's items with the paged-in older ones in front, oldest first. */
  items: readonly ItemView[];
  floor: number;
  /** The paged-in older items only (a live pane builds their rows separately). */
  older: readonly ItemView[];
  /** User messages older than what the pane holds. */
  outline: readonly NativeChatRailOutlineEntry[] | null;
  /** The transcript's "Load earlier", while older history remains. */
  loadEarlier: { load: () => void; loading: boolean } | null;
  /** Page older history in until `sequence` is held; false if it cannot be. */
  loadUntil: (sequence: number) => Promise<boolean>;
};

type Older = { key: string; items: readonly ItemView[]; exhausted: boolean };

const NO_ITEMS: readonly ItemView[] = [];
const NO_ENTRIES: readonly OutlineEntry[] = [];


export function useChatNavigator(sessionId: string | null, loaded: readonly ItemView[], epoch?: string, floor = 0): ChatNavigator {
  const key = JSON.stringify([sessionId, epoch, floor]);
  const [older, setOlder] = useState<Older>({ key, items: [], exhausted: false });
  const [outline, setOutline] = useState<{ key: string; entries: readonly OutlineEntry[] }>({ key, entries: [] });
  const [loading, setLoading] = useState(false);
  const current = older.key === key ? older : { key, items: NO_ITEMS, exhausted: false };
  const items = useMemo(() => mergeItems(current.items, floor ? loaded.filter((item) => (item.sequence ?? 0) >= floor) : loaded), [current.items, loaded, floor]);
  const held = oldestHeld(items);
  const heldRef = useRef(held);
  heldRef.current = held;
  const stateRef = useRef(current);
  stateRef.current = current;

  // The outline: once per chat, and again when a new user message arrives (it lists every one).
  const userCount = useMemo(() => loaded.filter((item) => item.kind === 'message' && item.role === 'user').length, [loaded]);
  const lastRead = useRef<OutlineRead | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    const read = outlineRead(lastRead.current, { sessionId, userCount, epoch }, () => fetchOutline(sessionId));
    lastRead.current = read;
    read.run
      .then((entries) => live && setOutline({ key, entries }))
      .catch(() => live && setOutline({ key, entries: [] }));
    return () => { live = false; };
  }, [sessionId, key, userCount, epoch]);
  const entries = outline.key === key ? outline.entries : NO_ENTRIES;
  const olderEntries = useMemo(() => olderOutline(entries, held), [entries, held]);

  // A failed page is not the end of the history (Orca offers "Load earlier messages" to retry, and the
  // transcript does once its auto-load stops); only a short or empty page is. The result tells the rail's jump.
  const inFlight = useRef<{ key: string; run: Promise<'applied' | 'exhausted' | 'failed'> } | null>(null);
  const loadPage = useCallback((): Promise<'applied' | 'exhausted' | 'failed'> => {
    if (inFlight.current?.key === key) return inFlight.current.run;
    const before = heldRef.current;
    const state = stateRef.current;
    if (!sessionId || before === null || before <= floor || state.exhausted) return Promise.resolve('exhausted');
    setLoading(true);
    const run = fetchOlder(sessionId, before)
      .then((page): 'applied' | 'exhausted' | 'failed' => {
        if (stateRef.current.key !== key) return 'failed';
        const exhausted = !page.hasOlder || page.items.length === 0 || (page.oldestSequence ?? 0) <= floor;
        setOlder((was) => {
          const base = was.key === key ? was : { key, items: [], exhausted: false };
          const seen = new Set(base.items.map((item) => item.itemId));
          return {
            key,
            items: [...page.items.filter((item) => !seen.has(item.itemId) && (item.sequence ?? 0) >= floor), ...base.items],
            exhausted,
          };
        });
        return exhausted ? 'exhausted' : 'applied';
      })
      .catch((): 'failed' => 'failed')
      .finally(() => {
        if (inFlight.current?.run === run) {
          inFlight.current = null;
          setLoading(false);
        }
      });
    inFlight.current = { key, run };
    return run;
  }, [sessionId, key, floor]);

  const loadUntil = useCallback(async (sequence: number): Promise<boolean> => {
    // Each page moves the oldest held sequence back; stop once it reaches the message or nothing is left.
    for (let guard = 0; guard < 200; guard += 1) {
      const before = heldRef.current;
      if (before !== null && before <= sequence) return true;
      if (stateRef.current.exhausted) return false;
      if ((await loadPage()) === 'failed') return false;
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
    return false;
  }, [loadPage]);

  const canLoadEarlier = !current.exhausted && olderEntries.some((entry) => entry.sequence !== undefined && entry.sequence >= floor);
  // The same values while nothing they come from changed, so a pane that renders for another pane's reasons (the
  // window's view model, a focus change) gives its rail and transcript the same props (ChatFloor.tsx PaneTranscript).
  const outlineShown = useMemo(() => (canLoadEarlier ? olderEntries.filter((entry) => entry.sequence !== undefined && entry.sequence >= floor) : null),
    [canLoadEarlier, olderEntries, floor]);
  const loadEarlier = useMemo(() => (canLoadEarlier ? { load: () => void loadPage(), loading } : null), [canLoadEarlier, loadPage, loading]);
  return useMemo(() => ({ items, floor, older: current.items, outline: outlineShown, loadEarlier, loadUntil }),
    [items, floor, current.items, outlineShown, loadEarlier, loadUntil]);
}

/** Waits for React to commit and the browser to lay out what it committed. */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

// Find in Chat (the window as data): one command, chat.find, that every chat with a findable history on
// screen answers, as each one's own key listener did; its key runs it through the page's keys.
const finders = new Set<() => void>();
let unregisterFind: (() => void) | null = null;
function addChatFinder(open: () => void): () => void {
  finders.add(open);
  unregisterFind ??= surfaceActions.register(action('chat.find', 'Open Find in Chat on the chats shown (Find in Chat): a field that finds words in the chat.', {}, [], () => {
    if (!finders.size) return fail('unavailable', 'No chat on screen can be searched.');
    for (const find of [...finders]) find();
    return ok({ said: 'Find in Chat is open.' });
  }));
  return () => {
    finders.delete(open);
    if (!finders.size) { unregisterFind?.(); unregisterFind = null; }
  };
}

/** Wraps a pane's transcript (its <section> scroll element) with Orca's message rail. */
export function ChatRailHost({ navigator, children, findChat }: { navigator: ChatNavigator; children: ReactNode; findChat?: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [finding, setFinding] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!findChat) return;
    return addChatFinder(() => {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setFinding(true);
      hostRef.current?.querySelector<HTMLInputElement>('.fm-chat-find input')?.focus();
    });
  }, [findChat]);
  // The transcript's own scroll element, whichever transcript is inside.
  const scrollRef = useMemo(
    () => ({ get current() { return hostRef.current?.querySelector<HTMLElement>(':scope > section') ?? null; } }),
    [],
  );
  const rail = useNativeChatMessageRail({ scrollRef, loaded: navigator.items, outline: navigator.outline });
  const { railRef, wake } = useNativeChatRailWake();
  const [pendingId, setPendingId] = useState<string | null>(null);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onScroll = () => wake();
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => element.removeEventListener('scroll', onScroll);
  }, [scrollRef, wake]);

  const scrollToRow = useCallback((id: string): boolean => {
    const element = scrollRef.current;
    const row = element?.querySelector<HTMLElement>(`[data-rail-item="${CSS.escape(id)}"]`);
    if (!element || !row) return false;
    const top = row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    element.scrollTo({ top: Math.max(0, top - 12) });
    return true;
  }, [scrollRef]);

  const select = useCallback(async (item: NativeChatRailItem) => {
    rail.onActivate(item.id);
    if (scrollToRow(item.id)) return;
    if (typeof item.sequence !== 'number') return;
    setPendingId(item.id);
    try {
      await navigator.loadUntil(item.sequence);
      await afterPaint();
      scrollToRow(item.id);
      rail.onActivate(item.id);
    } finally {
      setPendingId(null);
    }
  }, [navigator, rail, scrollToRow]);

  const searchOpen = finding && !!findChat;
  return (
    <div ref={hostRef} className="fm-rail-host" data-rail-visible={rail.visible ? '' : undefined} data-chat-find-open={searchOpen ? '' : undefined}>
      <ChatFindOpenContext.Provider value={searchOpen}>{children}</ChatFindOpenContext.Provider>
      {finding && findChat ? <ChatFindBar key={findChat} chat={findChat} navigator={navigator} root={hostRef}
        close={() => { setFinding(false); returnFocus.current?.focus(); }} /> : null}
      <NativeChatMessageRail
        rail={rail}
        railRef={railRef}
        scrollRef={scrollRef}
        onSelect={(item) => void select(item)}
        onReaderScroll={wake}
        pendingId={pendingId}
      />
    </div>
  );
}
