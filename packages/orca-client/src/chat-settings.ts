// Fire host file: one chat's settings, where it works, and the
// transcript width. Talks to the companion server only:
//   GET  /api/chats/{id}/options   agentSession.options, read
//   POST /api/chats/{id}/options   agentSession.setOption, a write (permission mode, model, effort, plan, fast)
//   GET  /api/chats/{id}/where     session.tabs.listAll + worktree.list + repo.list + status.get, read
// The width is one global setting kept in this browser's localStorage, as Orca's own web client does.
import { answered } from './request-error.ts';
import { runCommand } from '@elmo/surface/commands';
import { hasFallback } from '@elmo/surface/actions';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { type ChatOptions, type Fetch, type WorkspaceLocation } from './orca-tree';
import { useCompanionValue, useProjectedWorkspace } from './companion-projection';
import { chatOptionStore, useSharedChatOptions } from './chat-option-store';
import {
  DEFAULT_NATIVE_CHAT_WIDTH,
  NATIVE_CHAT_WIDTH_STORAGE_KEY,
  normalizeNativeChatWidth,
  type NativeChatWidth,
} from './orca/shared/native-chat-appearance-width';

export type ChatModelOption = Readonly<{
  id: string;
  label: string;
  isDefault: boolean;
  efforts: readonly string[];
  effortOptions?: readonly Readonly<{ value: string; label: string }>[];
  defaultEffort?: string | null;
  /** The host's one line about the model (Orca's model list shows it under the name). */
  description?: string | null;
  /** Claude only: the model takes the Fast speed (agentSession.options supportsFastMode). */
  supportsFastMode?: boolean;
}>;

/** One of another app's own chat settings, as its app declares it (its config: the values, its labels), and whether
 * it can be changed here (homes/chat.py chat_settings_view). */
export type ChatOwnSetting = Readonly<{
  key: string;
  title: string;
  value: string | null;
  choices: readonly Readonly<{ value: string; label: string }>[];
  editable: boolean;
}>;

/** agentSession.options as the server trims it (orca_chat.options_view). */
export type ChatSettingsOptions = Omit<ChatOptions, 'models'> &
  Readonly<{
    agent?: string;
    /** A read-only chat can report its selected model. */
    modelEditable?: boolean;
    modelChoices?: boolean;
    permissionMode?: string | null;
    reportedPermissionMode?: string | null;
    permissionModes?: readonly string[];
    interactionMode?: string | null;
    planSupported?: boolean;
    models: readonly ChatModelOption[];
    /** Another app's chat: its own permission setting, for Orca's chip (Orca's chats: permissionModes). */
    permission?: ChatOwnSetting | null;
    serviceTier?: string | null;
    /** Model-specific provider settings in the model popover. */
    settings?: readonly ChatOwnSetting[];
    /** Fire holds this app's default model and effort for new chats: the menu's pins,
     * written with the keys `default:model` and `default:effort`. Orca's chats: Orca's settings hold it. */
    pinsDefault?: boolean;
    /** What the user pinned (absent: the app's own default, the model marked isDefault). */
    pinned?: Readonly<{ model?: string; effort?: string }>;
  }>;

/** Orca's keys, or (another app's chat) a setting's own key, as its app names it. */
export type ChatOptionKey = 'permissionMode' | 'model' | 'effort' | 'interactionMode' | 'fastMode' | (string & {});

export type ChatWhere = WorkspaceLocation & Readonly<{
  sessionId: string;
  /** Another app's chat that takes no writes from here (one writer per chat): why, in words. */
  readOnly?: string | null;
  /** A send into it carries it on in a live copy (its app offers `continue`). */
  carriesOn?: boolean;
  /** A live copy: the chat it carries on (the panel's id, its title) and its app's name. */
  continues?: Readonly<{ sessionId: string; title: string; app: string }> | null;
}>;

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const body = await response.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

function errorOf(body: Record<string, unknown>, status: number): string {
  return typeof body.error === 'string' && body.error.trim() ? body.error : answered(status);
}

/** One write to Orca. Answers the chat's options as they read after it. The page runs it as the app's own command,
 *  chats.setOption (the window as data: the same name an agent uses); a given `fetcher` (tests) posts the
 *  route directly. */
