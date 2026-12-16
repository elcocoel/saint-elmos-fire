// fire host file (new, voice-input fix): the words a pane's chat heard, in a pane that is not the connected one.
//
// An utterance belongs to the pane it began in. When the person clicks another pane mid-sentence, the words keep
// growing, are sent, or stay Not sent in the pane they began in, which is then a watched pane. This draws them there
// the way the live pane draws its own (useSwitchBoardVM, modification 20): settled against this pane's own feed,
// Orca's row keeping the heard row's key (no remount), a resolved row staying where it was resolved.
'use client';

import { useEffect, useMemo, useRef } from 'react';
import type { Turn } from '@/lib/domain/types';
import type { ChatQueue, ItemView } from '@elmo/orca-client/companion-api';
import {
  keyedRows,
  matchHeardRows,
  pinHeardRows,
  placeHeardRows,
  queuedHeardRows,
  type SeenAt,
} from '@elmo/transcript/orca-transcript';

export type HeardSource = Readonly<{
  heardRowsFor: (sessionId: string) => readonly Turn[];
  forgetHeard: (sessionId: string, rowIds: readonly string[]) => void;
}>;

/** `rows` (Orca's, for this pane) with this chat's heard rows among them. */
export function useHeardRows(
  vm: HeardSource,
  sessionId: string,
  rows: readonly Turn[],
  items: readonly ItemView[],
  seenAt: SeenAt,
  queue: ChatQueue,
): Turn[] {
  const keys = useRef<Map<string, string>>(new Map());
  const pinned = useRef<Map<string, number>>(new Map());
  const hidden = useRef<Set<string>>(new Set());
  const heard = vm.heardRowsFor(sessionId);
  const settled = useMemo(() => {
    const matched = matchHeardRows(heard, items, seenAt);
    for (const [itemId, rowId] of matched.matched) keys.current.set(itemId, rowId);
    return matched;
  }, [heard, items, seenAt]);
  const { forgetHeard } = vm;
  useEffect(() => {
    if (settled.matched.size) forgetHeard(sessionId, [...settled.matched.values()]);
  }, [forgetHeard, sessionId, settled]);
  const drawn = useMemo(() => {
    const drawn = pinHeardRows(queuedHeardRows(settled.kept, queue.queuedMessages, hidden.current), items, pinned.current);
    return placeHeardRows(keyedRows(rows, keys.current), drawn, items);
  }, [items, queue, rows, settled]);
  // a row a queued card holds is the card's from then on: it leaves the chat's heard rows, so a deleted card
  // leaves nothing for this pane or the live one to draw again.
  useEffect(() => {
    const taken = heard.filter((row) => hidden.current.has(row.id)).map((row) => row.id);
    if (taken.length) forgetHeard(sessionId, taken);
  }, [drawn, forgetHeard, heard, sessionId]);
  return drawn;
}
