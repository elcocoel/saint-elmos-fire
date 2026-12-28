import { saveHideOtherDeviceWorkspaces, useHideOtherDeviceWorkspaces } from './workspace-preferences';
// Fire host file. The side panel: Orca's chats as Orca groups
// them (Now, then projects › workspaces › chats), each chat with its agent, live
// status and last activity. Picking a chat opens it in the focused pane, which makes
// it the one you talk to; dragging it to a pane or a pane's edge opens or splits
// there (Orca's split panes, packages/transcript/src/orca).
// A project is a section band; a workspace is a row with Orca's branch mark; its
// chats sit under it, and so do the workspaces Orca nests inside it (its
// parentWorktreeId children, possibly from other projects), one step further in,
// each with its own chats under it. Folding is Petals' head.settle: what folds stays in the page
// and its height runs out, so opening and closing move the same way (shell.css).
// The lifecycle pieces (chat-lifecycle's PanelPieces): a workspace row's (+) starts a
// chat and (...) opens Orca on it; each workspace has a quiet "N closed" fold (click reopens); chats Orca's
// sidebar does not show are marked "hidden in Orca".
// A row's (x) hides the chat: it leaves the ordinary list (Now included) and keeps
// running, in its workspace's "N hidden" fold (before the closed one), its live dot shown there and on the folded
// workspace row; a right-click on a row opens its menu (Hide or Show, then "Stop and close", Orca's close).
// The coordinator relationship: where the door provides the crew (@elmo/orca-client/crew:
// Orca's crew model: its own orchestration records first, the user's words last), a coordinator's workers in the same
// workspace sit right under it, one step further in, and every such row's title says the relationship and who says so.
// Rename by hand: the row's menu has Orca's "Change title", which opens the row's title
// as a field in place (chat-lifecycle's use-sortable-tab-rename, as a pane tab); the row draws the new name at once.
// A new chat in any folder: the panel head carries Orca's folder-plus "Add project"
// (its sidebar head's), which opens New chat on "Add a project" for the app picked on the rail.
// A coordinator's workers hang from its logo on quiet tree lines, in Now too (no
// count, no second light); every logo wears a delicate stroke that fills with its chat's context (the composer wheel's
// numbers); one light per row, the two "needs you" states one light, every working light breathing in step; a reply
// nobody heard is a small speaker; the Key lists exactly what can appear.
'use client';

import { Fragment, isValidElement, memo, useCallback, useEffect, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { useDismiss } from '@elmo/ui/dismiss';
import { CornerClose } from '@elmo/ui/SurfaceHead';
import { NoticeLine } from '@elmo/ui/NoticeLine';
import { Tooltip } from '@elmo/ui/Tooltip';
import { Bell, CaretDown, CaretUp, Circle, DotsSixVertical, DotsThree, EyeSlash, FolderSimple, FolderSimplePlus, GitBranch, Moon, Plus, PushPin, Warning } from '@phosphor-icons/react';
import type { TabDragItemData } from '@elmo/transcript/orca/components/tab-group/tab-drag-data';
import { ClosedFold, HiddenFold, HiddenMark, HIDDEN_IN_ORCA, RowCloseButton, WorkspaceActions } from '@elmo/chat-lifecycle/PanelPieces';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { BotsAddButton, GroupRoomRow, HandToBotChoices, HandToBotItem, useBotReorder, useBotsGlobal } from './bot-page/BotsSection';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import { useChatRename } from '@elmo/chat-lifecycle/orca/components/tab-bar/use-sortable-tab-rename';
import { chatTitleText } from '@elmo/orca-client/chat-title';
import { OrcaLiveContext } from '@elmo/orca-client/orca-live';
import { crewLine, liveCrewLine, liveCrewRows, managerOf, useCrew, type CrewRow } from '@elmo/orca-client/crew';
import { ORCA_HOME, usePickedHome, type Home, type HomeSection } from '@elmo/orca-client/homes';
import { SectionGlyph } from './HomeSections';
import { agentOf, useNotOffered, useOffers } from '@elmo/orca-client/offers';
import { readOlder, useOlderByWords, useOlderOnScroll } from '@elmo/orca-client/older-chats';
import { workspaceCommand, type WorkspaceField } from '@elmo/orca-client/workspace-api';
import { WorkspaceBand, WorkspaceControls, WorkspaceEditor, WorkspaceMenuItems, WorkspacePalette } from './WorkspaceSidebarControls';
import { WorkspaceNavigatorAction, type WorkspaceNavigatorDescription } from './WorkspaceNavigatorAction';
import { invokeViewCommand } from './view-command';
import { readField } from './list-with-details';
import { LeavePageContext } from './leave-page';
import { browseWorkspaces, groupWorkspaces, moveVisit, recordVisit, type VisitHistory, type WorkspaceEntry, type WorkspaceShortcut } from './workspace-sidebar';
import { surfaceActions } from '@elmo/surface/actions';
import { beginChange, provideView, runCommand } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { readFolds, writeFolds, type PanelFolds } from './panel-folds';
import { ORCA_LOCAL_UI_STORAGE, readOrcaLocalUi, useAgentSessionStarts, useOrganizer } from './orca-organizer';
import { AgentsOptions, InboxMarkAllRead, OrcaAgentsBody, OrcaInboxBody, type AgentsActions, type AgentsOptionField } from './OrcaAgentsBody';
import { OrcaWorkspaceOptions } from './OrcaWorkspaceOptions';
import { writeAgentActivity, writeSidebarSettings } from '@elmo/orca-client/orca-sidebar-writes';
import type { AgentRowFacts, AgentsRowFacts, InboxRowFacts, BotChatPlan, BotsPlan, CardPart, LineageFrame, PanelRow } from '@elmo/orca-sidebar/generated/organizer';
import { cardPartsOn, cardTitleLine, ElsewhereMark, FoldButton } from './OrcaCardParts';
import { elsewhereWords, OpenBesideItem, useGroupWorkspaces, useOpenBeside } from './open-beside';
import {
  agentName,
  allChats,
  allHiddenChats,
  liveMark,
  matchesFilter,
  needsYou,
  nowChats,
  withTheirChat,
  openByDefault,
  placeOf,
  relativeAge,
  rowState,
  splitEarlier,
  STATE_WORDS,
  hiddenNeedingYou,
  subtreeHidden,
  BOTS_PROJECT,
  type OrcaTree,
  type PlacedChat,
  type RowState,
  type SidebarPreferences,
  type TreeBot,
  type TreeChat,
  type TreeClosedChat,
  type TreeProject,
  type TreeWorkspace,
} from '@elmo/orca-client/orca-tree';

import { AudioQueuedDot, ChatRowButton, useChatRowGlyph, ContextRing, Dot, OrcaChildToggle, type OrcaRowFacts } from './ChatRowContent';
import { BotHoverAnchor } from './bot-page/BotHoverCard';
import { BotChatGlyph } from './bot-page/BotChatGlyph';
import { useBotOpen } from './bot-page/bot-open';
import { reopenChat } from '@elmo/orca-client/chat-lifecycle-api';
import { botOlderChats, olderToggleLabel } from '@elmo/orca-client/bot-older-chats';
import { openBotSettings, readBotSettings, writeBot, type BotSettingsWrite } from '@elmo/orca-client/bot-settings';
import { rowMenu as botRowMenu, type BotSettingsRead } from '@elmo/orca-bots/generated/bot-settings';
import { BuiltInRow } from './ConnectCard';
export { AudioQueuedDot, ContextRing, Dot } from './ChatRowContent';

/** The key of the Projects head's place among the panel's sections, filled once the workspace controls are in hand. */
const ORCA_PROJECTS_HEAD = 'orca:projects-head';

/** Orca's Agent Dashboard buckets (dashboard-snapshot.ts DASHBOARD_BUCKET_ORDER) for an agent row's dot state. */
const DASHBOARD_BUCKET: Record<string, 'attention' | 'working' | 'done' | 'idle'> = {
  blocked: 'attention', waiting: 'attention', permission: 'attention', working: 'working', monitoring: 'working',
  done: 'done', failed: 'done', interrupted: 'done', idle: 'idle', unverifiable: 'idle', unconfirmed: 'idle',
};

/** Orca's view fields that Fire's workspace controls show and set, named as Orca's ui.get names them. */
const ORCA_VIEW_FIELDS = ['showSleepingWorkspaces', 'alwaysShowDefaultBranchWorkspace', 'hideDefaultBranchWorkspace',
  'hideAutomationGeneratedWorkspaces', 'hideCliCreatedWorkspaces', 'hideDetachedHeadWorkspaces', 'filterRepoIds',
  'groupBy', 'sortBy', 'showActiveOnly', 'showWorkspaceLineage'] as const;

/** How far in a row starts: one step per level (shell.css turns --fm-depth into its inset). */
const depthStyle = (depth: number) => ({ '--fm-depth': depth }) as CSSProperties;
/** Orca's card surface margin (indentation.ts WORKTREE_CARD_SURFACE_MARGIN): the family band starts this far inside the
 *  root's frame (virtual-row-dispatch.tsx:346, rootFrame.left + 4). */
const ORCA_CARD_SURFACE_MARGIN = 4;
/** The space under a card: one rhythm step before the next family, none inside a family, and no extra closing space
 *  where a nested group ends, so every card in the list sits the same gap below the one above (inside a family, Orca's
 *  own gap above a child is the same step). */
const cardGapAfter = (frame: LineageFrame) => (frame.after ? 'var(--rhythm-item)' : 0);
const atStyle = (level: number) => ({ '--fm-crew-at': level }) as CSSProperties;

export function Caret() {
  return <CaretDown className="fm-caret" aria-hidden="true" focusable="false" weight="bold" />;
}

/** A crew's tree lines on a row: the lines of coordinators further up that pass by (rails), this worker's branch to
 *  its coordinator (├ or └), and the stub under a coordinator's logo down to its first worker. */
export type CrewLines = Readonly<{ rails: readonly number[]; branch: 'mid' | 'last' | null; lead: boolean }>;

function CrewLinesMark({ lines, depth }: { lines: CrewLines; depth: number }) {
  return (
    <span className="fm-crew-lines" aria-hidden="true">
      {lines.rails.map((level) => <span key={level} className="fm-crew-rail" style={atStyle(level)} />)}
      {lines.branch === 'mid' ? <span className="fm-crew-rail" style={atStyle(depth - 1)} /> : null}
      {lines.branch ? <span className="fm-crew-branch" data-last={lines.branch === 'last' ? '' : undefined} style={atStyle(depth - 1)} /> : null}
      {lines.lead ? <span className="fm-crew-stub" style={atStyle(depth)} /> : null}
    </span>
  );
}

function WorkspaceRemovalNotice({ depth }: { depth: number }) {
  const [dismissed, setDismissed] = useState(false);
  return dismissed ? null : (
    <div className="fm-ws-notice" style={depthStyle(depth)}>
      <NoticeLine tone="error" onClose={() => setDismissed(true)}>
        <Warning aria-hidden="true" focusable="false" /> Removal failed
      </NoticeLine>
    </div>
  );
}

// Orca's bot mascots (Orca 1.4.301 src/shared/bot-mascots, MIT; THIRD-PARTY-NOTICES.md): the transparent picture, and
// its light-rimmed twin for a dark tile, as Orca's phone app draws them on the bot's color.
let mascots: Record<string, string> = {};
try {
  mascots = import.meta.glob('./bot-mascots/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
} catch { /* a host without Vite's glob (a plain test run) draws the tile alone */ }

/** A bot's picture in the row's glyph slot: its mascot on its color's tile, its upload, its emoji, or its initial. */
function BotPicture({ bot }: { bot: TreeBot }) {
  const { avatar } = bot;
  const src = avatar.kind === 'mascot' ? mascots[`./bot-mascots/${avatar.mascot}${avatar.rim ? '-rim' : ''}.webp`]
    : avatar.kind === 'upload' ? `/api/bots/${encodeURIComponent(bot.id)}/picture?v=${encodeURIComponent(avatar.version)}`
      : undefined;
  return (
    <span className="fm-glyph fm-bot-picture" style={{ background: avatar.color }} aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : avatar.kind === 'emoji' ? avatar.emoji : bot.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** Orca's bot dot (foldBotStatus) in the panel's own lights: needs you and working light up; available and paused rest. */
const BOT_DOT: Readonly<Record<TreeBot['status'], RowState | null>> = { permission: 'blocked', working: 'working', active: null, inactive: null };

/** A bot row's menu, in Orca's order (BotRowContextMenu.tsx; row 42 in packages/orca-bots/rows.json): Rename, Mark
 *  Read/Unread, Bot settings…, Share…, Pause/Resume bot, Copy Path, Mute/Unmute Notifications, Delete bot. Its words
 *  and writes are Orca's (@elmo/orca-bots' rowMenu); each change is Orca's own method, sent by the engine as the person.
 *  Rename, Bot settings…, Share… and Delete bot open the bot's settings view in its panel. Its + is on the bot pane's
 *  tab strip, as Orca's is. */
/** The bot row's "…" (row 42): Orca's eight items in its order (rowMenu), each Orca's own write or a settings page. */
function BotActions({ bot, unread, path }: { bot: TreeBot; unread: boolean; path: string | null }) {
  const openBot = useBotOpen();
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<BotSettingsRead | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setRead(null);
    readBotSettings<BotSettingsRead>(bot.id).then((next) => { if (live) setRead(next); }, () => undefined);
    return () => { live = false; };
  }, [open, bot.id]);
  const settingsAt = (page: string, focus?: 'name' | 'delete') => {
    openBot?.(bot.id);
    openBotSettings(bot.id, page, undefined, focus);
  };
  const act = (id: string, write?: BotSettingsWrite) => {
    setOpen(false);
    if (id === 'rename') settingsAt('root', 'name');
    else if (id === 'settings') settingsAt('root');
    else if (id === 'share') settingsAt('sharing');
    else if (id === 'delete') settingsAt('root', 'delete');
    else if (id === 'copy-path') void navigator.clipboard?.writeText(path ?? '').catch(() => undefined);
    else if (write) void writeBot(bot.id, write).catch((error: Error) => setSaid(error.message));
  };
  return (
    <span className="fm-ws-actions" ref={root} data-open={open ? '' : undefined} onPointerDown={(event) => event.stopPropagation()}>
      <Tooltip label="More" side="top">
        <button type="button" className="fm-ws-action" aria-label={`More for ${bot.name}`} aria-haspopup="menu" aria-expanded={open}
          onClick={(event) => { event.stopPropagation(); setSaid(null); setOpen(!open); }}>
          <DotsThree aria-hidden="true" weight="bold" />
        </button>
      </Tooltip>
      {open ? (
        <span className="fm-ws-menu fm-has-corner-close" role="menu" data-bot-row-menu={bot.id}>
          <CornerClose onClose={() => setOpen(false)} />
          <OpenBesideItem target={{ bot: bot.id }} close={() => setOpen(false)} />
          {read ? botRowMenu(read, unread).map((item) => (
            <button key={item.id} type="button" role="menuitem" className="fm-ws-menu-item" data-bot-menu-item={item.id}
              disabled={item.id === 'copy-path' && !path} onClick={() => act(item.id, item.write)}>{item.title}</button>
          )) : <span className="fm-ws-menu-item" role="menuitem" aria-disabled="true">Loading…</span>}
        </span>
      ) : null}
      {said && !open ? <span className="fm-ws-menu" role="alert" onClick={() => setSaid(null)}>{said}</span> : null}
    </span>
  );
}

/** What folds under a head or a workspace row, its height animated (head.settle). Its rows are mounted while it is
 *  open and while it closes; once closed they leave the page, so a live change never draws rows nobody can see
 *  (performance). Closed, it draws again only when it opens. */
export const Fold = memo(function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true); // opening: the rows are there in the same frame, so the height runs out from 0
  const node = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open || !mounted) return;
    // closing: keep the rows until the height has run in (the fold's own transition), then let them go
    const fold = node.current;
    if (!fold?.getAnimations || typeof getComputedStyle !== 'function') { setMounted(false); return; }
    void getComputedStyle(fold).height; // the closing transition exists once style is current
    const running = fold.getAnimations().filter((animation) => (animation as CSSTransition).transitionProperty === 'height');
    if (!running.length) { setMounted(false); return; }
    let current = true;
    const done = () => { if (current) setMounted(false); };
    void Promise.all(running.map((animation) => animation.finished)).then(done, done);
    return () => { current = false; };
  }, [open, mounted]);
  return (
    <div ref={node} className="fm-fold" data-folded={open ? undefined : ''}>
      <div className="fm-fold-inner">{mounted ? children : null}</div>
    </div>
  );
}, (before, next) => before.open === next.open && (!next.open || before.children === next.children));

export function SectionHead({ title, count, open, onToggle, actions }: { title: string; count: string; open: boolean; onToggle: () => void; actions?: ReactNode }) {
  return (
    <h2 className="fm-shead fm-section-band">
      <button type="button" className="fm-shead-button fm-section-label" aria-expanded={open} onClick={onToggle}>
        <Caret />
        <span className="fm-shead-title">{title}</span>
        <span className="fm-shead-count">{count}</span>
      </button>
      {actions}
    </h2>
  );
}

