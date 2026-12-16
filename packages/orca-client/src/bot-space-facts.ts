// Which Orca bot each chat belongs to, read from the tree, for the split panes' bot space
// (packages/transcript/src/orca/store/bot-space.ts): a bot's id, its Home Chat, and the chats Orca has open for it
// in its tab order, Home first (Orca keeps Home pinned first: installBotHomeTabPlacement).
import { BOTS_PROJECT, type OrcaTree, type TreeBot, type TreeWorkspace } from './orca-tree';

export type BotFacts = Readonly<{ bot: string; home: string | null; open: readonly string[] }>;

/** Every bot's facts, by bot id. */
export function botFacts(tree: OrcaTree | null): Map<string, BotFacts> {
  const out = new Map<string, BotFacts>();
  for (const workspace of botHomes(tree)) {
    const bot = workspace.bot!;
    const chats = [...workspace.chats].sort((a, b) => (a.tabIndex ?? 0) - (b.tabIndex ?? 0));
    const home = bot.homeChat;
    const open = chats.map((chat) => chat.sessionId);
    out.set(bot.id, { bot: bot.id, home, open: home && open.includes(home) ? [home, ...open.filter((id) => id !== home)] : open });
  }
  return out;
}

/** The bots' home workspaces in the tree's Bots group. */
export function botHomes(tree: OrcaTree | null): TreeWorkspace[] {
  return (tree?.projects ?? []).filter((project) => project.id === BOTS_PROJECT)
    .flatMap((project) => project.workspaces.filter((workspace) => workspace.bot));
}

/** The bot a chat belongs to, by its session id: a lookup over `botFacts`. */
export function botOfChat(tree: OrcaTree | null): (sessionId: string) => BotFacts | null {
  const facts = botFacts(tree);
  const byChat = new Map<string, BotFacts>();
  for (const fact of facts.values()) for (const id of fact.open) byChat.set(id, fact);
  return (sessionId) => byChat.get(sessionId) ?? null;
}

/** The bot whose home a workspace is, if any. */
export function botOfWorkspace(workspace: Pick<TreeWorkspace, 'bot'> | undefined | null): TreeBot | null {
  return workspace?.bot ?? null;
}

/** The window's bots by their home workspace's id, for pieces outside the panel (a pane's +): set from the tree. */
let byWorkspace: ReadonlyMap<string, TreeBot> = new Map();
let botChats: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
export function setBotRegistry(tree: OrcaTree | null): void {
  const next = new Map(botHomes(tree).map((workspace) => [workspace.id, workspace.bot!] as const));
  const chats = new Set(botHomes(tree).flatMap((workspace) => [
    ...workspace.chats.map((chat) => chat.sessionId),
    ...(workspace.bot!.homeChat ? [workspace.bot!.homeChat] : []),
  ]));
  const same = next.size === byWorkspace.size && [...next].every(([id, bot]) => byWorkspace.get(id) === bot) &&
    chats.size === botChats.size && [...chats].every((id) => botChats.has(id));
  if (same) return;
  byWorkspace = next;
  botChats = chats;
  for (const listener of listeners) listener();
}
/** Whether a chat is one of a bot's (its Home Chat or a side chat in its home workspace). */
export function isBotChat(sessionId: string | null | undefined): boolean {
  return !!sessionId && botChats.has(sessionId);
}
export function subscribeBotRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function botForWorkspace(workspaceId: string | null | undefined): TreeBot | null {
  return (workspaceId && byWorkspace.get(workspaceId)) || null;
}
