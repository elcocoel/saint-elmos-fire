// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/queue/NativeChatQueuedMessageList.tsx (the queued drafts outside the
//     transcript, above the dock: a bordered box, its header "Queued · N" with the collapse toggle, or "Paused"
//     with Clear all and Resume, and the cards in a short scrolling list)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Phosphor icons for lucide's (CaretDown/CaretRight, WarningCircle, Trash, Play); the toggle's tooltip is its
//     title; fm-queue-* classes on Fire's tokens (../../../native-chat-queue.css, which each door's main.tsx imports); no i18n.
//   - After Steer, Delete or Clear, focus goes back to the composer through `focusComposer` (Orca also tries an
//     open prompt card first; Fire's consent card takes no focus).
//   - The cards are Orca's sortable rows (OrcaQueuedMessageRows.tsx; no reorder while a card is edited), the
//     list grows while a card is edited (Orca: 18rem instead of 10rem), and focus returns to the composer
//     when an edit closes.
'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CaretDown, CaretRight, Play, Trash, WarningCircle } from '@phosphor-icons/react';
import {
  headSteerableQueuedMessageCard,
  queuedMessageCardCaption,
  queuedMessageCardNeedsAttention,
} from '../../../shared/queued-cards';
import { OrcaQueuedMessageCard, PendingIcon } from './OrcaQueuedMessageCard';
import { OrcaQueuedMessageRows } from './OrcaQueuedMessageRows';
import type { OrcaQueuedMessagesController, QueuedMessagesPendingAction } from './use-orca-queued-messages';

