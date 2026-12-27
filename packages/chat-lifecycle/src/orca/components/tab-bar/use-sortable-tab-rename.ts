// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-bar/use-sortable-tab-rename.ts (the field's
//   state: snapshot the name once, commit at most once, handle only requests addressed to this tab),
//   terminal-tab-rename-request.ts (a rename request addressed to one tab) and the keys of
//   use-tab-rename-return-focus.ts (Enter keeps, Escape drops, never mid-composition).
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. One hook for every place a chat's name is drawn: a pane tab, a panel row, a hidden row. The request is
//      addressed to the place the menu was asked from (its `anchor`, the right-clicked element), else to the first
//      place showing that chat; a module list replaces Orca's window event (same purpose: only that place redraws).
//   2. The commit goes to the chat lifecycle's `rename` (the engine's route: Orca's agentSession.rename, or the app's
//      own rename), not to a tab's custom title. An unchanged name sends nothing.
//   3. The name drawn is the one shown at once (@elmo/orca-client/chat-rename): the new name until the list has it.
//   4. `canRename`: Orca's chats always; another app's when it offers rename (offers.ts).
//   6. A terminal tab renames too (Orca's tab.rename on a terminal): its name goes to terminals.rename
//      (@elmo/side-pane/terminal-tabs renameTerminalTab), not to the chat lifecycle.
//   7. A field a finger opened takes the cursor inside the touch, so the iPad and iPhone bring their keyboard.
//   5. After Enter or Escape nothing keeps keyboard focus (the field goes; a held Space stays push-to-talk), where Orca
//      returns focus to the chat's composer.
'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { normalizeChatName, useShownTitle } from '@elmo/orca-client/chat-rename';
import { focusOpened } from '@elmo/ui/finger-focus';
import { useOffers } from '@elmo/orca-client/offers';
import { useChatLifecycle } from '../../../lifecycle-context';
import { renameTerminalTab } from '@elmo/side-pane/terminal-tabs';
import { isTerminalTab } from '@elmo/transcript/orca/store/split-model';

type Opener = { sessionId: string; owner: () => unknown; open: () => void };
const openers = new Set<Opener>();

/** Is there a place drawing this chat that can open its name field (a tab or a row; a hidden row has none)? */
export function canOpenChatRename(sessionId: string): boolean {
  return [...openers].some((opener) => opener.sessionId === sessionId);
}

/** Open the name field for this chat where `anchor` is (the right-clicked tab or row), else where it first shows. */
export function requestChatRename(sessionId: string, anchor?: unknown): boolean {
  const here = [...openers].filter((opener) => opener.sessionId === sessionId);
  const pick = (anchor ? here.find((opener) => opener.owner() === anchor) : undefined) ?? here[0];
  pick?.open();
  return pick !== undefined;
}

export function useChatRename({
  sessionId,
  title,
  owner,
  enabled = true,
}: {
  sessionId: string;
  /** The list's name for the chat. */
  title: string;
  /** The element this place draws (what a right-click passes as the menu's anchor). */
  owner?: { readonly current: unknown } | null;
  /** False for what isn't a chat (a file tab). */
  enabled?: boolean;
}) {
  const lifecycle = useChatLifecycle();
  const offered = useOffers(sessionId, 'rename');
  // A place that draws this chat's name as a field (a chat tab or row, with a lifecycle that renames)…
  const terminal = isTerminalTab(sessionId);
  const placed = enabled && (terminal || typeof lifecycle?.rename === 'function');
  // …and whose app takes a rename (Orca's always; another app's when it offers it; a terminal's app always).
  const canRename = placed && (terminal || offered);
  const shownTitle = useShownTitle(sessionId, title);
  const [isEditing, setIsEditing] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const snapshotRef = useRef('');
  const renameFocusFrameRef = useRef<number | null>(null);
  // Why: onBlur fires during Input unmount; mark rename resolved so it can't re-commit and overwrite discarded edits.
  const committedOrCancelledRef = useRef(false);

  const handleRenameOpen = useCallback(() => {
    if (!canRename) return;
    committedOrCancelledRef.current = false;
    // Why: snapshot the name once; a new name from the list mid-edit (its agent naming it) doesn't overwrite the edit.
    snapshotRef.current = shownTitle;
    setRenameValue(shownTitle);
    setIsEditing(true);
  }, [canRename, shownTitle]);

  const commitRename = useCallback(() => {
    if (committedOrCancelledRef.current) return;
    committedOrCancelledRef.current = true;
    setIsEditing(false);
    if (normalizeChatName(renameValue) === normalizeChatName(snapshotRef.current)) return; // unchanged: nothing sent
    if (terminal) void renameTerminalTab(sessionId, renameValue).catch(() => lifecycle?.notify?.('Could not rename the terminal.'));
    else lifecycle?.rename?.(sessionId, renameValue);
  }, [lifecycle, renameValue, sessionId, terminal]);

  const cancelRename = useCallback(() => {
    committedOrCancelledRef.current = true;
    setIsEditing(false);
  }, []);

  const setRenameInputElement = useCallback((input: HTMLInputElement | null) => {
    if (renameFocusFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(renameFocusFrameRef.current);
    }
    renameFocusFrameRef.current = null;
    if (!input) return;
    const focus = () => {
      renameFocusFrameRef.current = null;
      input.focus();
      input.select();
    };
    // Why: defer past the menu's teardown; key off input mount so name updates don't re-select edited text.
    // A finger's field takes it at once: iOS brings the keyboard only inside the touch (@elmo/ui/finger-focus).
    renameFocusFrameRef.current = focusOpened(focus);
  }, []);

  const onRenameKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent?.isComposing) return;
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Enter') commitRename();
    else cancelRename();
  }, [cancelRename, commitRename]);

  // Update the opener's refs after commit so a re-render never publishes stale handlers.
  const openRef = useRef(handleRenameOpen);
  const ownerRef = useRef(owner);
  useEffect(() => {
    openRef.current = handleRenameOpen;
    ownerRef.current = owner;
  });
  // Only a place that draws the field answers a request, and makes the menu offer the row (greyed with the app's
  // words when its app doesn't offer rename: then the request opens nothing).
  useEffect(() => {
    if (!placed) return undefined;
    const opener: Opener = { sessionId, owner: () => ownerRef.current?.current ?? null, open: () => openRef.current() };
    openers.add(opener);
    return () => {
      openers.delete(opener);
    };
  }, [placed, sessionId]);

  return {
    canRename,
    shownTitle,
    isEditing,
    renameValue,
    setRenameValue,
    handleRenameOpen,
    commitRename,
    cancelRename,
    setRenameInputElement,
    onRenameKeyDown,
  };
}