export async function setChatOption(
  sessionId: string,
  key: ChatOptionKey,
  value: string,
  fetcher?: Fetch,
): Promise<ChatSettingsOptions> {
  if (!fetcher && hasFallback('chats.setOption')) {
    const [home] = sessionId.includes('~') ? sessionId.split('~', 1) : ['orca'];
    const answer = await runCommand('chats.setOption', { target: { home, kind: 'chat', id: sessionId }, key, value });
    const view = (answer.result as { view?: Record<string, unknown> } | undefined)?.view;
    if (!answer.ok || !view || view.ok === false) throw new Error(typeof view?.error === 'string' ? view.error : answer.message || 'Not changed');
    return view.options as ChatSettingsOptions;
  }
  fetcher ??= fetch; // no engine list on this page (a test, a page without it): the route itself
  const response = await fetcher(`/api/chats/${encodeURIComponent(sessionId)}/options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value }),
  });
  const body = await readJson(response);
  if (!response.ok || body.ok === false) throw new Error(errorOf(body, response.status));
  return body.options as ChatSettingsOptions;
}

export async function fetchChatWhere(sessionId: string, fetcher: Fetch = fetch): Promise<ChatWhere> {
  const response = await fetcher(`/api/chats/${encodeURIComponent(sessionId)}/where`);
  const body = await readJson(response);
  if (!response.ok) throw new Error(errorOf(body, response.status));
  return body as unknown as ChatWhere;
}

export type ChatSettingsState = Readonly<{
  options: ChatSettingsOptions | null;
  /** The setting being written, if any; the pickers take no other pick of it meanwhile. */
  pending: ChatOptionKey | null;
  error: string | null;
  set: (key: ChatOptionKey, value: string) => Promise<boolean>;
  loadChoices: () => Promise<void>;
  refreshPermissions: () => void;
}>;

/** The shared current options and the actions of a mounted picker. Its write is the page's chats.setOption (the same
 *  name an agent uses); a given `fetcher`, the tests', reads and writes the routes directly. */
export function useChatSettings(sessionId: string | null | undefined, fetcher?: Fetch): ChatSettingsState {
  const options = useSharedChatOptions(sessionId, true, fetcher ?? fetch);
  const store = chatOptionStore(fetcher ?? fetch);
  const livePermissions = useCompanionValue((snapshot) => Boolean(sessionId && (
    snapshot?.options?.[sessionId] || snapshot?.optionFields?.[sessionId]?.permissionMode !== undefined
  )));
  const [pending, setPending] = useState<ChatOptionKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(sessionId);
  current.current = sessionId;
  useEffect(() => {
    setError(null);
    setPending(null);
  }, [sessionId]);
  const loadChoices = useCallback(async () => {
    if (sessionId) await store.read(sessionId, true).catch(() => undefined);
  }, [sessionId, store]);
  const refreshPermissions = useCallback(() => {
    if (sessionId && !livePermissions) store.invalidate(sessionId);
  }, [sessionId, livePermissions, store]);
  const set = useCallback(
    async (key: ChatOptionKey, value: string) => {
      if (!sessionId) return false;
      setPending(key);
      setError(null);
      try {
        const next = await setChatOption(sessionId, key, value, fetcher);
        store.apply(sessionId, next);
        return true;
      } catch (exc) {
        if (current.current === sessionId) setError(exc instanceof Error ? exc.message : String(exc));
        return false;
      } finally {
        if (current.current === sessionId) setPending(null);
      }
    },
    [sessionId, fetcher, store],
  );
  return { options: options ?? null, pending, error, set, loadChoices, refreshPermissions };
}

/** Orca publishes the location with its tree. An app with extra per-chat facts can supply them on demand. */
export function useChatWhere(sessionId: string | null | undefined, fetcher: Fetch = fetch): ChatWhere | null {
  const workspace = useProjectedWorkspace(sessionId);
  const location = workspace?.location;
  const published = useMemo(() => sessionId && location ? { ...location, sessionId } : null, [sessionId, location]);
  const [where, setWhere] = useState<ChatWhere | null>(null);
  const placement = workspace?.id;
  const path = workspace?.path;
  const writable = useCompanionValue((snapshot) => sessionId ? snapshot?.options?.[sessionId]?.modelEditable : undefined);
  useEffect(() => {
    if (!sessionId || location) return;
    let current = true;
    void fetchChatWhere(sessionId, fetcher).then((next) => {
      if (current && next.sessionId === sessionId) setWhere(next);
    }, () => undefined);
    return () => { current = false; };
  }, [sessionId, fetcher, placement, location, path, writable]);
  return published ?? (where?.sessionId === sessionId ? where : null);
}

// ── the transcript width: one global setting ───────────────────────────────

const widthListeners = new Set<() => void>();

export function readChatWidth(): NativeChatWidth {
  try {
    return normalizeNativeChatWidth(globalThis.localStorage?.getItem(NATIVE_CHAT_WIDTH_STORAGE_KEY));
  } catch {
    return DEFAULT_NATIVE_CHAT_WIDTH;
  }
}

/** Marks the page (`html[data-chat-width]`); the shell's stylesheet sets the transcript width from it. */
export function applyChatWidth(width: NativeChatWidth = readChatWidth()): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.chatWidth = width;
}

export function writeChatWidth(width: NativeChatWidth): void {
  const next = normalizeNativeChatWidth(width);
  try {
    // Comfortable is the default, so it is stored as nothing, as Orca normalises it away.
    if (next === DEFAULT_NATIVE_CHAT_WIDTH) globalThis.localStorage?.removeItem(NATIVE_CHAT_WIDTH_STORAGE_KEY);
    else globalThis.localStorage?.setItem(NATIVE_CHAT_WIDTH_STORAGE_KEY, next);
  } catch {
    // Private windows can refuse storage; the width still applies to this page.
  }
  applyChatWidth(next);
  for (const listener of widthListeners) listener();
}

function subscribeChatWidth(listener: () => void): () => void {
  widthListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === NATIVE_CHAT_WIDTH_STORAGE_KEY) {
      applyChatWidth();
      listener();
    }
  };
  globalThis.addEventListener?.('storage', onStorage);
  return () => {
    widthListeners.delete(listener);
    globalThis.removeEventListener?.('storage', onStorage);
  };
}

export function useChatWidth(): [NativeChatWidth, (width: NativeChatWidth) => void] {
  const width = useSyncExternalStore(subscribeChatWidth, readChatWidth, () => DEFAULT_NATIVE_CHAT_WIDTH);
  useEffect(() => applyChatWidth(width), [width]);
  return [width, writeChatWidth];
}

// The stored width applies as soon as this module loads, before any gear is drawn.
applyChatWidth();
