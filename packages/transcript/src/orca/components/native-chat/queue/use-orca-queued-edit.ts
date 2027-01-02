// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/queue/editing/use-structured-agent-session-queued-edit.ts (edit a queued
//     card in place: one editor per pane, a delivery hold lease while it is open, a compare-and-set Save, and the
//     outcomes: saved, changed meanwhile, already sent or removed, not editable)
//   src/shared/queued-message-edit-lease.ts (the lease: acquire, renew every 30 s, acquire again once expired,
//     release on close)
//   src/shared/queued-message-edit.ts (QUEUED_EDIT_NOTICE_COPY: the outcome notices)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Orca edits inside its own composer; Fire's composer takes no liberties, so the card's editor is a text field
//     with Save and Cancel (OrcaQueuedMessageCard.tsx). Text only: a card's images stay as they are (Orca's Update
//     without `images` keeps them).
//   - The lease and Save are engine routes (`editHold`, `update`); the engine fingerprints the body it holds at the
//     acquire, and Save sends the fingerprint the lease answered, so a newer text is never overwritten.
//   - An edit that can no longer be saved goes back into the chat box after its draft (`handBack`, Orca's hand-back),
//     and the notice is said by the host (`notice`) instead of a toast. Orca's reopen-on-newer-text after "changed"
//     is not ported: the edit is in the chat box, and Edit opens the newer text.
//   - What the person pointed at on a page stays out of the field; Save puts it back (engine queue_routes.py).
//   - A finger's keyboard comes with the press on Edit and waits for the engine's answer (@elmo/ui/finger-focus).
import { useCallback, useEffect, useRef, useState } from 'react';
import { holdKeyboard } from '@elmo/ui/finger-focus';
import type { QueuedMessage } from '@elmo/orca-client/companion-api';
import { queuedMessageEditText } from '@elmo/orca-chat/generated/chat.js';
import { queuedMessageOwnWords, type QueuedMessageCard } from '../../../shared/queued-cards';

export const QUEUED_EDIT_LEASE_RENEW_MS = 30_000;

export const QUEUED_EDIT_NOTICE_COPY = {
  editChanged: 'This message changed while you were editing. Your edit is in the chat box.',
  editChangedNotSaved: "This message changed while you were editing. Your edit wasn't saved.",
  editGone: 'This message was already sent or removed. Your edit is in the chat box.',
  editFailed: "This message can't be edited.",
} as const;

export type OrcaQueueEditActions = {
  /** Orca's queuedMessageEditHold through the engine: its answer, or null when the engine could not be reached. */
  editHold: (messageId: string, editId: string, action: 'acquire' | 'renew' | 'release') => Promise<Record<string, unknown> | null>;
  /** Orca's queuedMessageUpdate: its answer, or null. */
  update: (messageId: string, text: string, expectedBodyFingerprint: string) => Promise<Record<string, unknown> | null>;
  notice: (text: string) => void;
  /** Put the words into the chat box, after what it already holds; false when there is no chat box to take them. */
  handBack: (text: string) => boolean;
};

export type QueuedMessageInlineEditor = {
  messageId: string;
  text: string;
  change: (text: string) => void;
  acquiring: boolean;
  saving: boolean;
  canSave: boolean;
  save: () => void;
  cancel: () => void;
};

