// An item link in a bot's chat (`[words](item:<n>)`, @elmo/transcript/item-link-context) asks the bot's page to open
// item n, as Orca's openBotItemNumber opens it in the bot's item view. The request waits here until the bot's Home tab
// takes it: the page may be closed, on another tab or in its settings when the link is clicked (BotPageFrame.tsx's
// openBotItemLink shows the page on Home first).
import { useEffect, useSyncExternalStore } from 'react';

const waiting = new Map<string, number>();
let version = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const now = () => version;

/** Ask `botId`'s page for item `number`; a later link replaces an earlier one not yet taken. */
export function requestBotItem(botId: string, number: number): void {
  waiting.set(botId, number);
  version += 1;
  for (const listener of listeners) listener();
}

/** Calls `take` with each item number asked of `botId`'s page, once each, while the caller is mounted. */
export function useBotItemRequests(botId: string, take: (number: number) => void): void {
  const seen = useSyncExternalStore(subscribe, now);
  useEffect(() => {
    const number = waiting.get(botId);
    if (number === undefined) return;
    waiting.delete(botId);
    take(number);
  }, [botId, seen]); // eslint-disable-line react-hooks/exhaustive-deps -- `take` is the caller's latest; a request runs once
}
