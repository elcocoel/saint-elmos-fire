// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/queue/use-structured-agent-session-queued-messages.ts (the queue's
//     controller: the cards, one action at a time per card, Clear all and Resume refusing each other, the head
//     card the chord steers)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - The host's queue arrives from the engine's `chat_queue` frame (through Fire's view model, never a second
//     event stream), and each action is one engine route (`actions`), not Orca's mutate/admit envelope: the
//     engine signs the call (engine/fire_engine/queue_routes.py).
//   - A failed action is said by the host (the view model's attention row), not by a toast here.
//   - Orca's reorder (use-orca-queued-reorder.ts) and edit in place (use-orca-queued-edit.ts), composed here as
//     Orca's controller composes them; without the host's `move`/`edit` actions a card offers neither.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatQueue } from '@elmo/orca-client/companion-api';
import {
  headSteerableQueuedMessageCard,
  queuedCardsOf,
  queuedMessagesQueuePause,
  type QueuedMessageCard,
} from '../../../shared/queued-cards';
import { useOrcaQueuedReorder, type QueuedMessageMoveAnchor, type QueuedMessageReorder } from './use-orca-queued-reorder';
import { useOrcaQueuedEdit, type OrcaQueueEditActions, type QueuedMessageInlineEditor } from './use-orca-queued-edit';

export type QueuedMessagesPendingAction = 'send' | 'delete' | 'resume' | 'clear';

/** The host's three queue writes; each settles true when the host took it. */
export type OrcaQueueActions = {
  /** Orca's Steer while the agent works, its Send when idle. */
  send: (messageId: string) => Promise<boolean>;
  remove: (messageId: string) => Promise<boolean>;
  resume: () => Promise<boolean>;
  /** Orca's drag reorder: its answer, or null when the engine could not be reached. */
  move?: (messageId: string, anchor: QueuedMessageMoveAnchor) => Promise<Record<string, unknown> | null>;
  /** Orca's edit in place. */
  edit?: OrcaQueueEditActions;
  /** What the host says about a queue action (Orca's toasts; here the attention row). */
  notice?: (text: string) => void;
};

export type OrcaQueuedMessagesController = {
  cards: QueuedMessageCard[];
  reorder?: QueuedMessageReorder;
  /** Cards can show unsent messages without host queue support; steer then has no effect. */
  queueCapable: boolean;
  /** Clear all waits for actions in flight so it cannot silently clear fewer cards than shown. */
  clearCapable: boolean;
  /** Host pause reason for sendable cards; accept future reason strings from newer hosts. */
  pause: { reason: string } | null;
  resume: () => Promise<boolean>;
  clear: () => Promise<boolean>;
  /** Resume or Clear all on its way: both header actions grey, and the pressed one spins. */
  queuePending: QueuedMessagesPendingAction | null;
  /** Card action or enclosing Clear in flight; disable the card and spin the pressed control. */
  pending: (messageId: string) => QueuedMessagesPendingAction | null;
  /** Send-now into the running turn. */
  steer: (messageId: string) => Promise<void>;
  remove: (messageId: string) => Promise<void>;
  /** The host edits cards in place; without it a card offers no Edit. */
  editCapable: boolean;
  editor: QueuedMessageInlineEditor | undefined;
  edit: (messageId: string) => void;
  /** Cmd/Ctrl+Shift+Enter: steer the head card; absent while there is no head card to steer. */
  steerHead: (() => boolean) | undefined;
  /** The agent is working, so a card's send steers into its turn. */
  isWorking: boolean;
};

const CLEAR_DELETE_CONCURRENCY = 8;
/** Held by Resume and Clear all, so each refuses the other; message ids never contain NUL. */
const QUEUE_KEY = '\u0000queue';

