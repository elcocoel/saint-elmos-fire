// Orca 1.4.309's chat history size and cleanup, for Settings › Agents' row and the large-history notice: read from Orca
// through the engine (engine/fire_engine/orca_chat_history.py) and changed with Orca's own methods. The words and rules
// are Orca's (@elmo/orca-chat/generated/chat.js, src/chat-history.ts).
//
// The switch and Free up space are the user's own: each is a window command an agent's press is refused at, with
// nothing sent, and the engine refuses an agent's call to the routes.
import { surfaceActions } from '@elmo/surface/actions';
import { runCommand } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import {
  DELETE_OLD_ORCA_CHATS_REPLY_MS,
  type ChatHistorySettings,
  type OldOrcaChatsDeletion,
  type OldOrcaChatsPreview,
  type OrcaChatHistoryDiskUsage,
} from '@elmo/orca-chat/generated/chat.js';

/** The row's and the notice's reads (GET /api/orca/chat-history). `supported`: the host has the switch at all. */
export type ChatHistoryRead = Readonly<{
  usage: OrcaChatHistoryDiskUsage | null;
  settings: ChatHistorySettings;
  supported: boolean;
  writable: boolean;
}>;

/** What an agent is told when its press would change Orca's chat history. */
export const CHAT_HISTORY_USER_ONLY = "Only the user deletes Orca's chats or changes when Orca deletes them.";

const SWITCH = 'orcaChatHistory.switch';
const DELETE = 'orcaChatHistory.deleteOld';

async function engine<T>(response: Response): Promise<T> {
  const value = await response.json().catch(() => null) as (T & { error?: unknown }) | null;
  if (!response.ok || !value || typeof value !== 'object') {
    throw new Error(typeof value?.error === 'string' ? value.error : 'Orca did not answer.');
  }
  return value;
}

/** `size: false` reads the settings alone (the notice's first read). */
export async function readChatHistory({ size = true }: { size?: boolean } = {}): Promise<ChatHistoryRead> {
  return engine<ChatHistoryRead>(await fetch(size ? '/api/orca/chat-history' : '/api/orca/chat-history?size=0'));
}

/** Orca's preview of its chats from deleted workspaces, or null. */
export async function readOldChats(): Promise<OldOrcaChatsPreview | null> {
  return (await engine<{ preview: OldOrcaChatsPreview | null }>(await fetch('/api/orca/chat-history/old'))).preview;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const value = await response.json().catch(() => null) as ({ ok?: boolean; error?: unknown } & T) | null;
  if (!response.ok || !value?.ok) throw new Error(typeof value?.error === 'string' ? value.error : 'Orca did not answer.');
  return value;
}

surfaceActions.register(action(SWITCH,
  "Turn Orca's Delete Orca chats when a workspace is deleted on or off (Settings › Agents). The user's own.",
  { on: { type: 'boolean' } }, ['on'],
  async (args) => {
    try {
      return ok((await post<{ on: boolean }>('/api/orca/chat-history/switch', { on: args.on === true })).on);
    } catch (error) {
      return fail('not_sent', error instanceof Error ? error.message : String(error));
    }
  }, { userOnly: CHAT_HISTORY_USER_ONLY }));

surfaceActions.register(action(DELETE,
  "Delete Orca's chats from deleted workspaces that Orca's preview named, and turn on deleting them from now on. The user's own.",
  { previewId: { type: 'string' } }, ['previewId'],
  async (args) => {
    try {
      return ok((await post<{ result: OldOrcaChatsDeletion }>('/api/orca/chat-history/delete', { previewId: String(args.previewId) })).result);
    } catch (error) {
      return fail('not_sent', error instanceof Error ? error.message : String(error));
    }
  }, { userOnly: CHAT_HISTORY_USER_ONLY }));

/** The switch, through its window command; call it from the press itself. Answers the value Orca now holds. */
export async function setChatHistorySwitch(on: boolean): Promise<boolean> {
  const answer = await runCommand(SWITCH, { on });
  if (!answer.ok) throw new Error(answer.message);
  return answer.result === true;
}

/** Free up space, through its window command; call it from the press itself. No answer inside Orca's reply window,
 *  or no answer at all, is `reply-unknown`, as Orca's window says it (DeleteOldOrcaChatsDialog.tsx :42-55). */
export async function deleteOldChats(previewId: string): Promise<OldOrcaChatsDeletion> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<OldOrcaChatsDeletion>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'reply-unknown' }), DELETE_OLD_ORCA_CHATS_REPLY_MS);
  });
  try {
    const answer = await Promise.race([runCommand(DELETE, { previewId }), late]);
    if ('status' in answer) return answer;
    if (!answer.ok) {
      if (answer.code === 'user_only') throw new Error(answer.message);
      return { status: 'reply-unknown' };
    }
    return answer.result as OldOrcaChatsDeletion;
  } finally {
    clearTimeout(timer);
  }
}
