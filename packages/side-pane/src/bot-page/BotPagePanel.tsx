// An Orca bot's right panel, as Orca 1.4.301 draws its bot page's right sidebar, in Fire's tokens.
// Ported from Orca 1.4.301 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md):
//   src/renderer/src/components/right-sidebar/activity-bar/right-sidebar-default-activity-items.ts (the bot page's
//     labelled tabs Home, Connectors, Chats, Files, with the Home and Connectors counts)
//   src/renderer/src/components/right-sidebar/activity-bar/activity-bar-overflow.ts (getTopActivityBarLayout: every
//     title while all fit, else the open tab's title alone)
//   src/renderer/src/components/bots/BotActivityPanel.tsx, BotPanelHeader.tsx, items/BotItemsSection.tsx,
//     BotUpcomingSection.tsx (Home: the header, the items, Automations)
//   src/renderer/src/components/bots/items/BotItemRow.tsx (a row opens its item; Needs you's question on hover), and
//     the item itself in the list's place (BotItemView.tsx, from Orca 1.4.309's BotItemPane and BotItemView)
//   src/renderer/src/components/bots/BotConnectorsPanel.tsx, settings/bots/BotConnectorsSection.tsx (Connectors)
//   src/renderer/src/components/bots/BotChatsPanel.tsx, BotChatTreeGroup.tsx (Chats: search, rows, Show N older)
// Changes:
//   1. Read from Orca through the engine (GET /api/bots/{id}/page). The gear opens the bot's settings view in this panel
//      (settings/BotSettingsView.tsx; Fire does Orca's bot settings both ways);
//      Add a connector still opens Orca on the bot.
//   2. Operating the bot (packages/orca-bots/rows.json): an item's menu sets its status, snoozes it or brings it back,
//      or takes a comment (row 39: bots.items.owner.*); its title opens the item in the list's place (BotItemView.tsx:
//      its question, quick replies and Activity; an answer names the question it answers); Up next's suggestions start or
//      dismiss, and are marked seen (row 40); an automation's menu runs it now, pauses or resumes it, or deletes it
//      (row 41); a side chat's menu deletes it, never the live Home Chat (row 37). Each is Orca's own method, sent by
//      the engine as the person (orca_bot_settings.py). A Chats row lists the workers it started, each with its state,
//      the time it ran and Stop (BotChatTreeWorkerRow); the search lists the chats it finds, then the workers apart,
//      each naming its chat (row 38).
//      The Files tab is Fire's Explorer on the bot's folder (row 45). Orca's People tab shows only on a bot shared
//      through Orca Cloud team sharing, which Fire doesn't read, so here it never shows (row 44; a listed gap).
//   3. Fire's icons (Phosphor) for Orca's lucide ones; English labels.
'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { CaretDown, CaretRight, Chat, Chats, DotsThree, Eye, Files, GearSix, House, ListChecks, MagnifyingGlass, Moon, Plug,
  Plus, Hourglass, Lightning, CalendarDots, SlackLogo, GoogleLogo, GithubLogo, XCircle } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { chatListView, chatRowAction, olderLabel, type BotPage, type BotPageAutomation, type BotPageChat,
  type BotPageItemGroup, type BotPageWorker } from '@elmo/orca-client/bot-page';
import { workerWrite } from '@elmo/orca-client/worker-writes';
import { relativeAge } from '@elmo/orca-client/orca-tree';
import { Tooltip } from '@elmo/ui/Tooltip';
import { useDismiss } from '@elmo/ui/dismiss';
import { writeBot, type BotSettingsWrite } from '@elmo/orca-client/bot-settings';
import { chatWrites, itemPlace, itemUnseen, itemWalkOf, itemWalkStep, label, operationWrites, workerElapsed, workerLine,
  workerLook, workerMeta, workerOpen, workerStopLabels, workerStopProblem, type BotItemWalk,
  type BotRecord } from '@elmo/orca-bots/generated/bot-settings';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import { BotAvatar } from './BotAvatar';
import { BotPageButton } from './BotPageButton';
import { useBotItemRequests } from './bot-item-link';
import { HoverAnchor } from './BotHoverCard';
import { BotItemView } from './BotItemView';
import { useBotFolder } from './bot-folder';

export type BotPageTab = 'home' | 'connectors' | 'chats' | 'files';

/** The bot page's tabs in Orca's order on a bot page (Files last). */
export const BOT_PAGE_TABS: readonly { id: BotPageTab; title: string }[] = [
  { id: 'home', title: 'Home' },
  { id: 'connectors', title: 'Connectors' },
  { id: 'chats', title: 'Chats' },
  { id: 'files', title: 'Files' },
];

const ICONS: Record<BotPageTab, ReactNode> = {
  home: <House aria-hidden="true" />, connectors: <Plug aria-hidden="true" />,
  chats: <Chats aria-hidden="true" />, files: <Files aria-hidden="true" />,
};

/** getTopActivityBarLayout's widths: a labelled tab's chrome, a title's ~7 px a character, a count, a compact tab. */
const TAB_CHROME = 38;
const TAB_CHAR = 7;
const TAB_COUNT = 22;
const TAB_COMPACT = 30;
const TOGGLE = 36;