/** Orca's mapSettledWithConcurrency (shared/map-with-concurrency.ts), cut to what Clear all needs. */
async function mapSettled<T, R>(values: readonly T[], limit: number, run: (value: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(values.length);
  let next = 0;
  const worker = async () => {
    while (next < values.length) {
      const index = next++;
      try {
        results[index] = { status: 'fulfilled', value: await run(values[index]!) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}

export function useOrcaQueuedMessages(args: {
  /** The pane's chat is the live one: its queue can be acted on. */
  enabled: boolean;
  queue: ChatQueue;
  /** A turn is running, whoever started it. */
  isWorking: boolean;
  /** The chat's app takes words into its running turn. */
  appSteers?: boolean;
  actions: OrcaQueueActions;
}): OrcaQueuedMessagesController {
  const { enabled, queue, isWorking, appSteers = true, actions } = args;
  const projected = useMemo(() => queuedCardsOf(queue, isWorking, appSteers), [queue, isWorking, appSteers]);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const notice = useCallback((text: string) => actionsRef.current.notice?.(text), []);
  const move = useCallback(
    (messageId: string, anchor: QueuedMessageMoveAnchor) => actionsRef.current.move?.(messageId, anchor) ?? Promise.resolve(null),
    [],
  );
  const reordered = useOrcaQueuedReorder(projected, 'queue', enabled && actions.move ? move : undefined, notice);
  const cards = reordered.cards;
  const editing = useOrcaQueuedEdit({ enabled, messages: queue.queuedMessages, cards, actions: actions.edit });
  const editingId = editing.editor?.messageId;
  const cardsRef = useRef(cards);
  useEffect(() => {
    cardsRef.current = cards;
  }, [cards]);

  // Refs close same-frame double-click/chord races before disabled state renders.
  const inFlightRef = useRef(new Map<string, QueuedMessagesPendingAction>());
  const [inFlight, setInFlight] = useState<ReadonlyMap<string, QueuedMessagesPendingAction>>(() => new Map());
  const run = useCallback(
    async <T,>(keys: readonly string[], pending: QueuedMessagesPendingAction, action: () => Promise<T>): Promise<T | false> => {
      const held = inFlightRef.current;
      if (keys.some((key) => held.has(key))) return false;
      keys.forEach((key) => held.set(key, pending));
      setInFlight(new Map(held));
      try {
        return await action();
      } finally {
        keys.forEach((key) => held.delete(key));
        setInFlight(new Map(held));
      }
    },
    [],
  );

  const steer = useCallback(async (messageId: string): Promise<void> => {
    await run([messageId], 'send', () => actionsRef.current.send(messageId));
  }, [run]);

  const remove = useCallback(async (messageId: string): Promise<void> => {
    await run([messageId], 'delete', () => actionsRef.current.remove(messageId));
  }, [run]);

  const steerHead = useCallback((): boolean => {
    if (!enabled) return false;
    const head = headSteerableQueuedMessageCard(cardsRef.current);
    if (!head || editingIdRef.current === head.messageId || inFlightRef.current.has(head.messageId)) return false;
    void steer(head.messageId);
    return true;
  }, [enabled, steer]);
  const editingIdRef = useRef(editingId);
  editingIdRef.current = editingId;
  const steerableHead = enabled ? headSteerableQueuedMessageCard(cards) : null;
  // The same checks as the press, read from rendered state, so the composer never offers a dead steer.
  const headSteers = steerableHead !== null && editingId !== steerableHead.messageId && !inFlight.has(steerableHead.messageId);

  const resume = useCallback(
    async (): Promise<boolean> => (await run([QUEUE_KEY], 'resume', () => actionsRef.current.resume())) === true,
    [run],
  );
  const pause = useMemo(() => queuedMessagesQueuePause(cards, queue.queuePause), [cards, queue.queuePause]);

  const clearCapable = !cards.some((card) => card.hold === 'sending' || inFlight.has(card.messageId));
  const clear = useCallback(async (): Promise<boolean> => {
    const messageIds = cardsRef.current.filter((card) => card.hold !== 'sending').map((card) => card.messageId);
    if (!clearCapable || messageIds.length === 0) return false;
    // Refused while any of these cards is in flight; each shows busy until the whole Clear settles.
    const done = await run([QUEUE_KEY, ...messageIds], 'clear', async () => {
      const results = await mapSettled(messageIds, CLEAR_DELETE_CONCURRENCY, (messageId) => actionsRef.current.remove(messageId));
      return results.every((result) => result.status === 'fulfilled' && result.value === true);
    });
    return done === true;
  }, [clearCapable, run]);

  return {
    cards,
    reorder: editing.editor ? undefined : reordered.reorder,
    queueCapable: enabled,
    clearCapable,
    pause,
    resume,
    clear,
    queuePending: inFlight.get(QUEUE_KEY) ?? null,
    pending: (messageId) => inFlight.get(messageId) ?? null,
    steer,
    remove,
    editCapable: editing.capable,
    editor: editing.editor,
    edit: editing.begin,
    steerHead: headSteers ? steerHead : undefined,
    isWorking,
  };
}
