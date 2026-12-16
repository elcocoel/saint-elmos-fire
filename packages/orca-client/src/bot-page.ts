// An Orca bot's page for the right panel (GET /api/bots/{id}/page, engine/fire_engine/orca_bot_page.py): Home (the
// header's line, items, automations), Connectors and Chats, as Orca 1.4.301 draws its bot page. Read-only.
import { useEffect, useRef, useState } from 'react';

export type BotPageChat = Readonly<{
  id: string;
  title: string;
  origin: string;
  home: boolean;
  /** Orca's word: the chat ended. A chat whose tab closed is not closed (it opens as a tab again). */
  closed: boolean;
  /** Orca has a tab open for it. */
  tab: boolean;
  live: string;
  unread: boolean;
  lastActiveAt: number;
  line: string;
  running: number;
  needsYou: number;
  /** The workers this chat started (bots.chatTree), listed under it: each with its Dispatch, and the chat it runs in
   *  when Fire knows it (the engine's with_worker_chats), so its row opens that chat. */
  workers?: readonly BotPageWorker[];
  /** A terminal-only automation run listed as a chat (BotChatTreeChat.run), and its terminal when Orca lists it. */
  run?: Readonly<{ automationId: string; runId: string; worktreeId?: string; paneKey?: string }> | null;
  terminal?: string;
}>;

/** A worker under its chat (BotChatTreeWorker, as fire_engine/orca_bot_page.py worker_view passes it). */
export type BotPageWorker = Readonly<{
  key: string; title: string; state: string; startedAt?: number; settledAt?: number; agent?: string; summary?: string;
  branch?: string; note?: string; waitsOnBackground?: true; idle?: true; dispatchId?: string; chat?: string;
  /** Where it runs (worktreeId, paneKey), its workspace's name, the terminal it runs in when Orca lists one (a terminal
   *  worker's, or a pane's), and a terminal-only automation run's run. */
  worktreeId?: string; paneKey?: string; workspace?: string; terminal?: string;
  run?: Readonly<{ automationId: string; runId: string }>;
}>;

/** A Needs you item's open question (BotItem.question): the asking comment's event and its decisions' quick replies. */
export type BotPageQuestion = Readonly<{
  eventId: string; text: string; gist: string;
  decisions: readonly Readonly<{ question: string; replies: readonly Readonly<{ label: string; detail?: string; recommended: boolean }>[]; multi?: true }>[];
}>;
export type BotPageItem = Readonly<{
  uid: string; number?: number | null; title: string; status: string | null; updatedAt: number; othersLastEventId?: string | null;
  /** Needs you's question, which the row's hover card shows. */
  question?: BotPageQuestion | null;
}>;
/** Up next (BotUpNextSection): Look around's suggestions, new ones first. */
export type BotPageUpNext = Readonly<{ items: readonly Readonly<{ id: string; title: string; why: string; new: boolean }>[]; running: boolean; newCount: number }>;
export type BotPageItemGroup = Readonly<{ id: string; title: string; folded: boolean; items: readonly BotPageItem[] }>;
export type BotPageAutomation = Readonly<{
  /** An automation's id (Run now, Pause, Delete); absent on Look around, Tidy up and waits. */
  id?: string | null;
  kind: 'tidy-up' | 'look-around' | 'automation' | 'wait';
  name: string;
  on: boolean;
  running: boolean;
  failed: boolean;
  nextAt: number | null;
  /** An automation on a schedule (Orca's CalendarClock), not on an event (its Zap). */
  scheduled?: boolean;
  /** The next run as the card says it ("8 PM", "Thu, 8 AM"); null when the row says no time. */
  time: string | null;
  /** A wait's automation, by which an item's wait chip finds its card, and its deadline (null: none). */
  waitId?: string;
  until?: number | null;
}>;
export type BotPageConnector = Readonly<{ kind: string; title: string }>;

export type BotPage = Readonly<{
  bot: Readonly<{ id: string; name: string; agent: string | null; paused: boolean; homeChat: string | null }>;
  /** The header's line when the row says nothing: "Idle", "Running …", "Idle · next 8 PM · Look around". */
  line: string;
  needsYou: number;
  /** `seenEventId`: the user's seen mark on the bot's items (Bot.itemsSeen as `e41`); a row's dot compares with it. */
  items: Readonly<{ groups: readonly BotPageItemGroup[]; count: number; needsYou: number; seenEventId?: string }>;
  automations: readonly BotPageAutomation[];
  connectors: readonly BotPageConnector[];
  connectorsNeedingOwner: number;
  emptyConnectorLogos: readonly string[];
  chats: readonly BotPageChat[];
  upNext?: BotPageUpNext | null;
  readAt: number;
}>;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function readBotPage(botId: string, fetcher: Fetch = fetch): Promise<BotPage> {
  const response = await fetcher(`/api/bots/${encodeURIComponent(botId)}/page`);
  const body = await response.json().catch(() => null) as BotPage & { error?: string } | null;
  if (!response.ok || !body || !body.bot) throw new Error(body?.error ?? "Couldn't read this bot.");
  return body;
}

type Reread<T> = Readonly<{ value: T | null; error: Error | null; again: () => void }>;

/** What `read` answers for `key`, read again whenever `revision` changes: one read at a time, and one more after it when
 *  something changed meanwhile. An answer always shows, so a bot that changes faster than its read takes still shows
 *  (else each change throws away the read under way, and a busy bot's item stays on "Loading item…"). `wait`: a
 *  burst of changes reads once. */