/** Which tabs show their titles in `width`: all while they fit, else the open tab's alone (Orca's rule). */
export function compactTabs(width: number | null, active: BotPageTab, counts: Partial<Record<BotPageTab, number>>): Set<BotPageTab> {
  const full = (tab: { id: BotPageTab; title: string }) => TAB_CHROME + tab.title.length * TAB_CHAR + (counts[tab.id] ? TAB_COUNT : 0);
  if (!width) return new Set();
  const total = BOT_PAGE_TABS.reduce((sum, tab) => sum + full(tab), TOGGLE);
  if (total <= width) return new Set();
  return new Set(BOT_PAGE_TABS.filter((tab) => tab.id !== active).map((tab) => tab.id));
}

export function BotPageTabs({ active, counts, onTab, end }: {
  active: BotPageTab;
  counts: Partial<Record<BotPageTab, number>>;
  onTab: (tab: BotPageTab) => void;
  /** The button that closes the page (BotPageButton). */
  end?: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => setWidth(node.clientWidth));
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  // The widest strip that had no room even for the open tab's title: from there down every tab is its icon.
  const [tight, setTight] = useState(0);
  const compact = width !== null && width <= tight ? new Set(BOT_PAGE_TABS.map((tab) => tab.id)) : compactTabs(width, active, counts);
  useLayoutEffect(() => {
    const node = strip.current;
    if (node && width && width > tight && node.scrollWidth > node.clientWidth) setTight(width);
  }, [active, width, tight, counts.home, counts.connectors]);
  // Narrower still the tabs scroll: the open one is brought into view, clear of the button at the end.
  useLayoutEffect(() => {
    const node = strip.current;
    const tab = node?.querySelector<HTMLElement>(`[data-bot-tab="${active}"]`);
    if (!node || !tab || node.scrollWidth <= node.clientWidth) return;
    const end = node.querySelector<HTMLElement>('.fm-bot-page-button')?.offsetWidth ?? 0;
    const over = tab.offsetLeft + tab.offsetWidth - (node.scrollLeft + node.clientWidth - end);
    if (over > 0) node.scrollLeft += over;
    else if (tab.offsetLeft < node.scrollLeft) node.scrollLeft = tab.offsetLeft;
  }, [active, width, tight]);
  // Arrow keys move between tabs, as Orca's activity bar takes them.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = BOT_PAGE_TABS.findIndex((tab) => tab.id === active);
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = BOT_PAGE_TABS[(at + step + BOT_PAGE_TABS.length) % BOT_PAGE_TABS.length]!;
    onTab(next.id);
    strip.current?.querySelector<HTMLElement>(`[data-bot-tab="${next.id}"]`)?.focus();
  };
  return (
    <div className="fm-bot-tabs" ref={strip} data-tight={width !== null && width <= tight ? '' : undefined} role="tablist" aria-label="Bot" onKeyDown={onKeyDown}>
      {BOT_PAGE_TABS.map((tab) => {
        const count = counts[tab.id];
        const label = count ? `${tab.title}, ${count} need${count === 1 ? 's' : ''} you` : tab.title;
        const button = (
          <button key={tab.id} type="button" role="tab" className="fm-bot-tab" data-bot-tab={tab.id}
            aria-selected={tab.id === active} aria-label={label} tabIndex={tab.id === active ? 0 : -1}
            data-compact={compact.has(tab.id) ? '' : undefined} onClick={() => onTab(tab.id)}>
            {ICONS[tab.id]}
            {compact.has(tab.id) ? null : <span className="fm-bot-tab-title">{tab.title}</span>}
            {count ? <span className="fm-bot-tab-count" aria-hidden="true">{count}</span> : null}
          </button>
        );
        return compact.has(tab.id) ? <Tooltip key={tab.id} label={tab.title} side="bottom">{button}</Tooltip> : button;
      })}
      <span className="fm-bot-tabs-gap" />
      {end}
    </div>
  );
}

