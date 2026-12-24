// The side panel holds an app's newest chats. Older ones are read further when the user goes looking: a scroll to the end
// of the list, an opened "n earlier" or "n closed" fold, or words in the filter. They come with the tree, as every chat
// does; this only asks for them (GET /api/chats/older), one question at a time per app.
'use client';

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ORCA_HOME } from './homes';

/** Words typed are looked for after this pause. */
const PAUSE_MS = 300;
/** The chats an app found reach the panel with the tree, a moment after its answer. */
const ARRIVE_MS = 1_000;
/** An app that said there is nothing older is asked again after this. */
const AGAIN_MS = 60_000;

const asking = new Set<string>();
const ended = new Map<string, number>();

/** One batch further down in an app's list. */
export async function readOlder(home: string, fetcher: typeof fetch = fetch): Promise<void> {
  if (asking.has(home) || Date.now() - (ended.get(home) ?? -Infinity) < AGAIN_MS) return;
  asking.add(home);
  try {
    const response = await fetcher(`/api/chats/older?home=${encodeURIComponent(home)}`);
    const body = response.ok ? await response.json() as { more?: boolean } : null;
    if (body?.more === false) ended.set(home, Date.now());
  } catch { /* the next scroll asks again */ } finally {
    asking.delete(home);
  }
}

/** The last row the panel shows, and the last one in each opened fold of older chats: what a scroll comes to the end of. */
function ends(body: HTMLElement): Element[] {
  const last = (within: Element | null | undefined) => within ? [...within.querySelectorAll('.fm-row')].at(-1) : undefined;
  const folds = [...body.querySelectorAll('[data-older-fold][aria-expanded="true"]')].map((head) => last(head.nextElementSibling));
  return [...new Set([last(body), ...folds])].filter((row): row is Element => !!row);
}

/** Read further as the user comes to an end of the list (`endsOf`: what stands there). The rows on screen when the list is
 *  drawn ask for nothing. */
export function useOlderOnScroll(home: string | null, body: RefObject<HTMLElement | null>, drawn: unknown, endsOf: (body: HTMLElement) => Element[] = ends): void {
  useEffect(() => {
    if (!home || !body.current || typeof IntersectionObserver !== 'function') return undefined;
    const seen = new WeakMap<Element, boolean>();
    const observer = new IntersectionObserver((entries) => {
      let reached = false;
      for (const entry of entries) {
        reached ||= entry.isIntersecting && seen.get(entry.target) === false;
        seen.set(entry.target, entry.isIntersecting);
      }
      if (reached) void readOlder(home);
    }, { root: body.current });
    for (const row of endsOf(body.current)) observer.observe(row);
    return () => observer.disconnect();
  }, [home, body, drawn, endsOf]);
}

const NONE: ReadonlySet<string> = new Set();

/** Look for the words in all of an app's chats, once the user pauses. The chats the app found for these words: it may look
 *  inside them, where the panel only knows the title. `looking`: the app hasn't answered
 *  yet, or what it found is on its way. Orca's tree has every chat, so there is nothing to look for further. */
export function useOlderByWords(home: string | null, words: string): { found: ReadonlySet<string>; looking: boolean } {
  const query = words.trim();
  const [answer, setAnswer] = useState<{ of: string; found: ReadonlySet<string>; whole: boolean }>();
  const of = `${home}\n${query}`;
  const asks = !!home && home !== ORCA_HOME && query.length >= 2;
  useEffect(() => {
    if (!asks) return undefined;
    let over = false;
    let timer = setTimeout(() => {
      void fetch(`/api/chats/older?home=${encodeURIComponent(home)}&find=${encodeURIComponent(query)}`)
        .then((response) => response.ok ? response.json() as Promise<{ found?: string[] }> : {})
        .catch((): { found?: string[] } => ({}))
        .then(({ found }: { found?: string[] }) => {
          if (over) return;
          const answer = { of, found: found?.length ? new Set(found) : NONE };
          setAnswer({ ...answer, whole: !answer.found.size });
          if (answer.found.size) timer = setTimeout(() => setAnswer({ ...answer, whole: true }), ARRIVE_MS);
        });
    }, PAUSE_MS);
    return () => { over = true; clearTimeout(timer); };
  }, [asks, home, query, of]);
  const answered = answer?.of === of;
  return { found: answered ? answer.found : NONE, looking: asks && !(answered && answer.whole) };
}

/** Of the chats open in panes, the ones to keep though the tree doesn't have them: it holds an app's newest, and a chat of
 *  a connected app leaves its pane only once its app says it is gone or closed. Orca's tree has every open chat. */
export function useKeptPanes(home: string | null, open: readonly string[], listed: ReadonlySet<string>): ReadonlySet<string> {
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const asked = useRef(new Set<string>());
  const missing = useMemo(() => !home || home === ORCA_HOME ? []
    : open.filter((id) => id.startsWith(`${home}~`) && !listed.has(id)), [home, open, listed]);
  useEffect(() => {
    // Listed again, it may go again later.
    for (const id of [...asked.current]) if (listed.has(id)) asked.current.delete(id);
    if ([...gone].some((id) => listed.has(id))) setGone(new Set([...gone].filter((id) => !listed.has(id))));
    const ask = missing.filter((id) => !asked.current.has(id)).slice(0, 100);
    if (!ask.length) return;
    for (const id of ask) asked.current.add(id);
    void fetch(`/api/chats/gone?${new URLSearchParams(ask.map((id) => ['id', id]))}`)
      .then((response) => response.ok ? response.json() as Promise<{ gone: string[] }> : Promise.reject(new Error(String(response.status))))
      .then((body) => { if (body.gone.length) setGone((was) => new Set([...was, ...body.gone])); })
      .catch(() => { for (const id of ask) asked.current.delete(id); });
  }, [missing, listed, gone]);
  // The same set while the same chats are in it: a door sorts its panes out again when this changes, and a pane that opens
  // before the tree has its chat must not make it do so.
  const kept = missing.filter((id) => !gone.has(id)).join('\n');
  return useMemo(() => new Set(kept ? kept.split('\n') : []), [kept]);
}