function useReread<T>(key: string | null, read: () => Promise<T>, revision: unknown, wait = 0): Reread<T> {
  const [shown, setShown] = useState<{ key: string; value: T | null; error: Error | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reader = useRef(read);
  reader.current = read;
  const job = useRef<{ busy: boolean; due: boolean; timer: ReturnType<typeof setTimeout> | null } | null>(null);
  useEffect(() => {
    if (key === null) return;
    const mine = { busy: false, due: false, timer: null as ReturnType<typeof setTimeout> | null };
    job.current = mine;
    return () => { job.current = null; if (mine.timer) clearTimeout(mine.timer); };
  }, [key]);
  useEffect(() => {
    const mine = job.current;
    if (key === null || !mine) return;
    const start = () => {
      mine.timer = null;
      if (mine.busy) { mine.due = true; return; }
      mine.busy = true;
      const settle = (value: T | null, error: Error | null) => {
        if (job.current !== mine) return;
        setShown((was) => ({ key, value: value ?? (was?.key === key ? was.value : null), error }));
        mine.busy = false;
        if (mine.due) { mine.due = false; start(); }
      };
      reader.current().then((value) => settle(value, null), (error: Error) => settle(null, error));
    };
    if (!wait) start();
    else if (!mine.timer) mine.timer = setTimeout(start, wait);
  }, [key, revision, attempt, wait]);
  const mine = shown?.key === key ? shown : null;
  return { value: mine?.value ?? null, error: mine?.error ?? null, again: () => setAttempt((n) => n + 1) };
}

export type BotPageRead = Readonly<{ page: BotPage | null; failed: boolean; retry: () => void }>;

/** A bot's page, read again whenever `revision` changes (the tree, which follows Orca's botsChanged and its tabs). */
export function useBotPage(botId: string | null, revision: unknown, fetcher: Fetch = fetch): BotPageRead {
  const { value, error, again } = useReread(botId, () => readBotPage(botId!, fetcher), revision, 120); // a burst of live frames reads once
  return { page: value, failed: error !== null, retry: again };
}

/** An item Orca doesn't have for this bot, apart from a read that failed. */
export class BotItemMissing extends Error {}

/** One of a bot's items as Orca's item view reads it (GET /api/bots/{id}/items/{item}: Orca's bots.items.show), by its
 *  uid or its number. Typed by its reader (ItemRead in @elmo/orca-bots), which names its words. */
export async function readBotItem<T>(botId: string, item: string, fetcher: Fetch = fetch): Promise<T> {
  const response = await fetcher(`/api/bots/${encodeURIComponent(botId)}/items/${encodeURIComponent(item)}`);
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (response.status === 404) throw new BotItemMissing(body?.error ?? 'Orca has no such item.');
  if (!response.ok || !body || body.error) throw new Error(body?.error ?? "Couldn't read this item.");
  return body;
}

export type BotItemRead<T> = Readonly<{ item: T | null; failed: boolean; missing: boolean; retry: () => void; reread: () => void }>;

/** An item, read again whenever `revision` changes (the bot's page, read again on Orca's botsChanged) or after a write. */
export function useBotItem<T>(botId: string, item: string, revision: unknown, fetcher: Fetch = fetch): BotItemRead<T> {
  const { value, error, again } = useReread(`${botId}:${item}`, () => readBotItem<T>(botId, item, fetcher), revision);
  return { item: value, failed: error !== null, missing: error instanceof BotItemMissing, retry: again, reread: again };
}

/** The Chats tab shows 8 chats, then 8 more per step (Orca's CHAT_TREE_CAPS.step and shownRowCount: a list one longer
 *  than the cut shows whole, since "Show 1 older" would only replace the row it stands for). */
export const CHAT_STEP = 8;
export function shownRowCount(total: number, limit: number): number {
  return total === limit + 1 ? total : Math.max(0, Math.min(total, limit));
}
/** Matching workers a search lists under one chat at most (BOT_CHAT_SEARCH_WORKERS_PER_CHAT). */
const SEARCH_WORKERS_PER_CHAT = 8;

export function chatListView(chats: readonly BotPageChat[], steps: number, query: string): {
  shown: BotPageChat[]; workerHits: { chat: BotPageChat; worker: BotPageWorker }[]; older: number; onlyHome: boolean;
  noMatch: boolean;
} {
  const words = query.trim().toLowerCase();
  if (words) {
    // Orca's search (bot-chat-search.ts matchBotChats, BotChatsPanel): the chats found by their own words, each with
    // its workers; then, apart, the workers found by title in a chat that didn't match itself, a few a chat.
    const hit = (text: string) => text.toLowerCase().includes(words);
    const shown = chats.filter((chat) => hit(chat.title) || hit(chat.line));
    const workerHits = chats.filter((chat) => !shown.includes(chat)).flatMap((chat) => (chat.workers ?? [])
      .filter((worker) => hit(worker.title)).slice(0, SEARCH_WORKERS_PER_CHAT).map((worker) => ({ chat, worker })));
    return { shown, workerHits, older: 0, onlyHome: false, noMatch: shown.length === 0 && workerHits.length === 0 };
  }
  const shown = chats.slice(0, shownRowCount(chats.length, CHAT_STEP + CHAT_STEP * steps));
  return { shown, workerHits: [], older: chats.length - shown.length, onlyHome: chats.length === 1 && chats[0]!.home,
    noMatch: false };
}

/** "Show 8 more · N older" while more than a step is left, else "Show N older" (bots.chats.olderStep / older). */
export function olderLabel(older: number): string {
  return older > CHAT_STEP + 1 ? `Show ${CHAT_STEP} more · ${older} older` : `Show ${older} older`;
}

/** What a Chats row does when pressed (openWorkspaceChatRow): an ended chat opens its history; Home and every other
 *  chat open as a tab, a closed tab opening again first. */
export function chatRowAction(chat: BotPageChat): 'history' | 'open' | 'reopen' {
  if (chat.closed) return 'history';
  return chat.tab ? 'open' : 'reopen';
}
