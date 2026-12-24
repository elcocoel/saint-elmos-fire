// A section that shows an app's chats or projects reads its own list, not the tree: this says when to read it again.
'use client';

import { useEffect, useRef, useState } from 'react';
import { useCompanionValue } from '@elmo/orca-client/companion-projection';
import { allChats, type OrcaTree } from '@elmo/orca-client/orca-tree';
import { useTerminalTabsOf } from './terminal-tabs';

/** Which chats and projects an app's tree holds, and how many older ones it leaves out: the same words while a chat only works
 *  on or moves up. */
const listings = new WeakMap<OrcaTree, string>();
function listingOf(tree: OrcaTree | undefined): string {
  if (!tree) return '';
  let known = listings.get(tree);
  if (known === undefined) {
    known = [...tree.projects.map(project => project.id), ...allChats(tree).map(chat => chat.sessionId)].sort().join('\n') + `\n${tree.more ?? 0}`;
    listings.set(tree, known);
  }
  return known;
}

/** The shortest time between two readings of a list; a slow reading is followed by ten times its own length. */
const READ_AGAIN_MS = 2_000;

/** Counts up when the app's list has changed. An app is connected before its chats and projects are read, which can take a
 *  minute: a section that is open meanwhile fills as they come. A list of `terminals` changes with the app's terminal tabs too. */
export function useListingChanges(home: string, busyMs: { readonly current: number }, terminals = false): number {
  const chats = useCompanionValue(snapshot => listingOf(snapshot?.trees[home]));
  const listing = chats + useTerminalTabsOf(terminals ? home : null);
  const [seen, setSeen] = useState({ listing, count: 0 });
  const last = useRef(0);
  useEffect(() => {
    if (listing === seen.listing) return;
    const timer = setTimeout(() => {
      last.current = Date.now();
      setSeen(was => ({ listing, count: was.count + 1 }));
    }, Math.max(0, last.current + Math.max(READ_AGAIN_MS, busyMs.current * 10) - Date.now()));
    return () => clearTimeout(timer);
  }, [listing, seen, busyMs]);
  return seen.count;
}
