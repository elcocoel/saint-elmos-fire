// Which of a bot's side-panel chats fold under its "Show N older" (Orca 1.4.301 shared/bots/bot-sidebar-older-chats.ts,
// botSidebarChatFoldTimes, and components/bots/use-bot-sidebar-older-chats.ts; MIT, Copyright (c) 2026 Lovecast Inc.;
// THIRD-PARTY-NOTICES.md). Presentation only: nothing closes.
// Changes: the holds Fire knows: Home, a chat that is working or waits on the user, the chat in front. Orca also holds a
// chat whose workers' workspaces are live or revealed; Fire doesn't list a bot's workers yet.

/** A settled chat this long unmoved folds (OLDER_BOT_CHAT_AGE_MS). */
export const OLDER_BOT_CHAT_AGE_MS = 24 * 60 * 60 * 1000;
/** Fewer than this due, nothing folds: a toggle in place of one row saves nothing (OLDER_BOT_CHATS_MIN). */
const OLDER_BOT_CHATS_MIN = 2;

export type OlderChatFacts = Readonly<{ sessionId: string; lastActiveAt: number | null; state?: string | null; botHome?: boolean }>;

/** The listed chats split into the recent ones and those under "Show N older", each keeping the given order. */
export function botOlderChats<T extends OlderChatFacts>(chats: readonly T[], now: number, front: string | null): { recent: T[]; older: T[] } {
  const due = (chat: T) => !chat.botHome && chat.sessionId !== front
    && !['working', 'blocked', 'waiting'].includes(chat.state ?? '')
    && (chat.lastActiveAt ?? 0) > 0 && now - (chat.lastActiveAt ?? 0) >= OLDER_BOT_CHAT_AGE_MS;
  const older = chats.filter(due);
  if (older.length < OLDER_BOT_CHATS_MIN) return { recent: [...chats], older: [] };
  return { recent: chats.filter((chat) => !due(chat)), older };
}

/** The toggle's words (bots.chats.older / hideOlder). */
export function olderToggleLabel(count: number, open: boolean): string {
  return open ? 'Hide older' : `Show ${count} older`;
}
