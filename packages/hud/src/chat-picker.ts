// HUD v1: which chats the HUD's list offers, and in what order. Pure: the picker (ChatPicker.tsx) hands in
// what the engine knows.
//
// "The chats the user uses": every chat of every connected app (Orca's workspaces and bots, the other apps' trees),
// minus the chats a coordinator started for its workers, unless the user has talked in them. A worker is a chat the
// engine's crew calls one (GET /api/crew, engine/fire_engine/crew.py): Orca's own record of the chat that started it
// (dispatch_contexts: creator -> assignee), or the user's words. "Talked in" is Fire's record of the user's messages
// (GET /api/user-turns, engine/fire_engine/user_turns.py): Orca can't tell, a coordinator's dispatch reaches its worker
// as a user message.
//
// Order: live first (working, or waiting for the user), then by the user's last message there; the chats the user
// never wrote in from Fire follow, by their last activity. "All active" is every live chat, workers included.
import { allChats, type ChatState, type OrcaTree, type PlacedChat } from '@elmo/orca-client/orca-tree';
import type { Crew } from '@elmo/orca-client/crew';

export type PickerRow = Readonly<{
  id: string;
  title: string;
  /** Where it lives: its bot, else its workspace. */
  where: string;
  state: ChatState;
  /** One short word for the state, '' when there is nothing to say. */
  stateWord: string;
  live: boolean;
  worker: boolean;
  /** The user's last message there (ms), from Fire's record; null when Fire has none. */
  userAt: number | null;
  lastActiveAt: number | null;
}>;

export type PickerLists = Readonly<{ mine: readonly PickerRow[]; active: readonly PickerRow[] }>;

const LIVE: readonly ChatState[] = ['waiting', 'blocked', 'working'];
const WORDS: Record<ChatState, string> = { working: 'Working', waiting: 'Needs you', blocked: 'Needs you', done: 'Done', idle: '' };

export const isLive = (state: ChatState) => LIVE.includes(state);

function row(chat: PlacedChat, crew: Crew | null, turns: Readonly<Record<string, number>>): PickerRow {
  const failed = chat.state === 'done' && chat.outcome === 'failure';
  return {
    id: chat.sessionId,
    title: chat.title.trim() || 'Untitled chat',
    where: chat.workspace.bot?.name ?? chat.workspace.name,
    state: chat.state,
    stateWord: failed ? 'Failed' : WORDS[chat.state],
    live: isLive(chat.state),
    worker: crew?.[chat.sessionId]?.role === 'worker',
    userAt: turns[chat.sessionId] ?? null,
    lastActiveAt: chat.lastActiveAt,
  };
}

const byUser = (a: PickerRow, b: PickerRow) =>
  Number(b.live) - Number(a.live)
  || (a.userAt === null ? 1 : 0) - (b.userAt === null ? 1 : 0)
  || (b.userAt ?? 0) - (a.userAt ?? 0)
  || (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0);

/** Needing the user first, then working; newest first. */
const byNeed = (a: PickerRow, b: PickerRow) =>
  LIVE.indexOf(a.state) - LIVE.indexOf(b.state) || (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0);

/** The user's chats and every active chat, from every app's tree. Chats Fire can't open are left out. */
export function pickerLists(trees: readonly OrcaTree[], crew: Crew | null, turns: Readonly<Record<string, number>>): PickerLists {
  const seen = new Set<string>();
  const rows: PickerRow[] = [];
  for (const tree of trees) {
    for (const chat of allChats(tree)) {
      if (!chat.selectable || seen.has(chat.sessionId)) continue;
      seen.add(chat.sessionId);
      rows.push(row(chat, crew, turns));
    }
  }
  return {
    mine: rows.filter(r => !r.worker || r.userAt !== null).sort(byUser),
    active: rows.filter(r => r.live).sort(byNeed),
  };
}

/** Every word typed is in the chat's name or where it lives. */
export function matchRows(rows: readonly PickerRow[], query: string): readonly PickerRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter(r => {
    const text = `${r.title} ${r.where}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}
