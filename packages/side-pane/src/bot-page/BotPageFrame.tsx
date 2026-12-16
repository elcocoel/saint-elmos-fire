// The right frame on a bot's pane: the bot's page (BotPagePanel) and, in Fire's rail, the same four tabs as icons, so
// a closed panel opens again from the rail (Orca's toggle lives in its title bar). What each bot's panel shows is kept
// per bot while the window lives, else Home first (Orca's useRightSidebarTabRouting: remembered per folder workspace,
// a bot page leading with its first tab).
import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { Chats, Files, House, Plug } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { useBotPage } from '@elmo/orca-client/bot-page';
import { useBotsChanged } from '@elmo/orca-client/orca-live';
import { closeBotSettings, openBotSettings, useBotSettingsPlace } from '@elmo/orca-client/bot-settings';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { Tooltip } from '@elmo/ui/Tooltip';
import { BOT_PAGE_TABS, BotPagePanel, type BotPageTab } from './BotPagePanel';
import { BotSettingsView } from './settings/BotSettingsView';
import { requestBotItem } from './bot-item-link';

/** The bots whose page the user closed, each on its own (Orca keeps a window's right sidebar open or closed per window,
 *  and each bot's group is its window). One store for every piece that shows or toggles a bot's page (the page in its
 *  group, the toggle on the group's name tab). */
const CLOSED_KEY = 'fire.bot-panel.closed-bots';
const remembered = new Map<string, BotPageTab>();

function readClosed(): Set<string> {
  try {
    const kept = JSON.parse(window.localStorage.getItem(CLOSED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : []);
  } catch { return new Set(); }
}

let closedBots: Set<string> | null = null;
let frameVersion = 0;
const frameListeners = new Set<() => void>();
const subscribeFrames = (listener: () => void) => { frameListeners.add(listener); return () => { frameListeners.delete(listener); }; };
const frameNow = () => frameVersion;
function changedFrames(): void {
  frameVersion += 1;
  for (const listener of frameListeners) listener();
}
function isClosed(bot: string): boolean {
  closedBots ??= readClosed();
  return closedBots.has(bot);
}
function setBotPageClosed(bot: string, closed: boolean): void {
  if (isClosed(bot) === closed) return;
  const next = new Set(closedBots);
  if (closed) next.add(bot); else next.delete(bot);
  closedBots = next;
  try { window.localStorage.setItem(CLOSED_KEY, JSON.stringify([...next])); } catch { /* storage is optional */ }
  changedFrames();
}

/** An item link in the bot's chat: its page shows (out of its settings) on Home, which opens item `number` in the
 *  item view (bot-item-link.ts), as Orca's item link opens the bot's item panel. */
export function openBotItemLink(botId: string, number: number): void {
  closeBotSettings(botId);
  remembered.set(botId, 'home');
  requestBotItem(botId, number);
  changedFrames();
  setBotPageClosed(botId, false);
}

/** The bot page's open tab and whether the panel shows, for one bot. */
export function useBotPageFrame(bot: TreeBot | null) {
  useSyncExternalStore(subscribeFrames, frameNow);
  const tab = (bot && remembered.get(bot.id)) || 'home';
  const closed = !!bot && isClosed(bot.id);
  // The bot's settings (the gear, the row menu's Bot settings…, the + menu's Agent settings…) show in its panel.
  const place = useBotSettingsPlace(bot?.id ?? null);
  const pick = (next: BotPageTab) => {
    if (!bot) return;
    closeBotSettings(bot.id);
    remembered.set(bot.id, next);
    changedFrames();
    setBotPageClosed(bot.id, false);
  };
  const open = !!bot && (!closed || !!place);
  // A rail icon: the open tab again closes the panel, as a tools rail's button does.
  const toggle = (next: BotPageTab) => (!closed && !place && tab === next ? bot && setBotPageClosed(bot.id, true) : pick(next));
  // Closing the page closes its settings with it: nothing of the page stays behind.
  const close = () => { if (!bot) return; closeBotSettings(bot.id); setBotPageClosed(bot.id, true); };
  return { open, tab, pick, toggle, close, flip: () => (open ? close() : bot && setBotPageClosed(bot.id, false)) };
}

const RAIL_ICONS: Record<BotPageTab, ReactNode> = {
  home: <House aria-hidden="true" focusable="false" />, connectors: <Plug aria-hidden="true" focusable="false" />,
  chats: <Chats aria-hidden="true" focusable="false" />, files: <Files aria-hidden="true" focusable="false" />,
};

export function BotPageRail({ bot, open, tab, onToggle }: { bot: TreeBot; open: boolean; tab: BotPageTab; onToggle: (tab: BotPageTab) => void }) {
  return (
    <div className="fm-rail-sections" role="group" aria-label={`${bot.name} sidebar`}>
      {BOT_PAGE_TABS.map((item) => (
        <Tooltip key={item.id} label={item.title} side="left">
          <button type="button" className="fm-icon" aria-label={item.title} aria-pressed={open && tab === item.id}
            data-bot-rail={item.id} onClick={() => onToggle(item.id)}>
            {RAIL_ICONS[item.id]}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

export function BotPageFrameBody({ bot, revision, tab, onTab, onClose, current, files, onOpenChat }: {
  bot: TreeBot;
  /** Anything that changes when Orca says the bot changed (the tree). */
  revision: unknown;
  tab: BotPageTab;
  onTab: (tab: BotPageTab) => void;
  onClose: () => void;
  current: string | null;
  files: ReactNode;
  onOpenChat: (sessionId: string) => void;
}) {
  const lifecycle = useChatLifecycle();
  // The tree, or any of Orca's bot changes the tree doesn't show (an automation added, a setting): one key for both.
  const changes = useBotsChanged();
  const pageRevision = useMemo(() => ({}), [revision, changes]); // eslint-disable-line react-hooks/exhaustive-deps -- a key
  const read = useBotPage(bot.id, pageRevision);
  const place = useBotSettingsPlace(bot.id);
  const now = useMemo(() => Date.now(), [revision]); // eslint-disable-line react-hooks/exhaustive-deps -- ages move with the tree
  return (
    <BotPagePanel bot={bot} page={read.page} failed={read.failed} retry={read.retry} tab={tab} onTab={onTab}
      current={current} now={now} files={files} onOpenChat={onOpenChat} onClose={onClose}
      onReopenChat={(id) => (lifecycle ? lifecycle.reopen(id) : onOpenChat(id))}
      onHistory={(id) => (lifecycle?.sessionHistory ?? lifecycle?.previewClosed ?? lifecycle?.reopen)?.(id)}
      onOpenInOrca={() => lifecycle?.openInOrca('bot', { bot: bot.id })}
      onSettings={() => openBotSettings(bot.id)}
      settings={place ? <BotSettingsView bot={bot} place={place} revision={revision} /> : null} />
  );
}
