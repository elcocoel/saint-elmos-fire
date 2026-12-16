// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/queue/NativeChatQueuedMessageRows.tsx (the cards as a sortable list: a
//     grip over each card's queue mark, the insertion line, Up and Down on the grip, a 4 px drag threshold)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Phosphor DotsSixVertical for lucide's GripVertical; the grip's tooltip is its title;
// fm-queue-* classes (../../../native-chat-queue.css); no i18n and no zustand (the movable ids are memoized here).
'use client';

import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { DotsSixVertical } from '@phosphor-icons/react';
import type { QueuedMessageCard } from '../../../shared/queued-cards';
import type { QueuedMessageReorder } from './use-orca-queued-reorder';

export type QueuedMessageDragPresentation = {
  rowRef: Ref<HTMLLIElement>;
  rowStyle: CSSProperties;
  grip: ReactNode;
  insertion: 'before' | 'after' | undefined;
};

type Props = {
  cards: QueuedMessageCard[];
  reorder?: QueuedMessageReorder;
  renderCard: (card: QueuedMessageCard, drag?: QueuedMessageDragPresentation) => ReactNode;
};

export const REORDER_LABEL = 'Reorder message';
export const REORDER_HINT = 'Drag to reorder, or use the Up and Down arrow keys.';

// Consume fresh render callbacks below the memoized sortable hooks.
const QueuedMessageRenderer = createContext<{ renderCard: Props['renderCard']; move: QueuedMessageReorder['move'] } | null>(null);
const pointerOptions = { activationConstraint: { distance: 4 } };

export function OrcaQueuedMessageRows(props: Props): ReactNode {
  if (!props.reorder) {
    return props.cards.map((card) => props.renderCard(card));
  }
  // A changed membership or host cancels a drag; order publications keep stable row identities.
  const membership = props.cards.map((card) => card.messageId).sort().join('\u0000');
  return <SortableQueuedMessages key={`${props.reorder.scope}:${membership}`} {...props} reorder={props.reorder} />;
}

function SortableQueuedMessages({ cards, reorder, renderCard }: Props & { reorder: QueuedMessageReorder }) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const sensors = useSensors(useSensor(PointerSensor, pointerOptions));
  const accessibility = useMemo(() => ({ screenReaderInstructions: { draggable: REORDER_HINT } }), []);
  const movableKey = cards.filter((card) => card.hold !== 'sending').map((card) => card.messageId).join('\u0000');
  const movableIds = useMemo(() => (movableKey ? movableKey.split('\u0000') : []), [movableKey]);
  const [drag, setDrag] = useState<{ from: string; over: string } | null>(null);
  const fromIndex = drag ? movableIds.indexOf(drag.from) : -1;
  const overIndex = drag ? movableIds.indexOf(drag.over) : -1;
  const renderer = useMemo(() => ({ renderCard, move: reorder.move }), [renderCard, reorder.move]);
  return (
    <QueuedMessageRenderer.Provider value={renderer}>
      <DndContext
        sensors={sensors}
        accessibility={accessibility}
        collisionDetection={closestCenter}
        onDragStart={({ active }) => setDrag({ from: String(active.id), over: String(active.id) })}
        onDragOver={({ active, over }) => setDrag(over ? { from: String(active.id), over: String(over.id) } : null)}
        onDragCancel={() => setDrag(null)}
        onDragEnd={({ active, over }) => {
          setDrag(null);
          if (!mounted.current || !over || active.id === over.id) return;
          const from = movableIds.indexOf(String(active.id));
          const to = movableIds.indexOf(String(over.id));
          if (from !== -1 && to !== -1) {
            void reorder.move(String(active.id), from < to ? { afterMessageId: String(over.id) } : { beforeMessageId: String(over.id) });
          }
        }}
      >
        <SortableContext items={movableIds} strategy={verticalListSortingStrategy}>
          {cards.map((card) => (
            <SortableQueuedMessage
              key={card.messageId}
              card={card}
              movableIds={movableIds}
              pending={reorder.pending}
              insertion={
                card.messageId === drag?.over && fromIndex !== overIndex ? (fromIndex < overIndex ? 'after' : 'before') : undefined
              }
            />
          ))}
        </SortableContext>
      </DndContext>
    </QueuedMessageRenderer.Provider>
  );
}

const SortableQueuedMessage = memo(function SortableQueuedMessage({
  card,
  movableIds,
  pending,
  insertion,
}: {
  card: QueuedMessageCard;
  movableIds: string[];
  pending: boolean;
  insertion: QueuedMessageDragPresentation['insertion'];
}) {
  const sortable = useSortable({ id: card.messageId, disabled: card.hold === 'sending' || pending });
  const renderer = useContext(QueuedMessageRenderer);
  if (!renderer) throw new Error('Queued message renderer is missing');
  const movable = card.hold !== 'sending';
  return renderer.renderCard(card, {
    rowRef: sortable.setNodeRef,
    rowStyle: { transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition },
    insertion,
    grip: movable ? (
      <span className="fm-queue-grip-slot">
        <button
          type="button"
          className="fm-queue-icon-button fm-queue-grip"
          ref={sortable.setActivatorNodeRef}
          {...sortable.attributes}
          {...sortable.listeners}
          aria-label={REORDER_LABEL}
          title={REORDER_HINT}
          aria-keyshortcuts="ArrowUp ArrowDown"
          aria-disabled={pending}
          onKeyDown={(event) => {
            if (pending || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
            event.preventDefault();
            const index = movableIds.indexOf(card.messageId);
            const neighbor = movableIds[index + (event.key === 'ArrowUp' ? -1 : 1)];
            if (neighbor) {
              void renderer.move(card.messageId, event.key === 'ArrowUp' ? { beforeMessageId: neighbor } : { afterMessageId: neighbor });
            }
          }}
        >
          <DotsSixVertical aria-hidden="true" />
        </button>
      </span>
    ) : null,
  });
});
