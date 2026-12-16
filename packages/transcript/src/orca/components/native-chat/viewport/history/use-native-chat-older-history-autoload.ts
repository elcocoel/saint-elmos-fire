// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/viewport/history/use-native-chat-older-history-autoload.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: React 18 (a ref stands in for useEffectEvent). Fire's lane (the chat navigator's
// `loadEarlier`) returns nothing, so Orca's 'unchanged' result is read here: a load that ends without the held items
// growing stops auto-loading for this history, as Orca's does; a failed page already ends Fire's paging. Orca's
// visibility and retention inputs are not ported (Fire keeps every page it loads). `onBeforeLoad` marks the
// reader's place before every load, Fire's "keep your place" rule (keep-place.ts).
//
// Reobserve the prefetch sentinel after each page/reset to keep loading until prepends move it out; the pane keeps position.
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export const NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX = 600;

export type NativeChatOlderHistoryAutoload = {
  sentinelRef: (node: HTMLElement | null) => void;
  /** Offer manual loading after failure/no progress or without IntersectionObserver. */
  isAutoLoadEnabled: boolean;
  /** Manual load: clears a failure so auto-load resumes if it succeeds. */
  loadEarlierManually: () => void;
};

export function useNativeChatOlderHistoryAutoload({
  scrollRoot,
  historyKey,
  hasMore,
  loadingEarlier,
  progress,
  loadEarlier,
  onBeforeLoad,
}: {
  /** The transcript's scroll element. */
  scrollRoot: () => HTMLElement | null;
  /** A swapped transcript must not inherit another history's failure. */
  historyKey: string;
  hasMore: boolean;
  loadingEarlier: boolean;
  /** Fire: how much history is held (its item count); a load that ends without it growing made no progress. */
  progress: number;
  loadEarlier: () => void;
  onBeforeLoad?: () => void;
}): NativeChatOlderHistoryAutoload {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const [failedHistoryKey, setFailedHistoryKey] = useState<string | null>(null);

  const canObserve = typeof IntersectionObserver !== 'undefined';
  const isAutoLoadEnabled = canObserve && failedHistoryKey !== historyKey;
  const shouldObserve = isAutoLoadEnabled && hasMore && !loadingEarlier;

  // The page in flight: which history, and how much was held when it started.
  const started = useRef<{ key: string; progress: number } | null>(null);
  const wasLoading = useRef(loadingEarlier);
  useEffect(() => {
    const ended = wasLoading.current && !loadingEarlier;
    wasLoading.current = loadingEarlier;
    const page = started.current;
    if (!ended || !page) return;
    started.current = null;
    // Stop on no progress to prevent endless observer reloads.
    if (page.key === historyKey && progress <= page.progress) setFailedHistoryKey(historyKey);
  }, [loadingEarlier, progress, historyKey]);

  const loadPage = (): void => {
    started.current = { key: historyKey, progress };
    onBeforeLoad?.();
    loadEarlier();
  };
  // Lane callbacks change identity with their state; the observer must not.
  const loadPageRef = useRef(loadPage);
  loadPageRef.current = loadPage;
  const rootRef = useRef(scrollRoot);
  rootRef.current = scrollRoot;

  const loadEarlierManually = useCallback((): void => {
    setFailedHistoryKey(null);
    loadPageRef.current();
  }, []);

  // Paging resets must recheck range even if loading never toggled.
  useEffect(() => {
    const root = rootRef.current();
    if (!shouldObserve || !sentinel || !root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)?.isIntersecting) loadPageRef.current();
      },
      { root, rootMargin: `${NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX}px 0px 0px 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, shouldObserve, historyKey]);

  return { sentinelRef: setSentinel, isAutoLoadEnabled, loadEarlierManually };
}
