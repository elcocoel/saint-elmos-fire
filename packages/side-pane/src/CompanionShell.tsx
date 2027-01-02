// Fire host file. The window: a rail, the Orca panel and the
// conversation, edge to edge. The rail holds the
// one collapse control, then the homes (one icon per
// connected home with its app's logo, Orca always; a "+" opens the setup card; Now and
// Projects are gone; a door's own buttons beside the "+", as Fire's setup), and Fire's appearance controller (theme ×
// mode, the same controller and storage keys Fire's settings use). The shell also
// remembers the last chat this browser chose and comes back to it on reload. The
// panel's edge is a sash (Petals' SideRail): drag to resize, the width is kept.
// The window from a file: where the parts go is a layout (@elmo/layout), Fire's own
// being layouts/fire.json; this shell hands its parts to the layout by name (rail, panel, panes, usage) and keeps
// every behaviour it had. Left out, the layout is Fire's own.
'use client';

import { AppearanceChoice } from '@elmo/ui/AppearanceChoice';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { pickerThemes } from '@elmo/ui/ThemePicker';
import { createPortal } from 'react-dom';
import { touchLayout } from '@elmo/ui/client-platform';
import { usePopoverPlace } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';
import { useDismiss } from '@elmo/ui/dismiss';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { useCallback, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type ReactNode, memo } from 'react';
import { CircleHalf, Gear, Plus, Sidebar } from '@phosphor-icons/react';
import { Tooltip } from '@elmo/ui/Tooltip';
import settingsManifest from '@/settings/manifest/constellation-settings.manifest.json';
import type { SettingsManifest } from '@/settings/manifest';
import { useAppearanceController } from '@/lib/appearance/useAppearanceMode';
import { allChats, closedInItsApp, hiddenNeedingYou, needsYou, type OrcaTree, type SidebarPreferences } from '@elmo/orca-client/orca-tree';
import { OrcaPanel } from './OrcaPanel';
import { BotPageFrameBody, BotPageRail, leaveBotPage, useBotPageFrame } from './bot-page/BotPageFrame';
import { BotSurfaceContext, type BotSurfaceHost } from './bot-page/BotGroupSurface';
import { BotFolderContext } from './bot-page/bot-folder';
import { botHomes } from '@elmo/orca-client/bot-space-facts';
import { BotOpenContext } from './bot-page/bot-open';
import { HomeSectionBody, HomeSectionButton, HomeSectionHost, HomeSectionRail, sectionVisible,
  UnavailableHomeSection, WORKSPACE_TREE_VIEW, type HomeSectionViews, type HomeSectionViewProps, type SectionHostProps } from './HomeSections';
import { sectionPlaces, sectionSettingsPage } from './section-places';
import { HomeSectionPage, usePageEscape } from './SectionPage';
import { LeavePageContext } from './leave-page';
import { browseWorkspaces, type WorkspaceSettings } from './workspace-sidebar';
import { useSidebarOrganizer } from './orca-organizer';
import { readSidebarPreferences, saveSidebarPreferences, useSidebarPreferences, useWorkspaceVisibility } from './workspace-preferences';
import type { WorkspaceNavigatorDescription } from './WorkspaceNavigatorAction';
import { chatOfApp } from '@elmo/orca-client/offers';
import { workspaceCommand } from '@elmo/orca-client/workspace-api';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { readLastChat, readPanelState, writeLastChat, writePanelOpen } from './last-chat';
import { usePanelSize } from './panel-width';
import { PanelSash } from './panel-parts';
import { SidePanel } from './SidePanel';
import { TO_CHAT, usePhoneSheet } from './phone-sheet';
import { OrcaMenu } from '@elmo/chat-lifecycle/OrcaMenu';
import { UpdateLink } from './UpdateLink';
import { useModelLine } from '@elmo/orca-client/chat-facts';
import { UsageMeter } from './UsageMeter';
import { ModelsMeter } from './ModelsMeter';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { availableHomes, connectedHomes, connectHome, connectNow, disconnectHome, fallBackHome, ORCA_HOME, pickedHome, pickHome, progressState, progressWords, railHomes, refreshHomes as rescanHomes, useHomes, usePickedHome, type Home, type HomeSection } from '@elmo/orca-client/homes';
import { surfaceActions } from '@elmo/surface/actions';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { commandButton, provideView, runCommand, runCommandNow } from '@elmo/surface/commands';
import { useScopedCommands } from '@elmo/surface/keys';
import { frameCommands, frameView, type FrameHost, type QuickAction } from './frame-commands';
import { ConnectCard, HomeMenu, HomeProgressCard } from './ConnectCard';
import { PhonePairRailButton, PhonePairRow, PhonePairWindow } from './PhonePair';
import { LayoutView, placeOf, type Parts } from '@elmo/layout/render';
import { findBlock, freeFloatsAllowed, type Layout } from '@elmo/layout/schema';
import { shippedLayout } from '@elmo/layout/store';
import { pageArranger } from '@elmo/layout/arranger';
import { useKeyboard } from './keyboard';
import { useTypingMotion } from './typing-motion';
import { usePhone } from './phone';
import type { TerminalPaneTarget } from './TerminalPane';
import { ORCA_TERMINAL_BINDING } from './terminal-tabs';

import { shortcutsEnabled } from '@elmo/ui/shortcuts';

export { sheetDrag } from './phone-sheet';

const RIGHT_SIDEBAR_STORAGE = 'fire.sidebar.right-section';

const manifest = settingsManifest as unknown as SettingsManifest;
/** Fire's own frame (layouts/fire.json), when a door passes none. */
const FIRE_FRAME = { name: 'fire', layout: shippedLayout('fire')! } as const;
type PanelState = 'open' | 'closed' | 'auto';
const WIDE = '(min-width: 53.75rem)';
const liveTerminals = import.meta.env?.VITE_FIRE_TERMINAL !== 'off';
const TerminalPane = lazy(() => import('./TerminalPane'));

/** What a door with terminal tabs does for the shell (CompanionShell's `terminalHost`). */
export type TerminalHost = {
  /** Open the terminal as a tab in the focused pane (or show it where it is). */
  open: (target: TerminalPaneTarget) => void;
  /** Switch between Chat UI and terminal pressed outside a terminal: the pane's chat when a terminal is in front. A chat
   *  shows only its own terminal, as Orca's does; Orca's chats run without one, so it says so (`reason`). */
  toggle: () => { said: string } | { reason: string };
};

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function AppearanceMenu({ trigger, onClose, onPairPhone, onSettings }: { trigger: RefObject<HTMLButtonElement>; onClose: () => void; onPairPhone?: () => void; onSettings?: () => void }) {
  const appearance = useAppearanceController(manifest);
  const [modelLine, setModelLine] = useModelLine();
  const ref = useRef<HTMLDivElement>(null);
  const desktop = !touchLayout();
  const place = usePopoverPlace(desktop, trigger, ref, 'center', null, 4, 'right');
  useDismiss(true, onClose, [ref, trigger]);
  const menu = (
    <div className="fm-menu fm-appearance" role="menu" aria-label="Appearance" ref={ref}
      style={desktop && place && 'top' in place ? { position: 'fixed', left: place.left, top: place.top, bottom: 'auto', maxHeight: place.maxHeight } : undefined}>
      <AppearanceChoice modes={manifest.appearanceProjection.modes} mode={appearance.mode} onMode={appearance.setMode}
        themes={pickerThemes(manifest.themeCatalog)} current={appearance.themeId} onTheme={appearance.setTheme}
        head={(modes) => <SurfaceHead icon={<CircleHalf aria-hidden="true" />} title="Appearance" onClose={onClose}>{modes}</SurfaceHead>} />
      <div className="fm-menu-head">Side panel</div>
      <div className="fm-option-row fm-menu-option" id="fm-appearance-model-line">
        <span>Model line</span>
        <EffortSegments efforts={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]}
          current={modelLine ? 'on' : 'off'} labelledBy="fm-appearance-model-line" onChoose={(value) => setModelLine(value === 'on')} />
      </div>
      {/* the person's arrangement of the window (@elmo/layout: arrange mode, layout.arrange), only in a door that turns
          it on (allowFreeFloats); Fire has no Arrange… */}
      {pageArranger() && freeFloatsAllowed() && <>
        <div className="fm-menu-head">Window</div>
        <button type="button" className="fm-menu-item" role="menuitem" {...commandButton('layout.arrange')}
          onClick={() => { onClose(); void runCommand('layout.arrange'); }}>Arrange…</button>
      </>}
      {/* Fire on a phone over the same Wi-Fi (PhonePair.tsx): only where the engine has a phone door. */}
      {onPairPhone ? <PhonePairRow onOpen={() => { onClose(); onPairPhone(); }} /> : null}
      {onSettings && <div className="fm-settings-entry">
        <button type="button" className="fm-menu-item" role="menuitem" onClick={onSettings}>Settings…</button>
      </div>}
    </div>
  );
  return desktop ? createPortal(menu, document.body) : menu;
}

