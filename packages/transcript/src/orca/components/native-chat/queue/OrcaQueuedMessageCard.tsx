// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/queue/NativeChatQueuedMessageCard.tsx (one queued message: the queue
//     mark, the sender when another agent sent it, one truncated line with "Show full message", the caption,
//     Steer or Send, Delete)
//   src/renderer/src/components/native-chat/queue/NativeChatPendingIcon.tsx (the spinner only after 200 ms)
//   src/renderer/src/components/native-chat/queue/use-native-chat-clipped-line.ts (is the line clipped?)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Phosphor icons for lucide's: Queue (ListEnd), ArrowElbowDownRight (CornerDownRight), PaperPlaneTilt (Send),
//     Trash (Trash2), CaretDown (ChevronDown), WarningCircle (AlertCircle), CircleNotch (the spinner).
//   - Orca's Tooltip is the button's title, as in Fire's other ports; the head card's title carries the
//     Cmd/Ctrl+Shift+Enter chord in Orca's keys.
//   - fm-queue-* classes, styled in ../../../native-chat-queue.css with Fire's tokens; no i18n.
//   - The drag grip over the queue mark and the insertion line (OrcaQueuedMessageRows.tsx); "More actions" →
//     "Edit message" in Fire's popover (NativeChatPopover, in place of Radix's DropdownMenu); the editor in
//     place of the card (Orca: NativeChatQueuedMessageComposer, "Editing message" over its own composer; here a
//     text field with Save and Cancel, Enter saves, Escape cancels; Fire's composer takes no liberties).
//   - The sender line reads "From" and the senders' names as text (opening a sender's chat needs Orca's tabs).
'use client';

import { getShortcutState, shortcutLabel, shortcutPlatform, subscribeToShortcuts } from '@elmo/ui/shortcuts';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  ArrowElbowDownRight,
  CaretDown,
  CircleNotch,
  DotsThree,
  PaperPlaneTilt,
  PencilSimple,
  Queue,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import { Popover, usePopover } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';
import {
  queuedMessageCardCaption,
  queuedMessageCardLine,
  queuedMessageCardNeedsAttention,
  queuedMessageCardSendNow,
  type QueuedMessageCard,
} from '../../../shared/queued-cards';
import {
  agentMessageSenderDisplayName,
  agentMessageSendersShown,
  UNNAMED_SENDER_LABEL,
  type AgentMessageSource,
} from '../../../shared/agent-message-presentation';
import type { QueuedMessagesPendingAction } from './use-orca-queued-messages';
import type { QueuedMessageInlineEditor } from './use-orca-queued-edit';
import { appleKeyboard } from '@elmo/ui/client-platform';
import type { QueuedMessageDragPresentation } from './OrcaQueuedMessageRows';

/** Deferred so a fast local round-trip never flashes a spinner; the button greys at once. */
const PENDING_SPINNER_DELAY_MS = 200;

export function isMacPlatform(): boolean {
  return appleKeyboard(true);
}

/** The chord Orca's tooltip shows on the head card. */
export function steerChordLabel(mac?: boolean): string {
  return shortcutLabel('chat.steerQueue', mac === undefined ? shortcutPlatform() : mac ? 'darwin' : 'linux');
}