/** BotPanelHeader: the picture, the name, the row's line (else its automations' line), the gear and its menu. */
function BotPanelHeader({ bot, line, onSettings }: { bot: TreeBot; line: string; onSettings: () => void }) {
  return (
    <div className="fm-bot-header">
      <BotAvatar bot={bot} large />
      <div className="fm-bot-header-text">
        <div className="fm-bot-header-name">{bot.name}</div>
        <div className="fm-bot-header-line" title={line}>{line}</div>
      </div>
      <Tooltip label="Bot settings…" side="bottom">
        <button type="button" className="fm-ws-action" aria-label="Bot settings…" data-bot-panel-gear="" onClick={onSettings}>
          <GearSix aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
}

/** One write to Orca from the bot's panel, with Orca's refusal said in place. */
function useOp(botId: string) {
  const [said, setSaid] = useState<string | null>(null);
  const send = (write: BotSettingsWrite | null) => {
    setSaid(null);
    if (write) void writeBot(botId, write).catch((error: Error) => setSaid(error.message));
  };
  return { said, send, clear: () => setSaid(null) };
}

/** `users`: the user's own to press (it starts agent work), never an agent's controls walk. */
type MenuItem = { id: string; title: string; run: () => void; users?: boolean };

/** A row's "…" and its menu (Orca's row controls), in Fire's menu. */
function RowMenu({ title, items, data }: { title: string; items: readonly MenuItem[]; data: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  return (
    <span className="fm-ws-actions" ref={root} data-open={open ? '' : undefined}>
      <button type="button" className="fm-ws-action" aria-label={`More for ${title}`} aria-haspopup="menu" aria-expanded={open}
        data-row-menu={data} onClick={() => setOpen(!open)}><DotsThree aria-hidden="true" weight="bold" /></button>
      {open ? (
        <span className="fm-ws-menu" role="menu">
          {items.map((item) => (
            <button key={item.id} type="button" role="menuitem" className="fm-ws-menu-item" data-row-menu-item={item.id}
              data-surface-human-only={item.users ? '' : undefined}
              onClick={() => { setOpen(false); item.run(); }}>{item.title}</button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

const DAY_MS = 86_400_000;
const record = (bot: TreeBot) => ({ id: bot.id }) as BotRecord;

/** An item's row (row 39): its menu sets Done or Canceled, snoozes it a day or brings it back, or takes a comment. */
function ItemRow({ bot, item, snoozed, unseen, onOpen, onOpenInOrca }: {
  bot: TreeBot; item: BotPageItemGroup['items'][number]; snoozed: boolean; unseen: boolean; onOpen: (uid: string) => void;
  onOpenInOrca: () => void;
}) {
  const op = useOp(bot.id);
  const [commenting, setCommenting] = useState(false);
  const [text, setText] = useState('');
  const attempt = (make: () => BotSettingsWrite) => { try { op.send(make()); } catch (error) { void error; } };
  const snooze = (until: number | null) => item.othersLastEventId
    ? attempt(() => operationWrites.itemSnooze(record(bot), [{ item: item.uid, othersLastEventId: item.othersLastEventId! }], until))
    : onOpenInOrca();
  const closed = item.status === 'done' || item.status === 'canceled';
  const items: MenuItem[] = [
    ...(closed ? [{ id: 'reopen', title: 'Reopen', run: () => attempt(() => operationWrites.itemStatus(record(bot), [item.uid], 'planned')) }]
      : [{ id: 'done', title: 'Mark done', run: () => attempt(() => operationWrites.itemStatus(record(bot), [item.uid], 'done')) },
        { id: 'cancel', title: 'Cancel', run: () => attempt(() => operationWrites.itemStatus(record(bot), [item.uid], 'canceled')) }]),
    snoozed ? { id: 'unsnooze', title: 'Bring back', run: () => snooze(null) }
      : { id: 'snooze', title: 'Snooze until tomorrow', run: () => snooze(Date.now() + DAY_MS) },
    { id: 'comment', title: 'Comment…', run: () => setCommenting(true) },
    { id: 'open', title: 'Open in Orca', run: onOpenInOrca },
  ];
  const open = (
    <button type="button" className="fm-bot-row-title fm-bot-row-open" data-item-open={item.uid} title={item.question ? undefined : item.title}
      onClick={() => onOpen(item.uid)}>{item.title}</button>
  );
  const comment = () => {
    setCommenting(false);
    // With a question open, the words answer it, as Orca's comment box names the question it answers.
    if (text.trim()) attempt(() => operationWrites.itemComment(record(bot), item.uid, text.trim(), item.question?.eventId));
    setText('');
  };
  return (
    <div className="fm-bot-row-wrap" data-item={item.uid}>
      <div className="fm-bot-row" data-status={item.status ?? undefined}>
        <span className="fm-bot-dot" aria-hidden="true" />
        {/* Needs you's question shows on hover (BotItemRow's hover card); the row stays one line. */}
        {item.question && !snoozed ? (
          <Tooltip label={item.question.text} side="bottom">{open}</Tooltip>
        ) : open}
        {/* New since the user last looked (BotItemRow's unseen dot). */}
        {unseen ? <span className="fm-bot-unseen" data-unseen="" aria-hidden="true" /> : null}
        <RowMenu title={item.title} items={items} data={item.uid} />
      </div>
      {commenting ? (
        <input className="fm-bot-comment" autoFocus value={text} placeholder="Comment" aria-label={`Comment on ${item.title}`}
          data-item-comment="" data-surface-human-only="" onChange={(event) => setText(event.target.value)} onBlur={comment}
          onKeyDown={(event) => { if (event.key === 'Enter') comment(); if (event.key === 'Escape') { setText(''); setCommenting(false); } }} />
      ) : null}
      {op.said ? <p className="fm-bot-note" role="alert">{op.said}</p> : null}
    </div>
  );
}

/** Up next (row 40, BotUpNextSection): Look around's suggestions, each started or dismissed; seen once shown. */
function UpNextSection({ bot, upNext }: { bot: TreeBot; upNext: NonNullable<BotPage['upNext']> }) {
  const op = useOp(bot.id);
  const seen = useRef(false);
  useEffect(() => {
    if (upNext.newCount > 0 && !seen.current) { seen.current = true; op.send(operationWrites.upNextSeen(record(bot))); }
  }, [upNext.newCount]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!upNext.items.length) return null;
  return (
    <div className="fm-bot-section" data-up-next="">
      <div className="fm-bot-section-title">{label('bots.upNext.title')}
        {upNext.newCount ? <span className="fm-bot-count">{label('bots.upNext.newCount', { count: upNext.newCount })}</span> : null}</div>
      {upNext.items.map((row) => (
        <div key={row.id} className="fm-bot-row" data-suggestion={row.id} data-new={row.new ? '' : undefined}>
          <span className="fm-bot-row-title" title={row.why}>{row.title}</span>
          <button type="button" className="fm-bot-link" data-suggestion-start={row.id} data-surface-human-only=""
            onClick={() => op.send(operationWrites.suggestionStart(record(bot), row.id))}>{label('bots.upNext.start')}</button>
          <button type="button" className="fm-bot-link" data-suggestion-dismiss={row.id}
            onClick={() => op.send(operationWrites.suggestionDismiss(record(bot), row.id))}>{label('bots.upNext.dismiss')}</button>
        </div>
      ))}
      {op.said ? <p className="fm-bot-note" role="alert">{op.said}</p> : null}
    </div>
  );
}

function ItemsSection({ bot, groups, seen, onOpen, onOpenInOrca }: {
  bot: TreeBot; groups: readonly BotPageItemGroup[]; seen: string | null; onOpen: (uid: string) => void; onOpenInOrca: () => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!groups.length) {
    return (
      <div className="fm-bot-empty">
        <ListChecks aria-hidden="true" className="fm-bot-empty-icon" />
        <b>No items yet</b>
        <span>When {bot.name} takes on something for you, it shows up here with what it is doing and what it needs from you.</span>
      </div>
    );
  }
  return (
    <div className="fm-bot-section">
      {groups.map((group) => {
        const shown = open[group.id] ?? !group.folded;
        return (
          <div key={group.id} className="fm-bot-group" data-group={group.id}>
            <button type="button" className="fm-bot-group-head" aria-expanded={shown}
              onClick={() => setOpen((was) => ({ ...was, [group.id]: !shown }))}>
              {shown ? <CaretDown aria-hidden="true" /> : <CaretRight aria-hidden="true" />}
              <span>{group.title}</span>
              <span className="fm-bot-count">{group.items.length}</span>
            </button>
            {shown ? group.items.map((item) => (
              <ItemRow key={item.uid} bot={bot} item={item} snoozed={group.id === 'snoozed'}
                unseen={seen !== null && itemUnseen(item.othersLastEventId, seen)} onOpen={onOpen} onOpenInOrca={onOpenInOrca} />
            )) : null}
          </div>
        );
      })}
    </div>
  );
}

const AUTOMATION_ICON: Record<BotPageAutomation['kind'], ReactNode> = {
  'look-around': <Eye aria-hidden="true" />, 'tidy-up': <Moon aria-hidden="true" />,
  automation: <Lightning aria-hidden="true" />, wait: <Hourglass aria-hidden="true" />,
};

function AutomationsSection({ bot, rows }: { bot: TreeBot; rows: readonly BotPageAutomation[] }) {
  const op = useOp(bot.id);
  const menu = (row: BotPageAutomation): MenuItem[] => !row.id ? [] : [
    { id: 'run-now', title: 'Run now', users: true, run: () => op.send(operationWrites.automationRunNow(row.id!)) },
    { id: row.on ? 'pause' : 'resume', title: row.on ? label('bots.automations.pauseShort') : label('bots.automations.resumeShort'), users: !row.on,
      run: () => op.send(operationWrites.automationUpdate(row.id!, { enabled: !row.on })) },
    { id: 'delete', title: 'Delete', run: () => op.send(operationWrites.automationDelete(row.id!)) },
  ];
  return (
    <div className="fm-bot-section">
      <div className="fm-bot-section-title">Automations</div>
      {rows.map((row) => (
        <div key={`${row.kind}:${row.name}`} className="fm-bot-row" data-off={row.on ? undefined : ''}
          data-failed={row.failed ? '' : undefined}>
          <span className="fm-bot-row-icon">{row.kind === 'automation' && row.scheduled ? <CalendarDots aria-hidden="true" /> : AUTOMATION_ICON[row.kind]}</span>
          <span className="fm-bot-row-title">{row.name}</span>
          {row.running ? <span className="fm-bot-row-end">Running</span>
            : row.failed ? <span className="fm-bot-row-end">Failed</span>
              : row.time ? <span className="fm-bot-row-end">{row.time}</span> : null}
          {row.id ? <RowMenu title={row.name} items={menu(row)} data={row.id} /> : null}
        </div>
      ))}
      {op.said ? <p className="fm-bot-note" role="alert">{op.said}</p> : null}
      <p className="fm-bot-note">Ask {bot.name} in chat to run something on a schedule or when something happens.</p>
    </div>
  );
}

/** The seen mark as the bot's list opened, kept while it stays open so rows changed since keep their dot
 *  (useBotItemsSeenMark); and the list marked opened once it shows, which moves the user's mark in Orca
 *  (useMarkBotItemsOpened: bots.items.owner.opened). An item opened straight away marks nothing. */
function useItemsSeenAtOpen(bot: TreeBot, page: BotPage | null, listShown: boolean): string | null {
  const [atOpen, setAtOpen] = useState<{ bot: string; seen: string } | null>(null);
  const sent = useRef<string | null>(null);
  const seen = page?.items.seenEventId ?? null;
  const mine = atOpen?.bot === bot.id ? atOpen.seen : null;
  if (mine === null && seen !== null) setAtOpen({ bot: bot.id, seen });
  useEffect(() => {
    if (!listShown || seen === null || sent.current === bot.id) return;
    sent.current = bot.id;
    void writeBot(bot.id, operationWrites.itemOpened(record(bot))).catch(() => { /* Orca's own: a failed mark is quiet */ });
  }, [bot.id, seen, listShown]); // eslint-disable-line react-hooks/exhaustive-deps -- once per bot shown
  return mine ?? seen;
}

function HomeTab({ bot, page, unread, line, onSettings, onOpenInOrca, onOpenChat }: {
  bot: TreeBot; page: BotPage | null;
  /** What shows in the list's place while the page isn't read. */
  unread: ReactNode;
  line: string; onSettings: () => void; onOpenInOrca: () => void; onOpenChat: (sessionId: string) => void;
}) {
  // An item opens in the list's place, "← Home" back to it (BotItemPane); another bot's page starts on its list.
  // The open item steps through the group it opened from, as the group stood then (useBotItemWalk). `item` is what it is
  // read by: its uid, or the number an item link in the bot's chat names (bot-item-link.ts), whose uid the read tells.
  const [open, setOpen] = useState<{ bot: string; item: string; uid: string | null; walk: BotItemWalk | null; asked: number } | null>(null);
  const groups = page?.items.groups ?? [];
  const openUid = (uid: string) => setOpen({ bot: bot.id, item: uid, uid, walk: itemWalkOf(groups, uid), asked: 0 });
  // A link opens the item's view at once: it says the item is loading, or why it can't show, and needs no list read
  // first. The same link again reads the item again and comes back to its question (`asked`).
  useBotItemRequests(bot.id, (number) => setOpen((was) => {
    const item = String(number);
    const again = was?.bot === bot.id && was.item === item ? was : null;
    return { bot: bot.id, item, uid: again?.uid ?? null, walk: again?.walk ?? null, asked: (was?.asked ?? 0) + 1 };
  }));
  const mine = open?.bot === bot.id ? open : null;
  const seen = useItemsSeenAtOpen(bot, page, page !== null && !mine);
  if (mine) {
    const at = mine.uid;
    // An item opened before the list was read takes its place in it once both are.
    const path = mine.walk ?? (at ? itemWalkOf(groups, at) : null);
    const walk = path && at ? { place: itemPlace(path, at), previous: itemWalkStep(path, at, -1), next: itemWalkStep(path, at, 1) } : null;
    return <BotItemView bot={bot} uid={mine.item} asked={mine.asked} revision={page?.readAt} walk={walk} onBack={() => setOpen(null)}
      onRead={(uid) => { if (at !== uid) setOpen({ ...mine, uid, walk: itemWalkOf(groups, uid) }); }}
      onOpenChat={onOpenChat} onStep={(uid) => setOpen({ ...mine, item: uid, uid, walk: path })} waits={page?.automations} />;
  }
  if (!page) return <>{unread}</>;
  return (
    <div className="fm-bot-scroll" data-bot-home-panel="" tabIndex={-1}>
      <BotPanelHeader bot={bot} line={line} onSettings={onSettings} />
      {page.upNext ? <UpNextSection bot={bot} upNext={page.upNext} /> : null}
      <ItemsSection bot={bot} groups={groups} seen={seen} onOpen={openUid} onOpenInOrca={onOpenInOrca} />
      <AutomationsSection bot={bot} rows={page.automations} />
    </div>
  );
}

const CONNECTOR_TITLES: Record<string, string> = { slack: 'Slack', google: 'Google', linear: 'Linear', github: 'GitHub' };

/** Linear's mark, from Orca's own icon (components/icons/LinearIcon.tsx): Fire's icon set has none. */
function LinearLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z" />
    </svg>
  );
}

/** A connector's logo in its tile, as Orca's empty Connectors and its rows show them (BotAppBrandLogo). */
function ConnectorLogo({ kind, title }: { kind: string; title: string }) {
  const mark = kind === 'slack' ? <SlackLogo aria-hidden="true" /> : kind === 'google' ? <GoogleLogo aria-hidden="true" />
    : kind === 'github' ? <GithubLogo aria-hidden="true" /> : kind === 'linear' ? <LinearLogo />
      : <span>{(CONNECTOR_TITLES[kind] ?? title).slice(0, 1)}</span>;
  return <span className="fm-bot-logo" aria-hidden="true" data-connector={kind}>{mark}</span>;
}

function ConnectorsTab({ bot, page, onAdd }: { bot: TreeBot; page: BotPage; onAdd: () => void }) {
  if (!page.connectors.length) {
    return (
      <div className="fm-bot-scroll">
        <div className="fm-bot-empty">
          <div className="fm-bot-logos" aria-hidden="true">
            {page.emptyConnectorLogos.map((logo) => <ConnectorLogo key={logo} kind={logo} title={CONNECTOR_TITLES[logo] ?? logo} />)}
          </div>
          <span>Let people reach {bot.name} in Slack, GitHub and Linear, and let it work in your Google and other apps.</span>
          <button type="button" className="fm-bot-button" onClick={onAdd}><Plus aria-hidden="true" />Add a connector</button>
        </div>
      </div>
    );
  }
  return (
    <div className="fm-bot-scroll">
      <div className="fm-bot-list-head"><b>Connectors</b>
        <button type="button" className="fm-bot-button fm-bot-button--ghost" onClick={onAdd}><Plus aria-hidden="true" />Add</button>
      </div>
      <div className="fm-bot-card">
        {page.connectors.map((row) => (
          <div key={`${row.kind}:${row.title}`} className="fm-bot-row">
            <ConnectorLogo kind={row.kind} title={row.title} />
            <span className="fm-bot-row-title">{row.title}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A side chat's menu (BotChatRowMenu, row 37): Open, and Delete chat; the live Home Chat has none. */
function ChatRowMenu({ bot, chat, onPress }: { bot: TreeBot; chat: BotPageChat; onPress: (chat: BotPageChat) => void }) {
  const op = useOp(bot.id);
  if (chat.home) return null;
  return (
    <>
      <RowMenu title={chat.title} data={chat.id} items={[
        { id: 'open', title: label('bots.chats.open'), run: () => onPress(chat) },
        { id: 'delete', title: label('bots.chats.delete'), run: () => op.send(chatWrites.delete(chat.id)) },
      ]} />
      {op.said ? <span className="fm-ws-menu" role="alert" onClick={op.clear}>{op.said}</span> : null}
    </>
  );
}

function ChatRow({ chat, current, now, onPress }: { chat: BotPageChat; current: boolean; now: number; onPress: (chat: BotPageChat) => void }) {
  const age = relativeAge(chat.lastActiveAt, now);
  return (
    <button type="button" className="fm-bot-chat" aria-current={current ? 'true' : undefined}
      data-closed={chat.closed ? '' : undefined} data-bot-chat={chat.id}
      aria-label={[chat.title, chat.line, age].filter(Boolean).join(' · ')} onClick={() => onPress(chat)}>
      <span className="fm-bot-chat-icon">{chat.home ? <House aria-hidden="true" /> : <Chat aria-hidden="true" />}</span>
      <span className="fm-bot-chat-text">
        <span className="fm-bot-chat-top">
          <span className="fm-bot-chat-title" data-unread={chat.unread ? '' : undefined}>{chat.title}</span>
          {age ? <span className="fm-bot-chat-age">{age}</span> : null}
        </span>
        {chat.live === 'needs-you' ? <span className="fm-bot-chat-line">Waiting for you</span>
          : chat.line ? <span className="fm-bot-chat-line">{chat.line}</span> : null}
      </span>
    </button>
  );
}

/** Stops one of a chat's workers as the user (Orca's workerDockStop, for the chat that started it): Orca's receipt. */
export type StopWorker = (chat: string, dispatch: string) => Promise<unknown>;

const stopWorkerAsUser: StopWorker = (chat, dispatch) =>
  workerWrite('workers.dockStop', chat, { dispatch, requestId: crypto.randomUUID() });

/** The time now, a second at a time while `on` (Orca's useNow(1_000, counting)); still otherwise. */
function useSecond(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** A worker's state as its row's icon (BotChatTreeWorkerRow's WorkerStateIcon): working turns, a question for the user
 *  is a dot, asking the bot a still dashed ring, one that can't say or idles a ring, done a dot, failed a cross. */
function WorkerIcon({ look }: { look: string }) {
  if (look === 'failed') return <XCircle aria-hidden="true" />;
  return <span className="fm-bot-worker-mark" aria-hidden="true" />;
}

/** A worker's hover card (WorkerActivityDetails): its agent, result, chat, workspace and branch. */
function WorkerCard({ worker, chat }: { worker: BotPageWorker; chat: string }) {
  const agent = worker.agent ? tuiAgentDisplayName(worker.agent) : null;
  const rows: [string, string | null | undefined, boolean?][] = [
    [label('bots.activity.agent'), agent], [label('bots.activity.result'), worker.summary, true], [label('bots.activity.chat'), chat],
    [label('bots.activity.workspace'), worker.workspace], [label('bots.activity.branch'), worker.branch],
  ];
  return (
    <dl className="fm-bot-hover fm-bot-worker-card" role="tooltip" data-worker-card={worker.key}>
      {rows.filter(([, value]) => value).map(([name, value, wrap]) => (
        <div key={name} className="fm-bot-worker-card-row" data-wrap={wrap ? '' : undefined}><dt>{name}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

export { WorkerCard as WorkerCardForTest };

/** One worker under its chat (BotChatTreeWorkerRow on WorkerActivityRow): its state, its title, which opens its own
 *  chat when it has one, or the terminal it runs in (a terminal worker's, a pane's, a terminal-only run's: Fire has
 *  no Automations page, so a run opens its terminal as Orca's chat row for one does), what its time slot says (the time it ran, counting while it runs, or Needs you, Idle, Asking
 *  the bot…), and Stop on hover while it is open and has a Dispatch. A search's worker hit, listed apart from its chat,
 *  says its chat on line 2. A stop Orca couldn't confirm says so under the row, in Orca's words. */
function WorkerRow({ bot, worker, chat, showChat, onOpenWorker, stopWorker }: {
  bot: TreeBot; worker: BotPageWorker; chat: BotPageChat; showChat: boolean; onOpenWorker: (sessionId: string) => void;
  stopWorker: StopWorker;
}) {
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<{ title: string; reason: string | null } | null>(null);
  const open = workerOpen(worker);
  const meta = workerMeta(worker, bot.name);
  const now = useSecond(!meta && worker.state === 'running');
  const time = meta ? null : workerElapsed(worker, now);
  const folder = useBotFolder();
  const opens: (() => void) | null = worker.chat ? () => onOpenWorker(worker.chat!)
    : worker.terminal && worker.worktreeId && folder?.openTerminal
      ? () => folder.openTerminal!(worker.worktreeId!, worker.terminal!, worker.title || label('bots.activity.worker')) : null;
  const canStop = open && Boolean(worker.dispatchId);
  const stopWords = workerStopLabels(worker.title);
  const line = showChat ? workerLine(worker, chat.title || label('bots.chats.untitled')) : '';
  const stop = () => {
    setStopping(true);
    setProblem(null);
    stopWorker(chat.id, worker.dispatchId!)
      .then((receipt) => setProblem(workerStopProblem({ receipt }, worker.title)))
      .catch((error: unknown) => setProblem(workerStopProblem({ error: error instanceof Error ? error.message : String(error) },
        worker.title)))
      .finally(() => setStopping(false));
  };
  const title = worker.title || label('bots.activity.worker');
  return (
    <HoverAnchor card={() => <WorkerCard worker={worker} chat={chat.title || label('bots.chats.untitled')} />}>
      <div className="fm-bot-row fm-bot-worker" data-worker={worker.key} data-status={worker.state}
        data-settled={open ? undefined : ''}>
        <span className="fm-bot-worker-icon" data-look={workerLook(worker)}><WorkerIcon look={workerLook(worker)} /></span>
        <span className="fm-bot-worker-text">
          <span className="fm-bot-worker-top">
            {opens ? (
              <button type="button" className="fm-bot-row-title fm-bot-row-open" data-worker-open={worker.key}
                data-worker-terminal={worker.chat ? undefined : worker.terminal} onClick={opens}>{title}</button>
            ) : <span className="fm-bot-row-title">{title}</span>}
            {meta ? (
              <span className="fm-bot-worker-meta" data-worker-meta="" data-tone={meta.tone}>{meta.text}</span>
            ) : time ? <span className="fm-bot-worker-meta" data-worker-time="">{time}</span> : null}
            {canStop ? (
              <button type="button" className="fm-bot-worker-stop" data-worker-stop={worker.key} aria-label={stopWords.name}
                disabled={stopping} onClick={stop}>{stopWords.text}</button>
            ) : null}
          </span>
          {line ? <span className="fm-bot-worker-line" data-worker-line="">{line}</span> : null}
          {problem ? (
            <span className="fm-bot-worker-problem" role="status" data-worker-stop-problem="">
              {problem.reason ? `${problem.title} ${problem.reason}` : problem.title}
            </span>
          ) : null}
        </span>
      </div>
    </HoverAnchor>
  );
}

function ChatsTab({ bot, page, current, now, onPress, onOpenWorker, stopWorker }: {
  bot: TreeBot; page: BotPage; current: string | null; now: number; onPress: (chat: BotPageChat) => void;
  onOpenWorker: (sessionId: string) => void; stopWorker: StopWorker;
}) {
  const [query, setQuery] = useState('');
  const [steps, setSteps] = useState(0);
  const view = useMemo(() => chatListView(page.chats, steps, query), [page.chats, steps, query]);
  const searching = query.trim() !== '';
  return (
    <div className="fm-bot-scroll">
      <label className="fm-bot-search">
        <MagnifyingGlass aria-hidden="true" />
        <input type="search" value={query} placeholder={label('bots.chats.search')} aria-label={label('bots.chats.search')}
          onChange={(event) => setQuery(event.target.value)} />
      </label>
      {/* A search lists the chats it found by their own words, then the workers it found by title (BotChatsPanel). */}
      {searching && view.shown.length ? <div className="fm-bot-section-title">{label('bots.chats.title')}</div> : null}
      {view.shown.length ? <div className="fm-bot-list">
        {view.shown.map((chat) => (
          <div key={chat.id} className="fm-bot-chat-wrap">
            <ChatRow chat={chat} current={chat.id === current} now={now} onPress={onPress} />
            <ChatRowMenu bot={bot} chat={chat} onPress={onPress} />
            {(chat.workers ?? []).map((worker) => (
              <WorkerRow key={worker.key} bot={bot} worker={worker} chat={chat} showChat={false} onOpenWorker={onOpenWorker}
                stopWorker={stopWorker} />
            ))}
          </div>
        ))}
      </div> : null}
      {view.workerHits.length ? <>
        <div className="fm-bot-section-title">{label('bots.chats.workers')}</div>
        <div className="fm-bot-list" data-worker-hits="">
          {view.workerHits.map(({ chat, worker }) => (
            <WorkerRow key={`${chat.id}:${worker.key}`} bot={bot} worker={worker} chat={chat} showChat onOpenWorker={onOpenWorker}
              stopWorker={stopWorker} />
          ))}
        </div>
      </> : null}
      {view.noMatch ? <p className="fm-bot-note">{label('bots.chats.noMatch')}</p> : null}
      {view.onlyHome ? <p className="fm-bot-note">Side chats, Slack and Linear threads and automation runs show up here, each with the workers it starts.</p> : null}
      {view.older > 0 || steps > 0 ? (
        <div className="fm-bot-paging">
          {view.older > 0 ? <button type="button" className="fm-bot-link" onClick={() => setSteps(steps + 1)}>{olderLabel(view.older)}</button> : null}
          {steps > 0 ? <button type="button" className="fm-bot-link" onClick={() => setSteps(0)}>Show fewer</button> : null}
        </div>
      ) : null}
    </div>
  );
}

export type BotPagePanelProps = {
  bot: TreeBot;
  page: BotPage | null;
  failed: boolean;
  retry: () => void;
  tab: BotPageTab;
  onTab: (tab: BotPageTab) => void;
  /** The chat in front of the bot's pane: its row reads as current. */
  current: string | null;
  now: number;
  /** The Files tab's body: Fire's Explorer on the bot's folder. */
  files: ReactNode;
  onOpenChat: (sessionId: string) => void;
  onReopenChat: (sessionId: string) => void;
  onHistory: (sessionId: string) => void;
  onOpenInOrca: () => void;
  /** The gear: the bot's settings view, in this panel. */
  onSettings: () => void;
  /** The settings view, when it is open: it takes the panel's body. */
  settings?: ReactNode;
  onClose?: () => void;
  /** Stops a chat's worker as the user; Orca's workerDockStop through Fire's window command by default. */
  stopWorker?: StopWorker;
};

/** The bot's right panel: Orca's labelled tabs on top, then Home, Connectors, Chats or Files. */
export function BotPagePanel(props: BotPagePanelProps) {
  const { bot, page, failed, retry, tab, onTab, current, now, files } = props;
  const needsYou = page?.needsYou ?? 0;
  const counts = { home: needsYou, connectors: page?.connectorsNeedingOwner ?? 0 };
  const line = bot.line ?? page?.line ?? 'Idle';
  const folder = useBotFolder();
  const press = (chat: BotPageChat) => {
    // A terminal-only automation run listed as a chat: opening it reveals its terminal (BotChatTreeChat.run).
    if (chat.run) {
      if (chat.terminal && chat.run.worktreeId && folder?.openTerminal) folder.openTerminal(chat.run.worktreeId, chat.terminal, chat.title);
      return;
    }
    const action = chatRowAction(chat);
    if (action === 'history') props.onHistory(chat.id);
    else if (action === 'reopen') props.onReopenChat(chat.id);
    else props.onOpenChat(chat.id);
  };
  let body: ReactNode;
  if (props.settings) body = props.settings;
  else if (tab === 'files') body = files;
  else {
    const unread = failed
      ? <p className="fm-bot-note">Couldn't read this bot's {tab === 'chats' ? 'chats' : 'page'}. <button type="button" className="fm-bot-link" onClick={retry}>Try again</button></p>
      : <p className="fm-bot-note" role="status">Loading…</p>;
    if (tab === 'home') body = <HomeTab bot={bot} page={page} unread={unread} line={line} onSettings={props.onSettings}
      onOpenInOrca={props.onOpenInOrca} onOpenChat={props.onOpenChat} />;
    else if (!page) body = unread;
    else if (tab === 'connectors') body = <ConnectorsTab bot={bot} page={page} onAdd={props.onOpenInOrca} />;
    else body = <ChatsTab key={bot.id} bot={bot} page={page} current={current} now={now} onPress={press} onOpenWorker={props.onOpenChat}
      stopWorker={props.stopWorker ?? stopWorkerAsUser} />;
  }
  return (
    <aside className="fm-context-panel fm-bot-page" aria-label={`${bot.name} · ${BOT_PAGE_TABS.find((t) => t.id === tab)!.title}`}
      data-bot-page={bot.id} data-bot-tab={tab}>
      <BotPageTabs active={tab} counts={counts} onTab={onTab} end={props.onClose ? <BotPageButton bot={bot} open onPress={props.onClose} /> : null} />
      <div className="fm-bot-body" role="tabpanel">{body}</div>
    </aside>
  );
}
