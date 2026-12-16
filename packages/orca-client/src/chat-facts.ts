// Fire host file: the side panel's optional second line under a chat, the facts Orca
// has about it (the model running it, its effort, how full its context is), in --type-item-secondary like
// the composer's where line. Off by default; "Show model line" in the rail's Appearance menu turns it on,
// a per-browser setting kept in localStorage.
//
// Orca has no call that answers this for many chats at once, so each row reads its own chat's
// agentSession.options through the companion (GET /api/chats/{id}/options), only while the line is on and
// only for the rows drawn, sharing the on-demand options read with the composer.
// The same read gives each row its context fullness (the composer wheel's numbers),
// drawn as a stroke around the row's logo; it is read for the rows in view, and again when a row's chat changes state.
import { useJournalContext } from './live-usage';
import { useEffect, useRef, useSyncExternalStore } from 'react';

import { type ChatContext, type ChatOptions } from './orca-tree';
import { chatOptionStore, useSharedChatOptions } from './chat-option-store';
import { nativeChatLevelShortLabel } from '@elmo/ui/orca/shared/native-chat-session-option-labels';

export const MODEL_LINE_STORAGE_KEY = 'fire.panel-model-line';

// ── the setting ───────────────────────────────────────────────────────────

const listeners = new Set<() => void>();

export function readModelLine(): boolean {
  try {
    return globalThis.localStorage?.getItem(MODEL_LINE_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function writeModelLine(on: boolean): void {
  try {
    if (on) globalThis.localStorage?.setItem(MODEL_LINE_STORAGE_KEY, 'on');
    else globalThis.localStorage?.removeItem(MODEL_LINE_STORAGE_KEY);
  } catch {
    // A private window: the line follows this page only.
  }
  memo = on;
  for (const listener of listeners) listener();
}

let memo: boolean | null = null;
const snapshot = () => (memo ??= readModelLine());

// A setting every Fire device shares (@elmo/surface/shared-settings): a change on another device arrives as a storage event.
globalThis.addEventListener?.('storage', (event: StorageEvent) => {
  if (event.key !== MODEL_LINE_STORAGE_KEY) return;
  memo = readModelLine();
  for (const listener of listeners) listener();
});

export function useModelLine(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot,
    () => false,
  );
  return [on, writeModelLine];
}

// ── the facts ─────────────────────────────────────────────────────────────

/** "Claude Opus 5.5 · XHigh · 47%": the model's label (else its id), the effort's short name, the context used. */
export function chatFactsLine(options: Pick<ChatOptions, 'model' | 'effort' | 'context'> & { models?: readonly { id: string; label: string }[] }): string {
  const parts: string[] = [];
  if (options.model) parts.push(options.models?.find((m) => m.id === options.model)?.label || options.model);
  if (options.effort) parts.push(nativeChatLevelShortLabel(options.effort));
  if (options.context && Number.isFinite(options.context.percentage)) parts.push(`${options.context.percentage}%`);
  return parts.join(' · ');
}

/** Read the row's model line from the shared options snapshot. */
export function useChatFacts(sessionId: string, enabled: boolean): string | null | undefined {
  const options = useSharedChatOptions(sessionId, enabled);
  const journal = useJournalContext(sessionId);
  if (!enabled) return null;
  return options ? chatFactsLine({ ...options, context: journal ?? options.context }) || null : undefined;
}

/** The live journal supplies context. Rows without a journal refresh when their chat changes phase. */
export function useChatContext(sessionId: string, enabled: boolean, finished: number | null | undefined): ChatContext | null | undefined {
  const journal = useJournalContext(sessionId);
  const needsOptions = enabled && !journal;
  const options = useSharedChatOptions(sessionId, needsOptions);
  const previous = useRef({ sessionId, finished });
  useEffect(() => {
    if (needsOptions && finished != null && previous.current.sessionId === sessionId && previous.current.finished !== finished) {
      chatOptionStore().invalidate(sessionId);
    }
    previous.current = { sessionId, finished };
  }, [sessionId, needsOptions, finished]);
  return journal ?? options?.context;
}