export function PendingIcon({ pending, children }: { pending: boolean; children: ReactNode }) {
  const [showSpinner, setShowSpinner] = useState(false);
  useEffect(() => {
    if (!pending) {
      setShowSpinner(false);
      return;
    }
    const timer = setTimeout(() => setShowSpinner(true), PENDING_SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pending]);
  return showSpinner ? <CircleNotch className="fm-queue-spin" aria-hidden="true" /> : <>{children}</>;
}

/** Measure only the collapsed line; keep its last verdict while expanded so the toggle stays put. */
function useClippedLine(): [boolean, (line: HTMLElement | null) => void] {
  const [clipped, setClipped] = useState(false);
  const observerRef = useRef<ResizeObserver | null>(null);
  const measureLine = useCallback((line: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!line) return;
    const measure = () => setClipped(line.scrollWidth > line.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    observerRef.current = new ResizeObserver(measure);
    observerRef.current.observe(line);
  }, []);
  return [clipped, measureLine];
}

function QueuedSenders({ from }: { from: AgentMessageSource }) {
  const { shown, more } = agentMessageSendersShown(from);
  return (
    <div className="fm-queue-sender">
      <span>From</span>
      {shown.length === 0 ? <span className="fm-queue-sender-name">{UNNAMED_SENDER_LABEL}</span> : null}
      {shown.map((sender, index) => {
        const label = agentMessageSenderDisplayName(sender);
        return (
          <Fragment key={`${sender.party.address}:${index}`}>
            <span className="fm-queue-sender-name" title={label}>{label}</span>
            {index < shown.length - 1 ? <span aria-hidden="true" className="fm-queue-sender-comma">,</span> : null}
          </Fragment>
        );
      })}
      {more > 0 ? <span className="fm-queue-sender-more">+{more}</span> : null}
    </div>
  );
}

export function OrcaQueuedMessageCard({
  card,
  showsSteerShortcut,
  agentWorking,
  steerHeld = false,
  pending = null,
  onSteer,
  onDelete,
  onEdit,
  editor,
  editDisabled = false,
  drag,
}: {
  card: QueuedMessageCard;
  /** Only the head card answers Cmd/Ctrl+Shift+Enter; only it may show the chord. */
  showsSteerShortcut: boolean;
  /** The agent is working: a steerable card's action reads Steer, otherwise Send. */
  agentWorking: boolean;
  /** The chat reads Stopping: the card waits for the stop. */
  steerHeld?: boolean;
  /** Disable the card during its own action or Clear all; spin only the pressed action. */
  pending?: QueuedMessagesPendingAction | null;
  onSteer: () => void;
  onDelete: () => void;
  /** Absent when the host cannot edit in place: the card then offers no Edit at all. */
  onEdit?: () => void;
  /** This card is being edited here: the editor replaces its text and its actions. */
  editor?: QueuedMessageInlineEditor;
  /** Another card in this pane is being edited. */
  editDisabled?: boolean;
  drag?: QueuedMessageDragPresentation;
}) {
  const caption = queuedMessageCardCaption(card);
  const line = queuedMessageCardLine(card);
  const returned = card.state === 'returned';
  const attention = queuedMessageCardNeedsAttention(card);
  const sendNow = queuedMessageCardSendNow(card, agentWorking);
  const busy = pending !== null;
  // Allow inspecting clipped text before acting; another agent may have authored the card.
  useSyncExternalStore(subscribeToShortcuts, getShortcutState);
  const [expanded, setExpanded] = useState(false);
  const [clipped, measureLine] = useClippedLine();
  const textId = useId();
  const expandLabel = expanded ? 'Show less' : 'Show full message';
  if (editor) {
    return (
      // The editor fills the row.
      <li className="fm-queue-card" data-queued-message-id={card.messageId} data-queued-message-state={card.state} data-editing="true">
        <QueuedMessageEditor editor={editor} sender={card.from ? <QueuedSenders from={card.from} /> : null} />
      </li>
    );
  }
  return (
    <li
      ref={drag?.rowRef}
      style={drag?.rowStyle}
      className="fm-queue-card"
      data-queued-message-id={card.messageId}
      data-queued-message-state={card.state}
      data-head={showsSteerShortcut ? 'true' : undefined}
      data-grip={drag?.grip ? 'true' : undefined}
    >
      {drag?.insertion ? <span aria-hidden="true" className="fm-queue-insertion" data-at={drag.insertion} /> : null}
      <div className="fm-queue-card-row">
        <span className="fm-queue-card-mark">
          {attention && !drag?.grip ? (
            <WarningCircle className="fm-queue-card-alert" aria-hidden="true" />
          ) : (
            <Queue className="fm-queue-card-mark-icon" aria-hidden="true" />
          )}
          {drag?.grip}
        </span>
        <div className="fm-queue-card-main">
          {card.from ? <QueuedSenders from={card.from} /> : null}
          {expanded ? null : (
            <p ref={measureLine} className="fm-queue-card-line" title={line}>
              {line}
            </p>
          )}
          {caption ? (
            <p className="fm-queue-card-caption" data-tone={returned ? 'error' : undefined}>
              {attention && drag?.grip ? <WarningCircle className="fm-queue-card-caption-alert" aria-hidden="true" /> : null}
              {caption}
            </p>
          ) : null}
        </div>
        {card.imageCount ? (
          <span className="fm-queue-card-images" title={card.imageCount === 1 ? '1 image' : `${card.imageCount} images`}>
            {card.imageCount}
          </span>
        ) : null}
        {expanded || clipped ? (
          <button
            type="button"
            className="fm-queue-icon-button"
            aria-label={expandLabel}
            title={expandLabel}
            aria-expanded={expanded}
            aria-controls={expanded ? textId : undefined}
            onClick={() => setExpanded(!expanded)}
          >
            <CaretDown className="fm-queue-caret" data-open={expanded ? 'true' : undefined} aria-hidden="true" />
          </button>
        ) : null}
        {/* Nothing acts on a send still on its way: the host holds no card for it yet. */}
        {card.hold === 'sending' ? null : (
          <>
            {/* A command never steers: its Send shows only while the agent is idle. */}
            {card.waitsForAgent ? null : (
              <button
                type="button"
                className="fm-queue-button"
                data-surface-human-only=""
                title={showsSteerShortcut ? `${sendNow.hint}  ${steerChordLabel()}` : sendNow.hint}
                onClick={onSteer}
                disabled={steerHeld || busy}
              >
                <PendingIcon pending={pending === 'send'}>
                  {sendNow.steers ? <ArrowElbowDownRight aria-hidden="true" /> : <PaperPlaneTilt aria-hidden="true" />}
                </PendingIcon>
                {sendNow.label}
              </button>
            )}
            <button
              type="button"
              className="fm-queue-icon-button"
              aria-label="Delete"
              title="Delete"
              disabled={busy}
              onClick={onDelete}
            >
              <PendingIcon pending={pending === 'delete'}>
                <Trash aria-hidden="true" />
              </PendingIcon>
            </button>
            {/* The host refuses an edit of a command or an automation's run (Orca's card: `!card.notEditable`). */}
            {!card.notEditable && onEdit ? <MoreActions disabled={busy} editDisabled={editDisabled} onEdit={onEdit} /> : null}
          </>
        )}
      </div>
      {expanded ? (
        <p id={textId} className="fm-queue-card-full">
          {line}
        </p>
      ) : null}
    </li>
  );
}

/** Orca's "More actions" menu on a card: Edit message. */
function MoreActions({ disabled, editDisabled, onEdit }: { disabled: boolean; editDisabled: boolean; onEdit: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = usePopover(trigger, 'end', 176);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="fm-queue-icon-button"
        aria-label="More actions"
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        disabled={disabled}
        onClick={() => menu.setOpen(!menu.open)}
      >
        <DotsThree aria-hidden="true" />
      </button>
      {menu.open ? (
        <Popover onClose={() => menu.close()} place={menu.place} panel={menu.panel} label="More actions" className="fm-queue-menu">
          <button
            type="button"
            role="menuitem"
            className="fm-queue-menu-item"
            disabled={editDisabled}
            onClick={() => {
              menu.close(false);
              onEdit();
            }}
          >
            <PencilSimple aria-hidden="true" />
            Edit message
          </button>
        </Popover>
      ) : null}
    </>
  );
}

/** The card's editor: "Editing message" over a text field, with Save and Cancel. */
function QueuedMessageEditor({ editor, sender }: { editor: QueuedMessageInlineEditor; sender: ReactNode }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!editor.acquiring) field.current?.focus();
  }, [editor.acquiring]);
  // Keep the editor in view inside the short list (Orca's reveal).
  useLayoutEffect(() => {
    const element = row.current;
    const list = element?.closest('ul');
    if (!element || !list || !list.clientHeight) return;
    const bounds = list.getBoundingClientRect();
    const content = element.getBoundingClientRect();
    const top = bounds.top + list.clientTop;
    const bottom = top + list.clientHeight;
    const delta = content.height > list.clientHeight ? content.bottom - bottom
      : content.top < top ? content.top - top : Math.max(0, content.bottom - bottom);
    if (delta) list.scrollTop += delta;
  }, []);
  return (
    <div ref={row} className="fm-queue-editor" data-queued-message-editor="true" data-surface-human-only="">
      <div className="fm-queue-editor-head">
        <PencilSimple aria-hidden="true" />
        <span>Editing message</span>
        {sender}
      </div>
      <textarea
        ref={field}
        className="fm-queue-editor-field"
        aria-label="Edit message"
        value={editor.text}
        rows={2}
        disabled={editor.acquiring || editor.saving}
        onChange={(event) => editor.change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            editor.cancel();
          } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (editor.canSave) editor.save();
          }
        }}
      />
      <div className="fm-queue-editor-actions">
        <button type="button" className="fm-queue-button" onClick={editor.cancel} disabled={editor.saving}>
          Cancel
        </button>
        <button type="button" className="fm-queue-button" data-primary="true" onClick={editor.save} disabled={!editor.canSave}>
          <PendingIcon pending={editor.saving}>{null}</PendingIcon>
          Save
        </button>
      </div>
    </div>
  );
}