type Edit = {
  messageId: string;
  editId: string;
  base: string;
  text: string;
  /** The body the lease holds and Save expects to replace; null until the lease is held. */
  fingerprint: string | null;
  acquiring: boolean;
  saving: boolean;
  closed: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

let editSerial = 0;
const newEditId = () => `${Date.now()}-${(++editSerial).toString(16)}${Math.random().toString(16).slice(2, 10)}`;

/** Orca's queuedMessageEditableText, lifted: a command, an automation's run, or a block an edit can't carry is not a draft. */
function editableText(message: QueuedMessage): string | null {
  const words = queuedMessageEditText(message.body);
  return words === null ? null : queuedMessageOwnWords(message.body, words);
}

export function useOrcaQueuedEdit(args: {
  enabled: boolean;
  messages: readonly QueuedMessage[];
  cards: readonly QueuedMessageCard[];
  actions: OrcaQueueEditActions | undefined;
}): { editor: QueuedMessageInlineEditor | undefined; begin: (messageId: string) => void; capable: boolean } {
  const { enabled, messages, cards, actions } = args;
  const capable = enabled && actions !== undefined;
  const active = useRef<Edit | null>(null);
  const [shown, setShown] = useState<Edit | null>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const render = useCallback((edit: Edit | null) => {
    active.current = edit;
    setShown(edit ? { ...edit } : null);
  }, []);

  const close = useCallback((edit: Edit | null = active.current) => {
    if (!edit || edit.closed) return;
    edit.closed = true;
    clearTimeout(edit.timer);
    if (active.current === edit) render(null);
    void actionsRef.current?.editHold(edit.messageId, edit.editId, 'release');
  }, [render]);

  /** Return dirty words to the chat box when the card can no longer take them. */
  const handBack = useCallback((edit: Edit): boolean => edit.text !== edit.base && edit.text.trim() !== ''
    && (actionsRef.current?.handBack(edit.text) ?? false), []);

  const lost = useCallback((edit: Edit, status: unknown) => {
    if (edit.closed) return;
    if (status === 'not-editable') {
      actionsRef.current?.notice(QUEUED_EDIT_NOTICE_COPY.editFailed);
    } else if (!edit.acquiring && (status === 'gone' || status === 'changed')) {
      const handed = handBack(edit);
      if (handed) actionsRef.current?.notice(status === 'gone' ? QUEUED_EDIT_NOTICE_COPY.editGone : QUEUED_EDIT_NOTICE_COPY.editChanged);
    }
    close(edit);
  }, [close, handBack]);

  /** The lease: held, renewed every 30 s, acquired again once expired; an unanswered call tries again later. */
  const keepAlive = useCallback((edit: Edit, answer: Record<string, unknown> | null) => {
    if (edit.closed) return;
    const status = answer?.status;
    if (status === 'changed' || status === 'gone' || status === 'not-editable') {
      lost(edit, status);
      return;
    }
    let action: 'acquire' | 'renew' = 'renew';
    if (status === 'held') {
      if (typeof answer?.fingerprint === 'string') edit.fingerprint = answer.fingerprint;
      if (edit.acquiring) {
        edit.acquiring = false;
        if (active.current === edit) render(edit);
      }
    } else {
      // Expired, or no answer: hold it again.
      action = 'acquire';
      if (edit.acquiring && active.current === edit) {
        // An unanswered lease never gates typing; Save waits for a held lease.
        edit.acquiring = false;
        render(edit);
      }
    }
    edit.timer = setTimeout(() => {
      void actionsRef.current?.editHold(edit.messageId, edit.editId, action).then((next) => keepAlive(edit, next));
    }, QUEUED_EDIT_LEASE_RENEW_MS);
  }, [lost, render]);

  const begin = useCallback((messageId: string) => {
    // One editor per pane: another card's Edit waits for this one's Save or Cancel.
    if (active.current || !capable) return;
    const message = messages.find((entry) => entry.messageId === messageId);
    const text = message ? editableText(message) : null;
    if (!message || text === null) return;
    const edit: Edit = { messageId, editId: newEditId(), base: text, text, fingerprint: null, acquiring: true, saving: false, closed: false };
    render(edit);
    // The field takes words once the engine has answered; a finger's keyboard comes with the press and waits for it.
    const letGo = holdKeyboard();
    void actionsRef.current?.editHold(messageId, edit.editId, 'acquire').then((answer) => {
      keepAlive(edit, answer);
      if (active.current !== edit) letGo();
    });
  }, [capable, keepAlive, messages, render]);

  const save = useCallback(async () => {
    const edit = active.current;
    if (!edit || edit.acquiring || edit.saving) return;
    if (edit.text === edit.base) {
      close(edit);
      return;
    }
    if (edit.fingerprint === null || edit.text.trim() === '') return;
    edit.saving = true;
    render(edit);
    const result = await actionsRef.current?.update(edit.messageId, edit.text, edit.fingerprint);
    if (edit.closed) return;
    edit.saving = false;
    const status = result?.status;
    if (status === 'updated' || status === 'unchanged') {
      close(edit);
    } else if (status === 'changed') {
      actionsRef.current?.notice(handBack(edit) ? QUEUED_EDIT_NOTICE_COPY.editChanged : QUEUED_EDIT_NOTICE_COPY.editChangedNotSaved);
      close(edit);
    } else if (status === 'gone') {
      if (handBack(edit)) actionsRef.current?.notice(QUEUED_EDIT_NOTICE_COPY.editGone);
      close(edit);
    } else {
      // Refused (not editable) or unanswered: the words stay in the editor; the host has said why.
      if (status === 'not-editable') actionsRef.current?.notice(QUEUED_EDIT_NOTICE_COPY.editFailed);
      render(edit);
    }
  }, [close, handBack, render]);

  // The card left the queue (sent or deleted) while being edited: its words go back to the chat box.
  useEffect(() => {
    const edit = active.current;
    if (!edit || edit.saving || cards.some((card) => card.messageId === edit.messageId)) return;
    if (handBack(edit)) actionsRef.current?.notice(QUEUED_EDIT_NOTICE_COPY.editGone);
    close(edit);
  }, [cards, close, handBack]);

  // The pane going away ends the edit and frees the card.
  useEffect(() => () => close(), [close]);

  const editor: QueuedMessageInlineEditor | undefined = shown
    ? {
        messageId: shown.messageId,
        text: shown.text,
        change: (text: string) => {
          const edit = active.current;
          if (!edit || edit.closed) return;
          edit.text = text;
          render(edit);
        },
        acquiring: shown.acquiring,
        saving: shown.saving,
        canSave: !shown.acquiring && !shown.saving && shown.fingerprint !== null && shown.text.trim() !== '',
        save: () => void save(),
        cancel: () => close(),
      }
    : undefined;
  return { editor, begin, capable };
}
