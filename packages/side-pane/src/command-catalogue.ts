'use client';

import type { ListCommand } from './list-with-details';

/** A home's commands catalogue (`GET /api/commands?home=`), fetched once for the window's session and shared by every
 * section, instead of once per section opened (about 285 KB each time). A new fetch when the home's connection state
 * changes (what it offers changes with it), when a view refreshes after an action, or after a failed answer. Kept per
 * `fetch` (a window has one; a test that stands in its own gets its own catalogue). */
const byFetch = new WeakMap<typeof fetch, Map<string, Promise<ListCommand[]>>>();

export function commandCatalogue(home: { id: string; state?: string }, { refresh = false } = {}): Promise<ListCommand[]> {
  let catalogues = byFetch.get(globalThis.fetch);
  if (!catalogues) byFetch.set(globalThis.fetch, catalogues = new Map());
  const key = home.id + '\n' + (home.state ?? '');
  const cached = refresh ? undefined : catalogues.get(key);
  if (cached) return cached;
  const answer = fetch('/api/commands?' + new URLSearchParams({ home: home.id })).then(async response => {
    if (!response.ok) throw new Error('Unavailable');
    const body = await response.json() as { result?: { commands?: ListCommand[] } };
    if (!Array.isArray(body.result?.commands)) throw new Error('Unavailable');
    return body.result.commands;
  });
  catalogues.set(key, answer);
  answer.catch(() => { if (catalogues!.get(key) === answer) catalogues!.delete(key); });
  return answer;
}
