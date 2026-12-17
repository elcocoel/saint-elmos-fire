// A press on a bot (its row, its hover card, a link to it): its pane, on its last chat. A bot whose chats are all closed
// has none to show, so its Home opens again and then shows: Orca's bots.chat.open names it (and makes the Home of a bot
// never opened), and a Home whose tab was closed is revealed, as any closed chat is. A second press while that runs
// waits for the first.
import type { BotFacts } from '@elmo/orca-client/bot-space-facts';

export type BotOpener = Readonly<{
  facts: (botId: string) => BotFacts | undefined;
  /** The bot's pane, on its last chat. */
  show: (facts: BotFacts) => void;
  /** Orca opens the bot's Home chat and answers its id. */
  openHome: (botId: string) => Promise<unknown>;
  /** The tree, read again; whether it lists the chat now. */
  listed: (sessionId: string) => Promise<boolean>;
  /** The closed chat's tab comes back (agentSession.reveal). */
  reopen: (sessionId: string) => Promise<unknown>;
  showChat: (sessionId: string) => void;
}>;

export function botOpener(host: () => BotOpener): (botId: string) => Promise<void> {
  const opening = new Set<string>();
  return async (botId) => {
    const { facts, show, openHome, listed, reopen, showChat } = host();
    const known = facts(botId);
    if (known?.open.length) { show(known); return; }
    if (!known || opening.has(botId)) return;
    opening.add(botId);
    try {
      const made = (await openHome(botId) as { sessionId?: unknown } | null)?.sessionId;
      if (typeof made !== 'string') return;
      if (!await listed(made)) { await reopen(made); await listed(made); }
      showChat(made);
    } catch { /* Orca refused: the row stays as it was */ } finally { opening.delete(botId); }
  };
}
