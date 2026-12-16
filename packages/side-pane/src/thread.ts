import type { ItemView } from '@elmo/orca-client/companion-api';
import type { TreeChat } from '@elmo/orca-client/orca-tree';
import type { ListCommand } from './list-with-details';

export type ThreadItem = ItemView;
export type ThreadPage = { items: ThreadItem[]; hasOlder: boolean; oldestSequence: number | null };
export type ThreadSummary = {
  id: string; title: string; chat?: string; thread?: string; project?: string; workspace?: string; preview?: string; agent?: string; state?: string; updatedAt?: number;
};
export type ThreadInbox = { threads: ThreadSummary[]; truncated: boolean };
export type ThreadGroup = 'none' | 'state' | 'project' | 'workspace' | 'agent';
export type ThreadDescription = {
  version: 1; home: string; section: string; kind: 'thread'; families: readonly string[]; title: string; history?: string;
  inbox?: {
    command: string; search: string; groupBy: string; groups: { id: ThreadGroup; label: string }[];
    statuses: Record<string, string>; statusOrder?: readonly string[]; agents: Record<string, string>; reopen?: string;
  };
  composer?: { command: string; placeholder: string; send: string; failed: string };
  states: Record<'select' | 'empty' | 'loading' | 'disconnected' | 'earlierFailed' | 'retry', string>
    & Partial<Record<'inboxEmpty' | 'noResults' | 'unavailableThread' | 'truncated' | 'openFailed', string>>;
};

export type ThreadCommand = ListCommand & { agency?: boolean };

export function threadCommand(catalog: readonly ThreadCommand[], families: readonly string[], name: string | undefined,
  target: 'none' | 'chat', effect: 'read' | 'write') {
  return catalog.find(command => command.name === name && families.includes(command.family) && command.target === target
    && command.effect === effect && command.confirm === 'none' && command.support.state === 'supported'
    && !command.subscribe && (effect !== 'write' || command.agency === false));
}

export async function runThreadCommand<T>(home: string, command: ThreadCommand, chat?: string,
  args: Record<string, string | number> = {}, signal?: AbortSignal): Promise<T> {
  const target = chat ? { home, kind: 'chat', id: chat } : undefined;
  const reply = await fetch('/api/commands', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ operation: 'invoke', action: command.name, target, arguments: args }),
  });
  const data = await reply.json();
  if (!reply.ok || !data.ok || !data.result || !Object.hasOwn(data.result, 'view')) throw new Error('Unavailable');
  return data.result.view;
}

export function mergeThreadItems(older: readonly ThreadItem[], newer: readonly ThreadItem[]): ThreadItem[] {
  const rows = new Map(older.map(item => [item.itemId, item]));
  for (const item of newer) rows.set(item.itemId, item);
  return [...rows.values()].sort((a, b) =>
    (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER));
}

export function threadChatAction(chat: string | undefined, chats: readonly Pick<TreeChat, 'sessionId' | 'selectable'>[] = [],
  canReopen: boolean): 'select' | 'reopen' | undefined {
  if (!chat) return undefined;
  if (chats.some(candidate => candidate.sessionId === chat && candidate.selectable)) return 'select';
  return canReopen ? 'reopen' : undefined;
}
