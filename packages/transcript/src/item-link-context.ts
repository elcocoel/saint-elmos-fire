// fire host file (bot item links): how an agent's `[words](item:<n>)` in a chat opens that item. Orca draws
// such a link only in a chat whose home is a bot's, and its click opens the item in the bot's item view
// (orca: native-chat-markdown-item-links.tsx); in any other chat the words stay plain. A door that shows a bot's chats
// beside the bot's page provides the opener around them (Fire: CompanionFloor, around a bot's group); without one the
// link is plain words, as in Orca, and never navigates the page.
import { createContext } from 'react';

/** Opens item `number` in the bot whose chat this is. */
export type BotItemLinkOpener = (number: number) => void;

export const BotItemLinkContext = createContext<BotItemLinkOpener | null>(null);

const ITEM_TARGET = /^item:([1-9]\d{0,9})$/;

/** The item number an `item:<number>` link target names, else null (orca: bot-item-references.ts). */
export function botItemReferenceNumber(target: string | null | undefined): number | null {
  const match = ITEM_TARGET.exec(target?.trim() ?? '');
  return match ? Number(match[1]) : null;
}