/** A chat row: a click opens it (Orca opens in the focused pane); a drag carries it to a pane or a pane's edge. */
/** Two values the same as data (the tree is JSON: a new tree is new objects even where nothing changed). */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key)
    && sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** The same chat for its row: every field of its own (title, state, outcome, light, unread, attention, tab facts, bot
 *  fields and whatever else the tree carries for it), and the same place (`Project › … › workspace`, the only thing
 *  the row reads from its workspace and parents, which change whenever a neighbour does). */
export function sameRowChat(a: PlacedChat, b: PlacedChat): boolean {
  if (a === b) return true;
  const own = (chat: PlacedChat) => Object.keys(chat).filter((key) => key !== 'project' && key !== 'workspace' && key !== 'parents');
  const keys = own(a);
  if (keys.length !== own(b).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key)
    && sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) && placeOf(a) === placeOf(b);
}

type ChatRowProps = Parameters<typeof ChatRowView>[0];

/** A row draws again only when what it shows changed: its chat (above), its place in the list and the crew, its
 *  selection and its age; the rest (rename, the context ring, the model line, offers) it reads itself and follows. */
export function sameChatRow(a: ChatRowProps, b: ChatRowProps): boolean {
  return a.depth === b.depth && a.current === b.current && a.age === b.age && a.onSelect === b.onSelect
    && a.liveParty === b.liveParty && a.crewMembers === b.crewMembers
    && sameData(a.crew ?? null, b.crew ?? null) && sameData(a.lines ?? null, b.lines ?? null)
    && sameData(a.orca ?? null, b.orca ?? null) && sameRowChat(a.chat, b.chat);
}

function ChatRowView({
  chat,
  depth,
  current,
  age,
  onSelect,
  crew,
  liveParty,
  crewMembers,
  lines,
  orca,
}: {
  chat: PlacedChat;
  depth: number;
  current: boolean;
  /** Its last activity, as the row says it (`now`, `12m`): a word, so a new tree's clock alone never draws it again. */
  age: string;
  onSelect: (sessionId: string) => void;
  /** Its place in the crew, in words ("Works for X · from Orca"), and its role; absent when nobody says. */
  crew?: { line: string; role: string } | null;
  liveParty?: CrewRow;
  crewMembers?: readonly CrewRow[];
  /** Its crew's tree lines, when its coordinator or workers sit beside it in this list. */
  lines?: CrewLines | null;
  /** Orca's organization: the facts Orca's agent row shows for it, drawn in place of Fire's light. */
  orca?: OrcaRowFacts | null;
}) {
  const lifecycle = useChatLifecycle();
  const openBeside = useOpenBeside();
  const leavePage = useContext(LeavePageContext);
  const state = rowState(chat);
  const where = placeOf(chat);
  // A hidden chat in Now (it needs you) is brought back by a click, never dragged into a pane while hidden.
  const hiddenHere = chat.inHiddenFold === true;
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const rename = useChatRename({ sessionId: chat.sessionId, title: chat.title, owner: rowRef, enabled: chat.selectable && !hiddenHere });
  // One function for as long as the field is there: a new one at each letter would select what was typed before it.
  const { setRenameInputElement } = rename;
  const renameField = useCallback((input: HTMLInputElement | null) => {
    // A title longer than the row opens showing its start, all of it selected (a forward selection would
    // scroll the field to the title's end).
    if (input) input.select = () => {
      input.setSelectionRange(0, input.value.length, 'backward');
      input.scrollLeft = 0;
    };
    setRenameInputElement(input);
  }, [setRenameInputElement]);
  const title = useMemo(() => chat.tab ? chatTitleText(rename.shownTitle) : rename.shownTitle, [chat.tab, rename.shownTitle]);
  const { glyph: agentGlyph, contextTitle } = useChatRowGlyph({ sessionId: chat.sessionId, agent: chat.agent, chat }, rowRef);
  // An Orca bot's chat: Orca's house for its Home Chat, a speech bubble for a side chat (BotChatOriginIcon).
  const glyph = chat.workspace.bot ? <BotChatGlyph home={chat.botHome === true} /> : agentGlyph;
  // Orca's tab drag data with no source pane (packages/transcript/src/orca/components/tab-group/tab-drag-data.ts).
  const drag: TabDragItemData = { kind: 'tab', groupId: null, unifiedTabId: chat.sessionId, label: title, agent: chat.agent };
  const { attributes, listeners, setNodeRef } = useDraggable({
    id: `row:${depth}:${chat.sessionId}`,
    data: drag,
    disabled: !chat.selectable || hiddenHere || rename.isEditing,
  });
  if (rename.isEditing) {
    // The row stays as it is at rest (its card, its logo,
    // its light and age); only its title becomes editable, in the title's own type and tone, with a caret and a selection.
    return (
      <div className="fm-row-wrap">
        <div className="fm-row" data-depth={depth} style={depthStyle(depth)} data-rename-session-id={chat.sessionId}
          aria-current={current ? 'true' : undefined}>
          {lines ? <CrewLinesMark lines={lines} depth={depth} /> : null}
          {glyph}
          <input
            ref={renameField}
            type="text"
            className="fm-rename-input"
            data-row-rename-input="true"
            value={rename.renameValue}
            aria-label={`Rename chat ${title}`}
            onChange={(event) => rename.setRenameValue(event.target.value)}
            onBlur={rename.commitRename}
            onKeyDown={rename.onRenameKeyDown}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}
            spellCheck={false}
          />
          {chat.hiddenInOrca ? <HiddenMark /> : null}
          {chat.unheard && !current ? <AudioQueuedDot /> : null}
          <Dot state={state} background={chat.background} />
          <span className="fm-trail">{age}</span>
        </div>
      </div>
    );
  }
  return (
    // The row's close (x) sits beside it, over the age, on hover or focus.
    <div className="fm-row-wrap">
    <ChatRowButton
      ref={(node) => {
        rowRef.current = node;
        setNodeRef(node);
      }}
      {...attributes}
      {...listeners}
      {...FINGER_HOLD}
      className={hiddenHere ? 'fm-row--now-hidden' : undefined}
      data-depth={depth}
      style={depthStyle(depth)}
      sessionId={chat.sessionId} label={title} glyph={glyph} chat={chat} current={current} orca={orca}
      leading={lines ? <CrewLinesMark lines={lines} depth={depth} /> : null}
      // Orca's row says its time once (orca.time); Fire's own age only where Orca's facts are not drawn.
      trailing={orca?.time ? null : <span className="fm-trail">{age}</span>}
      data-crew={crew?.role}
      aria-disabled={chat.selectable ? undefined : 'true'}
      title={[
        title,
        `${agentName(agentOf(chat.sessionId, chat.agent))} · ${where} · ${STATE_WORDS[state]}${age ? ` · ${age}` : ''}`,
        contextTitle,
        crew?.line ?? null,
        liveParty ? liveCrewLine(liveParty) : null,
        !chat.selectable ? 'Not selectable on this instance (outside FIRE_ALLOWED_CHATS)'
          : hiddenHere ? 'Needs you. Click to show'
            : 'Drag to a pane',
      ].filter(Boolean).join('\n')}
      onClick={(event) => {
        event.currentTarget.blur(); // a held Space goes to push-to-talk, never to this row
        if (chat.selectable && hiddenHere) lifecycle?.show?.(chat.sessionId);
        else if (current) leavePage(true);
        else if (chat.selectable) onSelect(chat.sessionId);
      }}
      // The row's menu (Hide, then "Stop and close"), as a pane tab's right-click
      onContextMenu={(event) => {
        if (!chat.selectable || !lifecycle?.openChatMenu) return;
        event.preventDefault();
        lifecycle.openChatMenu(chat.sessionId, { x: event.clientX, y: event.clientY },
          { hidden: hiddenHere, state: chat.state, anchor: event.currentTarget, crewParty: liveParty, crewMembers,
            openBeside: openBeside && !hiddenHere ? () => openBeside({ chat: chat.sessionId }) : undefined });
      }}
    />
    {chat.selectable && !hiddenHere ? <RowCloseButton sessionId={chat.sessionId} title={title} /> : null}
    </div>
  );
}

const ChatRow = memo(ChatRowView, sameChatRow);

/** What a workspace row does, from the panel, read when it is used (so the row itself never changes for them). */
type WorkspaceRowActions = Readonly<{
  click: (workspace: TreeWorkspace, open: boolean, selected: boolean) => void;
  /** Orca's card press: it selects the workspace, and never folds (worktree-card-surface.tsx, the card's click). */
  select: (workspace: TreeWorkspace, selected: boolean) => void;
  toggle: (id: string, open: boolean) => void;
  /** Opens or folds the workspaces nested under a card (Orca's lineage group). */
  foldChildren: (key: string, open: boolean) => void;
  menu: (key: string | null) => void;
  drop: (workspace: TreeWorkspace, event: DragEvent) => void;
  drag: (id: string | null) => void;
  change: (workspace: TreeWorkspace, field: WorkspaceField, value: string | boolean) => void;
  edit: (workspace: TreeWorkspace, field: 'name' | 'comment') => void;
  remove: (workspace: TreeWorkspace) => Promise<void>;
  openIn: (workspace: TreeWorkspace, anchor: HTMLElement) => void;
}>;

type WorkspaceRowProps = Readonly<{
  workspace: TreeWorkspace;
  depth: number;
  open: boolean;
  selected: boolean;
  /** Another workspace group shows it (open-beside.tsx GroupWorkspaces): the words of its quiet mark. */
  shown?: string | null;
  /** One of the workspace list's own entries (keys, menu, drag): Orca's sidebar is on. */
  listed: boolean;
  sidebar: boolean;
  folder: boolean;
  statusName: string | undefined;
  statuses: readonly { id: string; label: string }[] | undefined;
  mark: RowState | null;
  count: number;
  canDrag: boolean;
  /** Another workspace is being dragged: this one takes the drop. */
  dropTarget: boolean;
  menuKey: string;
  menuOpen: boolean;
  preferAgent: string | null;
  openIn: boolean;
  deletable: boolean;
  launchCommand: { name: string; home: string } | undefined;
  actions: { readonly current: WorkspaceRowActions };
  /** Orca's card parts (card-facts.ts): with them the row draws what Orca's card template draws on its title line, in
   *  place of Fire's own marks (status name, pin, moon, unread, count), which Fire's earlier organization keeps. */
  parts?: readonly CardPart[];
  /** Orca's card (Orca's organization): its title row has no caret and no branch mark, and a press only selects the
   *  workspace; Fire's own tree keeps its folding rows. */
  card?: boolean;
  /** Orca's card with workspaces nested under it: their fold in Orca, and whether they are folded. */
  childrenKey?: string | null;
  childrenFolded?: boolean;
}>;

/** The same workspace for its row: every field but the chats and workspaces under it (they have rows of their own;
 *  the row shows only their count and light, which come as their own props). */
function sameWorkspaceRow(a: TreeWorkspace, b: TreeWorkspace): boolean {
  if (a === b) return true;
  const own = (workspace: TreeWorkspace) => Object.keys(workspace).filter((key) => !['chats', 'children', 'hidden', 'closed'].includes(key));
  const keys = own(a);
  return keys.length === own(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key)
    && sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** A workspace row with its drag handle and its + and … (they sit beside it, on hover or focus). */
const WorkspaceRow = memo(function WorkspaceRow({ workspace, depth, open, selected, shown, listed, sidebar, folder, statusName, statuses,
  mark, count, canDrag, dropTarget, menuKey, menuOpen, preferAgent, openIn, deletable, launchCommand, actions, parts, card, childrenKey, childrenFolded }: WorkspaceRowProps) {
  const orcaCard = parts && parts.length ? parts : null;
  const foldChildren = childrenKey ? () => actions.current.foldChildren(childrenKey, !!childrenFolded) : undefined;
  return (
    <div className="fm-row-wrap"
      onDragOver={canDrag ? (event) => { if (dropTarget) event.preventDefault(); } : undefined}
      onDrop={canDrag ? (event) => actions.current.drop(workspace, event) : undefined}>
    <button
      type="button"
      className="fm-row fm-row--workspace"
      data-depth={depth}
      // Orca's card: its surface carries the inset (the lineage frame's px), the title row none.
      style={depthStyle(card ? 0 : depth)}
      aria-expanded={card ? undefined : open}
      aria-current={selected || undefined}
      data-group-shown={shown && !selected ? '' : undefined}
      data-workspace-key={listed ? workspace.id : undefined}
      data-orca-card={card ? '' : undefined}
      {...listed ? FINGER_HOLD : undefined}
      onContextMenu={listed ? (event) => { event.preventDefault(); actions.current.menu(menuKey); } : undefined}
      title={[
        workspace.name,
        sidebar ? statusName : workspace.status,
        workspace.unregistered ? 'folder not registered in Orca; placed by its path' : null,
      ].filter(Boolean).join(' · ')}
      onClick={() => card ? actions.current.select(workspace, selected) : actions.current.click(workspace, open, selected)}
    >
      {card ? null : <Caret />}
      {folder
        ? <FolderSimple className="fm-ws-icon" aria-hidden="true" focusable="false" />
        : card ? null : <GitBranch className="fm-ws-icon" aria-hidden="true" focusable="false" />}
      {orcaCard ? <>
        {cardTitleLine(orcaCard, workspace.name, { childToggle: foldChildren },
          shown && !selected ? shown : null)}
        {mark ? <Dot state={mark} /> : null}
      </> : <>
      <span className="fm-label">{workspace.name}{!sidebar && workspace.status === 'completed' ? ' · completed' : ''}{workspace.hiddenInOrca ? ` · ${HIDDEN_IN_ORCA}` : ''}</span>
      {shown && !selected ? <ElsewhereMark words={shown} /> : null}
      {sidebar && workspace.pinned ? <PushPin className="fm-ws-icon" aria-label="Pinned" /> : null}
      {sidebar && workspace.sleeping ? <Moon className="fm-ws-icon" aria-label="Sleeping" /> : null}
      {sidebar && statusName ? <span className="fm-ws-status">{statusName}</span> : null}
      {mark ? <Dot state={mark} /> : sidebar && workspace.unread ? <Circle weight="fill" className="fm-ws-unread" aria-label="Unread" /> : null}
      <span className="fm-trail">{count}</span>
      </>}
    </button>
    {orcaCard && foldChildren ? <FoldButton parts={orcaCard} onPress={foldChildren} /> : null}
    {canDrag ? <button type="button" className="fm-ws-action fm-ws-drag" draggable
      aria-label={`Reorder ${workspace.name}`} onDragStart={(event) => {
        event.dataTransfer.setData('text/plain', workspace.name);
        event.dataTransfer.effectAllowed = 'move';
        actions.current.drag(workspace.id);
      }} onDragEnd={() => actions.current.drag(null)}><DotsSixVertical aria-hidden="true" /></button> : null}
    <WorkspaceActions workspace={workspace} path={workspace.path ?? workspace.id.split('::')[1] ?? null} preferAgent={preferAgent}
      onOpenIn={openIn ? (target, anchor) => actions.current.openIn(target, anchor) : undefined}
      onDelete={deletable ? (target) => actions.current.remove(target) : undefined}
      launchCommand={launchCommand}
      {...(listed ? {
        menuOpen,
        setMenuOpen: (value: boolean) => actions.current.menu(value ? menuKey : null),
        extra: (close: () => void) => <>
          <OpenBesideItem target={{ workspace: workspace.id }} close={close} />
          <WorkspaceMenuItems workspace={workspace} statuses={statuses ?? []}
            set={(field, value) => { close(); actions.current.change(workspace, field, value); }}
            edit={(field) => { close(); actions.current.edit(workspace, field); }} />
          {/* row 46: Hand to bot… (Orca's workspace menu; BotsSection.tsx) */}
          {!workspace.bot && workspace.id.includes('::') ? <HandToBotItem workspace={workspace}
            agents={[...new Set(workspace.chats.map((chat) => tuiAgentDisplayName(chat.agent) ?? chat.agent))]} close={close} /> : null}
        </>,
      } : {})} />
    </div>
  );
}, (a, b) => {
  const keys = Object.keys(a) as (keyof WorkspaceRowProps)[];
  return keys.every((key) => key === 'workspace' ? sameWorkspaceRow(a.workspace, b.workspace)
    : key === 'statuses' || key === 'launchCommand' ? sameData(a[key], b[key]) : Object.is(a[key], b[key]));
});

/** A bot's row (Orca 1.4.301 BotRow): its picture, name and dot, its menu, and its hover card. A press opens the bot in its
 *  own pane on its last chat (openBotFromSidebar); only the caret folds ("Opening never unfolds; only the chevron
 *  folds"), and ArrowLeft/ArrowRight fold and unfold from the keyboard. Without a host that opens bots, it folds. */
const BotRow = memo(function BotRow({ bot, workspaceId, open, count, age, unread, path, drag, onToggle, onOpen, onOpenHome, entryKey }: {
  bot: TreeBot; workspaceId: string; open: boolean; count: number | null; age: string | null; unread: boolean; path: string | null;
  /** Row 43: the drag that reorders the Bots section (BotsSection.tsx useBotReorder). */
  drag?: ReturnType<ReturnType<typeof useBotReorder>>;
  /** Orca's key for the Bots section's entry (bot-sidebar-entry-keys.ts), drawn in Orca's organization. */
  entryKey?: string;
  onToggle: (workspaceId: string, open: boolean) => void;
  onOpen: ((botId: string) => void) | null;
  onOpenHome: (botId: string) => void;
}) {
  const dot = BOT_DOT[bot.status];
  return (
    <BotHoverAnchor bot={bot} age={age} onOpenHome={() => onOpenHome(bot.id)}>
      <div className="fm-row-wrap" {...drag}>
        <button
          type="button"
          className="fm-row fm-row--workspace"
          data-depth={0}
          style={depthStyle(0)}
          aria-expanded={open}
          data-bot-id={bot.id}
          data-orca-bot-entry={entryKey}
          data-orca-bot-kind={entryKey ? 'bot' : undefined}
          aria-label={[bot.name, bot.line].filter(Boolean).join(' · ')}
          onClick={(event) => {
            if (event.detail > 1) return; // a double-click's second click opens nothing again
            if (onOpen) onOpen(bot.id);
            else onToggle(workspaceId, open);
          }}
          onKeyDown={(event) => {
            if ((event.key === 'ArrowRight' && !open) || (event.key === 'ArrowLeft' && open)) {
              event.preventDefault();
              onToggle(workspaceId, open);
            }
          }}
        >
          <span className="fm-bot-fold" aria-hidden="true" data-bot-fold=""
            onClick={(event) => { event.stopPropagation(); onToggle(workspaceId, open); }}><Caret /></span>
          <BotPicture bot={bot} />
          <span className="fm-label">{bot.name}</span>
          {dot ? <Dot state={dot} /> : null}
          {count === null ? null : <span className="fm-trail">{count}</span>}
        </button>
        <BotActions bot={bot} unread={unread} path={path} />
      </div>
    </BotHoverAnchor>
  );
}, (a, b) => a.workspaceId === b.workspaceId && a.open === b.open && a.count === b.count && a.age === b.age && a.entryKey === b.entryKey
  && a.unread === b.unread && a.path === b.path && a.drag?.['data-drop-over'] === b.drag?.['data-drop-over']
  && a.onToggle === b.onToggle && a.onOpen === b.onOpen && a.onOpenHome === b.onOpenHome && sameData(a.bot, b.bot));

/** The panel's own fold, caret and light for the hidden and closed folds (one of each, so they never change). */
const renderFold = (open: boolean, children: ReactNode) => <Fold open={open}>{children}</Fold>;
const caretMark = <Caret />;
const renderDot = (state: RowState, background?: boolean) => <Dot state={state} background={background} />;

type SubFoldsProps = Readonly<{
  workspaceId: string;
  hidden: readonly TreeChat[] | undefined;
  closed: readonly TreeClosedChat[] | undefined;
  depth: number;
  now: number;
  hiddenOpen: boolean;
  closedOpen: boolean;
  /** One function for every workspace: `hidden:<id>` or `closed:<id>`. */
  toggle: (key: string) => void;
}>;

/** The same hidden and closed folds: the same chats in them as data, the same ages as the rows say them, the same
 *  depth and open state. The one place their memo compares; whatever the folds come to show, compare it here. */
export function sameSubFolds(a: SubFoldsProps, b: SubFoldsProps): boolean {
  const ages = (props: SubFoldsProps) => [...(props.hidden ?? []), ...(props.closed ?? [])]
    .map((chat) => relativeAge(chat.lastActiveAt, props.now)).join(' ');
  return a.workspaceId === b.workspaceId && a.depth === b.depth && a.hiddenOpen === b.hiddenOpen
    && a.closedOpen === b.closedOpen && a.toggle === b.toggle && sameData(a.hidden ?? null, b.hidden ?? null)
    && sameData(a.closed ?? null, b.closed ?? null) && ages(a) === ages(b);
}

/** A workspace's hidden and closed folds (chat-lifecycle's PanelPieces), drawn again only when they change. */
const SubFolds = memo(function SubFolds({ workspaceId, hidden, closed, depth, now, hiddenOpen, closedOpen, toggle }: SubFoldsProps) {
  return (
    <>
      <HiddenFold hidden={hidden} depth={depth} now={now} depthStyle={depthStyle} renderFold={renderFold}
        caret={caretMark} renderDot={renderDot} open={hiddenOpen} onToggle={() => toggle(`hidden:${workspaceId}`)} />
      <ClosedFold closed={closed} depth={depth} now={now} depthStyle={depthStyle} renderFold={renderFold}
        caret={caretMark} open={closedOpen} onToggle={() => toggle(`closed:${workspaceId}`)} />
    </>
  );
}, sameSubFolds);

/** Reuse the chat row's existing lights for the worker its manager is watching. */
function chatWithCrewStatus(chat: PlacedChat, party: CrewRow): PlacedChat {
  if (party.pendingQuestion) return { ...chat, state: 'waiting', background: false };
  if (party.status === 'permission') return { ...chat, state: 'blocked', background: false };
  if (party.status === 'working' || party.status === 'monitoring') {
    return { ...chat, state: 'working', background: party.status === 'monitoring' };
  }
  if (party.status === 'done' && party.task?.state === 'failed') {
    return { ...chat, state: 'done', background: false, outcome: 'failure' };
  }
  return chat;
}

export type WorkspacePanelOptions = Readonly<{
  refresh: () => Promise<void>;
  visible: boolean;
  setVisible: (value: boolean) => void;
  duplicatePins: boolean;
  preferences: SidebarPreferences;
  externalVisibility?: import('./workspace-preferences').WorktreeVisibility;
  updatePrefs: (preferences: SidebarPreferences) => void;
  onWorkspaceActivated?: (id: string) => void;
}>;

type WorkspaceEdit = { workspace: TreeWorkspace; field: 'name' | 'comment' };
const VISITS_KEY = 'fire.workspace-visits';
function savedVisits(): VisitHistory | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(VISITS_KEY) ?? 'null');
    if (value && Array.isArray(value.entries) && value.entries.every((id: unknown) => typeof id === 'string')
      && Number.isInteger(value.at) && value.at >= 0 && value.at < value.entries.length) return value;
  } catch { /* session storage is optional */ }
  return null;
}