/** Keep host-held drafts outside the transcript until consumed; keep the live region mounted for the first card. */
export function OrcaQueuedMessageList({
  controller,
  steerHeld = false,
  focusComposer,
}: {
  controller: OrcaQueuedMessagesController;
  /** The chat reads Stopping: no card steers into the turn a Stop is ending. */
  steerHeld?: boolean;
  /** Where focus goes once Steer, Delete or Clear takes the focused card away; given the list's region. */
  focusComposer?: (region: HTMLElement | null) => void;
}) {
  const regionRef = useRef<HTMLDivElement>(null);
  const queueRef = useRef<HTMLDivElement>(null);
  const { cards, pause } = controller;
  const listId = useId();
  const [expanded, setExpanded] = useState(true);
  // Collapsing is local to this queue's run: once it empties, the next card shows open.
  if (cards.length === 0 && !expanded) {
    setExpanded(true);
  }
  const newest = cards.at(-1);
  const steerableHead = controller.queueCapable ? headSteerableQueuedMessageCard(cards) : null;
  const attentionCard = !expanded ? cards.find(queuedMessageCardNeedsAttention) : undefined;
  const attentionCaption = attentionCard ? queuedMessageCardCaption(attentionCard) : null;
  const listRef = useRef<HTMLUListElement>(null);
  const newestIsPersons = newest !== undefined && !newest.from;
  const shownIds = useRef<ReadonlySet<string> | null>(null);
  // Before paint, so the new card never shows a frame before the scroll.
  useLayoutEffect(() => {
    const appended =
      shownIds.current !== null &&
      shownIds.current.size > 0 &&
      newest !== undefined &&
      !shownIds.current.has(newest.messageId);
    shownIds.current = new Set(cards.map((card) => card.messageId));
    // The list opens on the next card to send; a card the person just queued is shown instead.
    if (appended && newestIsPersons && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [cards, newest, newestIsPersons]);
  // Refocus only if focus stayed on the queue.
  const refocusAfter = (action: Promise<unknown>): void => {
    void action.then(() => {
      const active = document.activeElement;
      if (!active || active === document.body || queueRef.current?.contains(active)) {
        focusComposer?.(regionRef.current);
      }
    });
  };
  const editingId = controller.editor?.messageId;
  const wasEditing = useRef(editingId);
  useEffect(() => {
    const closed = wasEditing.current !== undefined && editingId === undefined;
    wasEditing.current = editingId;
    if (closed) refocusAfter(Promise.resolve());
  });
  return (
    <div ref={regionRef} aria-live="polite" className="fm-queue-region">
      {cards.length > 0 ? (
        <div ref={queueRef} className="fm-queue fm-transcript-box">
          <div className="fm-queue-box">
            <QueueHeader
              count={cards.length}
              attentionCaption={attentionCaption}
              pause={pause}
              queuePending={controller.queuePending}
              clearCapable={controller.clearCapable}
              expanded={expanded}
              listId={listId}
              onToggle={() => setExpanded(!expanded)}
              onClearAll={() => refocusAfter(controller.clear())}
              onResume={() => refocusAfter(controller.resume())}
            />
            <ul
              ref={listRef}
              id={listId}
              // Hidden, not unmounted: an open edit keeps its typing while the list is collapsed.
              hidden={!expanded}
              aria-label="Queued messages"
              className="fm-queue-list"
              data-editing={controller.editor ? 'true' : undefined}
            >
              <OrcaQueuedMessageRows
                cards={cards}
                reorder={controller.editor ? undefined : controller.reorder}
                renderCard={(card, drag) => (
                  <OrcaQueuedMessageCard
                    key={card.messageId}
                    card={card}
                    drag={drag}
                    showsSteerShortcut={card === steerableHead}
                    agentWorking={controller.isWorking}
                    steerHeld={steerHeld}
                    pending={controller.pending(card.messageId)}
                    onSteer={() => refocusAfter(controller.steer(card.messageId))}
                    onDelete={() => refocusAfter(controller.remove(card.messageId))}
                    onEdit={controller.editCapable ? () => controller.edit(card.messageId) : undefined}
                    editor={controller.editor?.messageId === card.messageId ? controller.editor : undefined}
                    editDisabled={controller.editor !== undefined}
                  />
                )}
              />
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function QueueHeader({
  count,
  attentionCaption,
  pause,
  queuePending,
  clearCapable,
  expanded,
  listId,
  onToggle,
  onClearAll,
  onResume,
}: {
  count: number;
  attentionCaption: string | null;
  pause: { reason: string } | null;
  queuePending: QueuedMessagesPendingAction | null;
  clearCapable: boolean;
  expanded: boolean;
  listId: string;
  onToggle: () => void;
  onClearAll: () => void;
  onResume: () => void;
}) {
  const toggleLabel = expanded ? 'Collapse' : 'Expand';
  return (
    <div className="fm-queue-head" data-paused={pause ? 'true' : undefined} data-expanded={expanded ? 'true' : 'false'}>
      <p className="fm-queue-head-label">{pause ? 'Paused' : 'Queued'}</p>
      <span aria-hidden="true">·</span>
      <span className="fm-queue-count" data-attention={attentionCaption ? 'true' : undefined}>
        {count}
      </span>
      {attentionCaption ? (
        <span className="fm-queue-attention">
          <WarningCircle aria-hidden="true" />
          <span className="fm-queue-attention-text">{attentionCaption}</span>
        </span>
      ) : null}
      {pause ? (
        <>
          {/* Each greys during the other: a Resume would send the cards a Clear is deleting. */}
          <button type="button" className="fm-queue-button" disabled={!clearCapable || queuePending !== null} onClick={onClearAll}>
            <PendingIcon pending={queuePending === 'clear'}>
              <Trash aria-hidden="true" />
            </PendingIcon>
            Clear all
          </button>
          <button type="button" className="fm-queue-button" data-surface-human-only="" disabled={queuePending !== null} onClick={onResume}>
            <PendingIcon pending={queuePending === 'resume'}>
              <Play aria-hidden="true" />
            </PendingIcon>
            Resume
          </button>
        </>
      ) : null}
      <button
        type="button"
        className="fm-queue-icon-button"
        aria-label="Queued messages"
        title={toggleLabel}
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={onToggle}
      >
        {expanded ? <CaretDown aria-hidden="true" /> : <CaretRight aria-hidden="true" />}
      </button>
    </div>
  );
}
