// The one button of a bot's page: it opens the page from the end of the chat's tab row and closes it from the end of the
// page's, the same corner on every device (BotGroupSurface, BotPagePanel).
import { SidebarSimple } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { Tooltip } from '@elmo/ui/Tooltip';

export function BotPageButton({ bot, open, onPress }: { bot: TreeBot; open: boolean; onPress: () => void }) {
  const words = open ? `Hide ${bot.name}'s page` : `Show ${bot.name}'s page`;
  return (
    <Tooltip label={words} side="bottom">
      <button type="button" className="fm-bot-page-button" aria-label={words} aria-pressed={open} data-bot-page-toggle={bot.id}
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onPress(); }}>
        <SidebarSimple aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
