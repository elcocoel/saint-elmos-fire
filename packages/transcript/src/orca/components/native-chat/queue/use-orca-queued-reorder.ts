// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/queue/use-structured-agent-session-queued-reorder.ts (a drag's new order
//     shows at once and holds until the host publishes the queue again; one move at a time)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the move is one engine route (`move`, Orca's answer back); a refusal is said by the
// host (`notice`, the view model's attention row) instead of a toast; no i18n.
import { useCallback, useRef, useState } from 'react';
import type { QueuedMessageCard } from '../../../shared/queued-cards';

export type QueuedMessageMoveAnchor =
  | { beforeMessageId: string | null; afterMessageId?: never }
  | { afterMessageId: string; beforeMessageId?: never };

export type QueuedMessageReorder = {
  scope: string;
  pending: boolean;
  move: (messageId: string, anchor: QueuedMessageMoveAnchor) => Promise<void>;
};

export const QUEUE_MOVE_CHANGED = 'The queue changed before this move. Try dragging the message again.';

export function useOrcaQueuedReorder(
  cards: QueuedMessageCard[],
  scope: string,
  write: ((messageId: string, anchor: QueuedMessageMoveAnchor) => Promise<Record<string, unknown> | null>) | undefined,
  notice: (text: string) => void,
): { cards: QueuedMessageCard[]; reorder?: QueuedMessageReorder } {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{ scope: string; base: QueuedMessageCard[]; cards: QueuedMessageCard[] } | null>(null);
  const move = useCallback(
    async (messageId: string, anchor: QueuedMessageMoveAnchor) => {
      if (busy.current || !write) return;
      const movable = cards.filter((card) => card.hold !== 'sending');
      const moving = movable.find((card) => card.messageId === messageId);
      const remaining = movable.filter((card) => card !== moving);
      const anchorId = anchor.afterMessageId ?? anchor.beforeMessageId;
      const at = anchorId == null ? remaining.length : remaining.findIndex((card) => card.messageId === anchorId);
      if (!moving || at < 0) return;
      remaining.splice(at + (anchor.afterMessageId ? 1 : 0), 0, moving);
      const movableSet = new Set(movable);
      let nextMovable = 0;
      const optimistic = {
        scope,
        base: cards,
        cards: cards.map((card) => (movableSet.has(card) ? (remaining[nextMovable++] ?? card) : card)),
      };
      busy.current = true;
      setPending(true);
      setPreview(optimistic);
      try {
        const result = await write(messageId, anchor);
        if (!result || (result.status !== 'moved' && result.status !== 'unchanged')) {
          setPreview((current) => (current === optimistic ? null : current));
          // No answer was already said by the host; an answer other than moved means the queue moved under us.
          if (result) notice(QUEUE_MOVE_CHANGED);
        }
      } finally {
        busy.current = false;
        setPending(false);
      }
    },
    [cards, notice, scope, write],
  );
  return {
    // Any publication supersedes the preview, including another client's concurrent move.
    cards: preview?.scope === scope && preview.base === cards ? preview.cards : cards,
    ...(write ? { reorder: { scope, pending, move } } : {}),
  };
}
