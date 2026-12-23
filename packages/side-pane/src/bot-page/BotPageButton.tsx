// The one button of a bot's page: it opens the page from the end of the chat's tab row and closes it from the end of the
// page's, the same corner on every device (BotGroupSurface, BotPagePanel).
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { SidePanelToggle } from '../SidePanel';

export function BotPageButton({ bot, open, onPress }: { bot: TreeBot; open: boolean; onPress: () => void }) {
  const words = open ? `Hide ${bot.name}'s page` : `Show ${bot.name}'s page`;
  return <SidePanelToggle label={words} open={open} onPress={onPress} data-bot-page-toggle={bot.id} />;
}
