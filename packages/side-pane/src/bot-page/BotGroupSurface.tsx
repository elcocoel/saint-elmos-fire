// A bot's own surface inside its workspace group (several bots side by side, each one's
// group holding its chat and its page; everything about a bot shows in its group): the bot's page (BotPagePanel: Home,
// its connectors, its chats, its files, its settings) at the group's right edge, as Orca's bot window has its right
// sidebar beside its chat. Orca shows or hides that sidebar from its title bar; here the toggle sits on the group's name
// tab (BotGroupPageToggle), and a closed page leaves nothing behind: the chat takes the whole group. The host draws both
// in the bot's group (packages/fire-floor/src/CompanionFloor.tsx); the window's own right frame keeps the ordinary tools
// (CompanionShell's botPagesInGroups). The page's edge is a sash, as Orca's right sidebar is resizable: one width for
// every bot's page (Orca keeps one right sidebar width), kept once let go.
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { SidebarSimple } from '@phosphor-icons/react';
import type { TreeBot, TreeWorkspace } from '@elmo/orca-client/orca-tree';
import { Tooltip } from '@elmo/ui/Tooltip';
import { BotItemLinkContext } from '@elmo/transcript/item-link-context';
import { BotPageFrameBody, openBotItemLink, useBotPageFrame } from './BotPageFrame';
import { BotFolderContext } from './bot-folder';
import './bot-page.css';

/** What a bot's page needs from the window: the bot's home as the tree has it now, the chat the panes show, opening a
 *  chat, and the bot's files. */
export type BotSurfaceHost = Readonly<{
  home: (workspaceId: string) => (TreeWorkspace & { bot: TreeBot }) | null;
  current: string | null;
  openChat: (sessionId: string) => void;
  files: (home: TreeWorkspace & { bot: TreeBot }) => ReactNode;
  /** One of Orca's terminals as a tab in the focused group (a terminal worker's); absent without terminal tabs. */
  openTerminal?: (workspace: string, handle: string, title: string) => void;
}>;

export const BotSurfaceContext = createContext<BotSurfaceHost | null>(null);

/** The bot's page for the bot whose home is `workspaceId`; nothing while the tree does not list the bot, or while its page
 *  is closed. `onFocus`: a press anywhere on the page makes its group the focused one first, as a click in Orca's bot
 *  window makes that window the current one: a chat, a worker or a file the page opens then lands in the bot's group,
 *  not in the group that had focus before. */
export function BotGroupSurface({ workspaceId, onFocus }: { workspaceId: string; onFocus?: () => void }) {
  const host = useContext(BotSurfaceContext);
  const home = host?.home(workspaceId) ?? null;
  return host && home ? <BotSurface host={host} home={home} onFocus={onFocus} /> : null;
}

const WIDTH_KEY = 'fire.bot-page-width';
let pageWidth: number | null = null;
let widthRead = false;
const widthListeners = new Set<() => void>();
const subscribeWidth = (listener: () => void) => { widthListeners.add(listener); return () => { widthListeners.delete(listener); }; };
function widthNow(): number | null {
  if (!widthRead) {
    widthRead = true;
    try {
      const kept = Number(window.localStorage.getItem(WIDTH_KEY));
      pageWidth = Number.isFinite(kept) && kept > 0 ? kept : null;
    } catch { pageWidth = null; }
  }
  return pageWidth;
}
function keepWidth(width: number | null): void {
  pageWidth = width;
  try {
    if (width === null) window.localStorage.removeItem(WIDTH_KEY);
    else window.localStorage.setItem(WIDTH_KEY, String(width));
  } catch { /* storage is optional */ }
  for (const listener of widthListeners) listener();
}

/** The page's left edge: a drag sizes the page (written on the page's own element while held, kept on release); a
 *  double click goes back to Orca's width. */
