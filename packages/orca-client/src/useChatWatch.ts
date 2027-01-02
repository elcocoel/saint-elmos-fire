// Fire host file (split panes). A watched pane's live view of a
// chat that is not the one voice and typing go to: GET /api/chats/{id}/watch, the
// server's read-only mirror of that chat's Orca history (watch.py). A snapshot, then
// item / removed / state frames. Nothing here sends, cancels or answers.
// Road item A11 (a chat's state stays visible in a pane that isn't selected): the feed also carries
// Orca's queue (`watch_queue` frames and the snapshot's `queue`) and the approvals Orca waits on (`actionablePromptIds`
// on the snapshot and state frames), so the watched pane draws the queued cards and the approval card.
'use client';

import { useEffect, useRef, useState } from 'react';
import { openEventStream } from '@elmo/ui/event-streams';
import { EMPTY_CHAT_QUEUE, type ChatQueue, type ItemView } from './companion-api';
import { appNameOf } from './homes';

export type WatchedChat = Readonly<{
  items: readonly ItemView[];
  working: boolean;
  error: string | null;
  /** First-seen times for items Orca does not timestamp (orcaTranscript's seenAt). */
  seenAt: ReadonlyMap<string, string>;
  /** Orca's queued cards for this chat. */
  queue: ChatQueue;
  /** The prompts Orca waits on in this chat (its approvals' item ids), A11. */
  actionable: readonly string[];
  /** The chat was read, or can't be: until then `items` is empty because nothing is known yet, not because the chat is. */
  ready: boolean;
  /** The engine has said that the chat's app hasn't given the chat yet: it is still starting, or slow. */
  waiting: boolean;
}>;

const NONE: readonly string[] = Object.freeze([]);
const EMPTY: WatchedChat = Object.freeze({ items: [], working: false, error: null, seenAt: new Map(), queue: EMPTY_CHAT_QUEUE, actionable: NONE, ready: false, waiting: false });

type Frame = Readonly<{
  event: string;
  sessionId?: string;
  items?: ItemView[];
  item?: ItemView;
  itemIds?: string[];
  working?: boolean;
  error?: string | null;
  /** On the snapshot: false while the chat's app hasn't given the chat yet. */
  read?: boolean;
  actionablePromptIds?: string[];
  queue?: Partial<ChatQueue>;
}> & Partial<ChatQueue>;

/** Orca's queue fields off a frame, as the live lane's `chat_queue` carries them. */
function queueOf(fields: Partial<ChatQueue> | undefined): ChatQueue {
  return {
    queuedMessages: fields?.queuedMessages ?? [],
    queuePause: fields?.queuePause ?? null,
    nextQueuedMessageId: fields?.nextQueuedMessageId ?? null,
  };
}

export function useChatWatch(sessionId: string | null): WatchedChat {
  // The view is the chat's it was read for: in the render where `sessionId` changes, before the effect below clears it,
  // the last chat's rows are not this one's.
  const [held, setView] = useState<{ sessionId: string | null; view: WatchedChat }>({ sessionId: null, view: EMPTY });
  const seenAt = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    setView({ sessionId, view: EMPTY });
    seenAt.current = new Map();
    if (!sessionId) return;
    const items = new Map<string, ItemView>();
    let working = false;
    let error: string | null = null;
    let queue: ChatQueue = EMPTY_CHAT_QUEUE;
    let actionable: readonly string[] = NONE;
    let read = false;
    let answered = false; // the feed's snapshot came
    const seen = seenAt.current;
    const note = (item: ItemView) => {
      if (!seen.has(item.itemId)) seen.set(item.itemId, new Date().toISOString());
      items.set(item.itemId, item);
    };
    const commit = () => setView({ sessionId, view: { items: [...items.values()], working, error, seenAt: seen, queue, actionable, ready: read || error !== null, waiting: answered && !read && error === null } });

    const source = openEventStream(`/api/chats/${encodeURIComponent(sessionId)}/watch`);
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        error = 'This chat isn’t live';
        commit();
      }
    };
    source.onmessage = (message) => {
      let frame: Frame;
      try {
        frame = JSON.parse(message.data) as Frame;
      } catch {
        return;
      }
      if (frame.sessionId && frame.sessionId !== sessionId) return;
      switch (frame.event) {
        case 'watch_snapshot':
          items.clear();
          for (const item of frame.items ?? []) note(item);
          working = !!frame.working;
          error = frame.error ?? null;
          queue = queueOf(frame.queue);
          actionable = frame.actionablePromptIds ?? NONE;
          read = frame.read !== false;
          answered = true;
          break;
        case 'watch_item':
          if (frame.item) note(frame.item);
          error = null;
          break;
        case 'watch_removed':
          for (const id of frame.itemIds ?? []) items.delete(id);
          break;
        case 'watch_state': // the last of a chat's first reading
          read = true;
          working = !!frame.working;
          actionable = frame.actionablePromptIds ?? NONE;
          break;
        case 'watch_queue':
          queue = queueOf(frame);
          break;
        case 'watch_error':
          error = frame.error === undefined ? `${appNameOf(sessionId)} didn’t answer` : frame.error;
          break;
        default:
          return;
      }
      commit();
    };
    return () => source.close();
  }, [sessionId]);

  return held.sessionId === sessionId ? held.view : EMPTY;
}