export function OrcaPanel({
  tree,
  error,
  selectedId,
  onSelect,
  empty = false,
  stuck,
  available = [],
  workspacePanel,
  projectNavigation,
  centerSurface,
  deleteWorkspaces,
  onOpenInWorkspace,
  onOpenAgentTerminal,
  orcaOrder = false,
  filterAsked = 0,
}: {
  tree: OrcaTree | null;
  error: string | null;
  selectedId: string | null;
  onSelect: (sessionId: string) => void;
  /** No app is connected (Fire runs without Orca): the panel says so. */
  empty?: boolean;
  /** The picked app when it can't be reached: why, in full, with its own button when it has one. */
  stuck?: Home;
  /** Setup cuts: with none connected, the apps on this machine are offered here, each on its own button, as the
   *  "+" card offers them (found, disconnected, or with a first step such as Open Code in Claude). */
  available?: readonly Home[];
  workspacePanel?: WorkspacePanelOptions;
  projectNavigation?: { header?: ReactNode; footer?: ReactNode; view?: ReactNode; activityOpen?: boolean; navigator?: WorkspaceNavigatorDescription;
    /** Orca's SidebarNav (Search, Tasks, Automations, Agent Dashboard ...): the home's features, listed at the top of the
     *  list in Orca's organization, as Orca's sidebar lists them. */
    nav?: { sections: readonly HomeSection[]; active: string | null; onSelect: (section: HomeSection) => void } };
  centerSurface?: ReactNode;
  deleteWorkspaces?: boolean;
  onOpenInWorkspace?: (workspace: TreeWorkspace, anchor: HTMLElement) => void;
  /** Open an Orca terminal (its handle) as a tab in the window's panes: an agent row Fire lists no chat for. */
  onOpenAgentTerminal?: (workspace: string, handle: string, title: string) => void;
  /** Orca's home panel drawn from Orca's organizer (Settings › Sidebar, "Orca's organization"): Orca's
   *  order, nesting, folds and visibility, workspace cards holding their chats. Off: the panel as it was. */
  orcaOrder?: boolean;
  /** How often the rail's Search asked for the filter: each time it takes the keys (0: it isn't Search that is open). */
  filterAsked?: number;
}) {
  const filterField = useRef<HTMLInputElement>(null);
  useEffect(() => { if (filterAsked) filterField.current?.focus(); }, [filterAsked]);
  const [query, setQuery] = useState('');
  // Per-app memory: the folds (sections, workspaces opened or closed by hand, "earlier") are kept per app
  // on the rail and come back when it is picked again, and after a reload (panel-folds.ts).
  const home = usePickedHome();
  const lifecycle = useChatLifecycle();
  // Another app's new chat needs its start (createSession); without it, the button says the app's own reason.
  const appWorkspace = home === ORCA_HOME ? null : `${home}~/`;
  const canStart = useOffers(appWorkspace, 'start');
  const cannotStart = useNotOffered(appWorkspace, 'start');
  const [kept, setKept] = useState(() => ({ home, folds: readFolds(home) }));
  const folds = kept.home === home ? kept.folds : readFolds(home);
  useEffect(() => {
    if (kept.home !== home) setKept({ home, folds: readFolds(home) });
  }, [home, kept.home]);
  const updateFolds = (change: (was: PanelFolds) => PanelFolds) =>
    setKept((was) => {
      const next = change(was.home === home ? was.folds : readFolds(home));
      writeFolds(home, next);
      return { home, folds: next };
    });
  const folded = useMemo<ReadonlySet<string>>(() => new Set(folds.sections), [folds]);
  const wsChoice = useMemo<ReadonlyMap<string, boolean>>(() => new Map(Object.entries(folds.workspaces)), [folds]);
  const earlierOpen = useMemo<ReadonlySet<string>>(() => new Set(folds.earlier), [folds]);
  // Orca's card: a row's lineage children, and its idle children's group, start folded on every launch
  // (worktree-card-agents-expansion-state.ts:9); "+N" and "N idle" open them (toggleLineageParent, toggleIdleChildGroup).
  const [openLineage, setOpenLineage] = useState<ReadonlySet<string>>(() => new Set());
  const [openIdle, setOpenIdle] = useState<ReadonlySet<string>>(() => new Set());
  const flip = (was: ReadonlySet<string>, key: string) => { const next = new Set(was); if (!next.delete(key)) next.add(key); return next; };
  const toggleLineage = useCallback((key: string) => setOpenLineage((was) => flip(was, key)), []);
  const toggleIdle = useCallback((key: string) => setOpenIdle((was) => flip(was, key)), []);
  const setFolded = (change: (was: ReadonlySet<string>) => ReadonlySet<string>) =>
    updateFolds((f) => ({ ...f, sections: [...change(new Set(f.sections))] }));
  const setWsChoice = (change: (was: ReadonlyMap<string, boolean>) => ReadonlyMap<string, boolean>) =>
    updateFolds((f) => ({ ...f, workspaces: Object.fromEntries(change(new Map(Object.entries(f.workspaces)))) }));
  const setEarlierOpen = (change: (was: ReadonlySet<string>) => ReadonlySet<string>) =>
    updateFolds((f) => ({ ...f, earlier: [...change(new Set(f.earlier))] }));
  /** Orca's organization: fold or open Orca's groups (a project's header, a lineage, Pinned, Bots, Projects). Orca's
   *  collapsedGroups are the only folds: the whole set goes to Orca, as its toggleCollapsedGroup sends it
   *  (ui-slice-preference-actions.ts:189-198), through orca.sidebarSettings (the user's own), shown at once. A press on a
   *  fold ends the reveal (as updatePrefs does in Fire's own organization): a revealed workspace showed through its
   *  project's fold until then, so that project could not be folded again. */
  const setGroupOpen = (keys: readonly string[], open: boolean) => { setReveal(null); setOrcaFolds.current(keys, open); };
  const setOrcaFolds = useRef<(keys: readonly string[], open: boolean) => void>(() => {});
  const now = tree?.capturedAt ?? Date.now();
  // One pick for every row, the same function across renders, so a memoised row never draws again for a new one.
  const onSelectNow = useRef(onSelect);
  onSelectNow.current = onSelect;
  const selectChat = useCallback((sessionId: string) => onSelectNow.current(sessionId), []);
  const leavePage = useContext(LeavePageContext);
  const chats = useMemo(() => allChats(tree), [tree]);
  const { found, looking } = useOlderByWords(home, query);
  const shown = useMemo(() => withTheirChat(chats.filter((c) => matchesFilter(c, query) || found.has(c.sessionId))), [chats, query, found]);
  const filtering = query.trim() !== '';
  const sidebar = home === ORCA_HOME && workspacePanel ? tree?.sidebar : undefined;
  const panelKey = <PanelKey orca={home === ORCA_HOME} />;
  // With Orca's organization on, Orca's own code (packages/orca-sidebar) plans the rows from the shipped reads;
  // Fire's folds stand over Orca's collapsed groups and nothing else. Nothing below sorts or filters these rows.
  const orcaMode = orcaOrder && !!sidebar;
  const { reads: servedReads, organizer, error: organizerError, refresh: refreshOrganizer } = useOrganizer(orcaMode);
  // A Workspace options change sent to Orca stands over Orca's reads until Orca's next answer arrives (then Orca's own
  // values draw, whatever they are), so the press shows at once; a refused change is dropped again.
  const [pendingOrca, setPendingOrca] = useState<{ ui: Record<string, unknown>; settings: Record<string, unknown>; from: unknown } | null>(null);
  useEffect(() => { setPendingOrca((pending) => pending && pending.from !== servedReads ? null : pending); }, [servedReads]);
  const organizerReads = useMemo(() => !servedReads || !pendingOrca ? servedReads : {
    ...servedReads,
    ui: { ...(servedReads.ui as Record<string, unknown> | undefined), ...pendingOrca.ui },
    settings: { ...(servedReads.settings as Record<string, unknown> | undefined), ...pendingOrca.settings },
  }, [servedReads, pendingOrca]);
  // Orca Bots: the tree's Bots group is drawn as its own section, above the projects, and stays out of the workspace
  // list's grouping, palette and keys (Orca keeps bots apart from its projects the same way).
  const botsGroup = tree?.projects.find((project) => project.id === BOTS_PROJECT && project.workspaces.some((w) => w.bot));
  const projects = useMemo(() => (tree?.projects ?? []).filter((project) => project !== botsGroup), [tree, botsGroup]);
  const hideOtherDevices = useHideOtherDeviceWorkspaces();
  const prefs = { ...workspacePanel?.preferences, hideWorkspacesFromOtherDevices: hideOtherDevices };
  const entries = useMemo(() => browseWorkspaces(projects), [projects]);
  const [visits, setVisits] = useState<VisitHistory | null>(savedVisits);
  const visited = visits?.entries[visits.at];
  const selectedWorkspace = chats.find((chat) => chat.sessionId === selectedId)?.workspace.id;
  // With workspace groups the focused group's workspace is the active one (each group is one of Orca's windows, each
  // with its own active worktree); the other groups' are marked fainter (open-beside.tsx GroupWorkspaces).
  const shownInGroups = useGroupWorkspaces();
  const active = shownInGroups?.focused ?? visited ?? selectedWorkspace ?? sidebar?.activeWorkspace ?? null;
  const [reveal, setReveal] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [edit, setEdit] = useState<WorkspaceEdit | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const paletteFrom = useRef<HTMLElement | null>(null);
  const selectedBefore = useRef<string | null>(null);
  const activation = useRef(Promise.resolve());
  const activationId = useRef(0);

  useEffect(() => {
    if (!sidebar || !selectedWorkspace || selectedId === selectedBefore.current) return;
    selectedBefore.current = selectedId;
    setVisits((previous) => recordVisit(previous, selectedWorkspace));
  }, [sidebar, selectedId, selectedWorkspace]);
  useEffect(() => {
    if (!sidebar || !visits) return;
    try { window.sessionStorage.setItem(VISITS_KEY, JSON.stringify(visits)); } catch { /* storage is optional */ }
  }, [sidebar, visits]);

  setOrcaFolds.current = (keys, open) => {
    const ui = organizerReads?.ui as { collapsedGroups?: unknown } | undefined;
    const next = new Set(Array.isArray(ui?.collapsedGroups) ? ui.collapsedGroups.filter((key): key is string => typeof key === 'string') : []);
    for (const key of keys) { if (open) next.delete(key); else next.add(key); }
    const write = { collapsedGroups: [...next] };
    setWorkspaceWriteError(null);
    setPendingOrca((pending) => ({ from: servedReads, ui: { ...pending?.ui, ...write }, settings: { ...pending?.settings } }));
    writeSidebarSettings({ ui: write })
      .then(() => refreshOrganizer())
      .catch((error: Error) => { setPendingOrca(null); setWorkspaceWriteError(error.message); });
  };
  const [orcaLocalUi, setOrcaLocalUi] = useState(readOrcaLocalUi);
  /** One of the person's own view fields Orca keeps per client (the Agents options, the model on agent rows, the
   *  workspace filters Orca keeps per device): kept in Fire's copy, in this browser. */
  const setOrcaLocalField = useCallback((field: AgentsOptionField | string, value: unknown) => {
    setOrcaLocalUi((previous) => {
      const next = { ...previous, [field]: value };
      try { window.localStorage.setItem(ORCA_LOCAL_UI_STORAGE, JSON.stringify(next)); } catch { /* storage is optional */ }
      return next;
    });
  }, []);
  // The sidebar's body (components/sidebar/index.tsx:111): Workspaces or Agents, window state, Workspaces at launch;
  // the Agents list's search and folded groups are window state too, empty and all open at launch.
  const [orcaBody, setOrcaBody] = useState<'workspaces' | 'agents'>('workspaces');
  const [agentsQuery, setAgentsQuery] = useState('');
  const [agentsFolded, setAgentsFolded] = useState<ReadonlySet<string>>(() => new Set());
  // The inbox's groups as this visit committed them (activity-inbox-order.ts): a row read or re-marked keeps its place
  // until the Agents body is left. Window state, none at launch.
  const [inboxRanks, setInboxRanks] = useState<ReadonlyMap<string, { at: number; top: boolean }>>(() => new Map());
  useEffect(() => { if (orcaBody !== 'agents') setInboxRanks(new Map()); }, [orcaBody]);
  // Read, unread and clear go to Orca from the press itself (orca.agentActivity, the user's own); Orca's next
  // worktree.ps carries the result. A refusal is shown where the panel shows Orca's errors.
  const [agentsWriteError, setAgentsWriteError] = useState<string | null>(null);
  const agentsActions = useMemo<AgentsActions>(() => ({
    setRead: (paneKeys, read, upToTimestamp) => {
      setAgentsWriteError(null);
      writeAgentActivity({ method: 'setRead', paneKeys, read, ...(upToTimestamp ? { upToTimestamp } : {}) })
        .catch((error: Error) => setAgentsWriteError(error.message));
    },
    clear: (paneKeys) => {
      setAgentsWriteError(null);
      writeAgentActivity({ method: 'clear', paneKeys }).catch((error: Error) => setAgentsWriteError(error.message));
    },
  }), []);
  // Orca's agent rows read their states against a clock that moves every 30 seconds (WorktreeCardAgents.tsx useNow).
  const [orcaClock, setOrcaClock] = useState(() => Date.now());
  useEffect(() => {
    if (!orcaMode) return;
    setOrcaClock(Date.now());
    const timer = setInterval(() => setOrcaClock(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [orcaMode, organizerReads]);
  // Each card agent's session as this page accepted it before: the cards order their agents by its first start.
  const sessionStarts = useAgentSessionStarts(orcaMode ? organizer : null, organizerReads?.window);
  // A newer Orca can hand Fire's copy of Orca's code reads it does not know: a failure is said where Orca's errors are,
  // and the rest of the window keeps working.
  const planned = useMemo(() => {
    if (!orcaMode || !organizer || !organizerReads) return null;
    const ui = organizerReads.ui as { collapsedGroups?: unknown } | undefined;
    const effective = new Set(Array.isArray(ui?.collapsedGroups) ? ui.collapsedGroups.filter((key): key is string => typeof key === 'string') : []);
    // A workspace revealed (picked from the search, the history or "Reveal active workspace") shows through its
    // project's fold, as the earlier panel's reveal does: Orca's project header key ends with its repo's id.
    const revealRepo = reveal?.includes('::') ? reveal.split('::')[0] : null;
    if (revealRepo) for (const key of [...effective]) if (key.startsWith('project:') && key.endsWith(`:${revealRepo}`)) effective.delete(key);
    // Fire's copy of the fields each Orca client keeps for itself, from Orca's defaults (pairing-local-ui-fields.ts).
    const local = { ...organizer.pairingLocalDefaults(),
      ...Object.fromEntries(Object.entries(orcaLocalUi).filter(([field]) => organizer.PAIRING_LOCAL_FIELDS.includes(field))) };
    const window = organizerReads.window ? { ...organizerReads.window, now: orcaClock, sessionStarts } : undefined;
    // Orca's own view decides (ui.get, and Fire's copy of the per-device fields): the Workspace options write to Orca
    // itself (orcaWorkspaceMenu below), so no choice of Fire's stands over Orca's any more. The choices made here
    // before (folds.view) stay saved in this browser, unread.
    try {
      return { plan: organizer.planPanel(organizerReads, { ...local, collapsedGroups: [...effective] }, window,
        { query: agentsQuery, collapsedGroupKeys: agentsFolded, inboxRanks }), failure: null };
    } catch (error) {
      return { plan: null, failure: `The list didn’t load: ${(error as Error).message}` };
    }
  }, [orcaMode, organizer, organizerReads, reveal, orcaLocalUi, orcaClock, sessionStarts, agentsQuery, agentsFolded, inboxRanks]);
  const plan = planned?.plan ?? null;
  const planFailure = planned?.failure ?? null;
  // ActivityInbox.tsx:221-226: only a change commits the visit's groups.
  const nextRanks = plan?.agents?.inboxRanks ?? null;
  useEffect(() => {
    if (!nextRanks || orcaBody !== 'agents') return;
    const same = nextRanks.size === inboxRanks.size && [...nextRanks].every(([key, rank]) => {
      const kept = inboxRanks.get(key);
      return kept !== undefined && kept.at === rank.at && kept.top === rank.top;
    });
    if (!same) setInboxRanks(nextRanks);
  }, [nextRanks, inboxRanks, orcaBody]);
  const agentsProjects = useMemo(() => ((organizerReads?.repos ?? []) as { id: string; displayName?: string }[])
    .map((repo) => ({ id: repo.id, name: repo.displayName ?? repo.id })), [organizerReads]);
  // What Fire's workspace controls read in this mode: Orca's view (ui.get).
  const orcaPrefs = useMemo<SidebarPreferences>(() => {
    const ui = (organizerReads?.ui ?? {}) as Record<string, unknown>;
    return { ...Object.fromEntries(ORCA_VIEW_FIELDS.flatMap((key) => key in ui ? [[key, ui[key]]] : [])),
      hideWorkspacesFromOtherDevices: hideOtherDevices };
  }, [organizerReads, hideOtherDevices]);
  // Orca's Workspace options menu (workspace-options.ts) over Orca's view and Fire's copy of the per-device fields.
  const orcaUiView = useMemo(() => organizer && organizerReads ? {
    ...(organizerReads.ui as Record<string, unknown>),
    ...organizer.pairingLocalDefaults(),
    ...Object.fromEntries(Object.entries(orcaLocalUi).filter(([field]) => organizer.PAIRING_LOCAL_FIELDS.includes(field))),
  } : null, [organizer, organizerReads, orcaLocalUi]);
  const orcaWorkspaceMenu = useMemo(() => {
    if (!organizer || !organizerReads || !orcaUiView) return null;
    try { return organizer.workspaceOptions(organizerReads, orcaUiView); } catch { return null; }
  }, [organizer, organizerReads, orcaUiView]);
  const [workspaceWriteError, setWorkspaceWriteError] = useState<string | null>(null);
  /** A choice in Orca's Workspace options: Orca's per-device fields into Fire's copy; the rest to Orca from the press
   *  itself (orca.sidebarSettings, the user's own), shown at once and read back from Orca. */
  const pickWorkspaceOption = (key: string, value: unknown) => {
    if (!organizer || !organizerReads || !orcaUiView) return;
    setReveal(null);
    setWorkspaceWriteError(null);
    const write = organizer.workspaceOptionWrite(organizerReads, orcaUiView, key, value);
    for (const [field, next] of Object.entries(write.local ?? {})) setOrcaLocalField(field, next);
    if (!write.ui && !write.settings) return;
    setPendingOrca((pending) => ({ from: servedReads, ui: { ...pending?.ui, ...write.ui }, settings: { ...pending?.settings, ...write.settings } }));
    writeSidebarSettings({ ui: write.ui, settings: write.settings })
      .then(() => refreshOrganizer())
      .catch((error: Error) => { setPendingOrca(null); setWorkspaceWriteError(error.message); });
  };
  const orcaHeaders = useMemo(() => plan?.rows.filter((row): row is Extract<PanelRow, { kind: 'header' }> => row.kind === 'header') ?? [], [plan]);
  const groups = sidebar && !orcaMode ? groupWorkspaces(projects, prefs, sidebar.statuses, workspacePanel!.duplicatePins, reveal,
    workspacePanel!.externalVisibility) : null;
  const collapsed = new Set(prefs.collapsedGroups);
  const groupsFolded = orcaMode ? orcaHeaders.length > 0 && orcaHeaders.every((header) => header.collapsed)
    : !!groups?.length && groups.every((group) => collapsed.has(group.key));
  const updatePrefs = (preferences: SidebarPreferences) => {
    setReveal(null);
    if (orcaMode) {
      // Orca's organization: the choice stands over Orca's view in this panel; nothing is written to Orca.
      // Folds go through setGroupOpen; a collapsedGroups here has no caller in this mode.
      const { hideWorkspacesFromOtherDevices, collapsedGroups: _folds, ...view } = preferences;
      if (hideWorkspacesFromOtherDevices !== undefined) saveHideOtherDeviceWorkspaces(hideWorkspacesFromOtherDevices);
      if (Object.keys(view).length) updateFolds((f) => ({ ...f, view: { ...f.view, ...view } }));
      return;
    }
    const { hideWorkspacesFromOtherDevices, ...hostPreferences } = preferences;
    if (hideWorkspacesFromOtherDevices !== undefined) saveHideOtherDeviceWorkspaces(hideWorkspacesFromOtherDevices);
    if (!Object.keys(hostPreferences).length) return;
    workspacePanel?.updatePrefs(hostPreferences);
  };
  const toggleGroups = () => {
    if (orcaMode) { setGroupOpen(orcaHeaders.map((header) => header.collapseKey), groupsFolded); return; }
    const next = new Set(collapsed);
    for (const group of groups ?? []) { if (groupsFolded) next.delete(group.key); else next.add(group.key); }
    updatePrefs({ collapsedGroups: [...next] });
  };
  const rowFocus = (id: string, focus: boolean) => requestAnimationFrame(() => {
    const node = [...(bodyRef.current?.querySelectorAll<HTMLButtonElement>('[data-workspace-key]') ?? [])]
      .find((row) => row.dataset.workspaceKey === id);
    if (focus) node?.focus({ preventScroll: true });
    node?.scrollIntoView?.({ block: 'nearest' });
  });
  const revealEntry = (entry: WorkspaceEntry, focus: boolean) => {
    setReveal(entry.workspace.id);
    setQuery('');
    setWsChoice((before) => new Map([...before, ...[...entry.parents, entry.workspace].map((row) => [row.id, true] as const)]));
    workspacePanel?.setVisible(true);
    rowFocus(entry.workspace.id, focus);
  };
  const activeEntry = active ? entries.find((entry) => entry.workspace.id === active) : undefined;
  const activateWorkspace = (workspace: string, entry?: WorkspaceEntry, history?: VisitHistory, focus = false) => {
    if (!workspacePanel) return Promise.resolve();
    const id = ++activationId.current;
    activation.current = activation.current.then(async () => {
      if (id !== activationId.current) return;
      const navigator = projectNavigation?.navigator;
      const result = navigator && workspace.startsWith('folder:') && (!entry?.workspace.machine || entry.workspace.machine === 'local')
        ? await invokeViewCommand(navigator.open, { home: navigator.home, kind: 'workspace', id: workspace }, {})
        : await workspaceCommand({ action: 'activate', workspace });
      if (id !== activationId.current) return;
      const chat = readField(result, 'chat');
      workspacePanel.onWorkspaceActivated?.(workspace);
      setVisits((previous) => history ?? recordVisit(previous, workspace));
      if (entry) revealEntry(entry, focus);
      else {
        setReveal(workspace);
        setWsChoice(before => new Map(before).set(workspace, true));
      }
      if (typeof chat === 'string' && chat) {
        selectedBefore.current = chat;
        onSelect(chat);
      }
      await workspacePanel.refresh();
    }).catch((error: Error) => lifecycle?.notify?.(error.message));
    return activation.current;
  };
  const activate = (entry: WorkspaceEntry, history?: VisitHistory, focus = false) =>
    activateWorkspace(entry.workspace.id, entry, history, focus);
  const openPalette = () => {
    paletteFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    workspacePanel?.setVisible(true);
    setPalette(true);
  };
  const closePalette = () => {
    setPalette(false);
    paletteFrom.current?.focus();
  };
  /** What the workspace keys and the workspaces.* commands do: one move in the workspace list. A reason when nothing moved. */
  const workspaceMove = (action: Exclude<WorkspaceShortcut, 'sidebar.left.toggle'>, workspaceIndex?: number, trusted = true): string | null => {
    if (!workspacePanel) return 'The workspace list is not shown.';
    if (action === 'worktree.palette') {
      const search = document.querySelector<HTMLInputElement>('[data-fire-search-shortcut]');
      if (search?.getClientRects().length) {
        if (trusted) search.focus();
        return null;
      }
      openPalette();
      return null;
    }
    if (action === 'sidebar.projects.toggleCollapse') { toggleGroups(); return null; }
    if (action === 'sidebar.focusWorktreeList') {
      workspacePanel.setVisible(true);
      // The list takes the keyboard once it is laid out: a panel coming back can take a few frames (WebKit).
      const focusList = (tries: number) => requestAnimationFrame(() => {
        const body = bodyRef.current;
        if (body?.getClientRects().length) body.focus();
        if (tries > 0 && (!body || document.activeElement !== body)) focusList(tries - 1);
      });
      focusList(10);
      return null;
    }
    if (action === 'workspace.rename') {
      if (!activeEntry) return 'No workspace is picked.';
      revealEntry(activeEntry, false);
      setEdit({ workspace: activeEntry.workspace, field: 'name' });
      return null;
    }
    if (action === 'worktree.history.back' || action === 'worktree.history.forward') {
      const next = moveVisit(visits, action === 'worktree.history.back' ? -1 : 1, new Set(entries.map((entry) => entry.workspace.id)));
      const entry = next && entries.find((row) => row.workspace.id === next.entries[next.at]);
      if (!entry || !next) return `There is no workspace ${action === 'worktree.history.back' ? 'before' : 'after'} this one in the history.`;
      activate(entry, next, true);
      return null;
    }
    const ordered = plan ? [...new Set(plan.rows.flatMap((row) => row.kind === 'workspace' && entries.some((entry) => entry.workspace.id === row.id) ? [row.id] : []))]
      : [...new Set(browseWorkspaces(groups ?? []).map((entry) => entry.workspace.id))];
    const current = active ? ordered.indexOf(active) : -1;
    const index = action === 'workspace.selectByIndex' ? (workspaceIndex ?? -1)
      : current + (action === 'worktree.navigateDown' ? 1 : -1);
    const entry = entries.find((row) => row.workspace.id === ordered[index]);
    if (!entry) return action === 'workspace.selectByIndex' ? `There is no workspace ${index + 1}; there are ${ordered.length}.` : 'There is no workspace that way.';
    activate(entry, undefined, true);
    return null;
  };
  // The workspace list's commands (the window as data): its keys and an agent run the same moves.
  const workspaceHost = useRef({ workspaceMove, active, palette, edit, closePalette, setEdit, toggleGroups, folds: { wsChoice, reveal }, restoreFolds: (folds: { wsChoice: typeof wsChoice; reveal: typeof reveal }) => { setWsChoice(() => folds.wsChoice); setReveal(folds.reveal); }, visible: workspacePanel?.visible ?? false,
    setVisible: workspacePanel?.setVisible, visits, activateBack: (id: string, history: VisitHistory | null) => activateWorkspace(id, entries.find((entry) => entry.workspace.id === id), history ?? undefined), groupsFolded });
  workspaceHost.current = { workspaceMove, active, palette, edit, closePalette, setEdit, toggleGroups, folds: { wsChoice, reveal }, restoreFolds: (folds: { wsChoice: typeof wsChoice; reveal: typeof reveal }) => { setWsChoice(() => folds.wsChoice); setReveal(folds.reveal); }, visible: workspacePanel?.visible ?? false,
    setVisible: workspacePanel?.setVisible, visits, activateBack: (id: string, history: VisitHistory | null) => activateWorkspace(id, entries.find((entry) => entry.workspace.id === id), history ?? undefined), groupsFolded };
  const hasWorkspaces = !!sidebar && !!workspacePanel;
  useEffect(() => {
    if (!hasWorkspaces) return;
    const host = () => workspaceHost.current;
    const pickUndo = (context: Parameters<typeof beginChange>[0], label: string) => {
      const was = host().active;
      const history = host().visits;
      const folds = host().folds;
      const done = beginChange(context, { panes: true });
      // Back to the workspace picked before, with the list folded as it was (a pick unfolds its row).
      return () => done(label, async () => {
        if (was && was !== host().active) await host().activateBack(was, history);
        host().restoreFolds(folds);
      });
    };
    const move = (name: string, key: Exclude<WorkspaceShortcut, 'sidebar.left.toggle'>, words: string) =>
      surfaceActions.register(action(name, `${words} Orca shows it too; undo picks the one before.`, {}, [], (_args, context) => {
        const recorded = pickUndo(context, name);
        const refused = host().workspaceMove(key);
        if (refused) return fail('unavailable', refused);
        recorded();
        return ok({ said: 'Done: the workspace is picked.', undo: 'undo' });
      }));
    const offs = [
      move('workspaces.next', 'worktree.navigateDown', 'Pick the next workspace in the list (the next workspace key).'),
      move('workspaces.prev', 'worktree.navigateUp', 'Pick the previous workspace in the list (the previous workspace key).'),
      move('workspaces.back', 'worktree.history.back', 'Go back to the workspace picked before, in this window’s history (Go Back).'),
      move('workspaces.forward', 'worktree.history.forward', 'Go forward again in the workspace history (Go Forward).'),
      surfaceActions.register(action('workspaces.select', 'Pick a workspace by its place in the list (1 is the first), as Select Workspace 1–9 does. undo picks the one before.', {
        index: { type: 'number', description: 'The workspace’s place in the list, from 1.' },
      }, ['index'], (args, context) => {
        const index = Number(args.index);
        if (!Number.isInteger(index) || index < 1) return fail('invalid_arguments', 'index is a whole number from 1.');
        const recorded = pickUndo(context, `workspace ${index}`);
        const refused = host().workspaceMove('workspace.selectByIndex', index - 1);
        if (refused) return fail('unavailable', refused);
        recorded();
        return ok({ said: `Workspace ${index} is picked.`, undo: 'undo' });
      })),
      surfaceActions.register(action('workspaces.search', 'Open the workspace search (Search Workspaces): a field to find a workspace by name. undo closes it.', {}, [], (_args, context) => {
        const wasOpen = host().palette;
        const done = beginChange(context);
        host().workspaceMove('worktree.palette', undefined, context.key ? context.key.event.isTrusted : true);
        done('the workspace search', () => { if (!wasOpen) host().closePalette(); });
        return ok({ said: 'The workspace search is open.', undo: 'undo' });
      })),
      surfaceActions.register(action('workspaces.rename', 'Open the picked workspace’s name for the user to type (Rename Workspace); the user types the new name. undo closes it unchanged.', {}, [], (_args, context) => {
        const folds = host().folds;
        const done = beginChange(context);
        const refused = host().workspaceMove('workspace.rename');
        if (refused) return fail('unavailable', refused);
        done('renaming the workspace', () => { host().setEdit(null); host().restoreFolds(folds); });
        return ok({ said: 'The workspace’s name is open to type.', undo: 'undo' });
      })),
      surfaceActions.register(action('workspaces.focusList', 'Show the panel and put the keyboard on the workspace list (Focus Workspace List). undo hides the panel again if it was hidden.', {}, [], (_args, context) => {
        const was = host().visible;
        const done = beginChange(context);
        host().workspaceMove('sidebar.focusWorktreeList');
        done('the workspace list', () => { if (!was) host().setVisible?.(false); });
        return ok({ said: 'The workspace list has the keyboard.', undo: 'undo' });
      })),
      surfaceActions.register(action('projects.toggleCollapse', 'Fold every project in the list, or unfold them all when all are folded (Collapse or Expand Projects). undo does the opposite.', {}, [], (_args, context) => {
        const folded = host().groupsFolded;
        const done = beginChange(context);
        host().workspaceMove('sidebar.projects.toggleCollapse');
        done(folded ? 'unfolding the projects' : 'folding the projects', () => host().toggleGroups());
        return ok({ said: folded ? 'The projects are unfolded.' : 'The projects are folded.', undo: 'undo' });
      })),
      provideView('workspaces', () => ({ picked: host().active, searching: host().palette, renaming: !!host().edit, projectsFolded: host().groupsFolded })),
    ];
    return () => { for (const off of offs) off(); };
  }, [hasWorkspaces]);

  const setWorkspace = (workspace: TreeWorkspace, field: WorkspaceField, value: string | boolean) =>
    workspaceCommand(field === 'unread'
      ? { action: 'read', workspace: workspace.id, read: value === false }
      : { action: 'workspace', workspace: workspace.id, field, value }).then(() => workspacePanel?.refresh());
  const changeWorkspace = (workspace: TreeWorkspace, field: WorkspaceField, value: string | boolean) => {
    void setWorkspace(workspace, field, value).catch((error: Error) => lifecycle?.notify?.(error.message));
  };
  const saveEdit = (value: string) => {
    if (!edit) return;
    void setWorkspace(edit.workspace, edit.field, value).then(() => setEdit(null)).catch((error: Error) => lifecycle?.notify?.(error.message));
  };
  const dropWorkspace = (target: TreeWorkspace, event: DragEvent) => {
    if (!dragging || dragging === target.id) return;
    const source = entries.find((entry) => entry.workspace.id === dragging);
    const destination = entries.find((entry) => entry.workspace.id === target.id);
    if (!source || !destination || source.project.id !== destination.project.id
      || source.parents.at(-1)?.id !== destination.parents.at(-1)?.id) return;
    event.preventDefault();
    const siblings = source.parents.at(-1)?.children ?? source.project.workspaces;
    const ordered = siblings.filter((row) => row.kind === 'worktree')
      .sort((a, b) => (b.manualOrder ?? 0) - (a.manualOrder ?? 0)).map((row) => row.id);
    const from = ordered.indexOf(dragging);
    const to = ordered.indexOf(target.id);
    if (from < 0 || to < 0) return;
    ordered.splice(from, 1);
    ordered.splice(to, 0, dragging);
    setDragging(null);
    void workspaceCommand({ action: 'reorder', ordered }).then(() => workspacePanel?.refresh())
      .catch((error: Error) => lifecycle?.notify?.(error.message));
  };
  // The workspace rows' actions: one object for every row, holding this render's functions, read when a row is used.
  const latestWorkspace = (workspace: TreeWorkspace) => {
    const find = (rows: readonly TreeWorkspace[]): TreeWorkspace | undefined => {
      for (const row of rows) {
        const found = row.id === workspace.id ? row : find(row.children ?? []);
        if (found) return found;
      }
      return undefined;
    };
    for (const project of tree?.projects ?? []) {
      const found = find(project.workspaces);
      if (found) return found;
    }
    return workspace;
  };
  const workspaceActions = useRef<WorkspaceRowActions>(null!);
  // Orca's organization: a workspace's fold also folds the workspaces nested under it (its lineage group in Orca).
  const lineageKeyOf = new Map(plan?.rows.flatMap((row) => row.kind === 'workspace' && row.lineageKey ? [[row.id, row.lineageKey] as const] : []) ?? []);
  const foldWorkspace = (id: string, open: boolean) => {
    setWsChoice((m) => new Map(m).set(id, open));
    const lineage = lineageKeyOf.get(id);
    if (lineage) setGroupOpen([lineage], open);
  };
  workspaceActions.current = {
    click: (workspace, open, selected) => {
      const entry = sidebar && entries.find((row) => row.workspace.id === workspace.id);
      if (entry && !selected) void activate(entry);
      else if (!leavePage()) foldWorkspace(workspace.id, !open);
    },
    select: (workspace, selected) => {
      const entry = sidebar && entries.find((row) => row.workspace.id === workspace.id);
      if (entry && !selected) void activate(entry);
      else leavePage();
    },
    toggle: (id, open) => foldWorkspace(id, !open),
    foldChildren: (key, open) => setGroupOpen([key], open),
    menu: setMenuFor,
    drop: dropWorkspace,
    drag: setDragging,
    change: changeWorkspace,
    edit: (workspace, field) => setEdit({ workspace: latestWorkspace(workspace), field }),
    remove: async ({ id }) => {
      await invokeViewCommand('workspaces.remove', { home: ORCA_HOME, kind: 'workspace', id }, {});
      await workspacePanel?.refresh();
    },
    openIn: (workspace, anchor) => onOpenInWorkspace?.(latestWorkspace(workspace), anchor),
  };
  const toggleWorkspace = useCallback((id: string, open: boolean) => workspaceActions.current.toggle(id, open), []);
  // A bot row's press opens its pane (bot-space.ts through the host); its hover card's Home opens its Home Chat there.
  const openBot = useBotOpen();
  const botsGlobal = useBotsGlobal(orcaMode);
  // The bots in the order the section lists them: Orca's (plan.bots) in Orca's organization, so a drag saves the order
  // the user sees; the tree's otherwise.
  const planBotIds = orcaMode ? plan?.bots?.entries.flatMap((entry) => (entry.kind === 'bot' ? [entry.id] : [])) ?? null : null;
  const planBotOrder = planBotIds?.join('\n') ?? null;
  const botBots = useMemo(() => {
    const all = (botsGroup?.workspaces ?? []).flatMap((w) => (w.bot ? [w.bot] : []));
    if (planBotOrder === null) return all;
    const at = new Map(planBotOrder.split('\n').map((id, index) => [id, index]));
    return [...all].sort((a, b) => (at.get(a.id) ?? at.size) - (at.get(b.id) ?? at.size));
  }, [botsGroup, planBotOrder]);
  const reorderBot = useBotReorder(botBots);
  const handChoices = useMemo(() => (botsGlobal?.botsEnabled === false ? [] : botBots.map((bot) => ({ id: bot.id, name: bot.name }))), [botBots, botsGlobal?.botsEnabled]);
  const treeForBots = useRef(tree);
  treeForBots.current = tree;
  const selectForBots = useRef(onSelect);
  selectForBots.current = onSelect;
  const refreshForBots = useRef(workspacePanel?.refresh);
  refreshForBots.current = workspacePanel?.refresh;
  // row 34: a bot never opened has no Home Chat yet; Orca's bots.chat.open makes it (and sends its first kickoff).
  const openBotHome = useCallback((botId: string) => {
    const at = treeForBots.current?.projects.flatMap((p) => p.workspaces).find((w) => w.bot?.id === botId);
    const home = at?.bot?.homeChat;
    // A Home whose tab was closed is opened again the same way: Orca lists it once it is open.
    if (home && at.chats.some((chat) => chat.sessionId === home)) { selectForBots.current(home); return; }
    void writeBot(botId, { method: 'bots.chat.open', params: {} }).then(async (answer) => {
      const made = (answer as { sessionId?: unknown } | null)?.sessionId;
      if (typeof made !== 'string') return;
      if (home) await reopenChat(made);
      await refreshForBots.current?.();
      selectForBots.current(made);
    }, () => undefined);
  }, []);
  // A bot just made opens on its Home chat, as Orca's openCreatedBot does (openBotHomeTab): its pane, then its Home.
  const openCreatedBot = useCallback((bot: { id: string; chatSessionId: string | null }) => {
    openBot?.(bot.id);
    if (bot.chatSessionId) selectForBots.current(bot.chatSessionId);
    else openBotHome(bot.id);
  }, [openBot, openBotHome]);
  const [openSubFolds, setOpenSubFolds] = useState<ReadonlySet<string>>(() => new Set());
  const openSubFoldsNow = useRef(openSubFolds);
  openSubFoldsNow.current = openSubFolds;
  const toggleSubFold = useCallback((key: string) => {
    if (key.startsWith('closed:') && !openSubFoldsNow.current.has(key)) void readOlder(home);
    setOpenSubFolds((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, [home]);
  useOlderOnScroll(home, bodyRef, useMemo(() => ({ tree, folds, openSubFolds, query }), [tree, folds, openSubFolds, query]));

  // The field ends a search as Orca's sidebar search (its palette) does: Escape takes the query away and
  // gives focus back to where it was (use-worktree-jump-palette-selection-lifecycle.ts @ ccd4592); an Escape that ends an
  // IME composition is the IME's (ime-overlay-escape). Before, Escape was left to the browser: Chrome empties a search
  // field and keeps focus in it; other engines need not.
  const focusedBefore = useRef<{ isConnected?: boolean; focus?: () => void } | null>(null);
  const endSearch = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    setQuery('');
    const back = focusedBefore.current;
    focusedBefore.current = null;
    if (back?.isConnected && back.focus) back.focus();
    else event.currentTarget.blur();
  };

  const toggleIn = <T,>(set: ReadonlySet<T>, key: T) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  };

  const crew = useCrew();
  const { crew: liveCrew } = useContext(OrcaLiveContext);
  const liveParties = useMemo(() => liveCrewRows(liveCrew), [liveCrew]);
  const titleById = useMemo(() => new Map([...allChats(tree), ...allHiddenChats(tree)].map((c) => [c.sessionId, c.tab ? chatTitleText(c.title) : c.title])), [tree]);
  const crewOf = (sessionId: string) => {
    const entry = crew?.[sessionId];
    const line = crewLine(entry, (id) => titleById.get(id) ?? null);
    if (!line || !entry?.role) return null;
    return { line, role: entry.role };
  };
  const chatRow = (chat: PlacedChat, depth: number, lines: CrewLines | null = null, orca: OrcaRowFacts | null = null) => {
    const party = liveParties.get(chat.sessionId);
    const liveChat = party ? chatWithCrewStatus(chat, party) : chat;
    return <ChatRow key={`${depth}:${chat.sessionId}`} chat={liveChat} depth={depth} current={chat.sessionId === selectedId}
      age={relativeAge(liveChat.lastActiveAt, now)} onSelect={selectChat} crew={crewOf(chat.sessionId)} liveParty={party} crewMembers={crew?.[chat.sessionId]?.sections.managing} lines={lines}
      orca={orca} />;
  };
  /** A list's chats, each coordinator's workers (from the same list) right under it, one step further in, hanging from
   *  its logo on tree lines. `crewFirst` (Now): a crew sits where its most urgent member would, so the list keeps its
   *  order of urgency; elsewhere a coordinator keeps its own place. */
  const crewRows = (list: readonly PlacedChat[], depth: number, crewFirst = false): ReactNode[] => {
    if (!crew && !list.some((c) => c.under)) return list.map((c) => chatRow(c, depth));
    const ids = new Set(list.map((c) => c.sessionId));
    const byId = new Map(list.map((c) => [c.sessionId, c]));
    const leadOf = (c: PlacedChat) => {
      const lead = crew?.[c.sessionId]?.role === 'worker' ? managerOf(crew[c.sessionId]) : null;
      return [lead, c.under].find((id) => id && id !== c.sessionId && ids.has(id)) ?? null;
    };
    const rows: ReactNode[] = [];
    const placed = new Set<string>();
    const place = (c: PlacedChat, at: number, rails: readonly number[], branch: CrewLines['branch']) => {
      if (placed.has(c.sessionId)) return;
      placed.add(c.sessionId);
      const workers = list.filter((w) => leadOf(w) === c.sessionId && !placed.has(w.sessionId));
      const lines = branch || workers.length || rails.length ? { rails, branch, lead: workers.length > 0 } : null;
      rows.push(chatRow(c, at, lines));
      workers.forEach((w, i) => {
        const last = i === workers.length - 1;
        // a worker's own workers pass its coordinator's line on while more of its siblings follow
        place(w, at + 1, branch === 'mid' ? [...rails, at - 1] : rails, last ? 'last' : 'mid');
      });
    };
    const rootOf = (c: PlacedChat) => {
      const seen = new Set<string>();
      let at = c;
      for (let lead = leadOf(at); lead && !seen.has(lead); lead = leadOf(at)) {
        seen.add(at.sessionId);
        at = byId.get(lead)!;
      }
      return at;
    };
    for (const c of list) {
      const root = crewFirst ? rootOf(c) : c;
      if (!leadOf(root)) place(root, depth, [], null);
    }
    for (const c of list) place(c, depth, [], null); // a loop in what was named: shown flat, never lost
    return rows;
  };

  const sections: ReactNode[] = [];

  // Now: every chat that is blocked, waiting or working, across projects, and every hidden chat that needs you
  // (a permission or a question), until it is answered.
  const needy = useMemo(() => hiddenNeedingYou(tree), [tree]);
  const live = nowChats([...shown, ...needy.filter((c) => matchesFilter(c, query))]);
  const need = needsYou(live);
  const nowOpen = !folded.has('now');
  const nowSection = (
    <div key="now" className="fm-section" id="fm-section-now">
      <SectionHead
        title="Now"
        count={`${need ? `${need} ${need === 1 ? 'needs' : 'need'} you · ` : ''}${live.length}`}
        open={nowOpen}
        onToggle={() => setFolded((f) => toggleIn(f, 'now'))}
      />
      <Fold open={nowOpen}>
        {live.length
          ? crewRows(live, 0, true)
          : <div className="fm-row fm-row--muted" role="presentation"><span className="fm-label">Nothing working</span></div>}
      </Fold>
    </div>
  );
  // Until the app has given its chats, nobody knows what is working: the panel's one line says what it waits for.
  if (!projectNavigation && !orcaMode && (tree || empty)) sections.push(nowSection);
  const firstProjectIndex = sections.length;

  /** A workspace's hidden and closed folds; the panel holds whether each is open, so they stay as they were while
   *  their workspace is folded away (its rows leave the page then). */
  const subFolds = (workspace: TreeWorkspace, depth: number) => filtering ? null : (
    <SubFolds workspaceId={workspace.id} hidden={workspace.hidden} closed={workspace.closed} depth={depth} now={now}
      hiddenOpen={openSubFolds.has(`hidden:${workspace.id}`)} closedOpen={openSubFolds.has(`closed:${workspace.id}`)}
      toggle={toggleSubFold} />
  );

  /** A workspace's or a bot's chats done more than a day ago, folded under "n earlier". */
  const earlierFold = (id: string, earlier: readonly PlacedChat[], depth: number, open: boolean) => earlier.length ? (
    <>
      <button
        type="button"
        className="fm-row fm-row--muted"
        data-depth={depth}
        style={depthStyle(depth)}
        aria-expanded={open}
        data-older-fold=""
        onClick={() => { if (!open) void readOlder(home); setEarlierOpen((s) => toggleIn(s, id)); }}
      >
        <Caret />
        <span className="fm-label">{earlier.length} earlier</span>
      </button>
      <Fold open={open}>{crewRows(earlier, depth)}</Fold>
    </>
  ) : null;

  /** An Orca bot (1.4.301): its picture, name and dot, its line under it, then (folding under it) its Home Chat first and
   *  its open side chats; settled ones a day old fold under "Show N older" (botSidebarListedChats, useBotSidebarOlderChats).
   *  A side chat whose tab closed, or that ended, is in the bot's Chats (its page), never here. */
  const botNode = (workspace: TreeWorkspace, bot: TreeBot): ReactNode[] => {
    const own = shown.filter((c) => c.workspace.id === workspace.id);
    if (filtering && !own.length) return [];
    const open = filtering || (wsChoice.get(workspace.id) ?? true);
    const home = own.filter((c) => c.botHome);
    const { recent, older } = botOlderChats(own.filter((c) => !c.botHome), now, selectedId);
    const showOlder = filtering || earlierOpen.has(workspace.id);
    const newest = own.reduce((at, c) => Math.max(at, c.lastActiveAt ?? 0), 0);
    return [
      <BotRow key={`bot:${bot.id}`} bot={bot} workspaceId={workspace.id} open={open} count={own.length}
        unread={!!workspace.unread} path={workspace.path ?? null} drag={filtering ? undefined : reorderBot(bot.id)}
        age={newest ? relativeAge(newest, now) : null} onToggle={toggleWorkspace} onOpen={openBot} onOpenHome={openBotHome} />,
      bot.line ? <div className="fm-ws-detail" key={`line:${bot.id}`} style={depthStyle(0)}>{bot.line}</div> : null,
      <Fold key={`chats:${bot.id}`} open={open}>
        {crewRows([...home, ...recent], 1)}
        {older.length ? (
          <button type="button" className="fm-row fm-row--muted" data-depth={1} style={depthStyle(1)} aria-expanded={showOlder}
            data-bot-older={bot.id} onClick={() => setEarlierOpen((set) => toggleIn(set, workspace.id))}>
            <span className="fm-label">{olderToggleLabel(older.length, showOlder)}</span>
          </button>
        ) : null}
        {older.length && showOlder ? crewRows(older, 1) : null}
        {subFolds({ ...workspace, closed: undefined }, 1)}
      </Fold>,
    ];
  };

  /** A workspace row, then (folding under it) its chats, the workspaces nested in it and its earlier chats. */
  const workspaceNode = (project: TreeProject, workspace: TreeWorkspace, depth: number): ReactNode[] => {
    const own = shown.filter((c) => c.workspace.id === workspace.id && (sidebar || c.project.id === project.id));
    const nested = (workspace.children ?? []).flatMap((child) => workspaceNode(project, child, depth + 1));
    // A workspace that holds only closed chats is still listed (its closed fold), except while filtering;
    // So is one whose chats are all hidden (its hidden fold).
    // An app's own agent (a Hermes profile, `keep`) is listed with no chat yet, so its + starts the first.
    if (!own.length && !nested.length && (!sidebar || filtering || (prefs.groupBy === 'repo' && workspace.unregistered)) &&
        (filtering || (!workspace.keep && !workspace.closed?.length && !workspace.hidden?.length))) return [];
    const descendantIds = sidebar ? new Set([workspace.id, ...browseWorkspaces([{ ...project, workspaces: workspace.children ?? [] }])
      .map((entry) => entry.workspace.id)]) : null;
    const inSubtree = shown.filter((c) => descendantIds ? descendantIds.has(c.workspace.id) : c.project.id === project.id
      && (c.workspace.id === workspace.id || c.parents.some((w) => w.id === workspace.id)));
    const open = filtering || (wsChoice.get(workspace.id) ?? openByDefault(workspace, now));
    const mark = open ? null : liveMark([...inSubtree, ...(filtering ? [] : subtreeHidden(workspace))]);
    const { recent, earlier } = splitEarlier(own, now);
    const showEarlier = filtering || earlierOpen.has(workspace.id);
    const entry = sidebar && entries.find((row) => row.workspace.id === workspace.id);
    const selected = !!entry && active === workspace.id;
    const statusName = sidebar?.statuses.find((status) => status.id === workspace.status)?.label;
    const metadata = sidebar ? [
      workspace.machine && workspace.machine !== 'local' ? 'Remote host' : null,
      workspace.cli ? 'CLI' : null,
      workspace.automation ? 'Automation' : null,
      workspace.comment,
    ].filter(Boolean).join(' · ') : '';
    const rowEdit = edit && edit.workspace.id === workspace.id && (project.id === 'pinned' || !workspace.pinned);
    const menuKey = `${project.id}:${workspace.id}`;
    const canDrag = entry && prefs.sortBy === 'manual' && workspace.kind === 'worktree' && project.id !== 'pinned';
    return [
      // The workspace row's (+) new chat and (...) Open-in-Orca sit beside it, on hover or focus.
      <WorkspaceRow key={`ws:${workspace.id}`} workspace={workspace} depth={depth} open={open} selected={selected}
        shown={shownInGroups?.others.includes(workspace.id) ? elsewhereWords(shownInGroups) : null}
        listed={!!entry} sidebar={!!sidebar} folder={!!projectNavigation?.navigator && workspace.kind === 'folder'}
        statusName={statusName} statuses={sidebar?.statuses} mark={mark} count={inSubtree.length} canDrag={!!canDrag}
        dropTarget={!!dragging && dragging !== workspace.id} menuKey={menuKey} menuOpen={menuFor === menuKey}
        preferAgent={own[0]?.agent ?? null} openIn={!!(workspace.path && !workspace.railSsh && onOpenInWorkspace)}
        deletable={!!(deleteWorkspaces && entry)}
        launchCommand={projectNavigation?.navigator && workspace.id.startsWith('folder:')
          && (!workspace.machine || workspace.machine === 'local')
          ? { name: projectNavigation.navigator.start, home: projectNavigation.navigator.home } : undefined}
        actions={workspaceActions} />,
      rowEdit ? <WorkspaceEditor key={`edit:${workspace.id}:${edit.field}`} label={edit.field === 'name' ? 'Workspace display name' : 'Workspace comment'}
        initial={edit.field === 'name' ? workspace.name : workspace.comment ?? ''} multiline={edit.field === 'comment'}
        save={saveEdit} cancel={() => setEdit(null)} /> : null,
      metadata ? <div className="fm-ws-detail" key={`details:${workspace.id}`} style={depthStyle(depth)}>{metadata}</div> : null,
      sidebar && workspace.removalFailed && (project.id === 'pinned' || !workspace.pinned)
        ? <WorkspaceRemovalNotice key={`removal:${workspace.id}`} depth={depth} /> : null,
      <Fold key={`chats:${workspace.id}`} open={open}>
        {crewRows(recent, depth + 1)}
        {nested}
        {earlierFold(workspace.id, earlier, depth + 1, showEarlier)}
        {subFolds(workspace, depth + 1)}
      </Fold>,
    ];
  };

  // Bots (Orca 1.4.301): each bot with its chats, above the projects, as Orca's own sidebar lists them.
  // In Orca's organization, Orca's own Bots section stands in for it (plan.bots, below).
  const orcaBots = orcaMode ? plan?.bots ?? null : null;
  const botsBody = orcaBots ? [] : (botsGroup?.workspaces ?? []).flatMap((workspace) => workspace.bot ? botNode(workspace, workspace.bot) : []);
  // Orca shows the section while bots are on, with its "+" (a new bot or group room, row 32 and row 47) and the
  // owner's group rooms under the bots; a room's chat opens in Orca.
  const roomRows = filtering || orcaBots ? [] : (botsGlobal?.groups ?? []).map((group) => (
    <GroupRoomRow key={`room:${group.id}`} group={group} onOpen={() => void lifecycle?.openInOrca('show', {})} />));
  if (botsBody.length || (orcaMode && !orcaBots && botsGlobal?.botsEnabled)) {
    const botsOpen = filtering || !folded.has('bots');
    sections.push(
      <div key="bots" className="fm-section" id="fm-section-bots">
        <SectionHead
          title="Bots"
          count={String(botBots.length)}
          open={botsOpen}
          onToggle={() => setFolded((f) => toggleIn(f, 'bots'))}
          actions={<BotsAddButton bots={botBots} onCreated={openCreatedBot} />}
        />
        <Fold open={botsOpen}>{botsBody}{roomRows}</Fold>
      </div>,
    );
  }

  // Orca's organization: Orca's rows in Orca's order, each project header a section, each workspace a card
  // holding its chats, nested as Orca nests them. Fire adds nothing to how they are organized.
  const orcaBodies = useRef(new Map<string, ReactNode[]>());
  const [hiddenProjectsOpen, setHiddenProjectsOpen] = useState(false); // HiddenProjectsSectionSurface.tsx:38, folded
  let agentsRow: ((facts: AgentsRowFacts) => ReactNode) | null = null;
  /** The Projects head's fold (while Bots is shown), for the head drawn with the workspace controls below. */
  let projectsFold: { folded: boolean; toggle: () => void } | null = null;
  let inboxRow: ((facts: InboxRowFacts) => ReactNode) | null = null;
  if (orcaMode) {
    const projectsStart = sections.length;
    if (!plan) {
      const failure = organizerError ?? planFailure;
      if (failure) sections.push(
        <div key="orca-error" className="fm-row fm-row--muted" role="status"><span className="fm-label" title={failure}>{failure}</span></div>);
    } else {
      // Orca moved on and Fire's copy of its code is older: said once, quietly; the copy keeps drawing until the
      // update watcher's lift lands (packages/orca-sidebar/tools/watch.mjs).
      if (!plan.orca.same && plan.orca.running) sections.push(
        <div key="orca-version" className="fm-row fm-row--muted" role="status" data-orca-version={plan.orca.running}
          data-orca-copied={plan.orca.copiedFrom}><span className="fm-label">Orca {plan.orca.running} · sidebar from {plan.orca.copiedFrom}</span></div>);
      // Each Orca agent row is a Fire chat: a chat's pane key names its session; a terminal agent's, its tab and leaf,
      // which the engine maps to Fire's chat id for that terminal (paneChats).
      const chatById = new Map<string, PlacedChat>();
      for (const chat of [...allChats(tree), ...allHiddenChats(tree)]) if (!chatById.has(chat.sessionId)) chatById.set(chat.sessionId, chat);
      const shownIds = new Set([...shown, ...allHiddenChats(tree).filter((c) => matchesFilter(c, query))].map((c) => c.sessionId));
      const paneChats = organizerReads?.window?.paneChats ?? {};
      const paneTerminals = organizerReads?.window?.paneTerminals ?? {};
      const chatOfPane = (key: string): string | null => /^structured-agent-session-([^:]+)/.exec(key)?.[1] ?? paneChats[key] ?? null;
      const orcaFacts = (agent: AgentRowFacts): OrcaRowFacts => ({
        dot: agent.dot,
        facts: agent.message || null,
        children: agent.children,
        model: agent.model,
        time: agent.time,
        line: agent.line,
        interrupted: agent.interrupted,
        ...(agent.children ? { childKey: agent.key, childrenOpen: openLineage.has(agent.key), childSignal: agent.childSignal } : {}),
      });
      /** One of the card's agent rows, as Orca draws it: Fire's chat row with Orca's title and facts. An agent Fire lists
       *  no chat for presses as Orca's row does (use-worktree-agent-activation.ts): its workspace first, then its tab,
       *  here its terminal when its handle is known. */
      /** One of a card's agent rows and, while opened, its lineage children one step in: the active ones, then the
       *  idle ones behind "N idle" (WorktreeCardAgents.tsx AgentBranches, AgentBranchChildren). */
      const agentRow = (agent: AgentRowFacts, depth: number, workspace: string): ReactNode[] => {
        const id = chatOfPane(agent.key);
        const chat = id ? chatById.get(id) : undefined;
        const handle = paneTerminals[agent.key];
        const press = () => {
          void activateWorkspace(workspace).then(() => { if (handle) onOpenAgentTerminal?.(workspace, handle, agent.title); });
        };
        const own = chat ? chatRow({ ...chat, title: agent.title }, depth, null, orcaFacts(agent)) : (
          <div className="fm-row-wrap" key={`${depth}:${agent.key}`}>
            <ChatRowButton sessionId={id ?? agent.key} label={agent.title} glyph={null} data-depth={depth} style={depthStyle(depth)}
              data-orca-agent-pane={agent.key} onClick={press} orca={orcaFacts(agent)} />
          </div>
        );
        if (!agent.children || !openLineage.has(agent.key)) return [own];
        const idleOpen = openIdle.has(agent.key);
        const idle = agent.idleRows.length;
        return [
          own,
          ...agent.childRows.flatMap((child) => agentRow(child, depth + 1, workspace)),
          ...(idle ? [
            <div className="fm-row-wrap" key={`idle:${depth}:${agent.key}`}>
              <button type="button" className="fm-row fm-row--muted" data-depth={depth + 1} style={depthStyle(depth + 1)}
                aria-expanded={idleOpen} aria-label={`${idleOpen ? 'Hide' : 'Show'} ${idle} idle child agents`}
                data-orca-idle-children={agent.key} onClick={() => toggleIdle(agent.key)}>
                <span className="fm-label">{idle} idle</span>
              </button>
            </div>,
            ...(idleOpen ? agent.idleRows.flatMap((child) => agentRow(child, depth + 1, workspace)) : []),
          ] : []),
        ];
      };
      /** One row of Orca's Agents list: Fire's chat row for the agent's chat, with the row's status, line and age; its
       *  workspace, project, agent and unread mark ride on the row as Orca's row names them. */
      agentsRow = (facts: AgentsRowFacts): ReactNode => {
        const id = chatOfPane(facts.key);
        const chat = id ? chatById.get(id) : undefined;
        const orca: OrcaRowFacts = { dot: facts.status, facts: [facts.agent, facts.project, facts.workspace].filter(Boolean).join(' · ') || null,
          children: null, time: facts.time, line: facts.line, unread: facts.unread };
        return (
          <div key={`agents:${facts.key}`} data-orca-agents-row={facts.key} data-orca-agents-agent={facts.agent}
            data-orca-agents-project={facts.project ?? undefined} data-orca-agents-workspace={facts.workspace ?? undefined}>
            {chat ? chatRow({ ...chat, title: facts.title }, 0, null, orca) : (
              <div className="fm-row-wrap">
                <ChatRowButton sessionId={id ?? facts.key} label={facts.title} glyph={null} data-depth={0} style={depthStyle(0)}
                  aria-disabled="true" orca={orca} />
              </div>
            )}
          </div>
        );
      };
      /** One inbox row (AgentEntryRow): Fire's chat row for the agent's chat, with the row's title, status, context
       *  ("state · workspace"), line and age; a read row is drawn read. */
      inboxRow = (facts: InboxRowFacts): ReactNode => {
        if (facts.paneKey === null) {
          // A bot item (ItemEntryRow) or an access request (AccessEntryRow): the bot's row, its line and "#n · ask" or
          // "Access request · …"; a press opens the bot's page (its Home lists the item), or its Who can ask for a
          // request, as Orca opens the bot's Home or its People with access. Answering them is Orca's.
          const botId = facts.botId;
          const avatar = 'bot' in facts.avatar ? facts.avatar.bot : facts.avatar.agent;
          const orca: OrcaRowFacts = { dot: '', facts: [avatar, facts.context, facts.todo ? 'To do' : null].filter(Boolean).join(' · ') || null,
            children: null, time: facts.time, line: facts.line, unread: !facts.read };
          return (
            <div className="fm-row-wrap">
              <ChatRowButton sessionId={facts.key} label={facts.title} glyph={null} data-depth={0} style={depthStyle(0)} orca={orca}
                aria-disabled={botId && openBot ? undefined : 'true'} onClick={() => {
                  if (!botId || !openBot) return;
                  openBot(botId);
                  if (facts.kind === 'access') openBotSettings(botId, 'who-can-ask');
                }} />
            </div>
          );
        }
        const id = chatOfPane(facts.paneKey);
        const chat = id ? chatById.get(id) : undefined;
        const avatar = 'bot' in facts.avatar ? facts.avatar.bot : facts.avatar.agent;
        const orca: OrcaRowFacts = { dot: facts.status ?? '', facts: [avatar, facts.context, facts.todo ? 'To do' : null].filter(Boolean).join(' · ') || null,
          children: null, time: facts.time, line: facts.line, unread: !facts.read };
        return chat ? chatRow({ ...chat, title: facts.title }, 0, null, orca) : (
          <div className="fm-row-wrap">
            <ChatRowButton sessionId={id ?? facts.key} label={facts.title} glyph={null} data-depth={0} style={depthStyle(0)}
              aria-disabled="true" orca={orca} />
          </div>
        );
      };
      const workspaceOf = new Map<string, TreeWorkspace>();
      const visit = (workspace: TreeWorkspace) => {
        if (!workspaceOf.has(workspace.id)) workspaceOf.set(workspace.id, workspace);
        for (const child of workspace.children ?? []) visit(child);
      };
      for (const project of projects) for (const workspace of project.workspaces) visit(workspace);
      const card = (row: Extract<PanelRow, { kind: 'workspace' }>): ReactNode[] => {
        const workspace: TreeWorkspace = workspaceOf.get(row.id) ?? { id: row.id, name: row.name, status: null, lastActivityAt: null,
          unread: false, pinned: false, unregistered: false, chats: [] };
        // Orca's card lists its agents one row each ('rows'), folds them behind its marks ('folded', opened by a press
        // as Orca's compact list is), or lists none ('none'). While filtering, the rows whose chats match.
        const agents = row.agents === 'none' ? [] : row.agentRows.filter((agent) => {
          const id = chatOfPane(agent.key);
          return !filtering || (!!id && shownIds.has(id));
        });
        if (filtering && !agents.length) return [];
        const own = agents.flatMap((agent) => { const id = chatOfPane(agent.key); const chat = id ? chatById.get(id) : undefined; return chat ? [chat] : []; });
        // Orca's card never folds its agents, except the compact list of the new card style, which its mark stack opens.
        const open = row.agents === 'rows' || (row.agents === 'folded' && (filtering || (wsChoice.get(row.id) ?? false)));
        const press = { agentMarks: row.agents === 'folded' ? () => foldWorkspace(row.id, !open) : undefined, agentsOpen: open };
        const entry = entries.find((item) => item.workspace.id === row.id);
        const statusName = sidebar?.statuses.find((status) => status.id === workspace.status)?.label;
        const metadata = [
          workspace.machine && workspace.machine !== 'local' ? 'Remote host' : null,
          workspace.cli ? 'CLI' : null,
          workspace.automation ? 'Automation' : null,
          workspace.comment,
        ].filter(Boolean).join(' · ');
        const rowEdit = edit && edit.workspace.id === workspace.id;
        const menuKey = `orca:${row.key}`;
        return [
          <WorkspaceRow key={`ws:${row.key}`} card workspace={workspace} depth={row.depth} open={open} selected={!!entry && active === row.id}
            shown={shownInGroups?.others.includes(row.id) ? elsewhereWords(shownInGroups) : null}
            childrenKey={row.lineageKey} childrenFolded={row.lineageCollapsed}
            listed={!!entry} sidebar folder={!!projectNavigation?.navigator && workspace.kind === 'folder'}
            statusName={statusName} statuses={sidebar?.statuses} mark={open ? null : liveMark(own)} count={agents.length} canDrag={false}
            dropTarget={false} menuKey={menuKey} menuOpen={menuFor === menuKey}
            preferAgent={own[0]?.agent ?? null} openIn={!!(workspace.path && !workspace.railSsh && onOpenInWorkspace)}
            deletable={!!(deleteWorkspaces && entry)}
            launchCommand={projectNavigation?.navigator && workspace.id.startsWith('folder:')
              && (!workspace.machine || workspace.machine === 'local')
              ? { name: projectNavigation.navigator.start, home: projectNavigation.navigator.home } : undefined}
            actions={workspaceActions}  parts={row.parts} />,
          rowEdit ? <WorkspaceEditor key={`edit:${row.key}:${edit.field}`} label={edit.field === 'name' ? 'Workspace display name' : 'Workspace comment'}
            initial={edit.field === 'name' ? workspace.name : workspace.comment ?? ''} multiline={edit.field === 'comment'}
            save={saveEdit} cancel={() => setEdit(null)} /> : null,
          // Orca's card: Line 2 (the meta row) and what sits below the title, as its template places them; without
          // the window reads, Fire's own details line.
          row.parts.length
            ? (cardPartsOn(row.parts, ['meta']).length
              ? <div className="fm-ws-detail" key={`meta:${row.key}`} data-orca-line="meta" style={depthStyle(0)}>{cardPartsOn(row.parts, ['meta'], press)}</div> : null)
            : metadata ? <div className="fm-ws-detail" key={`details:${row.key}`} style={depthStyle(0)}>{metadata}</div> : null,
          row.parts.length
            ? (cardPartsOn(row.parts, ['below']).length
              ? <div className="fm-ws-detail" key={`below:${row.key}`} data-orca-line="below" style={depthStyle(0)}>{cardPartsOn(row.parts, ['below'], press)}</div> : null)
            : workspace.removalFailed ? <WorkspaceRemovalNotice key={`removal:${row.key}`} depth={0} /> : null,
          // The card's agents at its own level, as Orca lists them under its title; only the compact list folds.
          row.agents === 'folded'
            ? <Fold key={`chats:${row.key}`} open={open}>{agents.flatMap((agent) => agentRow(agent, row.depth + 1, workspace.id))}</Fold>
            : <Fragment key={`chats:${row.key}`}>{agents.flatMap((agent) => agentRow(agent, row.depth + 1, workspace.id))}</Fragment>,
        ];
      };
      /** One card in Orca's list (virtual-row-dispatch.tsx:244-271): its frame's space above and below, its surface set
       *  in by the frame's px, and Orca's tree connectors (LineageGuides) tying it to its parent and children. */
      const framedCard = (row: Extract<PanelRow, { kind: 'workspace' }>, root: boolean): ReactNode => {
        const { frame } = row;
        const nodes = card(row);
        if (filtering && !nodes.some(Boolean)) return null;
        return (
          <div key={`card:${row.key}`} className="fm-orca-card" data-orca-card-frame={row.id}
            data-orca-family-root={root ? '' : undefined} data-worktree-lineage-row={frame.guides ? '' : undefined}
            style={{ paddingTop: frame.before, paddingBottom: cardGapAfter(frame) }}>
            {frame.guides && organizer && !filtering ? <organizer.LineageGuides guides={frame.guides} before={frame.before} hidden={false} /> : null}
            {/* The rows keep their depth in the tree (data-depth); the surface's inset stands for the card's own. */}
            {/* Orca's card surface margin on both sides, so a row's highlight and the family's band keep the same room from
                the sidebar's edges; a nested
                card one step more, so the end of its lineage line clears the highlight and the title. */}
            <div className="fm-orca-card-surface"
              style={{ paddingInlineStart: frame.guides && !root ? `calc(${frame.left + ORCA_CARD_SURFACE_MARGIN}px + var(--space-1))` : frame.left + ORCA_CARD_SURFACE_MARGIN,
                paddingInlineEnd: frame.right + ORCA_CARD_SURFACE_MARGIN, '--fm-card-depth': row.depth + 1 } as CSSProperties}>{nodes}</div>
          </div>
        );
      };
      /** A family (a workspace and those nested under it) as one block with one band behind all its rows, always
       *  (Orca paints it only for the active family,
       *  virtual-row-dispatch.tsx:281-353 renderActiveFamilyBackdrops). */
      const family = (rows: Extract<PanelRow, { kind: 'workspace' }>[]): ReactNode => {
        const first = rows[0].frame as LineageFrame;
        const last = rows[rows.length - 1].frame;
        const holdsActive = !filtering && rows.some((row) => row.id === active);
        const cards = rows.map((row, index) => framedCard(row, index === 0));
        if (!cards.some(Boolean)) return null;
        return (
          <div key={`family:${first.root}`} className="fm-orca-family" data-orca-family={first.root}
            data-orca-family-active={holdsActive ? '' : undefined}>
            {filtering ? null : <span className="fm-orca-family-band" aria-hidden="true"
              style={{ insetInlineStart: first.left + ORCA_CARD_SURFACE_MARGIN, insetInlineEnd: first.right + ORCA_CARD_SURFACE_MARGIN, bottom: cardGapAfter(last) }} />}
            {cards}
          </div>
        );
      };
      type OrcaSection = { header: Extract<PanelRow, { kind: 'header' }> | null; body: ReactNode[] };
      const orcaSections: OrcaSection[] = [];
      let current: OrcaSection | null = null;
      let members: Extract<PanelRow, { kind: 'workspace' }>[] = [];
      const closeFamily = () => { if (members.length) current!.body.push(family(members)); members = []; };
      for (const row of plan.rows) {
        if (row.kind !== 'workspace' || !row.frame.family || members[0]?.frame.root !== row.frame.root) closeFamily();
        if (row.kind === 'header' && row.depth === 0) {
          current = { header: row, body: [] };
          orcaSections.push(current);
          continue;
        }
        if (!current) { current = { header: null, body: [] }; orcaSections.push(current); }
        if (row.kind === 'header') {
          // A project inside a project group: its header inside the group's section, as Orca draws it one step in.
          current.body.push(<SectionHead key={`head:${row.key}`} title={row.name} count={row.count === null ? '' : String(row.count)}
            open={!row.collapsed} onToggle={() => setGroupOpen([row.collapseKey], row.collapsed)} />);
        } else if (row.kind === 'workspace') {
          if (row.frame.family) members.push(row);
          else current.body.push(framedCard(row, false));
        } else if (!filtering) {
          current.body.push(<div key={`notice:${row.key}`} className="fm-row fm-row--muted" role="presentation"><span className="fm-label">{row.text}</span></div>);
        }
      }
      closeFamily();
      // sidebar/index.tsx:288-300: with Bots shown, the projects fold under their own head (SidebarHeader.tsx:71-104).
      const projectsFolded = !!orcaBots?.projectsFolded && !filtering;
      for (const { header, body } of projectsFolded ? [] : orcaSections) {
        if (filtering && !body.some(Boolean)) continue;
        if (!header) { sections.push(<div key="orca:top" className="fm-section">{body}</div>); continue; }
        const key = `orca:${header.key}`;
        const open = filtering || !header.collapsed;
        // While a header folds, its rows stay drawn until the fold has run in (Orca's planner leaves them out at once).
        if (open) orcaBodies.current.set(key, body);
        sections.push(
          <div key={key} className="fm-section" id={sections.length === projectsStart ? 'fm-section-projects' : undefined}>
            <SectionHead title={header.name} count={header.count === null ? '' : String(header.count)} open={open}
              onToggle={() => setGroupOpen([header.collapseKey], header.collapsed)} />
            <Fold open={open}>{open ? body : orcaBodies.current.get(key) ?? body}</Fold>
          </div>,
        );
      }
      // HiddenProjectsSectionSurface.tsx: "Hidden projects (N)" under the list, folded until opened; each by name.
      if (plan.hiddenProjects.length && !filtering && !projectsFolded) {
        sections.push(
          <div key="orca:hidden-projects" className="fm-section" data-orca-hidden-projects="">
            <SectionHead title="Hidden projects" count={String(plan.hiddenProjects.length)} open={hiddenProjectsOpen}
              onToggle={() => setHiddenProjectsOpen((was) => !was)} />
            <Fold open={hiddenProjectsOpen}>
              {plan.hiddenProjects.map((project) => (
                <div key={project.id} className="fm-row fm-row--muted" role="presentation"><span className="fm-label">{project.name}</span></div>
              ))}
            </Fold>
          </div>,
        );
      }
      /** Orca's Bots section (SidebarBotsSection.tsx), as Orca's code plans it (bots-view.ts): its bots and groups in
       *  Orca's order and folds, each bot's listed chats (Home Chat first) and its "Show N older" fold. Each bot keeps
       *  Fire's own row (picture, dot, menu, hover card); a chat Fire has is Fire's chat row with Orca's title. */
      const orcaBotsSection = (bots: BotsPlan, chatOf: ReadonlyMap<string, PlacedChat>, matching: ReadonlySet<string>): ReactNode => {
        const botsOpen = filtering || !bots.folded;
        const botChat = (chat: BotChatPlan, depth: number): ReactNode => {
          if (filtering && !matching.has(chat.chatId)) return null;
          const fire = chatOf.get(chat.chatId);
          return (
            <div key={`bot-chat:${chat.chatId}`} style={{ display: 'contents' }} data-orca-bot-chat={chat.chatId}>
              {fire ? chatRow({ ...fire, title: chat.title }, depth)
                : <ChatRowButton sessionId={chat.chatId} label={chat.title} glyph={null} data-depth={depth} style={depthStyle(depth)} aria-disabled="true" />}
            </div>
          );
        };
        const body: ReactNode[] = bots.entries.flatMap((entry): ReactNode[] => {
          if (entry.kind === 'group') {
            // Row 47: the room as Orca lists it, with the bots branch's room row (its menu, a press opens Orca) once
            // Settings › Bots has read it.
            const room = botsGlobal?.groups.find((group) => group.id === entry.id);
            return filtering ? [] : [room
              ? <GroupRoomRow key={`bot-group:${entry.key}`} group={room} entryKey={entry.key} onOpen={() => void lifecycle?.openInOrca('show', {})} />
              : <div key={`bot-group:${entry.key}`} className="fm-row fm-row--workspace" role="presentation" data-depth={0} style={depthStyle(0)}
                data-orca-bot-entry={entry.key} data-orca-bot-kind="group"><span className="fm-label">{entry.name}</span></div>,
            ];
          }
          const workspace = botsGroup?.workspaces.find((w) => w.bot?.id === entry.id);
          const listed = [...(entry.chats ?? []), ...entry.older];
          if (filtering && !listed.some((chat) => matching.has(chat.chatId))) return [];
          const open = filtering || !entry.folded;
          const olderKey = `bot:${entry.key}`;
          const showOlder = filtering || earlierOpen.has(olderKey);
          const toggle = (_id: string, wasOpen: boolean) => setGroupOpen([entry.foldKey], !wasOpen);
          return [
            workspace?.bot
              ? <BotRow key={`bot:${entry.key}`} bot={workspace.bot} workspaceId={workspace.id} open={open} count={null} age={null}
                  unread={!!workspace.unread} path={workspace.path ?? null} drag={filtering ? undefined : reorderBot(workspace.bot.id)}
                  onToggle={toggle} onOpen={openBot} onOpenHome={openBotHome} entryKey={entry.key} />
              : <button key={`bot:${entry.key}`} type="button" className="fm-row fm-row--workspace" data-depth={0} style={depthStyle(0)}
                  aria-expanded={open} data-orca-bot-entry={entry.key} data-orca-bot-kind="bot" onClick={() => toggle(entry.key, open)}>
                  <Caret /><span className="fm-label">{entry.name}</span>
                </button>,
            workspace?.bot?.line ? <div className="fm-ws-detail" key={`line:${entry.key}`} style={depthStyle(0)}>{workspace.bot.line}</div> : null,
            <Fold key={`chats:${entry.key}`} open={open}>
              <div style={{ display: 'contents' }} data-orca-bot-chats={entry.key}>
                {(entry.chats ?? []).map((chat) => botChat(chat, 1))}
                {entry.older.length ? (
                  <button type="button" className="fm-row fm-row--muted" data-depth={1} style={depthStyle(1)} aria-expanded={showOlder}
                    data-orca-bot-older-count={entry.older.length} onClick={() => setEarlierOpen((set) => toggleIn(set, olderKey))}>
                    <span className="fm-label">{olderToggleLabel(entry.older.length, showOlder)}</span>
                  </button>
                ) : null}
                {entry.older.length && showOlder ? <div style={{ display: 'contents' }} data-orca-bot-older-list="">{entry.older.map((chat) => botChat(chat, 1))}</div> : null}
              </div>
            </Fold>,
          ];
        });
        // SidebarBotsSection.tsx:362-379: a filter that hides every bot says so; no bot at all offers the first one.
        const empty = filtering ? null : bots.empty === 'no-match'
          ? <div key="bots-empty" className="fm-row fm-row--muted" role="status" data-orca-bots-empty="no-match"><span className="fm-label">No matches</span></div>
          : bots.empty === 'first-bot'
            ? <div key="bots-empty" className="fm-row fm-row--muted" role="status" data-orca-bots-empty="first-bot"><span className="fm-label">Your AI teammate</span></div>
            : null;
        return (
          <div key="orca:bots" className="fm-section" id="fm-section-bots" data-orca-bots="">
            <SectionHead title="Bots" count="" open={botsOpen} onToggle={() => setGroupOpen(['bots'], bots.folded)}
              actions={<BotsAddButton bots={botBots} onCreated={openCreatedBot} />} />
            <Fold open={botsOpen}>{empty}{body}</Fold>
          </div>
        );
      };
      // The projects' own head: "Projects" (or "Workspaces") over the list, folding it while Bots is shown. It is the
      // one Projects head (SidebarHeader.tsx), holding the workspace controls; drawn below once they are in hand.
      if (orcaBots?.shown) projectsFold = { folded: projectsFolded, toggle: () => setGroupOpen(['projects-section'], !!orcaBots.projectsFolded) };
      sections.splice(projectsStart, 0, <Fragment key={ORCA_PROJECTS_HEAD} />);
      if (orcaBots?.shown) {
        const section = orcaBotsSection(orcaBots, chatById, shownIds);
        if (orcaBots.position === 'above') sections.splice(projectsStart, 0, section);
        else sections.push(section);
      }
    }
  }

  // Projects › workspaces (nested as Orca nests them) › chats, newest first.
  const projectsStart = sections.length;
  for (const project of orcaMode ? [] : groups ?? projects) {
    const body = project.workspaces.flatMap((workspace) => workspaceNode(project, workspace, 0));
    if (!body.length) continue;
    const key = `project:${project.id}`;
    const hasReveal = !!reveal && browseWorkspaces([project]).some((entry) => entry.workspace.id === reveal);
    const projectOpen = groups ? filtering || hasReveal || !collapsed.has(project.id) : !folded.has(key);
    sections.push(
      <div key={key} className="fm-section" id={sections.length === projectsStart ? 'fm-section-projects' : undefined}>
        <SectionHead
          title={project.name}
          count={relativeAge(project.lastActiveAt, now)}
          open={projectOpen}
          onToggle={() => groups ? updatePrefs({ collapsedGroups: [...toggleIn(collapsed, project.id)] }) : setFolded((f) => toggleIn(f, key))}
        />
        <Fold open={projectOpen}>{body}</Fold>
      </div>,
    );
  }

  const [provision, setProvision] = useState(false);
  const addProjectTrigger = useRef<HTMLButtonElement>(null);
  const workspaceNavigator = sidebar && projectNavigation?.navigator;
  const addProjectLabel = canStart ? 'Add project' : cannotStart ?? undefined;
  const addProject = lifecycle && (canStart || cannotStart) ? (
    <button
      type="button"
      className="fm-ws-action fm-add-project"
      aria-label="Add project"
      title={projectNavigation ? undefined : addProjectLabel}
      aria-disabled={canStart ? undefined : true}
      data-add-project-head=""
      ref={addProjectTrigger}
      onClick={(event) => {
        event.currentTarget.blur();
        if (!canStart) {
          if (cannotStart) lifecycle.notify?.(cannotStart); // the app's own reason, in one line
          return;
        }
        lifecycle.startIn({ worktreeId: '', name: '', path: null, app: home, ...(workspaceNavigator && {
          projectAction: { label: workspaceNavigator.create.label, onSelect: () => setProvision(true) },
        }) });
      }}
    >
      <FolderSimplePlus aria-hidden="true" focusable="false" />
    </button>
  ) : null;
  const bandAddProject = projectNavigation && addProject
    ? <Tooltip label={addProjectLabel} side="bottom">{addProject}</Tooltip> : null;
  const projectTitle = ((orcaMode ? orcaPrefs : prefs).groupBy ?? 'repo') === 'repo' ? 'Projects' : 'Workspaces';
  // Orca's Agents body in place of the workspaces (Orca's organization only, once its plan has the window reads).
  const agentsBody = orcaMode && orcaBody === 'agents' && !!plan?.agents;
  // Orca's organization in the organized home (projectNavigation): the list reads as Orca's sidebar does, top to bottom
  // (components/sidebar/index.tsx): SidebarNav, Bots, then one Projects head holding the workspace controls and the
  // Agents switch (Orca's bell, SidebarHeader.tsx), then the projects or the Agents body. No band above the list.
  const orcaLayout = orcaMode && !!plan && !!projectNavigation;
  // The bell (sidebar-header-actions.tsx activityBell): Orca 1.4.310's switch between the Workspaces and Agents bodies.
  const agentsSwitch = orcaLayout && plan?.agents ? (
    <Tooltip label={orcaBody === 'agents' ? 'Turn off activity view' : 'View activity'} side="bottom">
      <button type="button" className="fm-ws-action" aria-label={orcaBody === 'agents' ? 'Turn off activity view' : 'View activity'}
        aria-pressed={orcaBody === 'agents'} data-orca-body={orcaBody} data-orca-body-choice={orcaBody === 'agents' ? 'workspaces' : 'agents'}
        onClick={() => setOrcaBody(orcaBody === 'agents' ? 'workspaces' : 'agents')}>
        <Bell aria-hidden="true" focusable="false" />
      </button>
    </Tooltip>
  ) : null;
  const agentsTools = orcaLayout && agentsBody && plan?.agents ? (plan.agents.inbox
    ? <InboxMarkAllRead inbox={plan.agents.inbox} actions={agentsActions} />
    : <AgentsOptions plan={plan.agents} set={setOrcaLocalField} projects={agentsProjects} actions={agentsActions} />) : null;
  if (orcaMode) {
    const at = sections.findIndex((node) => isValidElement(node) && node.key === ORCA_PROJECTS_HEAD);
    if (at >= 0) {
      const fold = projectsFold;
      sections[at] = orcaLayout ? (
        <div key={ORCA_PROJECTS_HEAD} className="fm-section" data-orca-projects-head="">
          {sidebar && workspacePanel ? (
            <WorkspaceControls projects={projects} prefs={orcaPrefs} update={updatePrefs} openPalette={openPalette}
              orcaOptions={orcaWorkspaceMenu ? <OrcaWorkspaceOptions menu={orcaWorkspaceMenu} pick={pickWorkspaceOption} inProjectBand /> : <></>}
              toggleGroups={() => void runCommand('projects.toggleCollapse')} groupsFolded={groupsFolded}
              revealActive={activeEntry ? () => revealEntry(activeEntry, true) : undefined}
              band={{ title: projectTitle, leading: <>{agentsSwitch ?? projectNavigation?.header}{agentsTools}</>, trailing: bandAddProject,
                fold: fold ? { open: !fold.folded, toggle: fold.toggle } : undefined }} />
          ) : (
            <WorkspaceBand title={projectTitle} fold={fold ? { open: !fold.folded, toggle: fold.toggle } : undefined}>
              {agentsSwitch ?? projectNavigation?.header}{agentsTools}{bandAddProject}
            </WorkspaceBand>
          )}
        </div>
      ) : (
        <div key={ORCA_PROJECTS_HEAD} className="fm-section" data-orca-projects-head="">
          {fold ? (
            <SectionHead title={projectTitle} count="" open={!fold.folded} onToggle={fold.toggle} />
          ) : (
            <h2 className="fm-shead"><span className="fm-shead-title">{projectTitle}</span></h2>
          )}
        </div>
      );
    }
  }
  // SidebarNav (Orca's list head): its rows in Orca's order, Agent Dashboard with its bucket counts
  // (AgentDashboardSidebarEntry.tsx: attention, working, done; idle only when asked). The inbox hides it.
  const navSpec = orcaLayout ? projectNavigation?.nav : undefined;
  const dashboardCounts = (() => {
    const counts = { attention: 0, working: 0, done: 0, idle: 0 };
    for (const row of plan?.rows ?? []) {
      if (row.kind !== 'workspace') continue;
      for (const agent of row.agentRows) { const bucket = DASHBOARD_BUCKET[agent.dot]; if (bucket) counts[bucket] += 1; }
    }
    return counts;
  })();
  const orcaNav = navSpec && navSpec.sections.length && !(agentsBody && plan?.agents?.inbox) ? (
    <div key="orca:nav" className="fm-section" role="navigation" aria-label="Orca" data-orca-nav="">
      {navSpec.sections.map((section) => (
        <div className="fm-row-wrap" key={section.id}>
          <button type="button" className="fm-row" data-home-section={section.id} data-command="sections.toggle"
            data-orca-nav-item={section.id} aria-current={navSpec.active === section.id ? 'true' : undefined}
            onClick={() => navSpec.onSelect(section)}>
            <span className="fm-ws-icon" aria-hidden="true"><SectionGlyph icon={section.icon} /></span>
            <span className="fm-label">{section.label}</span>
            {section.view === 'agent-dashboard' ? (['attention', 'working', 'done'] as const).filter((bucket) => dashboardCounts[bucket] > 0)
              .map((bucket) => (
                <span key={bucket} className="fm-trail" data-orca-dashboard-count={bucket}
                  aria-label={`${{ attention: 'Needs You', working: 'Working', done: 'Done' }[bucket]}: ${dashboardCounts[bucket]}`}>
                  <Dot state={bucket === 'attention' ? 'blocked' : bucket === 'working' ? 'working' : 'done' as RowState} /> {dashboardCounts[bucket]}
                </span>
              )) : null}
          </button>
        </div>
      ))}
    </div>
  ) : null;
  const agentsHeadAt = agentsBody && orcaLayout
    ? sections.findIndex((node) => isValidElement(node) && node.key === ORCA_PROJECTS_HEAD) : -1;

  return (
    <HandToBotChoices.Provider value={handChoices}>
    <OrcaChildToggle.Provider value={toggleLineage}>
    <aside className="fm-sidebar" aria-label="Orca chats">
      {provision && workspaceNavigator && <WorkspaceNavigatorAction description={workspaceNavigator} onCreated={activateWorkspace}
        onClose={() => { setProvision(false); requestAnimationFrame(() => addProjectTrigger.current?.focus()); }} />}
      <div className="fm-sidehead">
        <span className="fm-brand">
          <span className="brand-fire" role="img" aria-label="Fire" />
        </span>
        {projectNavigation ? null : addProject}
      </div>
      {orcaMode && plan?.agents && !orcaLayout ? (
        <div className="fm-workspace-tools" role="group" aria-label="Sidebar body" data-orca-body={orcaBody}>
          <button type="button" className="fm-ws-menu-item" aria-pressed={orcaBody === 'workspaces'} data-orca-body-choice="workspaces"
            onClick={() => setOrcaBody('workspaces')}>Workspaces</button>
          <button type="button" className="fm-ws-menu-item" aria-pressed={orcaBody === 'agents'} data-orca-body-choice="agents"
            onClick={() => setOrcaBody('agents')}>Agents</button>
          {orcaBody !== 'agents' ? null : plan.agents.inbox ? <InboxMarkAllRead inbox={plan.agents.inbox} actions={agentsActions} />
            : <AgentsOptions plan={plan.agents} set={setOrcaLocalField} projects={agentsProjects} actions={agentsActions} />}
        </div>
      ) : null}
      {agentsBody ? null : <div className="fm-filter">
        <input
          ref={filterField}
          type="search"
          value={query}
          placeholder="Filter chats"
          aria-label="Filter chats"
          onChange={(event) => setQuery(event.target.value)}
          onFocus={(event) => { focusedBefore.current = event.relatedTarget as typeof focusedBefore.current; }}
          onKeyDown={endSearch}
        />
      </div>}
      {orcaLayout ? (palette && sidebar ? <WorkspacePalette projects={projects} visits={visits?.entries ?? []} active={active}
          close={closePalette} choose={(entry) => { setPalette(false); activate(entry, undefined, true); }} /> : null)
      : agentsBody ? null : sidebar && workspacePanel ? <>
        <WorkspaceControls projects={projects} prefs={orcaMode ? orcaPrefs : prefs} update={updatePrefs} openPalette={openPalette}
          orcaOptions={!orcaMode ? undefined : orcaWorkspaceMenu ? <OrcaWorkspaceOptions menu={orcaWorkspaceMenu}
            pick={pickWorkspaceOption} inProjectBand={!!projectNavigation} /> : <></>}
          toggleGroups={() => void runCommand('projects.toggleCollapse')} groupsFolded={groupsFolded}
          revealActive={activeEntry ? () => revealEntry(activeEntry, true) : undefined}
          band={projectNavigation ? { title: projectTitle, leading: projectNavigation.header, trailing: bandAddProject } : undefined} />
        {palette ? <WorkspacePalette projects={projects} visits={visits?.entries ?? []} active={active}
          close={closePalette} choose={(entry) => { setPalette(false); activate(entry, undefined, true); }} /> : null}
      </> : projectNavigation ? <WorkspaceBand title={projectTitle}>{projectNavigation.header}{bandAddProject}</WorkspaceBand> : null}
      {projectNavigation?.activityOpen && live.length ? (
        <div className="fm-sidebody">{nowSection}{projectNavigation.view}</div>
      ) : projectNavigation?.view ?? <div className="fm-sidebody" id="fm-sidebody" ref={bodyRef} tabIndex={sidebar ? -1 : undefined}>
        {stuck && error && !tree ? (
          <div className="fm-empty" role="status" data-stuck={stuck.id}>
            {/* Orca's row carries setup's line; here it says what is wrong first. */}
            {stuck.action ? <BuiltInRow home={stuck.id === ORCA_HOME ? { ...stuck, reason: error } : stuck} onDone={() => {}} quiet /> : <p className="fm-empty__hint">{error}</p>}
          </div>
        ) : empty && !tree ? (
          <div className="fm-empty" role="status">
            <p className="fm-empty__title">No app is connected</p>
            {available.map((home) => <BuiltInRow key={home.id} home={home} onDone={() => {}} quiet />)}
            {/* The + has the same rows as here; Setup also has the apps that aren't on this machine. */}
            <p className="fm-empty__hint">{available.length ? 'Connect one in Setup' : 'Connect one in Setup'}</p>
          </div>
        ) : error && !tree ? (
          <div className="fm-row fm-row--muted" role="status"><span className="fm-label" title={error}>{error}</span></div>
        ) : null}
        {!agentsBody && orcaMode && workspaceWriteError ? (
          <div className="fm-row fm-row--muted" role="status" data-orca-ws-refused=""><span className="fm-label">{workspaceWriteError}</span></div>
        ) : null}
        {agentsBody && agentsWriteError ? (
          <div className="fm-row fm-row--muted" role="status" data-orca-agents-refused=""><span className="fm-label">{agentsWriteError}</span></div>
        ) : null}
        {orcaNav}
        {agentsHeadAt >= 0 ? sections.slice(0, agentsHeadAt + 1) : null}
        {agentsBody && inboxRow && plan!.agents!.inbox ? (
          <OrcaInboxBody inbox={plan!.agents!.inbox} query={agentsQuery} setQuery={setAgentsQuery} set={setOrcaLocalField}
            row={inboxRow} actions={agentsActions} />
        ) : agentsBody && agentsRow ? (
          <OrcaAgentsBody plan={plan!.agents!} query={agentsQuery} setQuery={setAgentsQuery} row={agentsRow} actions={agentsActions}
            toggleGroup={(key) => setAgentsFolded((previous) => toggleIn(previous, key))} />
        ) : filtering && shown.length === 0 && looking ? (
          <div className="fm-row fm-row--muted" role="status"><span className="fm-label">Searching…</span></div>
        ) : filtering && shown.length === 0 ? (
          // Orca's empty state for a search that finds nothing (worktree-jump-palette-empty-state.ts @
          // ccd4592: its title as is; its hint names what this field matches), in place of an empty Now.
          <div className="fm-empty" role="status">
            <p className="fm-empty__title">No results match your search</p>
            <p className="fm-empty__hint">Try a title, project or agent</p>
          </div>
        ) : sections}
        {/* An app with no chat yet has no workspace to start one in (Cursor connected, no way to a chat):
            New chat opens the New chat dialog in the folder its tree names (the Fire folder). */}
        {!agentsBody && !filtering && sections.length === firstProjectIndex && lifecycle && canStart && tree?.start ? (
          <div className="fm-empty" role="status" data-first-chat="">
            <p className="fm-empty__title">No chats yet</p>
            <div className="fm-connect-actions" style={{ justifyContent: 'center', marginTop: 'var(--space-2)' }}>
              <button
                type="button"
                className="fm-connect-copy"
                onClick={(event) => {
                  event.currentTarget.blur();
                  const start = tree.start!;
                  lifecycle.startIn({ worktreeId: start.worktreeId, name: start.name, path: start.path, app: home });
                }}
              >
                New chat
              </button>
            </div>
          </div>
        ) : null}
      </div>}
      {projectNavigation?.footer ? <div className="fm-project-footer">{panelKey}{projectNavigation.footer}</div> : panelKey}
      {centerSurface && <div hidden>{centerSurface}</div>}
    </aside>
    </OrcaChildToggle.Provider>
    </HandToBotChoices.Provider>
  );
}

/** The panel's key: a pop-over over its foot, closed by Escape, a press outside or its summary. It takes nothing from
 *  the panel, so it never draws again with it. `orca`: the list is Orca's, whose rows alone can be hidden in its sidebar. */
const PanelKey = memo(function PanelKey({ orca }: { orca: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDetailsElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  return (
    <details className="fm-key" ref={root} open={open}
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
      <summary>Key <CaretUp className="fm-key-caret" aria-hidden="true" /></summary>
        {/* Exactly the marks a row can carry, and nothing else; each drawn as a row draws it, for the eye only
          (the words say what it is). */}
      <ul className="fm-has-corner-close">
        <li className="fm-key-close"><CornerClose onClose={() => setOpen(false)} /></li>
        <li><span className="fm-key-mark" aria-hidden="true"><Dot state="working" /></span>working</li>
        <li><span className="fm-key-mark" aria-hidden="true"><Dot state="working" background /></span>working, background</li>
        <li><span className="fm-key-mark" aria-hidden="true"><Dot state="blocked" /></span>needs you</li>
        <li><span className="fm-key-mark" aria-hidden="true"><Dot state="failed" /></span>finished with an error</li>
        <li><span className="fm-key-mark" aria-hidden="true" /><span>done or idle</span></li>
        <li><span className="fm-key-mark" aria-hidden="true"><AudioQueuedDot /></span>unheard reply</li>
        <li><span className="fm-key-mark" aria-hidden="true"><span className="fm-glyph fm-key-glyph"><ContextRing filled={60} critical={false} /></span></span>context used</li>
        <li><span className="fm-key-mark" aria-hidden="true"><span className="fm-key-branch" /></span>a coordinator's workers</li>
        {orca && <li><span className="fm-key-mark" aria-hidden="true"><span className="fm-hidden-mark"><EyeSlash /></span></span>not in Orca's sidebar</li>}
      </ul>
    </details>
  );
});
