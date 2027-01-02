// Fire host file: the chat navigator's two reads and its pure merge.
//   GET /api/chats/{id}/outline              every user message, oldest first (agentSession.conversationOutline)
//   GET /api/chats/{id}/history?before=SEQ   the items just before a sequence (agentSession.history "before")
import { answered } from '@elmo/orca-client/request-error';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { railWords, type NativeChatRailOutlineEntry } from './orca/components/native-chat/viewport/rail/native-chat-message-rail-items';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type OutlineEntry = Readonly<{
  itemId: string;
  sequence: number;
  preview: string;
  imageCount: number;
  reply?: string;
  turnKey?: string;
}>;

export type OlderPage = Readonly<{ items: readonly ItemView[]; hasOlder: boolean; oldestSequence: number | null }>;

async function json(response: Response): Promise<Record<string, unknown>> {
  const parsed = await response.json().catch(() => null);
  if (!response.ok) {
    const error = parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
      ? (parsed as { error: string }).error
      : answered(response.status);
    throw new Error(error);
  }
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

export async function fetchOutline(sessionId: string, fetcher: Fetch = fetch): Promise<OutlineEntry[]> {
  const body = await json(await fetcher(`/api/chats/${encodeURIComponent(sessionId)}/outline`));
  return Array.isArray(body.entries) ? (body.entries as OutlineEntry[]) : [];
}

export async function fetchOlder(sessionId: string, before: number, limit = 200, fetcher: Fetch = fetch, signal?: AbortSignal): Promise<OlderPage> {
  const body = await json(await fetcher(`/api/chats/${encodeURIComponent(sessionId)}/history?before=${before}&limit=${limit}`, signal ? { signal } : undefined));
  return {
    items: Array.isArray(body.items) ? (body.items as ItemView[]) : [],
    hasOlder: body.hasOlder === true,
    oldestSequence: typeof body.oldestSequence === 'number' ? body.oldestSequence : null,
  };
}

const sequenceOf = (item: ItemView) => (typeof item.sequence === 'number' ? item.sequence : 0);

/** The pane's items: the paged-in older ones, then the live window (the live copy wins), oldest first. */
export function mergeItems(older: readonly ItemView[], loaded: readonly ItemView[]): readonly ItemView[] {
  if (older.length === 0) return loaded;
  const live = new Set(loaded.map((item) => item.itemId));
  return [...older.filter((item) => !live.has(item.itemId)), ...loaded].sort((a, b) => sequenceOf(a) - sequenceOf(b));
}

/** The oldest sequence the pane holds, or null before anything has arrived. */
export function oldestHeld(items: readonly ItemView[]): number | null {
  let oldest: number | null = null;
  for (const item of items) {
    if (typeof item.sequence === 'number' && (oldest === null || item.sequence < oldest)) oldest = item.sequence;
  }
  return oldest;
}

/** Outline entries older than what the pane holds, as rail items (Orca's NativeChatRailOutlineEntry). */
export function olderOutline(outline: readonly OutlineEntry[], held: number | null): NativeChatRailOutlineEntry[] {
  if (held === null) return [];
  return outline
    .filter((entry) => entry.sequence < held)
    .map((entry) => ({
      id: entry.itemId,
      text: railWords(entry.preview, entry.imageCount > 0),
      hasImages: entry.imageCount > 0,
      reply: entry.reply,
      turnKey: entry.turnKey,
      sequence: entry.sequence,
    }));
}

/** One outline read: for which chat, user-message count and epoch, and its answer. */
export type OutlineRead = { sessionId: string; userCount: number; epoch: string | undefined; run: Promise<readonly OutlineEntry[]>; failed?: boolean };

/** The outline lists a chat's user messages and is asked by chat alone. Opening a chat used to read it three times
 *  (once per step of the chat arriving: its epoch, then its floor), each answer the same. The last read is kept when
 *  the chat and its user-message count are the same and the epoch only became known (or the floor moved); a new user
 *  message, another chat or another epoch reads again. */
export function outlineRead(last: OutlineRead | null, want: { sessionId: string; userCount: number; epoch: string | undefined },
  read: () => Promise<readonly OutlineEntry[]>): OutlineRead {
  if (last && !last.failed && last.sessionId === want.sessionId && last.userCount === want.userCount
    && (last.epoch === want.epoch || last.epoch === undefined)) { last.epoch = want.epoch; return last; }
  const next: OutlineRead = { ...want, run: read() };
  // a failed read is never kept: the next step reads again, as before
  next.run.catch(() => { next.failed = true; });
  return next;
}
