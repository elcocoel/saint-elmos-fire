// The window's chats by id, each the same object while what it shows is unchanged (keepSame, @elmo/ui/steady).
// allChats places every chat afresh ({ ...chat, project, workspace, parents }) whenever the tree changes, and a workspace
// is a new object as soon as any of its chats changes; a placed chat is kept when its own fields are the same objects and
// its workspace, parents and project say the same things apart from their lists of chats and workspaces.
import type { PlacedChat } from '@elmo/orca-client/orca-tree';

type ChatsById = ReadonlyMap<string, PlacedChat>;

const LISTS = new Set(['chats', 'children', 'closed', 'hidden', 'workspaces']);

function sameFacts(a: object, b: object): boolean {
  if (a === b) return true;
  const x = a as Record<string, unknown>; const y = b as Record<string, unknown>;
  const keys = Object.keys(y).filter((key) => !LISTS.has(key));
  return keys.length === Object.keys(x).filter((key) => !LISTS.has(key)).length && keys.every((key) => x[key] === y[key]);
}

const PLACE = new Set(['project', 'workspace', 'parents']);

export function samePlacedChat(a: PlacedChat, b: PlacedChat): boolean {
  if (a === b) return true;
  const x = a as unknown as Record<string, unknown>; const y = b as unknown as Record<string, unknown>;
  const own = Object.keys(y).filter((key) => !PLACE.has(key));
  if (own.length !== Object.keys(x).filter((key) => !PLACE.has(key)).length || !own.every((key) => x[key] === y[key])) return false;
  return sameFacts(a.workspace, b.workspace) && sameFacts(a.project, b.project)
    && a.parents.length === b.parents.length && a.parents.every((parent, index) => sameFacts(parent, b.parents[index]!));
}

/** `next` with each chat the earlier object when samePlacedChat; `prev` itself when every chat is kept. */
export function steadyChats(prev: ChatsById | undefined, next: ChatsById): ChatsById {
  if (!prev) return next;
  let same = prev.size === next.size;
  const out = new Map<string, PlacedChat>();
  for (const [id, chat] of next) {
    const before = prev.get(id);
    const kept = before && samePlacedChat(before, chat) ? before : chat;
    if (kept !== before) same = false;
    out.set(id, kept);
  }
  return same ? prev : out;
}