/** A section's button runs its command (one function: the rail's buttons stay memoised). */
const runSection = (section: HomeSection) => { void runCommand('sections.toggle', { section: section.id }); };

/** The window's shell: the rail, the panel, the frame. Memoised: it draws again only when one of its props changes (the
 *  floor gives it steady ones, packages/fire-floor/src/CompanionFloor.tsx), not on each render of the window. */
export const CompanionShell = memo(function CompanionShell({
  onOpenBot,
  botPagesInGroups = false,
  onShowWorkspace,
  tree,
  treeHome,
  windowRows,
  treeError,
  refreshTree,
  selectedId,
  onSelect,
  railTools,
  onSettings,
  onOpenSettings,
  renderSettings,
  onOpenInWorkspace,
  notificationHomes,
  panel: panelOverride,
  railLead,
  orcaConnection,
  statusItems,
  statusIndicators,
  homesPick = true,
  homeSectionViews,
  workspaceNavigator,
  phonePairPlacement,
  frame = FIRE_FRAME,
  blocks,
  terminalHost,
  onOpenFile,
  contextRailFoot,
  orcaOrganizer = false,
  children,
}: {
  tree: OrcaTree | null;
  treeHome?: string | null;
  windowRows?: HomeSectionViewProps['windowRows'];
  treeError: string | null;
  refreshTree?: () => Promise<void>;
  selectedId: string | null;
  onSelect: (sessionId: string) => void;
  /** An Orca bot's row: open the bot in its own pane (bot-space.ts); absent, the row only folds. */
  onOpenBot?: (botId: string) => void;
  /** The sidebar selected an Orca workspace: the panes show that workspace's own layout (Orca's setActiveWorktree). */
  onShowWorkspace?: (id: string) => void;
  /** A door's own rail buttons, beside the "+" (Fire's setup button, @elmo/first-run). */
  railTools?: ReactNode;
  onSettings?: () => void;
  onOpenSettings?: HomeSectionViewProps['onOpenSettings'];
  notificationHomes?: ReadonlySet<string>;
  renderSettings?: (workspaceSettings: WorkspaceSettings | undefined, rail: RailSettings) => ReactNode;
  onOpenInWorkspace?: Parameters<typeof OrcaPanel>[0]['onOpenInWorkspace'];
  /** A door's own panel, drawn in place of the Orca panel (the sash stays). */
  panel?: ReactNode;
  /** A door's own rail content, right after the panel toggle and before the homes. */
  railLead?: ReactNode;
  /** Orca's latest verified connection on the live stream, when this door is listening. */
  orcaConnection?: boolean;
  statusItems?: ReactNode;
  statusIndicators?: Partial<Record<'host' | 'ssh' | 'ports' | 'resources' | 'attention' | 'usage', boolean>>;
  /** false: a connected home's click picks nothing (no pick, no panel open, no pressed mark, no needs-you badge). */
  homesPick?: boolean;
  /** Opt in to the connected home’s declared feature rail and supply views keyed by home id, then view key. */
  homeSectionViews?: HomeSectionViews;
  workspaceNavigator?: WorkspaceNavigatorDescription;
  phonePairPlacement?: 'top' | 'bottom';
  /** The window's layout (checked, @elmo/layout): which part goes where. Left out: Fire's own. */
  frame?: { readonly name: string; readonly layout: Layout };
  /** A door's own blocks (@elmo/layout registerBlocks), by the names its layout places them with, drawn next to the
   *  shared ones (rail, panel, panes, usage), which a door's own can't replace. Left out: the shared ones alone. */
  blocks?: Parts;
  /** A door whose panes hold terminals as tabs (Fire's floor): Search's terminals open there, never over the window,
   *  and Switch between Chat UI and terminal is theirs. Left out: the terminal shows over the window. */
  terminalHost?: TerminalHost;
  /** A door whose panes hold files as tabs (Fire's floor): a file on an app's page opens there, by its whole path. */
  onOpenFile?: (path: string) => void;
  /** A door's own place at the foot of the right rail (Fire's floating workspace button), below its sections. */
  contextRailFoot?: ReactNode;
  /** A bot's page is drawn in the bot's own workspace group (bot-page/BotGroupSurface.tsx), not in the window's right
   *  frame; the frame keeps the window's tools. */
  botPagesInGroups?: boolean;
  /** The door offers Orca's organization for the Orca panel (Settings › Sidebar). Left out: the panel
   *  as it was. */
  orcaOrganizer?: boolean;
  children: ReactNode;
}) {
  // 'auto' until the person toggles it: open on a wide window, closed on a narrow one.
  const [panel, setPanel] = useState<PanelState>(() => readPanelState() ?? 'auto');
  const [terminal, setTerminal] = useState<TerminalPaneTarget>();
  const terminalTabs = useRef<TerminalPaneTarget[]>([]);
  const home = usePickedHome();
  const shell = useRef<HTMLDivElement>(null);
  // The layout's panel: its usual width (size px), the drag's bounds (min, max), and which side of the panes it is on.
  const panelNode = findBlock(frame.layout, 'panel')?.node;
  const panelSize = usePanelSize(shell);
  const appearanceTrigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const lifecycle = useChatLifecycle();
  const savedSidebarPrefs = useSidebarPreferences();
  const nativeSidebarPrefs = (treeHome === undefined || treeHome === home) ? tree?.sidebar?.preferences : undefined;
  const preferences = savedSidebarPrefs[home] ?? nativeSidebarPrefs ?? {};
  const externalVisibility = useWorkspaceVisibility(!!renderSettings);
  const updateWorkspacePrefs = (patch: SidebarPreferences) => {
    const saved = { ...readSidebarPreferences(), [home]: { ...preferences, ...patch } };
    if (!saveSidebarPreferences(saved)) lifecycle?.notify?.('Not saved');
  };
  const [duplicatePins, setPins] = useState(() => {
    try { return window.localStorage.getItem('fire.sidebar.duplicate-pins') === 'true'; } catch { return false; }
  });
  // A setting every Fire device shares (@elmo/surface/shared-settings): a change on another device arrives as a storage event.
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === 'fire.sidebar.duplicate-pins') setPins(event.newValue === 'true');
    };
    globalThis.addEventListener?.('storage', follow);
    return () => globalThis.removeEventListener?.('storage', follow);
  }, []);
  const setDuplicatePins = (value: boolean) => {
    setPins(value);
    try { window.localStorage.setItem('fire.sidebar.duplicate-pins', String(value)); } catch { /* storage is optional */ }
  };
  const [sidebarOrganizer, setSidebarOrganizer] = useSidebarOrganizer();
  const [phoneOpen, setPhoneOpen] = useState(false);
  // The button's words follow what is on screen. 'auto' hides the panel on a narrow window, where the
  // button used to say "Hide panel" while the panel was hidden; the media query is watched, so a resize updates it.
  const wide = useMediaQuery(WIDE);
  // On a phone (phone.ts) the rail and the panel come up together as one sheet over the chat, from the panel button at
  // the top left; a chat picked, a tap outside, a swipe back or the same button puts them away. Kept apart from the
  // desktop's panel state, which a phone never writes.
  const phone = usePhone();
  useKeyboard(); // html[data-keyboard]: the on-screen keyboard is up (keyboard.ts)
  useTypingMotion(phone); // the message box moves with the keyboard, and the chat lets it go (typing-motion.ts)
  const [sheet, setSheet] = useState(false);
  const panelVisible = phone ? sheet : panel === 'open' || (panel === 'auto' && wide);
  const setVisible = (open: boolean) => {
    if (phone) { setSheet(open); return; }
    setPanel(open ? 'open' : 'closed'); writePanelOpen(open);
  };
  useEffect(() => { if (!phone) setSheet(false); }, [phone]);
  const closeSheet = useCallback(() => setSheet(false), []);
  const phoneSheet = usePhoneSheet(sheet, closeSheet);

  // Come back to the last chat this browser chose, once, when the tree first lists it.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !tree || (treeHome != null && treeHome !== home)) return;
    restored.current = true;
    const chats = allChats(tree);
    // A link may name the chat to open (?chat=<session id>); a page without a location (tests, other doors) names none.
    const requested = typeof window === 'undefined' || !window.location ? null : new URLSearchParams(window.location.search).get('chat');
    const linked = requested && chats.find(chat => chat.sessionId === requested && chat.selectable);
    if (linked) {
      if (linked.sessionId !== selectedId) onSelect(linked.sessionId);
    } else if (!selectedId) {
      const last = readLastChat();
      const chat = last && chats.find(candidate => candidate.sessionId === last);
      if (chat && chat.selectable) onSelect(chat.sessionId);
    }
  }, [tree, treeHome, home, selectedId, onSelect]);

  // A phone shows a bot's chat or its page: a chat picked anywhere comes to the front (bot-page/BotPageFrame.tsx).
  const treeNow = useRef(tree);
  treeNow.current = tree;
  const showChats = useCallback(() => {
    if (phone) leaveBotPage(botHomes(treeNow.current).flatMap((home) => (home.bot ? [home.bot.id] : [])));
  }, [phone]);
  // Closes the page open over the chats (SectionPage.tsx), if one is: picking a chat, a bot or a workspace goes to it.
  const leavePage = useRef<() => boolean>(() => false);
  const leaveOpenPage = useCallback((toChat?: boolean) => {
    if (toChat) { showChats(); setSheet(false); }
    return leavePage.current();
  }, [showChats]);
  const select = (sessionId: string) => {
    leavePage.current();
    setTerminal(undefined);
    writeLastChat(sessionId);
    showChats();
    onSelect(sessionId);
    setSheet(false);
  };
  // A pressed notification shows its chat: whatever stands over the chats goes.
  useEffect(() => {
    const toChat = () => { leavePage.current(); setTerminal(undefined); showChats(); setSheet(false); };
    window.addEventListener?.(TO_CHAT, toChat);
    return () => window.removeEventListener?.(TO_CHAT, toChat);
  }, [showChats]);
  // A bot's row puts the phone's sheet away, as a chat's row does.
  const openBot = useMemo(() => (onOpenBot ? (botId: string) => { leavePage.current(); showChats(); onOpenBot(botId); setSheet(false); } : null), [onOpenBot, showChats]);
  const needs = needsYou([...allChats(tree), ...hiddenNeedingYou(tree)]); // a hidden chat that needs you counts
  // One icon per connected home, Orca always; the picked home fills the panel and carries the "needs you"
  // dot that Now carried. The rail and the "+" card follow the engine's home updates; the card rescans when it opens.
  const [connectOpen, setConnectOpen] = useState(false);
  const [progressFor, setProgressFor] = useState<string | null>(null);
  const [awaited, setAwaited] = useState<string | null>(null);
  const { homes: homeRows, loaded, refresh: refreshHomes } = useHomes();
  useEffect(() => {
    if (connectOpen) void rescanHomes(fetch, true);
  }, [connectOpen]);
  // Orca's verified connection on the live stream, when this door listens, wins over a homes answer read before it.
  const allHomes = orcaConnection === undefined ? homeRows : homeRows.map((row): Home => {
    if (row.id !== ORCA_HOME || (row.state !== 'connected' && row.state !== 'reconnecting')) return row;
    if (orcaConnection) return { ...row, state: 'connected', reason: undefined, action: undefined, secondaryAction: undefined };
    return row.state === 'reconnecting' ? row : { ...row, state: 'reconnecting', reason: 'Reconnecting to Orca…' };
  });
  // Disconnect at once (a second's wait reads as a failure): an app being
  // disconnected leaves the rail the moment the confirm lands, or comes back, with the engine's words, if it says no.
  // Keep it hidden while the disconnect is in flight and through the resulting homes snapshot.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const [menuError, setMenuError] = useState<string | undefined>(undefined);
  const homes = railHomes(allHomes).filter((h) => !leaving.has(h.id));
  // Orca as an app: Orca disconnected but on this Mac waits on the "+" card, one click to connect.
  const available = availableHomes(allHomes);
  const orcaConnected = allHomes.some((h) => h.id === ORCA_HOME && h.state === 'connected');
  const progressHome = progressFor ? homes.find((h) => h.id === progressFor) : undefined;
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [menuTop, setMenuTop] = useState<number | undefined>(undefined);
  const menuHome = menuFor ? homes.find((h) => h.id === menuFor) : undefined;
  // The Disconnect popup opens right next to the icon it's for, at the icon's height in the rail.
  const openMenu = (h: Home) => (event: { preventDefault: () => void; currentTarget?: unknown }) => {
    event.preventDefault();
    const top = (event.currentTarget as { offsetTop?: number } | undefined)?.offsetTop;
    setMenuTop(typeof top === 'number' ? top : undefined);
    setMenuFor(h.id);
  };
  const leave = (id: string, on: boolean) => setLeaving((prev) => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  });
  /** Off the rail now (and the panel to the next app); the POST after. A refusal puts it back, picked as it was. */
  const disconnectNow = async (h: Home): Promise<void> => {
    const wasPicked = pickedHome() === h.id;
    leave(h.id, true);
    setProgressFor((open) => (open === h.id ? null : open));
    if (wasPicked) fallBackHome(h.id);
    try {
      await disconnectHome(h.id);
    } catch (failed) {
      leave(h.id, false);
      if (wasPicked) pickHome(h.id);
      throw failed;
    }
    await refreshHomes();
    leave(h.id, false);
  };
  const disconnectFromMenu = (h: Home) => {
    setMenuFor(null);
    setMenuError(undefined);
    void disconnectNow(h).catch((failed) => {
      setMenuError(failed instanceof Error ? failed.message : String(failed));
      setMenuFor(h.id);
    });
  };
  const disconnectRef = useRef(disconnectNow);
  disconnectRef.current = disconnectNow;
  // By voice (@elmo/surface): an agent lists the apps and disconnects one by name, as the right-click does.
  const homesNow = useRef<Home[]>(homes);
  homesNow.current = homes;
  const allNow = useRef<readonly Home[]>(allHomes);
  allNow.current = allHomes;
  useEffect(() => {
    const find = (name: string) => {
      const wanted = name.trim().toLowerCase();
      return homesNow.current.find((h) => h.id === wanted || h.name.toLowerCase() === wanted);
    };
    const offs = [
      surfaceActions.register(action('apps.list', "The apps connected to Fire, the ones on their way, and a built-in app the user disconnected (state 'available': apps.connect brings it back), with where each stands.", {}, [],
        () => ok({ apps: allNow.current.map((h) => ({ id: h.id, name: h.name, state: h.state })) }))),
      surfaceActions.register(action('apps.disconnect', "Disconnect an app from Fire, as its logo's right-click does: its chats leave the panel and its bridge stops. Its agent can connect it again; a built-in app (Orca) connects again with apps.connect or the + card.",
        { app: { type: 'string', description: "The app's name or id, from apps.list." } }, ['app'], async (args) => {
          const home = find(String(args.app ?? ''));
          if (!home) return fail('not_found', `No app named ${String(args.app)} is connected.`, { apps: homesNow.current.map((h) => h.name) });
          try {
            await disconnectRef.current(home);
          } catch (failed) {
            return fail('action_failed', failed instanceof Error ? failed.message : String(failed));
          }
          return ok({ said: `Disconnected ${home.name}: its chats left Fire. ${home.builtIn ? 'It connects again from the + on the rail.' : 'Its agent can connect it again.'}` });
        })),
      surfaceActions.register(action('apps.connect', "Connect a built-in app again (Orca, when it's on this computer and the user disconnected it), as the + card's Connect does: no paste, and its chats come back in the panel. Other apps are connected by their own agent, from the + card's message.",
        { app: { type: 'string', description: "The app's name or id, from apps.list (state 'available')." } }, ['app'], async (args) => {
          const wanted = String(args.app ?? '').trim().toLowerCase();
          const home = allNow.current.find((h) => h.state === 'available' && (h.id === wanted || h.name.toLowerCase() === wanted));
          if (!home) return fail('not_found', `No built-in app named ${String(args.app)} is waiting to be connected.`, { available: availableHomes(allNow.current).map((h) => h.name) });
          try {
            await connectHome(home.id);
          } catch (failed) {
            return fail('action_failed', failed instanceof Error ? failed.message : String(failed));
          }
          return ok({ said: `Connected ${home.name}: its chats are back in the panel.` });
        })),
    ];
    return () => { for (const off of offs) off(); };
  }, []);
  const [sectionPick, setSectionPick] = useState<{ home: string; id: string } | null>(null);
  const featureHome = homeSectionViews && homesPick && panelNode && panelOverride == null
    ? homes.find((h) => h.id === home && (h.state === 'connected' || h.state === 'reconnecting') && h.sections?.length)
    : undefined;
  const [workspacePick, setWorkspacePick] = useState<{ home: string; before: string | null; id: string } | null>(null);
  const activateWorkspace = (id: string) => {
    leavePage.current();
    setWorkspacePick({ home, before: selectedId, id });
    if (home === ORCA_HOME) onShowWorkspace?.(id);
  };
  const workspaceEntries = featureHome ? browseWorkspaces(tree?.projects ?? []) : [];
  const railWorkspace = featureHome ? (() => {
    const selected = selectedId ? allChats(tree).find((chat) => chat.sessionId === selectedId)?.workspace : undefined;
    const explicit = workspacePick?.home === home && workspacePick.before === selectedId ? workspacePick.id : null;
    const id = explicit ?? selected?.id ?? tree?.sidebar?.activeWorkspace;
    return id === selected?.id ? selected : workspaceEntries.find((entry) => entry.workspace.id === id)?.workspace;
  })() : undefined;
  const sectionView = (section: HomeSection, app = home) => {
    const sectionViews = homeSectionViews && Object.hasOwn(homeSectionViews, app) ? homeSectionViews[app] : undefined;
    if (sectionViews && Object.hasOwn(sectionViews, section.id)) return sectionViews[section.id];
    if (section.view !== WORKSPACE_TREE_VIEW && sectionViews && Object.hasOwn(sectionViews, section.view)) return sectionViews[section.view];
    return section.unavailable ? UnavailableHomeSection : undefined;
  };
  const visibleSections = featureHome?.sections?.filter((section) =>
    (section.view === WORKSPACE_TREE_VIEW || sectionView(section))
    && sectionVisible(section, railWorkspace, tree?.sidebar?.railSettings)) ?? [];
  // Each page stands where its app's bridge says it belongs, by one rule for every app (section-places.ts).
  const { top: topSections, left: globalSections, right: rightSections, settings: settingsSections, header: projectHeader, footer: projectFooter }
    = sectionPlaces(visibleSections, { settings: !!renderSettings && !!onOpenSettings });
  // What stands above the logos stands there whichever app is picked, so picking one moves no logo.
  const topPages = homeSectionViews && homesPick && panelNode && panelOverride == null
    ? homes.filter((app) => app.state === 'connected' || app.state === 'reconnecting')
      .flatMap((app) => sectionPlaces((app.sections ?? []).filter((section) => sectionView(section, app.id)), { settings: true }).top
        .map((section) => ({ app, section }))) : [];
  const paneTools = !!featureHome?.sections?.some((section) => section.placement === 'right') && !!findBlock(frame.layout, 'panes');
  const desktopTools = paneTools && !phone;
  const [rightByHome, setRightByHome] = useState<Record<string, string | null>>(() => {
    try { return JSON.parse(localStorage.getItem(RIGHT_SIDEBAR_STORAGE) ?? '{}') || {}; }
    catch { return {}; }
  });
  const rightPick = rightByHome[home] ?? null;
  const setRightPick = (choose: string | null | ((from: string | null) => string | null)) => {
    const id = typeof choose === 'function' ? choose(rightPick) : choose;
    const next = { ...rightByHome, [home]: id };
    setRightByHome(next);
    try { localStorage.setItem(RIGHT_SIDEBAR_STORAGE, JSON.stringify(next)); } catch { /* storage is optional */ }
  };
  const rightSection = desktopTools ? rightSections.find((section) => section.id === rightPick) : undefined;
  const activeSection = visibleSections.find((section) => sectionPick?.home === home && sectionPick.id === section.id
    && (!desktopTools || section.placement !== 'right') && !settingsSections.includes(section))
    ?? visibleSections.find((section) => section.view === WORKSPACE_TREE_VIEW);
  // What the rail showed before a quick action's key opened Search: Search's jump puts it back (Orca's palette closes).
  const searchReturn = useRef<{ home: string; pick: typeof sectionPick; visible: boolean } | null>(null);
  // A page opens over the chats, so the panel (and the phone's sheet over it) has no part in showing it.
  const opensAsPage = (section: HomeSection | undefined): boolean =>
    !!section && !panelOverride && !!findBlock(frame.layout, 'panes') && !!sectionView(section)?.page;
  const pageSection = opensAsPage(activeSection) ? activeSection : undefined;
  leavePage.current = () => { if (pageSection) setSectionPick(null); return !!pageSection; };
  usePageEscape(!!pageSection, () => leavePage.current());
  // Another chat on screen (a link, a command, a notice) is the person's next place too.
  const chatBefore = useRef(selectedId);
  useEffect(() => {
    if (chatBefore.current === selectedId) return;
    chatBefore.current = selectedId;
    leavePage.current();
  }, [selectedId]);
  const selectSection = (section: HomeSection) => {
    searchReturn.current = null;
    if (opensAsPage(section)) {
      setSectionPick(pageSection?.id === section.id ? null : { home, id: section.id });
      setSheet(false);
      return;
    }
    setSectionPick(panelVisible && activeSection?.id === section.id ? null : { home, id: section.id });
    setVisible(true);
    if (section.filter) setFilterAsked((times) => times + 1);
  };
  const [filterAsked, setFilterAsked] = useState(0);
  const openTerminal = (target: TerminalPaneTarget) => {
    leavePage.current();
    if (terminalHost) { setSheet(false); terminalHost.open({ ...target, workspace: target.workspace ?? railWorkspace?.id }); return; }
    const index = terminalTabs.current.findIndex(row => row.home === target.home && row.handle === target.handle);
    const known = terminalTabs.current[index];
    const focused = { ...target, workspace: railWorkspace?.id, memory: known?.memory ?? {} };
    if (known) terminalTabs.current[index] = focused;
    else terminalTabs.current = [...terminalTabs.current.slice(-63), focused];
    setTerminal(focused);
  };
  const stepTerminalTab = (step: number): boolean => {
    if (!terminal) return false;
    const available = terminalTabs.current.filter(row => row.home === terminal.home && row.workspace === terminal.workspace);
    if (available.length < 2) return false;
    const current = available.findIndex(row => row.handle === terminal.handle);
    if (current < 0) return false;
    setTerminal(available[(current + step + available.length) % available.length]);
    return true;
  };
  const lastRight = useRef<Record<string, string>>({});
  const [keyboardAction, setKeyboardAction] = useState<HomeSectionViewProps['keyboardAction']>();
  // What a section's button, its key and the command sections.toggle do (frame-commands.ts).
  const toggleSection = (id: string) => {
    // Search's key names the files search; an app without it opens its own search.
    const section = visibleSections.find((row) => row.id === id)
      ?? (id === 'workspace-search' ? visibleSections.find((row) => row.id === 'search') : undefined);
    if (!section) return;
    if (settingsSections.includes(section)) { if (phone) setSheet(false); onOpenSettings?.(sectionSettingsPage(home, section.id)); return; }
    if (desktopTools && section.placement === 'right') {
      // the tools stand beside the chats: from a page, back to them with this one open
      if (pageSection) { leavePage.current(); setRightPick(section.id); } else setRightPick((before) => (before === section.id ? null : section.id));
    }
    else selectSection(section);
  };
  const toggleTools = () => {
    if (!rightSections.length) return;
    leavePage.current();
    if (rightSection) { lastRight.current[home] = rightSection.id; setRightPick(null); }
    else setRightPick(rightSections.find((section) => section.id === lastRight.current[home])?.id ?? rightSections[0].id);
  };
  /** Search opens and runs one of its quick actions (its keys, search.quickAction); a reason when it can't now. */
  const quickAction = (actionId: QuickAction): string | null => {
    const search = visibleSections.find((row) => row.id === 'search');
    if (!search || home !== ORCA_HOME) return 'Search is not in this window.';
    if (actionId !== 'create-worktree' && !railWorkspace) return 'Pick a workspace first.';
    if (desktopTools && search.placement === 'right') setRightPick(search.id);
    else {
      if (!(sectionPick?.home === home && sectionPick.id === search.id)) {
        searchReturn.current = { home, pick: sectionPick?.home === home ? sectionPick : null, visible: panelVisible };
      }
      setSectionPick({ home, id: search.id }); setVisible(true);
    }
    const action = { id: actionId, handled: () => setKeyboardAction((before) => (before === action ? undefined : before)) };
    setKeyboardAction(action);
    return null;
  };
  // Switch between Chat UI and terminal, pressed outside a terminal (the window as data). With terminal tabs (Fire's
  // floor) the door answers: a chat shows only its own terminal. Over the window the workspace's last terminal
  // comes back. In a terminal its pane answers first (TerminalPane), and an agent's call closes the one shown.
  useScopedCommands('terminal pane', () => null, {
    'terminal.toggleChat': { description: 'Leave the terminal for the chat it was opened over (Switch between Chat UI and terminal). In panes with terminal tabs a chat shows only its own terminal; over the window the workspace’s last terminal comes back.', run: (_args, context) => {
      if (context.key && (!shortcutsEnabled || !renderSettings)) return fail('unavailable', 'Keyboard shortcuts are off.');
      if (context.key && document.querySelector('dialog[open], [aria-modal="true"], .fm-connected-settings')) return fail('unavailable', 'A window is open over the chats.');
      if (terminalHost) {
        const answer = terminalHost.toggle();
        return 'said' in answer ? ok({ said: answer.said }) : fail('unavailable', answer.reason);
      }
      if (terminal) {
        if (context.key) return fail('unavailable', 'The terminal has the key.');
        setTerminal(undefined);
        return ok({ said: 'The chat shows.' });
      }
      const recent = terminalTabs.current.findLast(row => row.home === home && row.workspace === railWorkspace?.id);
      if (!recent) return fail('unavailable', 'This workspace has no terminal open.');
      setTerminal(recent);
      return ok({ said: 'The terminal shows.' });
    } },
  }, { anywhere: true });
  const sectionProps = (section: HomeSection | undefined, at = railWorkspace, app = featureHome) => {
    const view = app && section && sectionView(section, app.id);
    return app && section && view ? {
      home: app, section, view, windowRows, workspace: at, chatId: chatOfApp(app.id, selectedId),
      homeChats: treeHome === undefined || treeHome === home ? allChats(tree) : [],
      projectName: workspaceEntries.find(({ workspace }) => workspace.id === at?.id)?.project.name,
      onOpenChat: (id: string) => {
        leavePage.current();
        setTerminal(undefined);
        if (lifecycle && closedInItsApp(tree, id)) lifecycle.reopen(id);
        else onSelect(id);
      }, onOpenSettings, onActivateWorkspace: activateWorkspace,
      onOpenTerminal: liveTerminals && findBlock(frame.layout, 'panes') ? openTerminal : undefined,
      onOpenFile: onOpenFile && ((path: string) => { leavePage.current(); setTerminal(undefined); setSheet(false); onOpenFile(path); }),
      keyboardAction: section.id === 'search' ? keyboardAction : undefined,
      onCloseSection: () => {
        if (desktopTools && section.placement === 'right') { setRightPick(null); return; }
        const back = searchReturn.current;
        searchReturn.current = null;
        if (section.id === 'search' && back?.home === home) {
          setSectionPick(back.pick);
          if (!back.visible) setVisible(false);
        } else setSectionPick(null);
      },
      ...(view.ownsHeader ? {
        refreshSectionTree: refreshTree,
        startWorkspace: tree?.start?.worktreeId,
        workspaceLocations: workspaceEntries.flatMap(({ project, workspace }) => workspace.path ? [{
          id: workspace.id, path: workspace.path, machine: workspace.machine, project: project.id,
          kind: workspace.kind ?? (workspace.id.startsWith('folder:') ? 'folder' : 'worktree'),
          projectName: project.name, workspaceName: workspace.name, branch: workspace.branch,
        }] : []),
      } : {}),
    } : null;
  };
  // The pages an app keeps in Settings, for any connected app; the picked one's read the workspace and chat on screen.
  const settingsPages: RailSettings['pages'] = (app, close) => {
    const picked = app.id === featureHome?.id;
    if (!['connected', 'reconnecting'].includes(app.state)) return [];
    const shown = (app.sections ?? []).filter((section) => sectionVisible(section, picked ? railWorkspace : undefined));
    return sectionPlaces(shown, { settings: true }).settings.flatMap((section) => {
      const drawn = sectionProps(section, picked ? railWorkspace : undefined, app);
      return drawn ? [{ ...drawn, homeChats: picked ? drawn.homeChats : [], onCloseSection: undefined, keyboardAction: undefined,
        ...(picked ? {} : { workspaceLocations: [], startWorkspace: undefined }),
        onOpenChat: (id: string) => { close(); drawn.onOpenChat(id); },
        onOpenTerminal: drawn.onOpenTerminal && ((target: TerminalPaneTarget) => { close(); drawn.onOpenTerminal?.(target); }),
        onOpenFile: drawn.onOpenFile && ((path: string) => { close(); drawn.onOpenFile?.(path); }),
        onActivateWorkspace: (id: string) => { close(); activateWorkspace(id); } }] : [];
    });
  };
  const pageView = sectionProps(pageSection);
  const leftView = pageView ? null : sectionProps(activeSection);
  const rightView = sectionProps(rightSection);
  // Orca Bots: a bot's pane has the bot's page on the right, as Orca's bot page has (bot-page/BotPagePanel.tsx).
  const pageBot = desktopTools && home === ORCA_HOME && !botPagesInGroups ? railWorkspace?.bot ?? null : null;
  const botFrame = useBotPageFrame(pageBot);
  const explorerView = pageBot ? sectionProps(rightSections.find((section) => section.id === 'explorer')) : null;
  // The bot's Files are its folder: titled with the folder's name, as Orca's explorer is, not its hidden group's ("Bots").
  const filesView = explorerView && pageBot ? { ...explorerView, projectName: pageBot.folder ?? pageBot.name } : null;
  // One of Orca's terminals as a tab (an agent's from the tree, a terminal worker's from a bot's page).
  const openAgentTerminal = liveTerminals && findBlock(frame.layout, 'panes') ? (workspace: string, handle: string, title: string) =>
    openTerminal({ home: ORCA_HOME, handle, workspace, title, binding: ORCA_TERMINAL_BINDING, canSplit: true, onStopped: () => {} })
    : undefined;
  // With workspace groups each bot's page sits in its own group (bot-page/BotGroupSurface.tsx), and reads its bot here.
  const botSurface: BotSurfaceHost | null = paneTools && home === ORCA_HOME && botPagesInGroups ? {
    home: (id) => {
      const found = botHomes(tree).find((workspace) => workspace.id === id);
      return found?.bot ? { ...found, bot: found.bot } : null;
    },
    current: selectedId,
    openChat: (id) => { leavePage.current(); setTerminal(undefined); showChats(); onSelect(id); },
    listed: (id) => allChats(tree).some((chat) => chat.sessionId === id),
    openTerminal: openAgentTerminal,
    files: (at) => {
      const view = sectionProps(rightSections.find((section) => section.id === 'explorer'), at);
      return view ? <HomeSectionBody {...view} projectName={at.bot.folder ?? at.bot.name} />
        : <p className="fm-world-note">No files here</p>;
    },
  } : null;
  const leftUsesCenter = !phone && !panelOverride && panelVisible && leftView?.view.centerDetail
    && !!findBlock(frame.layout, 'panes') && !rightView?.view.centerDetail;
  const [centerDetail, setCenterDetail] = useState<HTMLDivElement | null>(null);
  // `data-section-detail` on <main> while a section's detail fills the center (shell.css hides the chat then). Set here,
  // before paint, rather than by a `:has()` rule: such a rule made every node added anywhere in the window (a long
  // list's rows as it scrolls) recompute the window's styles, about three times the style work.
  const mainRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main || !centerDetail) return;
    const sync = () => main.toggleAttribute('data-section-detail',
      [...centerDetail.childNodes].some((node) => node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.TEXT_NODE));
    sync();
    const watch = new MutationObserver(sync);
    watch.observe(centerDetail, { childList: true });
    return () => { watch.disconnect(); main.removeAttribute('data-section-detail'); };
  }, [centerDetail]);
  const dockedView = leftView && (leftView.section === projectHeader || leftView.section === projectFooter) ? leftView : null;
  const projectButton = (placement: 'project-header' | 'project-footer') => {
    const section = placement === 'project-header' ? projectHeader : projectFooter;
    return section ? <HomeSectionButton section={section} compact active={activeSection?.id === section.id}
      onSelect={runSection} tooltipSide={placement === 'project-header' ? 'bottom' : 'top'} /> : null;
  };
  const centerSurface = leftUsesCenter && leftView?.view.centerSurface ? leftView : null;
  const rightLabel = `${featureHome?.name} workspace tools`;
  const ownRailTools = !!phonePairPlacement && allHomes.some((row) => row.id === ORCA_HOME && row.sections?.length);
  const openSettings = onSettings && (() => { setMenuOpen(false); if (phone) setSheet(false); onSettings(); });
  const openPairing = () => { setMenuOpen(false); setPhoneOpen(true); };
  const pairButton = ownRailTools ? <PhonePairRailButton onOpen={() => void runCommand('phone.pair')} open={phoneOpen} /> : null;
  /** An app's logo: its chats in the panel, or its progress card while it connects (apps.select). Clicked while it
   *  connects, the app goes first, and its chats show when it has connected with that card still open. */
  const selectApp = (id: string) => {
    const h = homes.find((row) => row.id === id);
    if (!h) return;
    if (progressState(h)) {
      connectNow(h.id);
      setAwaited(progressFor === h.id ? null : h.id);
      setProgressFor((open) => (open === h.id ? null : h.id));
      return;
    }
    if (!homesPick) return;
    setSectionPick(null);
    if (h.id !== home) setWorkspacePick(null);
    pickHome(h.id);
    setVisible(true);
  };
  const arrived = !!awaited && progressFor === awaited && homes.some((h) => h.id === awaited && h.state === 'connected');
  useEffect(() => {
    if (!arrived || !awaited) return;
    setAwaited(null);
    setProgressFor(null);
    selectApp(awaited);
  }, [arrived]); // eslint-disable-line react-hooks/exhaustive-deps -- the moment it connects, once
  // Another app's page above the logos: that app, with the page open. One function, so the rail's buttons stay memoised.
  const topPageNow = useRef<(section: HomeSection) => void>(() => {});
  topPageNow.current = (section) => {
    const app = topPages.find((row) => row.section.id === section.id && row.app.id !== home)?.app.id;
    if (!app) return;
    selectApp(app);
    setSectionPick({ home: app, id: section.id });
  };
  const openTopPage = useCallback((section: HomeSection) => topPageNow.current(section), []);
  // A window without the right strip has its pages on the left one: with the app's own top page, or under its others.
  const contextTools = !desktopTools && rightSections.length
    ? <HomeSectionRail label={rightLabel} sections={rightSections} active={activeSection} onSelect={runSection} tooltipSide="right" /> : null;
  // The parts, by the names a layout places them with (@elmo/layout's BLOCKS); the layout says where each goes.
  const rail = (
      <nav className="fm-rail" aria-label="Fire">
        {/* a layout without the panel has no panel to show or hide */}
        {panelNode ? (
        <Tooltip label={panelVisible ? 'Hide panel' : 'Show panel'} side="right">
          <button
            type="button"
            className="fm-icon"
            aria-label={panelVisible ? 'Hide panel' : 'Show panel'}
            aria-pressed={panelVisible}
            {...commandButton('layout.toggle')}
          >
            <Sidebar aria-hidden="true" focusable="false" />
          </button>
        </Tooltip>
        ) : null}
        {phonePairPlacement === 'top' ? pairButton : null}
        {topPages.map(({ app, section }) => (
          <HomeSectionRail key={`${app.id}:${section.id}`} label={`${app.name} features`} sections={[section]}
            active={app.id === home ? activeSection : undefined} tooltipSide="right"
            onSelect={app.id === home ? runSection : openTopPage} />
        ))}
        {topSections.length ? contextTools : null}
        {railLead}
        <div className="fm-rail-homes" role="group" aria-label="Homes">
          {homes.map((h) => {
            const reconnecting = h.state === 'reconnecting';
            const progress = reconnecting && !h.action ? undefined : progressState(h);
            return progress ? (
              <Tooltip key={h.id} label={`${h.name}: ${progressWords(h)}`} side="right">
                <button
                  type="button"
                  className="fm-icon fm-icon--home"
                  aria-label={`${h.name}: ${h.state}`}
                  aria-pressed={homesPick ? h.id === home : undefined}
                  aria-haspopup="dialog"
                  aria-expanded={progressFor === h.id}
                  data-home={h.id}
                  data-progress={progress}
                  data-progress-trigger=""
                  data-menu-trigger=""
                  {...commandButton('apps.select', { app: h.id })}
                  {...FINGER_HOLD} onContextMenu={openMenu(h)}
                >
                  <AgentIcon agent={h.agent} size={18} />
                </button>
              </Tooltip>
            ) : (
              <Tooltip key={h.id} label={reconnecting ? 'Reconnecting to Orca…' : h.name} side="right">
                <button
                  type="button"
                  className="fm-icon fm-icon--home"
                  aria-label={`${h.name}'s chats`}
                  aria-pressed={homesPick ? h.id === home : undefined}
                  data-home={h.id}
                  data-progress={reconnecting ? 'busy' : undefined}
                  data-menu-trigger=""
                  {...FINGER_HOLD} onContextMenu={openMenu(h)}
                  {...(homesPick ? commandButton('apps.select', { app: h.id }) : {})}
                >
                  <AgentIcon agent={h.agent} size={18} />
                  {homesPick && h.id === home && needs ? <span className="fm-icon-badge" aria-label={`${needs} ${needs === 1 ? 'needs' : 'need'} you`} />
                    : notificationHomes?.has(h.id) ? <span className="fm-icon-badge" role="img" aria-label="Unread notifications" /> : null}
                </button>
              </Tooltip>
            );
          })}
          {available.length ? (
            <Tooltip label={'Connect an agent'} side="right">
              <button
                type="button"
                className="fm-icon"
                aria-label="Connect an agent"
                aria-haspopup="dialog"
                aria-expanded={connectOpen}
                data-connect-trigger=""
                {...commandButton('apps.add')}
              >
                <Plus aria-hidden="true" focusable="false" />
              </button>
            </Tooltip>
          ) : null}
          {railTools}
          {openSettings ? (
            <Tooltip label="Settings" side="right">
              <button type="button" className="fm-icon" aria-label="Settings"
                aria-haspopup="dialog" data-command="app.settings"
                onClick={() => {
                  setMenuOpen(false); if (phone) setSheet(false);
                  // Fire's Settings window registers app.settings; a door without it opens its own.
                  const answer = runCommandNow('app.settings');
                  if (!(answer instanceof Promise) && answer.code === 'action_unavailable') onSettings?.();
                }}>
                <Gear aria-hidden="true" focusable="false" />
              </button>
            </Tooltip>
          ) : null}
        </div>
        {/* The picked app's own pages come under the logos and scroll there: nothing an app declares moves a logo. */}
        {featureHome && globalSections.length ? (
          <HomeSectionRail label={`${featureHome.name} features`} sections={globalSections} active={activeSection}
            onSelect={runSection} tooltipSide="right" />
        ) : null}
        {topSections.length ? null : contextTools}
        {connectOpen && available.length ? (
          <ConnectCard available={available} onClose={() => setConnectOpen(false)} />
        ) : null}
        {progressHome ? <HomeProgressCard home={progressHome} onClose={() => setProgressFor(null)} /> : null}
        {menuHome ? <HomeMenu key={`${menuHome.id}:${menuError ?? ''}`} home={menuHome} top={menuTop} error={menuError}
          onClose={() => { setMenuFor(null); setMenuError(undefined); }} onDisconnect={disconnectFromMenu}
          onShowProgress={() => { setProgressFor(menuHome.id); setMenuFor(null); }} /> : null}
        <span className="fm-rail-spacer" />
        {/* A newer release is ready: one click applies it (update-link.ts). */}
        <UpdateLink />
        {/* What stays in Orca (settings, projects, sign-in) opens Orca at the right spot. */}
        {orcaConnected && !ownRailTools ? <OrcaMenu /> : null}
        {phonePairPlacement === 'bottom' ? pairButton : null}
        <Tooltip label={'Appearance'} side="right">
          <button
            type="button"
            className="fm-icon"
            aria-label="Appearance"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            ref={appearanceTrigger}
            data-appearance-trigger=""
            {...commandButton('appearance.menu')}
          >
            <CircleHalf aria-hidden="true" focusable="false" />
          </button>
        </Tooltip>
        {menuOpen ? <AppearanceMenu trigger={appearanceTrigger} onClose={() => setMenuOpen(false)} onPairPhone={ownRailTools ? undefined : openPairing}
          onSettings={ownRailTools ? undefined : openSettings} /> : null}
        {phoneOpen ? <PhonePairWindow onClose={() => setPhoneOpen(false)} /> : null}
      </nav>
  );
  const parts: Parts = {
    // its column: --fm-rail-track (shell.css), the rail's width; on a phone none, the rail lives in the sheet
    rail: { own: (slot) => (slot.axis === 'row' ? 'var(--fm-rail-track)' : null), render: () => rail },
    panel: {
      // a held sash writes its size on this grid alone (panel-width.ts)
      track: (slot, fallback) => slot.axis === 'row' ? 'var(--fm-panel-width-held, var(--fm-panel-track))'
        : slot.axis === 'column' ? `var(--fm-panel-height-held, var(--fm-panel-height-track, ${fallback}))` : null,
      own: () => 'minmax(0, 1fr)',
      sash: ({ axis, side, scale, style }) => {
        const size = axis === 'row' ? 'panel-width' : 'panel-height';
        return <PanelSash axis={axis} side={side} size={size} style={style} {...panelSize.sash(size, axis, side, scale)} />;
      },
      render: () => (
      panelOverride ?? (leftView && !dockedView && !centerSurface ? (
        <HomeSectionHost key={`${home}:${leftView.section.id}:${railWorkspace?.id ?? ''}`} {...leftView} centerDetail={leftUsesCenter ? centerDetail : undefined} />
      ) : <BotOpenContext.Provider value={openBot}><LeavePageContext.Provider value={leaveOpenPage}><OrcaPanel tree={tree} error={treeError} selectedId={selectedId} onSelect={select}
        deleteWorkspaces={!!renderSettings && home === ORCA_HOME}
        filterAsked={activeSection?.filter ? filterAsked : 0}
        onOpenInWorkspace={onOpenInWorkspace}
        onOpenAgentTerminal={openAgentTerminal}
        orcaOrder={orcaOrganizer && sidebarOrganizer === 'orca' && home === ORCA_HOME}
        projectNavigation={projectHeader || projectFooter ? {
          navigator: workspaceNavigator?.home === featureHome?.id ? workspaceNavigator : undefined,
          header: projectButton('project-header'), footer: projectButton('project-footer'),
          // Orca's SidebarNav: what the rail carries above the logos, listed at the top of the list too, as Orca's sidebar lists it.
          nav: featureHome ? { sections: topSections, active: activeSection?.id ?? null, onSelect: runSection } : undefined,
          activityOpen: dockedView?.section.id === 'activity',
          view: dockedView && !centerSurface ? <HomeSectionBody key={dockedView.section.id} {...dockedView}
            centerDetail={leftUsesCenter ? centerDetail : undefined} /> : undefined,
        } : undefined}
        workspacePanel={refreshTree && tree?.sidebar ? {
          refresh: refreshTree, visible: panelVisible, setVisible, duplicatePins,
          preferences, externalVisibility, updatePrefs: updateWorkspacePrefs, onWorkspaceActivated: featureHome ? activateWorkspace : undefined,
        } : undefined}
        empty={loaded && !allHomes.some((h) => ['connected', 'reconnecting', 'starting', 'waiting', 'unreachable'].includes(h.state))} available={available}
        stuck={allHomes.find((h) => h.id === home && (['unreachable', 'waiting', 'not connected'].includes(h.state) || (h.state === 'starting' && !!h.cause)))}
        centerSurface={centerSurface && centerDetail
          ? <HomeSectionBody key={centerSurface.section.id} {...centerSurface} centerDetail={centerDetail} /> : null} /></LeavePageContext.Provider></BotOpenContext.Provider>)
      ),
    },
    panes: {
      render: () => (
        <>
          {phone ? (
            <button
              type="button"
              className="fm-icon fm-phone-sheet-button"
              aria-label="Show panel"
              title="Show panel"
              aria-expanded={sheet}
              {...commandButton('layout.show')}
            >
              <Sidebar aria-hidden="true" focusable="false" />
            </button>
          ) : null}
          <main className="fm-main" ref={mainRef} data-terminal-open={terminal ? '' : undefined} data-section-page={pageView ? '' : undefined}
            data-tools-rail={desktopTools ? '' : undefined}>
            {pageView && <HomeSectionPage key={`${home}:${pageView.section.id}`} {...pageView} page />}
            <BotSurfaceContext.Provider value={botSurface}>{children}</BotSurfaceContext.Provider>
            {(rightView?.view.centerDetail || leftUsesCenter) && <div className="fm-section-detail" ref={setCenterDetail} />}
            {terminal && <div className="fm-section-detail fm-terminal-slot">
              <Suspense fallback={<p role="status">Opening terminal…</p>}>
                <TerminalPane key={JSON.stringify([terminal.home, terminal.handle])} target={{ ...terminal, onStopped: handle => {
                  const layout = terminal.memory?.layout;
                  if (layout?.handles.every(pane => layout.stopped.includes(pane))) {
                    terminalTabs.current = terminalTabs.current.filter(row => row !== terminal);
                  }
                  terminal.onStopped(handle);
                }}}
                  stepTab={stepTerminalTab}
                  dismiss={() => {
                    const index = terminalTabs.current.findIndex(row => row.home === terminal.home && row.handle === terminal.handle);
                    if (index >= 0) terminalTabs.current.push(...terminalTabs.current.splice(index, 1));
                    setTerminal(undefined);
                    terminal.trigger?.focus();
                  }} />
              </Suspense>
            </div>}
            {desktopTools && pageBot ? <>
              {botFrame.open ? <SidePanel open sash={panelSize.sash} data-bot-page="">
                <BotFolderContext.Provider value={railWorkspace ? { workspace: railWorkspace.id,
                  path: railWorkspace.path ?? railWorkspace.location?.path ?? null, openTerminal: openAgentTerminal } : null}>
                  <BotPageFrameBody key={pageBot.id} bot={pageBot} revision={railWorkspace} tab={botFrame.tab} onTab={botFrame.pick}
                    onClose={botFrame.close} current={selectedId}
                    onOpenChat={(id) => { setTerminal(undefined); onSelect(id); }}
                    listed={(id) => allChats(tree).some((chat) => chat.sessionId === id)}
                    files={filesView ? <HomeSectionBody {...filesView} /> : <p className="fm-world-note">No files here</p>} />
                </BotFolderContext.Provider>
              </SidePanel> : null}
              <nav className="fm-context-rail" aria-label="Workspace sidebar">
                <BotPageRail bot={pageBot} open={botFrame.open} tab={botFrame.tab} onToggle={botFrame.toggle} />
                {contextRailFoot}
              </nav>
            </> : desktopTools ? <>
              {rightView ? <SidePanel open sash={panelSize.sash}>
                <HomeSectionHost key={`${rightView.section.id}:${railWorkspace?.id ?? ''}`} contextual {...rightView}
                  centerDetail={rightView.view.centerDetail ? centerDetail : undefined} />
              </SidePanel> : null}
              <nav className="fm-context-rail" aria-label="Workspace sidebar">
                <HomeSectionRail label={rightLabel} sections={rightSections} active={rightSection} tooltipSide="left"
                  onSelect={runSection} />
                {contextRailFoot}
              </nav>
            </> : null}
          </main>
          {phone ? phoneSheet.scrim : null}
        </>
      ),
    },
    usage: {
      own: () => 'auto',
      render: () => (
      /* Orca's usage meter in Orca's place: a thin strip across the very bottom of the window. */
      <footer className="fm-usage-strip" aria-label="Status">
        {statusIndicators?.usage !== false && <UsageMeter short={phone}
          onUsageDetails={onOpenSettings && (() => onOpenSettings('Stats & Usage'))} sessionId={tree?.live && allChats(tree).some(chat =>
            chat.sessionId === selectedId && chat.selectable && chat.agent === 'codex') ? selectedId ?? undefined : undefined} />}
        {!phone && statusIndicators?.host && railWorkspace && <span className="fm-status-note" aria-label="Execution Host">
          {railWorkspace.machine || 'Local'}
        </span>}
        {!phone && statusIndicators?.ssh && railWorkspace?.railSsh && <span className="fm-status-note">SSH</span>}
        {!phone && statusIndicators?.ports && (() => {
          const ports = visibleSections.find(section => section.id === 'ports');
          return ports && <button type="button" className="fm-status-note fm-overlay-control" onClick={() => {
            if (desktopTools && ports.placement === 'right') setRightPick(ports.id);
            else selectSection(ports);
          }}>Ports</button>;
        })()}
        {!phone && statusIndicators?.attention && needs > 0 && <span className="fm-status-note" role="status">
          {needs === 1 ? '1 agent needs attention' : `${needs} agents need attention`}
        </span>}
        {statusItems}
        {!phone && statusIndicators?.resources !== false && <ModelsMeter />}
      </footer>
      ),
    },
  };
  if (blocks) for (const [name, part] of Object.entries(blocks)) if (part && !parts[name]) parts[name] = part;
  const panelAt = panelNode ? placeOf(frame.layout, 'panel', parts) : null;
  // The frame's commands (frame-commands.ts): the buttons below, the keys above and an agent run the same ones.
  const host: FrameHost = {
    label: 'Fire',
    keys: shortcutsEnabled && !!renderSettings,
    panelId: panelNode?.id ?? null,
    panelShown: panelVisible,
    showPanel: setVisible,
    panelAxis: panelAt?.axis === 'column' ? 'column' : 'row',
    size: panelSize.size,
    resize: panelSize.commit,
    tools: !!desktopTools,
    sections: visibleSections.map((section) => ({ id: section.id, label: section.label,
      side: settingsSections.includes(section) ? 'settings' as const
        : desktopTools && section.placement === 'right' ? 'right' as const : 'panel' as const })),
    openSection: activeSection && activeSection.view !== WORKSPACE_TREE_VIEW ? activeSection.id : null,
    openTool: rightSection?.id ?? null,
    sectionState: () => ({ sectionPick, rightPick, visible: panelVisible }),
    restoreSections: (state) => {
      const was = state as { sectionPick: typeof sectionPick; rightPick: string | null; visible: boolean };
      setSectionPick(was.sectionPick);
      setRightPick(was.rightPick);
      setVisible(was.visible);
    },
    toggleSection,
    toggleTools,
    quickAction,
    apps: homes.map((h) => ({ id: h.id, name: h.name, state: h.state, connecting: !!progressState(h) })),
    app: home,
    selectApp: (id) => {
      const h = homes.find((row) => row.id === id);
      if (h && !progressState(h) && !homesPick) throw new Error('This window shows one app; there is no app to pick.');
      selectApp(id);
    },
    appState: () => ({ home, sectionPick, workspacePick, visible: panelVisible, progressFor }),
    restoreApp: (state) => {
      const was = state as { home: string; sectionPick: typeof sectionPick; workspacePick: typeof workspacePick; visible: boolean; progressFor: string | null };
      if (was.home !== pickedHome()) pickHome(was.home);
      setSectionPick(was.sectionPick);
      setWorkspacePick(was.workspacePick);
      setVisible(was.visible);
      setProgressFor(was.progressFor);
    },
    connectCard: connectOpen,
    setConnectCard: setConnectOpen,
    appearanceMenu: menuOpen,
    setAppearanceMenu: setMenuOpen,
    openPairing,
  };
  const hostRef = useRef(host);
  hostRef.current = host;
  useEffect(() => {
    const offs = frameCommands(() => hostRef.current).map((command) => surfaceActions.register(command));
    offs.push(provideView('window', () => frameView(hostRef.current)));
    return () => { for (const off of offs) off(); };
  }, []);
  // Fire can configure its Orca sidebar before a project or even a connection exists.
  const workspacePreferences = {
    duplicatePins, setDuplicatePins,
    ...(orcaOrganizer ? { organizer: sidebarOrganizer, setOrganizer: setSidebarOrganizer } : {}),
  };
  const settings = home === ORCA_HOME && tree?.sidebar && refreshTree ? {
    ...workspacePreferences,
    projects: tree.projects.filter((project) => !!project.repo),
    workspace: railWorkspace?.id,
    selectedRepo: workspaceEntries.find(entry => entry.workspace.id === railWorkspace?.id)?.project.repo ?? undefined,
    renameProject: async (repo: string, name: string) => {
      try {
        await workspaceCommand({ action: 'project', repo, name });
        await refreshTree();
        return true;
      } catch (error) {
        if (error instanceof Error) lifecycle?.notify?.(error.message);
        return false;
      }
    },
  } : undefined;
  const usual = panelNode?.size && 'px' in panelNode.size ? `${panelNode.size.px}px` : undefined;
  const sizingStyle = {
    ...panelSize.style,
    '--fm-panel-usual': panelAt?.axis === 'column' ? undefined : usual,
    '--fm-panel-min': panelNode?.min === undefined ? undefined : `${panelNode.min}px`,
    '--fm-panel-max': panelNode?.max === undefined ? undefined : `${panelNode.max}px`,
  } as CSSProperties;
  return (<>
    <LayoutView layout={frame.layout} parts={parts} rootRef={shell}
      root={{
        className: 'fm-shell',
        'data-panel': panel,
        'data-layout': frame.name,
        'data-panel-side': panelAt?.side ?? 'start',
        'data-panel-axis': panelAt?.axis ?? 'row',
        'data-tools-open': (pageBot ? botFrame.open : rightView) ? '' : undefined,
        'data-own-panel': panelOverride == null ? undefined : '',
        ...(phone ? phoneSheet.root : {}),
        style: sizingStyle,
      }} />
    {renderSettings?.(settings, { workspacePreferences, homes: [...connectedHomes(homes), ...allHomes.filter((h) => h.settingsOnly)], refresh: refreshHomes, pages: settingsPages })}
  </>);
});

export type RailSettings = {
  homes: readonly Home[];
  refresh: () => Promise<void>;
  /** The pages an app keeps in Settings (`placement: 'settings'`), with what draws each; `close` puts Settings away when one
   *  opens a chat, a workspace or a terminal. */
  pages?: (app: Home, close: () => void) => readonly SectionHostProps[];
  workspacePreferences?: Pick<WorkspaceSettings, 'duplicatePins' | 'setDuplicatePins' | 'organizer' | 'setOrganizer'>;
};