function PageSash({ surface }: { surface: { current: HTMLDivElement | null } }) {
  const held = useRef<{ pointer: number; x: number; from: number } | null>(null);
  const finish = (event: PointerEvent<HTMLSpanElement>, save: boolean) => {
    const drag = held.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    held.current = null;
    event.currentTarget.removeAttribute('data-dragging');
    const width = surface.current?.getBoundingClientRect().width;
    if (save && width && Math.round(width) !== Math.round(drag.from)) keepWidth(Math.round(width));
    else surface.current?.style.removeProperty('--fm-bot-page-held');
  };
  return (
    <span className="fm-sash" aria-hidden="true" title="Drag to resize" data-sash-axis="row" data-sash-side="end" data-bot-page-sash=""
      onPointerDown={(event) => {
        const from = surface.current?.getBoundingClientRect().width;
        if (event.button !== 0 || !from) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.setAttribute('data-dragging', '');
        held.current = { pointer: event.pointerId, x: event.clientX, from };
      }}
      onPointerMove={(event) => {
        const drag = held.current;
        if (!drag || drag.pointer !== event.pointerId) return;
        // Only the page's own element restyles; the browser lays out once a frame however many moves arrive.
        surface.current?.style.setProperty('--fm-bot-page-held', `${drag.from - (event.clientX - drag.x)}px`);
      }}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onLostPointerCapture={(event) => finish(event, false)}
      onDoubleClick={() => keepWidth(null)}>
      <span className="fm-sash-line" />
    </span>
  );
}

function BotSurface({ host, home, onFocus }: { host: BotSurfaceHost; home: TreeWorkspace & { bot: TreeBot }; onFocus?: () => void }) {
  const bot = home.bot;
  const frame = useBotPageFrame(bot);
  const width = useSyncExternalStore(subscribeWidth, widthNow);
  const surface = useRef<HTMLDivElement | null>(null);
  // The kept width replaces what a drag held on the element, in the same frame.
  useLayoutEffect(() => { surface.current?.style.removeProperty('--fm-bot-page-held'); }, [width]);
  if (!frame.open) return null;
  return (
    <div ref={surface} className="fm-bot-group-surface" data-bot-group={bot.id} onPointerDownCapture={onFocus} onKeyDownCapture={onFocus}
      style={width ? { '--fm-bot-page-width': `${width}px` } as CSSProperties : undefined}>
      <PageSash surface={surface} />
      <div className="fm-bot-group-page" data-bot-page="">
        <BotFolderContext.Provider value={{ workspace: home.id, path: home.path ?? home.location?.path ?? null,
          openTerminal: host.openTerminal }}>
          <BotPageFrameBody key={bot.id} bot={bot} revision={home} tab={frame.tab} onTab={frame.pick} onClose={frame.close}
            current={host.current} onOpenChat={host.openChat} files={host.files(home)} />
        </BotFolderContext.Provider>
      </div>
    </div>
  );
}

/** Around a bot's group's chats: an agent's `[words](item:<n>)` in them opens item n in this bot's item view, on the
 *  bot's page in this group (Orca's item link in a chat whose home is the bot's). Without the bot listed, the links
 *  stay plain words. */
export function BotItemLinkScope({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const host = useContext(BotSurfaceContext);
  const botId = host?.home(workspaceId)?.bot.id ?? null;
  const open = useMemo(() => (botId ? (number: number) => openBotItemLink(botId, number) : null), [botId]);
  return <BotItemLinkContext.Provider value={open}>{children}</BotItemLinkContext.Provider>;
}

/** The bot page's show/hide on its group's name tab (Orca's title-bar toggle of the bot window's right sidebar). */
export function BotGroupPageToggle({ workspaceId }: { workspaceId: string }) {
  const host = useContext(BotSurfaceContext);
  const home = host?.home(workspaceId) ?? null;
  return home ? <PageToggle bot={home.bot} /> : null;
}

function PageToggle({ bot }: { bot: TreeBot }) {
  const frame = useBotPageFrame(bot);
  const words = frame.open ? `Hide ${bot.name}'s page` : `Show ${bot.name}'s page`;
  return (
    <Tooltip label={words} side="bottom">
      <button type="button" className="fm-ws-action fm-window-group-tool" aria-label={words} aria-pressed={frame.open}
        data-bot-page-toggle={bot.id} onPointerDown={(event) => event.stopPropagation()} onClick={frame.flip}>
        <SidebarSimple aria-hidden="true" mirrored />
      </button>
    </Tooltip>
  );
}
