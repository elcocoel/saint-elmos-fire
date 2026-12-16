// row 33: how a bot row's click opens the bot (Orca's openBotFromSidebar → openBotWorkspace): its pane takes focus, else the
// focused pane becomes its pane on its last chat (packages/transcript/src/orca/store/bot-space.ts). The host provides
// it; a host without bots (a test, a door with no panes) leaves it null, and the row only folds.
import { createContext, useContext } from 'react';

export const BotOpenContext = createContext<((botId: string) => void) | null>(null);
export const useBotOpen = () => useContext(BotOpenContext);
