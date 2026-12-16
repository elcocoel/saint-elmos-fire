// Adapted from Orca's NativeChatFindBar (stablyai/orca @ ccd45926, MIT, Copyright (c) 2026 Lovecast Inc.).
'use client';

import { CaretDown, CaretUp, X } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { fetchOlder, oldestHeld } from './chat-navigator';
import type { ChatNavigator } from './ChatNavigator';

function occurrenceRange(row: HTMLElement, query: string, occurrence: number): Range | null {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest('button, [aria-hidden="true"]')
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: { node: Node; offset: number }[] = [];
  let content = '';
  while (walker.nextNode()) {
    const node = walker.currentNode;
    nodes.push({ node, offset: content.length });
    content += node.textContent ?? '';
  }
  const text = content.toLocaleLowerCase();
  if (text.length !== content.length) return null;
  let position = -query.length;
  for (let count = 0; count <= occurrence; count += 1) {
    position = text.indexOf(query, position + query.length);
    if (position === -1) return null;
  }
  const start = nodes.findLast((entry) => entry.offset <= position);
  const endOffset = position + query.length;
  const end = nodes.findLast((entry) => entry.offset < endOffset);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, position - start.offset);
  range.setEnd(end.node, endOffset - end.offset);
  return range;
}

type Match = Readonly<{ itemId: string; sequence: number; occurrence: number; turnItemId?: string | null }>;

function matches(items: readonly ItemView[], query: string): Match[] {
  return items.flatMap((item) => {
    if (item.kind !== 'message' || !['user', 'assistant'].includes(item.role ?? '') || !item.text || typeof item.sequence !== 'number') return [];
    const text = item.text.toLocaleLowerCase();
    const result: Match[] = [];
    for (let from = text.indexOf(query); from !== -1; from = text.indexOf(query, from + query.length)) {
      result.push({ itemId: item.itemId, sequence: item.sequence, occurrence: result.length, turnItemId: item.turnItemId });
    }
    return result;
  });
}

export function ChatFindBar({ chat, navigator, root, close }: {
  chat: string;
  navigator: ChatNavigator;
  root: RefObject<HTMLDivElement>;
  close: () => void;
}) {
  const [query, setQuery] = useState('');
  const [history, setHistory] = useState<readonly ItemView[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('ready');
  const [index, setIndex] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const first = useRef<number | null>(null);
  first.current ??= oldestHeld(navigator.items);
  const historyBefore = first.current;
  const search = query.trim().toLocaleLowerCase();
  const beginHistory = search.length > 0;
  const found = useMemo(() => {
    if (!search) return [];
    const seen = new Set(navigator.items.map((item) => item.itemId));
    return matches([...history.filter((item) => !seen.has(item.itemId) && (item.sequence ?? 0) >= navigator.floor), ...navigator.items], search);
  }, [history, navigator.floor, navigator.items, search]);
  const activeIndex = index < 0 || found.length === 0 ? -1 : index % found.length;
  const current = found[activeIndex];
  const { floor, loadUntil } = navigator;

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (!beginHistory || historyBefore === null || historyBefore <= floor) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setState('loading');
      const older: ItemView[] = [];
      try {
        let before = historyBefore;
        while (!controller.signal.aborted) {
          const page = await fetchOlder(chat, before, 200, fetch, controller.signal);
          older.unshift(...page.items.filter((item) => (item.sequence ?? 0) >= floor));
          if (!page.hasOlder || (page.oldestSequence ?? 0) <= floor) break;
          if (page.oldestSequence === null || page.oldestSequence >= before) throw new Error('History did not advance.');
          before = page.oldestSequence;
        }
        if (!controller.signal.aborted) {
          setHistory(older);
          setState('ready');
        }
      } catch {
        if (!controller.signal.aborted) setState('failed');
      }
    }, 160);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [chat, beginHistory, floor, historyBefore]);

  useEffect(() => {
    if (!current) return;
    let active = true;
    let row: HTMLElement | null = null;
    const mark = async () => {
      await loadUntil(current.sequence);
      if (!active) return;
      if (current.turnItemId) {
        root.current?.querySelector(':scope > section')?.dispatchEvent(new CustomEvent('fire:reveal-chat-match', {
          detail: current.turnItemId,
        }));
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (!active) return;
      row = root.current?.querySelector<HTMLElement>(`[data-chat-find-item="${CSS.escape(current.itemId)}"]`) ?? null;
      if (!row) return;
      row.setAttribute('data-chat-find-active', '');
      const scroll = row.closest('section');
      if (scroll) {
        const rowBox = row.getBoundingClientRect();
        const viewport = scroll.getBoundingClientRect();
        scroll.scrollTop += rowBox.top - viewport.top - (scroll.clientHeight - rowBox.height) / 2;
        // Let both follow-the-foot listeners observe the same intentional navigation.
        scroll.dispatchEvent(new Event('scroll'));
      }
      const range = occurrenceRange(row, search, current.occurrence);
      if (range && globalThis.Highlight && CSS.highlights) {
        CSS.highlights.set('fire-chat-match', new Highlight(range));
      }
    };
    void mark();
    return () => {
      active = false;
      row?.removeAttribute('data-chat-find-active');
      CSS.highlights?.delete('fire-chat-match');
    };
  }, [current?.itemId, current?.sequence, current?.occurrence, current?.turnItemId, loadUntil, root, search]);

  function step(delta: number) {
    if (!found.length) return;
    setIndex((previous) => previous < 0 ? (delta === 1 ? 0 : found.length - 1)
      : (previous + delta + found.length) % found.length);
  }

  return (
    <div className="fm-chat-find" role="search" data-shortcut-id="chat.find" onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
      if (event.key === 'Enter' && event.target === input.current) {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }
    }}>
      <input ref={input} value={query} aria-label="Find in chat" placeholder="Find in chat"
        onChange={(event) => { setIndex(-1); setQuery(event.target.value); }} />
      <span aria-live="polite">
        {search && state === 'loading' ? 'Searching…' : search && state === 'failed' ? 'History unavailable'
          : search && !found.length ? 'No results' : `${current ? activeIndex + 1 : 0}/${found.length}`}
      </span>
      <button type="button" aria-label="Previous match" disabled={!found.length} onClick={() => step(-1)}><CaretUp /></button>
      <button type="button" aria-label="Next match" disabled={!found.length} onClick={() => step(1)}><CaretDown /></button>
      <button type="button" aria-label="Close" onClick={close}><X /></button>
    </div>
  );
}
