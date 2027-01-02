// Fire host file. The conversation surface the user uses daily, put together
// from Fire's own JSX:
//   - the body:   from Saint Elmo Systems, the FloorView, with the roster (mobile agent bar, session rail,
//                 resize handle), rooms, agent creation, workspace-request and operator-ask
//                 branches deleted. Kept verbatim: the consent WidgetDock,
//                 the conversation transcript (Fire's binding and pane with Orca's row kinds:
//                 OrcaConversationTranscript.tsx), TurnLifecycleRow, the attention row, the control-dock
//                 WidgetDock with AgentConversationComposer, and the empty state (Fire's 'Select an agent.'; here the welcome, welcome.tsx).
//                 One addition: the attention row is also drawn above the empty state, so a
//                 refused chat or an unreachable companion is said before any chat is chosen.
//                 The FloorView root's surface-control ref (useSurfaceControlActions, Fire's
//                 agent-driven UI bridge) is not lifted.
//   - the window: the frame is CompanionShell (rail | Orca panel |
//                 this floor, edge to edge) instead of SwitchBoard's WorkspaceFrame + TopBar.
//                 The top bar's chat picker became the panel, its light/dark toggle the rail's
//                 appearance menu, and its Fire mark the panel's head.
//   - split panes: the transcript area holds Orca's split panes
//                 (packages/transcript/src/orca, ported from Orca's tab groups). Each pane has Orca's 32 px tab
//                 strip, which replaces AgentMetaBar. The focused pane's active chat is the one voice
//                 and typing go to: it shows the VM's live transcript and consent card, and only a
//                 deliberate click on a tab, a strip or a sidebar row changes it. Every other pane
//                 shows its chat through the read-only watch feed (useChatWatch). The active pane
//                 alone holds Fire's TurnLifecycleRow, attention row and control dock (unchanged
//                 components, Fire's narrow layout in a narrow pane through the dock's own container
//                 queries); other panes have none. A click anywhere in a pane makes it active.
//   - The focused pane's strip carries Orca's "Hand Off to Another
//                 Agent" button before the gear (orca/components/native-chat/pane/actions/HandOffButton);
//                 a started hand-off lists the new chat, then opens it in the focused pane.
//   - closing (chat-lifecycle): a pane tab's (x) closes the chat in Orca too, asking
//                 first in one line when it is busy; reopened and new chats open in the focused pane.
//   - the navigator (ChatNavigator.tsx): each pane's transcript area carries Orca's message
//                 rail (a tick per user message, hover preview, jump; older history paged in on demand).
//   - fire, a single chat: the conversation pieces (the VM hook, LivePane, WatchedPane, ActiveFoot,
//                 AttentionRow) moved, as they were, to @elmo/composer-voice/ChatFloor, so every door draws a chat
//                 with the same code; each pane's body here is its ChatFloorPane. This file keeps Fire's frame.
//   - attachments: a drop of files on an unfocused pane focuses it first, through the same
//                 activateTab a click on the pane makes (ChatFloorPane's `onFocus`).
//   - Each pane's strip has Orca's "+" after its tabs (chat-lifecycle's TabBarNewChat): a
//                 menu of the workspace's agents that starts a chat in the workspace of the pane's active chat and
//                 opens it in that pane; ⌘⌥T does it for the focused pane with the default agent (Orca's tab.newAgent).
//   - files: a file opens as a tab beside the chat whose words name it
//                 (split-model's openFileBeside: Orca's placement, focus kept), from that chat's pane (FileOpenContext,
//                 which links, tool runs and file cards ask). A pane whose active tab is a file shows Orca's viewer
//                 (@elmo/files' FileViewer) and nothing of Fire's foot; its ✕ closes it (Orca's "Close"), its right-click is
//                 Orca's file tab menu. Voice never follows a file: the lane stays on the focused pane's newest chat tab
//                 (connectedTab), and a file pane is neither focused nor dimmed.
//                 On a phone, which shows one pane, the file opens in that pane and is the pane in view (setOnePane,
//                 PaneInViewContext); its ✕ gives the chat back.
//   - FireSurface, inside the lifecycle provider, gives an
//                 agent what this page offers (the lifted window controls walk and Fire's essentials), through the
//                 engine's relay (/api/surface). The coordinator relationship: the crew (Orca's records, then the
//                 user's words) is read on the tree's beat and given to the panel, which nests workers under coordinators.
//   - per-app memory: the panes are the picked rail app's own snapshot (split-store); switching apps
//                 restores that app's tabs and focus, so the voice follows its focused chat; the prune waits for its tree.
//   - the first run: @elmo/first-run's four panes over the window, opened by
//                 themselves on a fresh Fire, from the rail's setup button (beside the "+"), Voice settings' "Run setup
//                 again" or ?first-run. Its last pane hands over to the agent's own new chat: the app is picked on the rail
//                 and the chat opens in the focused pane once that app's tree lists it, so the voice is on it.
//   - a chat's state in a pane that isn't selected: a pane tab carries the panel row's own
//                 marks, the state dot and Fire's unheard dot unless the voice is on that chat (PaneTabMarks; Orca's tab
//                 has its unread bell there). The pane's queue, approval and errors: ChatFloor's watched pane.
//   - Fire's black "Working" row is not here. A chat at work says so where it is drawn, in any
//                 pane, selected or not: its tab's agent mark breathes and the pane's transcript breathes along its bottom
//                 edge in the accent (TabGroupPanel's `working`, orca-theme.css). The voice's chat follows the lane's own
//                 working fact, the one that row showed, so the sign comes at once; every other chat its listed state.
//   - terminals: a terminal is a tab in a pane (terminal-tabs.tsx), opened from the "+" menu's New Terminal,
//                 ⌘T or Search, in the focused pane and its workspace; the layout stays as it was. Search's terminal rows
//                 and a terminal of any app's page open there too (CompanionShell's terminalHost), and Search closes after, as after its other jumps.
//   - the window from a file: the frame's arrangement is a layout, Fire's own being
//                 @elmo/layout's layouts/fire.json, drawn pixel for pixel as before. A personal layout (a file in the
//                 Fire folder, made by layout.clone) may put the parts elsewhere; a broken one keeps the last good
//                 and says why in the notice line (FrameNotices); ctrl-alt-shift-escape always brings Fire's back.
//   - any door: the window lives in @elmo/fire-floor, and a door that shows Fire's chats beside its own
//                 parts mounts this same component (`door`: its name, layouts, blocks and commands) instead of a copy, so
//                 its chats are Fire's floor whole and change as Fire's do. Fire's own door is FIRE_DOOR.
'use client';

import { lazy, memo, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import workspaceNavigator from '../../../packages/saint-elmo-contract/world/homes/orca/workspaces.json';
import type { WorkspaceNavigatorDescription } from '@elmo/side-pane/WorkspaceNavigatorAction';
import { ActiveFoot, AttentionRow, ChatFloorPane, type FloorViewModel } from '@elmo/composer-voice/ChatFloor';
import { FloorVMHost, useFloorVMSelector, useFloorVMValue } from '@elmo/composer-voice/floor-vm-store';
import { useSteady } from '@elmo/ui/steady';
import { steadyChats } from './steady-chats';
import { LiveRestartOffer } from '@elmo/composer-voice/LiveChatControls';
import { useSelectedDraft } from '@elmo/composer-voice/draft-store';
import { FireSettings } from './appearance/FireSettings';
import { OpenInContext, type OpenInRequest } from './appearance/open-in-api';
import { canRequestNotifications, notificationTree, useNotifications } from './notifications/useNotifications';
import { SetupNotificationPermission } from './notifications/SetupNotificationPermission';
import { OrcaChatHistoryNotice } from './notifications/OrcaChatHistoryNotice';
import { deliveries, notificationsEnabled } from './notifications/rules';
import { CompanionShell } from '@elmo/side-pane/CompanionShell';
import { HOME_SECTION_VIEWS } from './orca-rail-views';
import { ExplorerContext, type ExplorerClipboard, type ExplorerOpen } from './explorer-context';
import { browseWorkspaces } from '@elmo/side-pane/workspace-sidebar';
import { useHideOtherDeviceWorkspaces, useSidebarPreferences, useWorkspaceVisibility } from '@elmo/side-pane/workspace-preferences';
import { notificationLocations } from './notifications/locations';
import { usePressedNotification } from './notifications/phone-link';
import { TO_CHAT } from '@elmo/side-pane/phone-sheet';
import { MESSAGE_SENT } from '@elmo/side-pane/update-link';
import { TERMINAL_OPEN_FILE_EVENT, type TerminalOpenFile } from '@elmo/side-pane/terminal-open-file';
import { TERMINAL_AGENT_SESSION_EVENT, type TerminalAgentSessionRequest } from '@elmo/side-pane/terminal-agent-session';
import { appendNativeChatQuote } from '@elmo/orca-terminal/generated/terminal';
import { orcaChatEndpoint } from '@/viewmodels/useSwitchBoardVM';
import { sessionScopeKey } from '@/lib/sessions/session-scope';
import { invokeViewCommand } from '@elmo/side-pane/view-command';
import { startChat } from '@elmo/orca-client/chat-lifecycle-api';
import { startClaudeCodeThemeSync } from '@elmo/side-pane/claude-theme-sync';
import { useOrcaTree } from '@elmo/orca-client/useOrcaTree';
import { OrcaLiveContext, liveTree, useOrcaLive } from '@elmo/orca-client/orca-live';
import { allChats, allHelperChats, allHiddenChats, type PlacedChat, type TreeWorkspace } from '@elmo/orca-client/orca-tree';
import { writeLastChat } from '@elmo/side-pane/last-chat';
import { useLaneFollowsPane } from './lane-follows-pane';
import { useOpening } from './opening';
import { openTabOf, useOpenedFiles } from './opened-files';
import { botOpener } from './open-bot';
import { layoutOfGroup, setBotLookup, setClaimLookup, setOnePane, setWorkspaceLookup, useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { MAIN_GROUP, claimIn, groupKeys, workspaceIn, type GroupClaim } from '@elmo/transcript/orca/store/window-groups';
import { workspaceKeyOf } from '@elmo/orca-windows/generated/windows';
import { GroupWorkspacesContext, OpenBesideContext, type BesideTarget, type GroupWorkspaces } from '@elmo/side-pane/open-beside';
import { BotGroupPageToggle, BotGroupSurface, BotItemLinkScope } from '@elmo/side-pane/bot-page/BotGroupSurface';
import { PanesInView, WindowGroupFrame } from './window-group-frame';
import { useGroupDrag } from './window-group-drag';
import { botFacts, botHomes, botOfChat, setBotRegistry } from '@elmo/orca-client/bot-space-facts';
import { writeBot } from '@elmo/orca-client/bot-settings';
import { reopenChat } from '@elmo/orca-client/chat-lifecycle-api';
import { agentTabId, connectedTab, emptyFloor, groupOfTab, fileTabId, isAgentTab, isBrowserTab, chatOfBrowserTab, isChatTab, isFileTab, isTerminalTab, leafIds, parseFileTab, type SplitState } from '@elmo/transcript/orca/store/split-model';
import { liveHandles, rememberTerminalTab, terminalTabFacts, useTerminalTabsFacts } from '@elmo/side-pane/terminal-tabs';
import type { TerminalHost } from '@elmo/side-pane/CompanionShell';
import { usePhone } from '@elmo/side-pane/phone';
import { BrowserTabBody, browserPaneTab, openBrowserTab, openedByHand, openInBrowser, paneOfChat, useAgentsBrowserTabs, useBrowserTitles } from './browser/browser-tabs';
import type { Pointed } from './browser/pointed';
import { nativeChatAttachFailedNotice } from '@elmo/composer-voice/orca/components/native-chat/attachments/intake/native-chat-attachment-notices';
import { openNewTerminal, TerminalTabBody, terminalPaneTab, useNewTerminalCommand, type TerminalPlace } from './terminal-tabs';
import { agentView, flipAgentView, forkSourceOf, setAgentView, TerminalAgentBody, useAgentView } from './terminal-agents';
import { TerminalAgentDock } from './terminal-voice';
import { FileOpenContext, type FileOpener } from '@elmo/transcript/file-open-context';
import { PageOpenContext } from '@elmo/transcript/page-open-context';
import { File as FileGlyph } from '@phosphor-icons/react';
import { usePrimarySelectionPaste } from '@elmo/ui/primary-selection';
import { FilePicker } from '@elmo/files/FilePicker';
import { FileMentions, fileReference } from '@elmo/files/FileMentions';
import { EditorPreferences, useEditorSettings } from '@elmo/files/editor-settings';
import { rememberFile, type FileMatch } from '@elmo/files/file-search';
import { isFileProblem, statFile, workspaceFileOwner, workspaceOfFileOwner } from '@elmo/files/files-api';
import { FileTabMenu, type FileTabMenuRequest } from '@elmo/files/FileTabMenu';
import { TabGroupSplitNodeTree, type LeafEdges } from '@elmo/transcript/orca/components/tab-group/TabGroupSplitNodeTree';
import { PaneInViewContext, RowEndContext } from '@elmo/transcript/orca/components/tab-group/TabGroupPanel';
import { ChatTabGroup, chatPaneTab } from '@elmo/composer-voice/ChatTabGroup';
import { paneNewChatTarget, useNewChatShortcut } from '@elmo/chat-lifecycle/orca/components/tab-bar/TabBarNewChat';
import type { NewChatTarget } from '@elmo/chat-lifecycle/NewChatDialog';
import { ChatLifecycleProvider, useChatLifecycle } from '@elmo/chat-lifecycle/ChatLifecycle';
import { deselectChat, useEngineStartedAgain } from '@elmo/orca-client/companion-api';
import { voiceAfterHide } from '@elmo/chat-lifecycle/voice-after-hide';
import { carriedOnTo, carryOnStep } from '@elmo/chat-lifecycle/carry-on';
import { WorkspaceTabDragLayer } from '@elmo/transcript/orca/components/tab-group/WorkspaceTabDragLayer';
import type { PaneTab } from '@elmo/transcript/orca/components/tab-bar/SortableTab';
import '@elmo/transcript/orca/orca-theme.css';
import './appearance/settings.css'; // a section's page wears Settings' parts
import '@elmo/side-pane/section-page.css';
import { FireSurface, type FireSnap } from './FireSurface';
import type { DoorKit } from '@elmo/surface/door-actions';
import type { SurfaceAction } from '@elmo/surface/actions';
import { newSurfaceTabId } from '@elmo/surface/bridge';
import { paneCensus } from './pane-census';
import { chatWorking, laneBusy as busyLane } from '@elmo/composer-voice/chat-working';
import { CrewContext, mergeLiveCrew, useCrewPoll } from '@elmo/orca-client/crew';
import { appNameOf, appsOnScreen, ORCA_HOME, pickHome, useAppOfChat, usePickedHome } from '@elmo/orca-client/homes';
import { useKeptPanes } from '@elmo/orca-client/older-chats';
import { useTreeScope } from '@elmo/orca-client/tree-scope';
import { ScopeEmpty, useScopeAdmits } from './scope-empty';
import { useMeetsApp, Welcome } from './welcome';
import { homeOfId, offers, useOffers } from '@elmo/orca-client/offers';
import { useFireSetup } from '@elmo/composer-voice/FireSetup';
import { SetupRailButton } from '@elmo/first-run/SetupRailButton';
import { useSetupOpen } from '@elmo/first-run/setup-store';
import { layoutStore, type LayoutStore } from '@elmo/layout/store';
import { useShownLayout } from '@elmo/layout/actions';
import { shortcutPlatform, shortcutsEnabled } from '@elmo/ui/shortcuts';
import { closePaneTab, useChatTabShortcuts } from './chat-tab-shortcuts';
import { AgentDashboardShortcut } from './appearance/AgentDashboard';
import { FloatingWorkspace } from './appearance/FloatingWorkspace';
import { useWindowPreferences, windowCall, windowCapability } from './appearance/window-preferences';
import { useFloorCommands, type FloorHost } from './floor-commands';
import { runCommand } from '@elmo/surface/commands';
import { useKeyCommands } from '@elmo/surface/keys';
import { useCrewDraft } from './crew-draft';
import { continuityRecord, installContinuity } from './continuity';
import { activateChatTab } from '@elmo/orca-client/live-chat-controls';
import type { LiveTabControls } from '@elmo/chat-lifecycle/LiveChatActions';

/** The window from a file: Fire's own layout is layouts/fire.json (@elmo/layout); the person's
 *  and their agents' own are files in the Fire folder. The fixed key, ctrl-alt-shift-escape, brings Fire's back. */
const fireLayouts = () => layoutStore('fire', 'fire', 'Fire');

/** The door that draws this window: its name and its name in a sentence (for agents, as the engine knows the door), its
 *  layouts, and what it adds to Fire's: its own blocks (by the names its layout places them with) and its own commands
 *  for agents (made with the door kit, beside the panes' own). Fire's is FIRE_DOOR. A door that shows Fire's chats
 *  beside its own parts mounts this same component with its own, so its chats are Fire's floor, whole. */
export type FloorDoor = {
  name: string;
  label: string;
  layouts: () => LayoutStore;
  blocks?: ComponentProps<typeof CompanionShell>['blocks'];
  own?: (kit: DoorKit<FireSnap>) => readonly SurfaceAction[];
  /** The door's brief for its agents, read at each discover (the surface's setBrief). */
  brief?: () => string;
  /** A door that shows only its own folder's chats (it sets that folder with @elmo/orca-client/tree-scope): the lane's
   *  one line while that folder holds no chat, with New chat beside it. Fire's door has none. */
  empty?: string;
};
export const FIRE_DOOR: FloorDoor = { name: 'fire', label: 'Fire', layouts: fireLayouts };

type ChatsById = ReadonlyMap<string, PlacedChat>;
/** The viewers load only when a file tab shows (Monaco and pdf.js further still, by kind), so Fire's first paint and
 *  voice code don't grow. */
const FileViewer = lazy(() => import('@elmo/files/FileViewer').then((module) => ({ default: module.FileViewer })));
/** A file tab's glyph: Orca's type icon (Phosphor's per-type glyphs, loaded with it), a plain file until then. */
const FileTypeIcon = lazy(() => import('@elmo/files/orca/components/FileTypeIcon').then((module) => ({ default: module.FileTypeIcon })));
const OpenInLauncher = lazy(() => import('./appearance/OpenInLauncher'));

export function CompanionFloor({ door = FIRE_DOOR }: { door?: FloorDoor } = {}) {
  // Every key in the window runs a command from the one list (@elmo/surface/keys; the rows: fire-shortcuts.json).
  useKeyCommands('window');
  // Match Claude Code to the terminal theme (Orca's desktop sync; the engine answers on this machine's window only).
  useEffect(() => startClaudeCodeThemeSync(shortcutPlatform()), []);
  // Setup's mount is shared with the doors that draw Fire's window: @elmo/composer-voice/FireSetup.
  const setup = useFireSetup({ permissions: canRequestNotifications() ? <SetupNotificationPermission /> : undefined });
  return <>
    {setup.workspaceReady && <FloorVMHost adapt={withSentEvent}>
      <ChatWorkspace door={door} />
    </FloorVMHost>}
    {setup.firstRun}
  </>;
}

/** A sent message lets the rail's update link look for a release (update-link.ts: never more than every ten minutes).
 *  The same wrapper for the same function, so the view model's send stays steady for the pieces that select it. */
const sentWrappers = new WeakMap<FloorViewModel['sendMessage'], FloorViewModel['sendMessage']>();
const sentEvent = (deliver: FloorViewModel['sendMessage']): FloorViewModel['sendMessage'] => {
  let wrapped = sentWrappers.get(deliver);
  if (!wrapped) {
    wrapped = (text, attachments) => { window.dispatchEvent(new Event(MESSAGE_SENT)); return deliver(text, attachments); };
    sentWrappers.set(deliver, wrapped);
  }
  return wrapped;
};
const withSentEvent = (vm: FloorViewModel): FloorViewModel =>
  ({ ...vm, sendMessage: sentEvent(vm.sendMessage), steerMessage: sentEvent(vm.steerMessage) });
const SETUP_RAIL_BUTTON = <SetupRailButton />;
const WORKSPACE_NAVIGATOR = import.meta.env?.VITE_FIRE_TREE !== 'off' ? workspaceNavigator as WorkspaceNavigatorDescription : undefined;
const PHONE_PAIR_PLACEMENT = import.meta.env?.DEV && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('railPhone') === 'top' ? 'top' : 'bottom';
function ChatWorkspace({ door }: { door: FloorDoor }) {
  const [openIn, setOpenIn] = useState<OpenInRequest | null>(null);
  const [settingsDestination, setSettingsDestination] = useState<string | undefined>(() =>
    new URLSearchParams(window.location.search).get('settings') || undefined);
  const [settingsOpen, setSettingsOpen] = useState(!!settingsDestination);
  const [floatingStatus, setFloatingStatus] = useState<HTMLSpanElement | null>(null);
  const [floatingRail, setFloatingRail] = useState<HTMLSpanElement | null>(null);
  const windowPrefs = useWindowPreferences();
  // A phone gets no terminals and no floating workspace (one pane, a soft keyboard, a sheet for the rail).
  const phone = usePhone();
  // One pane in view: a file opens in it, never beside it, where a phone shows nothing (split-store).
  useLayoutEffect(() => { setOnePane(phone); return () => setOnePane(false); }, [phone]);
  useEffect(() => {
    const open = (event: Event) => {
      const section = (event as CustomEvent).detail?.section;
      if (section !== 'Interface' && section !== 'General' && section !== 'Window' && section !== 'Orca Agents') return;
      setSettingsDestination(section);
      setSettingsOpen(true);
    };
    window.addEventListener('fire:settings.open', open);
    return () => window.removeEventListener('fire:settings.open', open);
  }, []);
  const openSettingsHome = useCallback(() => { setSettingsDestination(undefined); setSettingsOpen(true); }, []);
  // The view model (FloorVMHost above, useFloorVM, with the engine's mic lease), read by
  // selector: this window draws again only when one of these changes, not on each of its commits (floor-vm-store.tsx).
  const selectedOrcaChatId = useFloorVMSelector((vm) => vm.selectedOrcaChatId);
  const hasSelectedView = useFloorVMSelector((vm) => !!vm.selectedView);
  const outputMuted = useFloorVMSelector((vm) => vm.outputMuted);
  const selectOrcaChat = useFloorVMSelector((vm) => vm.selectOrcaChat);
  const setSelectedDraft = useFloorVMSelector((vm) => vm.setSelectedDraft);
  const drafts = useFloorVMSelector((vm) => vm.drafts);
  const draftScope = useFloorVMSelector((vm) => vm.draftScope);
  const crewDraft = useCrewDraft(selectedOrcaChatId, setSelectedDraft);
  usePrimarySelectionPaste();
  const { tree: polledTree, error: treeError, refresh: refreshTree, home: treeHome,
    live: liveEnabled, legacy, crew: projectedCrew } = useOrcaTree();
  // Per-app memory: the panes are the picked app's own snapshot (split-store, one per app on the rail).
  const pickedApp = usePickedHome();
  // The floating workspace's button (Orca's default place, a floating button) sits at the foot of Orca's right rail, in
  // the rail itself: over the window it took a pane's composer controls. Without that rail there is no free place for
  // it (the status strip is the iPad's home band), so only its key opens it; the status strip when the user picks it.
  const floatingPlace = !windowPrefs.floatingEnabled || phone ? null
    : windowPrefs.buttonLocation === 'status' ? 'status' : pickedApp === ORCA_HOME ? 'rail' : 'key';
  const floatingTarget = floatingPlace === 'rail' ? floatingRail : floatingPlace === 'status' ? floatingStatus : null;
  const railFoot = useMemo(() => (floatingPlace === 'rail' ? <span className="fm-context-rail-foot" ref={setFloatingRail} /> : undefined),
    [floatingPlace]);
  const split = useSplitStore();
  const connected = connectedTab(split);
  // What each workspace group shows, for the sidebar's marks (open-beside.tsx GroupWorkspacesContext).
  const groupWorkspaces = useMemo((): GroupWorkspaces | null => {
    const groups = split.windowGroups;
    const keys = groupKeys(groups);
    if (keys.length === 1 && !groups.main) return null;
    const focused = workspaceIn(groups, groups.focused);
    const others = keys.filter((key) => key !== groups.focused).map((key) => workspaceIn(groups, key))
      .filter((id): id is string => !!id && id !== focused);
    return { focused, others };
  }, [split.windowGroups]);
  // Every group's panes (workspace groups: the focused group's are the store's own, the others' wait beside them).
  const everyPane = useMemo(() => Object.assign({}, ...Object.values(split.others).map((layout) => layout.groups), split.groups),
    [split.groups, split.others]);
  // With Orca live, each visible chat has a journal and acknowledges the attention it has displayed. The live
  // census refreshes the tree used by the side panel and by pane pruning.
  const onScreen = useMemo(() => Object.values(everyPane as SplitState['groups'])
    .map((group) => group.activeTabId)
    .filter((id): id is string => isChatTab(id) && !isAgentTab(id)), [everyPane]);  // a terminal agent has no journal
  // Which apps are on screen, the active pane's first: the engine connects those first.
  useEffect(() => {
    const appOf = (id: string) => homeOfId(id) ?? ORCA_HOME;
    appsOnScreen([...(connected ? [appOf(connected)] : []), pickedApp, ...onScreen.map(appOf)]);
  }, [connected, onScreen, pickedApp]);
  const live = useOrcaLive(liveEnabled, onScreen, legacy ? refreshTree : undefined);
  const rawTree = useMemo(() => liveTree(polledTree, live.statuses, live.journals), [polledTree, live.statuses, live.journals]);
  const windowAgentWorking = useMemo(() => windowCapability('window.agentWork')
    && Object.values(rawTree && treeHome ? { [treeHome]: rawTree } : {}).some(value =>
      [...allChats(value), ...allHiddenChats(value)].some(chat => chat.state === 'working' && !chat.background)),
    [rawTree, treeHome]);
  useEffect(() => {
    void windowCall('window.agentWork', { active: windowAgentWorking }).catch(() => {});
  }, [windowAgentWorking]);

  const sidebarPrefs = useSidebarPreferences();
  const hideOtherDevices = useHideOtherDeviceWorkspaces();
  const external = useWorkspaceVisibility(notificationsEnabled);
  const locations = useMemo(() => notificationsEnabled ? notificationLocations(
    rawTree && treeHome ? { [treeHome]: rawTree } : {}, sidebarPrefs, hideOtherDevices, external) : new Map(), [rawTree, treeHome, sidebarPrefs, hideOtherDevices, external]);
  const visibleWorkspaces = useMemo(() => new Set((notificationsEnabled ? allChats(rawTree) : [])
    .filter(chat => onScreen.includes(chat.sessionId)).map(chat => chat.workspace.id)), [rawTree, onScreen]);
  // A door scoped to its own folder (@elmo/orca-client/tree-scope) hears only that folder's notices; Fire's has no scope.
  const scoped = useTreeScope() !== null;
  const admits = useScopeAdmits(scoped);
  const notifications = useNotifications({ home: pickedApp, onScreen, settingsOpen, locations,
    workspaces: visibleWorkspaces, voiceMuted: outputMuted, ...(scoped ? { admits } : {}) });
  const pendingHomes = useMemo(() => {
    const homes = new Set<string>();
    if (notifications.settings) for (const notice of notifications.unread.values()) {
      if (deliveries(notifications.settings, notifications.address(notice), { focused: false, inView: false }).marks) homes.add(notice.home);
    }
    return homes;
  }, [notifications.settings, notifications.unread, notifications.address]);
  // The same objects while they say the same (keepSame): a poll or a live frame that changes nothing for a part of the
  // window does not draw it (the panel's rows, the strips, the panes compare by identity).
  const tree = useSteady(useMemo(() => notificationTree(rawTree, treeHome, notifications),
    [rawTree, treeHome, notifications.settings, notifications.unread, notifications.address]));
  // Who runs whom (Orca's records, then the user's words), on the tree's beat; the panel nests workers.
  const polledCrew = useCrewPoll(tree?.capturedAt, legacy);
  const crew = useMemo(() => legacy ? mergeLiveCrew(polledCrew, live.crew) : projectedCrew,
    [legacy, polledCrew, projectedCrew, live.crew]);
  const chatsMade = useMemo(() => new Map([...allChats(tree), ...allHelperChats(tree)].map((chat) => [chat.sessionId, chat])), [tree]);
  const chatsKept = useRef<ChatsById>();
  const chatsById: ChatsById = chatsKept.current = steadyChats(chatsKept.current, chatsMade);
  const [windowId] = useState(newSurfaceTabId);
  usePressedNotification(({ home, chat }, first) => {
    if (first) pickHome(home);
    if (home !== pickedApp || treeHome !== home || !chatsById.has(chat)) return false;
    setSettingsOpen(false);
    window.dispatchEvent(new Event(TO_CHAT));
    useSplitStore.getState().openChat(chat);
    return true;
  }, [pickedApp, treeHome, chatsById]);
  // One latest state for every app (continuity.ts): sent when Fire is left, the other apps read when it is back.
  const continuityNow = useRef({ chats: chatsById, app: pickedApp, treeHome });
  continuityNow.current = { chats: chatsById, app: pickedApp, treeHome };
  useEffect(() => installContinuity({
    record: () => continuityRecord(useSplitStore.getState(), continuityNow.current.chats, continuityNow.current.app),
    show: ({ app, chat }) => {
      const now = continuityNow.current;
      if (app === now.app && now.treeHome === app && now.chats.has(chat)) useSplitStore.getState().openChat(chat);
    },
  }), []);
  // Asked when the census runs: steady, reading the window as it is then.
  const censusNow = useRef(() => [] as ReturnType<typeof paneCensus>);
  censusNow.current = () => treeHome === pickedApp ? paneCensus(split, chatsById, pickedApp, windowId, true) : [];
  const windowRows = useCallback(() => censusNow.current(), []);
  // The layout on screen: Fire's own, or the one the person (or their agent) switched to.
  const layouts = door.layouts();
  const shownLayout = useShownLayout(layouts);
  const frame = useMemo(() => ({ name: shownLayout.name, layout: shownLayout.layout }), [shownLayout.name, shownLayout.layout]);

  // Voice and typing follow the focused pane's chat (lane-follows-pane.ts).
  const laneChatRef = useRef(selectedOrcaChatId);
  laneChatRef.current = selectedOrcaChatId;
  const laneReady = !liveEnabled || live.connected === true;
  useLaneFollowsPane({ connected, lane: selectedOrcaChatId, listed: !!connected && chatsById.has(connected), ready: laneReady,
    app: useAppOfChat(connected)?.connected !== false, startedAgain: useEngineStartedAgain(), select: selectOrcaChat });
  // Fire opens on its splash until this window works (opening.ts).
  const focusedChat = connected && isChatTab(connected) && !isAgentTab(connected) ? connected : null;
  const laneHasWords = useFloorVMSelector((vm) => vm.selectedOrcaItems.length > 0);
  const setupOpen = useSetupOpen();
  useOpening({ setup: setupOpen, listed: !!tree && treeHome === pickedApp, chat: focusedChat,
    named: !!focusedChat && chatsById.has(focusedChat), lane: selectedOrcaChatId, words: laneHasWords });
  useEffect(() => { if (connected && laneReady) writeLastChat(connected); }, [connected, laneReady]);

  // Hiding the chat the voice is on moves the voice to the chat in view (the effect above), or
  // to none: with no pane showing a chat, the lane lets go of a hidden one, so its replies are not spoken here.
  const hiddenIds = useMemo(() => new Set(allHiddenChats(tree).map((chat) => chat.sessionId)), [tree]);
  const voiceOn = selectedOrcaChatId;
  useEffect(() => {
    if (voiceAfterHide({ inView: connected, voiceOn, hidden: hiddenIds }) === 'none') void deselectChat();
  }, [connected, voiceOn, hiddenIds]);

  // Per-app memory: picking an app whose snapshot shows no chat lets the voice go (it was on the last app's chat), as
  // hiding the chat in view does; a snapshot with a chat moves the voice to it (the effect on `connected` above).
  const shownApp = useRef(pickedApp);
  useEffect(() => {
    if (shownApp.current === pickedApp) return;
    shownApp.current = pickedApp;
    if (!connectedTab(useSplitStore.getState()) && laneChatRef.current) void deselectChat();
  }, [pickedApp]);

  // A pane keeps only chats this instance can still open: the ones listed, and an older one its app still has.
  const openInPanes = useMemo(() => [...new Set([split.groups, ...Object.values(split.others).map((layout) => layout.groups)]
    .flatMap((groups) => Object.values(groups)).flatMap(leafChatIds).filter(isChatTab))], [split.groups, split.others]);
  const listedIds = useMemo(() => new Set([...allChats(tree), ...allHiddenChats(tree), ...allHelperChats(tree)].map((chat) => chat.sessionId)), [tree]);
  const keptPanes = useKeptPanes(treeHome === pickedApp ? treeHome : null, openInPanes, listedIds);
  const pruneSplit = split.prune;
  useEffect(() => {
    // Only against the picked app's own tree: while its first tree is on its way the last app's still shows, and
    // pruning the restored panes against that would drop them all.
    if (!tree || treeHome !== pickedApp) return;
    // A file tab stays while the chat that names it is listed, hidden or not (its files stay readable).
    // One opened from an app's page belongs to no chat ('').
    const owners = new Set([...listedIds, ...keptPanes, '']);
    if (treeHome === ORCA_HOME) {
      for (const { workspace } of browseWorkspaces(tree.projects)) owners.add(workspaceFileOwner(workspace.id));
    }
    pruneSplit(new Set([...[...allChats(tree), ...allHelperChats(tree)].filter((chat) => chat.selectable).map((chat) => chat.sessionId), ...keptPanes]), owners);
  }, [tree, treeHome, pickedApp, pruneSplit, listedIds, keptPanes]);

  // Orca Bots: a bot's chats open in the bot's own pane (bot-space.ts), and chats Orca opens for a bot join that pane.
  const syncBots = split.syncBots;
  useEffect(() => {
    const own = !!tree && treeHome === pickedApp && treeHome === ORCA_HOME;
    setBotLookup(own ? botOfChat(tree) : undefined);
    setBotRegistry(own ? tree : null);
    if (own) syncBots(botFacts(tree));
  }, [tree, treeHome, pickedApp, syncBots]);
  useEffect(() => () => setBotLookup(undefined), []);
  // Orca's model: the panes show one workspace at a time, each with its own layout (split-store.ts). Each tab's
  // workspace comes from the tree: a chat's own, a file's chat's (or the workspace that owns it), a terminal's.
  useEffect(() => {
    const own = !!tree && treeHome === pickedApp && treeHome === ORCA_HOME;
    if (!own) { setWorkspaceLookup(undefined); return; }
    const byChat = new Map([...allChats(tree), ...allHiddenChats(tree)].map((chat) => [chat.sessionId, chat.workspace.id] as const));
    setWorkspaceLookup((tabId) => {
      const file = parseFileTab(tabId);
      if (file) return byChat.get(file.sessionId) ?? workspaceOfFileOwner(file.sessionId);
      if (isTerminalTab(tabId)) return terminalTabFacts(tabId)?.workspace ?? null;
      return byChat.get(chatOfBrowserTab(tabId) ?? tabId) ?? null;
    });
    // Workspace groups: a workspace is claimed as itself, a bot's home as its bot (Orca's claim kinds); a workspace the
    // tree no longer lists (removed or archived) closes its group.
    const listed = groupableWorkspaces(tree);
    const byWorkspace = new Map(listed.map((workspace) => [workspace.id, workspace] as const));
    setClaimLookup((id) => {
      const workspace = byWorkspace.get(id);
      if (workspace?.bot) return { kind: 'bot', botId: workspace.bot.id, homeWorkspaceKey: workspaceKeyOf(id, true) };
      return { kind: 'workspace', workspaceKey: workspaceKeyOf(id, workspace?.kind === 'folder') };
    });
    if (listed.length) {
      useSplitStore.getState().keepWorkspaces((id) => byWorkspace.has(id));
      // A group restored on a bot's home before the tree was read shows the bot, with its page (window-groups.ts).
      useSplitStore.getState().reclaimBots();
      // One group per workspace: a chat kept in another workspace's panes (a floor from before groups) moves to its own.
      useSplitStore.getState().separateWorkspaces();
    }
    // The first time, the workspace of the chat the voice is on, else the one Orca has selected.
    const store = useSplitStore.getState();
    if (!store.workspace) {
      const chat = connectedTab(store);
      const first = (chat && byChat.get(chat)) || tree.sidebar?.activeWorkspace;
      if (first) store.showWorkspace(first);
    }
  }, [tree, treeHome, pickedApp]);
  useEffect(() => () => { setWorkspaceLookup(undefined); setClaimLookup(undefined); }, []);
  // A bot row's click: the bot's pane, on its last chat (Orca's openBotWorkspace), from the tree as it is now.
  const treeNow = useRef(tree);
  treeNow.current = tree;
  const openSplitBot = split.openBot;
  const refreshNow = useRef(refreshTree);
  refreshNow.current = refreshTree;
  const openBot = useMemo(() => botOpener(() => ({
    facts: (botId) => botFacts(treeNow.current).get(botId),
    show: openSplitBot,
    openHome: (botId) => writeBot(botId, { method: 'bots.chat.open', params: {} }),
    // The tree lands in this component with the next render: two frames later `treeNow` is the one just read.
    listed: async (sessionId) => {
      await refreshNow.current();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      return allChats(treeNow.current).some((chat) => chat.sessionId === sessionId);
    },
    reopen: (sessionId) => reopenChat(sessionId),
    showChat: (sessionId) => useSplitStore.getState().openChat(sessionId),
  })), [openSplitBot]);

  // Open Beside (Orca's Open in New Window): a workspace, a bot or an agent row's chat in a group on the right.
  const openBeside = useCallback((target: BesideTarget) => {
    const store = useSplitStore.getState();
    const current = treeNow.current;
    if (!current) return;
    const claimOf = (id: string): GroupClaim => {
      const workspace = groupableWorkspaces(current).find((entry) => entry.id === id);
      return workspace?.bot ? { kind: 'bot', botId: workspace.bot.id, homeWorkspaceKey: workspaceKeyOf(id, true) }
        : { kind: 'workspace', workspaceKey: workspaceKeyOf(id, workspace?.kind === 'folder') };
    };
    if ('workspace' in target) { store.openBeside(claimOf(target.workspace)); return; }
    if ('bot' in target) {
      const facts = botFacts(current).get(target.bot);
      const home = botHomes(current).find((entry) => entry.bot?.id === target.bot);
      if (!home) return;
      store.openBeside(claimOf(home.id));
      if (facts?.open.length) store.openBot(facts);
      return;
    }
    const chat = allChats(current).find((entry) => entry.sessionId === target.chat);
    if (!chat) return;
    store.openBeside(claimOf(chat.workspace.id));
    store.openChat(chat.sessionId);
  }, []);

  // A hand-off made a new chat: list it first (so the prune keeps it), then open it in the focused pane.
  const openChat = split.openChat;
  // A new chat from a pane's "+" opens in that pane; any other opened chat in the focused pane.
  const openChatIn = split.openChatIn;
  const openOpened = useCallback((sessionId: string, groupId?: string | null) => {
    if (groupId) openChatIn(groupId, sessionId);
    else openChat(sessionId);
  }, [openChatIn, openChat]);
  const openHandedOff = useCallback(async (sessionId: string) => {
    await refreshTree();
    openChat(sessionId);
  }, [refreshTree, openChat]);

  // Read-only chats carry on here: a send into a read-only chat of another app made a live copy, and the engine moved
  // the voice to it (one line says so). The copy opens in the focused pane, beside the app's own chat, untouched.
  const laneBefore = useRef(selectedOrcaChatId);
  const carryOn = useRef<{ copy: string; source: string; read: boolean } | null>(null);
  useEffect(() => {
    const before = laneBefore.current;
    laneBefore.current = selectedOrcaChatId;
    const copy = carriedOnTo(before, selectedOrcaChatId, connected);
    if (copy && before) carryOn.current = { copy, source: before, read: false };
  }, [selectedOrcaChatId]); // eslint-disable-line react-hooks/exhaustive-deps -- only a move of the lane itself
  useEffect(() => {
    const pending = carryOn.current;
    if (!pending) return;
    const row = chatsById.get(pending.copy);
    const step = carryOnStep(pending, connected, row ? (row.continues ?? null) : undefined);
    if (step === 'open') {
      carryOn.current = null;
      openChat(pending.copy);
    } else if (step === 'read' && !pending.read) {
      pending.read = true;
      void refreshTree();
    } else if (step !== 'read') {
      carryOn.current = null;
    }
  }, [selectedOrcaChatId, chatsById, connected, openChat, refreshTree]);

  // Close (asks first when busy), reopen, start, open in Orca, for the panel and the pane strip.
  const chatState = useCallback((sessionId: string) => chatsById.get(sessionId)?.state ?? null, [chatsById]);
  const chatTitle = useCallback((sessionId: string) => chatsById.get(sessionId)?.title ?? null, [chatsById]);

  const liveControls: LiveTabControls | undefined = liveEnabled ? {
    tab: (id) => chatsById.get(id)?.tab,
    status: (id) => live.statuses.get(id),
    mention: crewDraft.mention,
    canMention: !!selectedOrcaChatId,
    onSplit: (id, groupId, direction) => {
      const chat = chatsById.get(id);
      if (chat) split.dropTab({ kind: 'tab', groupId, unifiedTabId: id, label: chat.title, agent: chat.agent }, { groupId, zone: direction });
    },
  } : undefined;

  const [explorerOpen, setExplorerOpen] = useState<(ExplorerOpen & { tab: string; revision: number }) | null>(null);
  const workspaceEditor = useEditorSettings();
  const [clipboard, setClipboard] = useState<ExplorerClipboard | null>(null);
  const openExplorerFile = (file: ExplorerOpen) => {
    const tab = fileTabId(file.workspace && workspaceFileOwner(file.workspace), file.path);
    setExplorerOpen((previous) => ({ ...file, tab, revision: (previous?.revision ?? 0) + 1 }));
    if (workspaceEditor.reusePreview && file.mode !== 'preview') split.openPreview(tab, split.focusedGroupId, true);
    else if (split.focusedGroupId) split.openFileInPane(tab, split.focusedGroupId);
    else split.openFile(tab);
  };
  // A file link opened in a terminal (Orca's "Open file") shows in the file viewer, at its line.
  const openTerminalFile = useRef(openExplorerFile);
  openTerminalFile.current = openExplorerFile;
  /** A file from an app's page, by its whole path. */
  const openAppFile = useCallback((path: string) => openTerminalFile.current({ workspace: '', path }), []);
  useEffect(() => {
    const open = (event: Event) => {
      const { workspace, path, line, column } = (event as CustomEvent<TerminalOpenFile>).detail;
      openTerminalFile.current({ workspace, path, line: line ?? undefined, column: column ?? undefined });
    };
    window.addEventListener(TERMINAL_OPEN_FILE_EVENT, open);
    return () => window.removeEventListener(TERMINAL_OPEN_FILE_EVENT, open);
  }, []);
  // A file opened with Fire from outside it: a tab in the focused pane, or the tab it is open in already. Never the
  // preview tab, which the next file would take.
  useOpenedFiles(setupOpen, (path) => {
    const store = useSplitStore.getState();
    const panes = [store.groups, ...Object.values(store.others).map((layout) => layout.groups)].flatMap((groups) => Object.values(groups));
    const workspaces = tree ? new Map(groupableWorkspaces(tree).map((entry) => [entry.id, entry] as const)) : undefined;
    const open = openTabOf(path, panes.flatMap((pane) => pane.tabOrder), (owner) => {
      const id = workspaceOfFileOwner(owner);
      if (!id) return chatsById.get(owner)?.workspace.railSsh ? null : '';
      const workspace = workspaces?.get(id);
      return workspace && !workspace.railSsh ? workspace.path ?? null : null;
    });
    const pane = open ? panes.find((entry) => entry.tabOrder.includes(open))!.id : store.focusedGroupId;
    const tab = open ?? fileTabId('', path);
    if (pane) store.openFileInPane(tab, pane); else store.openFile(tab);
  });
  // A terminal's menu (Orca's Add to chat, Fork Agent Session…, Hand off): words into a chat's composer, unsent, as Orca's
  // addQuoteToAgent puts them; a plain terminal agent (its terminal in front) takes them as a paste without its Enter.
  const agentSession = useRef({ openChat: split.openChat, refreshTree, drafts, chatsById });
  agentSession.current = { openChat: split.openChat, refreshTree, drafts, chatsById };
  useEffect(() => {
    const intoDraft = (chat: string, quote: string) => {
      const scope = sessionScopeKey(orcaChatEndpoint(chat), chat);
      agentSession.current.drafts.update((previous) => {
        const current = previous[scope] ?? { value: '', attachments: [] };
        return { ...previous, [scope]: { ...current, value: appendNativeChatQuote(current.value, quote) } };
      });
    };
    const run = async (request: TerminalAgentSessionRequest) => {
      const { openChat, refreshTree: refresh, chatsById: chats } = agentSession.current;
      if (request.kind === 'quote') {
        const chat = chats.get(request.chat);
        const handle = chat?.terminalAgent?.handle;
        if (handle && agentView(request.chat, chat) === 'terminal') {
          await invokeViewCommand('terminals.send', { home: chat.terminalAgent!.home, kind: 'terminal', id: handle },
            { text: `\x1b[200~${request.quote}\x1b[201~` }).catch(() => {});
        } else intoDraft(request.chat, request.quote);
        openChat(request.chat);
        return;
      }
      if (request.kind === 'new-agent') {
        const chat = await startChat({ worktree: request.workspace, agent: request.agent });
        intoDraft(chat, request.quote);
        await refresh();
        agentSession.current.openChat(chat);
        return;
      }
      if (request.draft) intoDraft(request.chat, request.draft);
      await refresh();
      agentSession.current.openChat(request.chat);
    };
    const listen = (event: Event) => { void run((event as CustomEvent<TerminalAgentSessionRequest>).detail).catch(() => {}); };
    window.addEventListener(TERMINAL_AGENT_SESSION_EVENT, listen);
    return () => window.removeEventListener(TERMINAL_AGENT_SESSION_EVENT, listen);
  }, []);
  const workspaceFile = (file: NonNullable<ReturnType<typeof parseFileTab>>, workspace: string, root?: string) => {
    if (file.sessionId === workspaceFileOwner(workspace)) return { prefix: '', path: file.path };
    if (!root || chatsById.get(file.sessionId)?.workspace.id !== workspace) return null;
    const prefix = root.replaceAll('\\', '/').replace(/\/$/, '') + '/';
    const path = file.path.replaceAll('\\', '/');
    return path.startsWith(prefix) ? { prefix, path: path.slice(prefix.length) } : null;
  };
  const fileWithin = (path: string, parent: string) => path === parent || path.startsWith(parent + '/');
  const moveExplorerFile = (workspace: string, from: string, to: string, root?: string) => {
    const relocate = (path: string) => fileWithin(path, from) ? to + path.slice(from.length) : null;
    split.remapFileTabs((file) => {
      const current = workspaceFile(file, workspace, root);
      const moved = current && relocate(current.path);
      if (!current || !moved) return null;
      const destination = current.prefix + moved;
      return file.path.includes('\\') ? destination.replaceAll('/', '\\') : destination;
    });
    setExplorerOpen((before) => {
      const path = before?.workspace === workspace && relocate(before.path);
      return before && path ? { ...before, path, tab: fileTabId(workspaceFileOwner(workspace), path) } : before;
    });
  };
  const removeExplorerFile = (workspace: string, path: string, root?: string) => {
    for (const { tabOrder } of Object.values(useSplitStore.getState().groups)) {
      for (const tab of tabOrder) {
        const file = parseFileTab(tab);
        const current = file && workspaceFile(file, workspace, root);
        if (current && fileWithin(current.path, path)) split.closeTab(tab);
      }
    }
    setExplorerOpen((before) => before?.workspace === workspace && fileWithin(before.path, path) ? null : before);
  };
  const draftBusy = useSelectedDraft({ drafts, draftScope }, (draft) => !!draft.pendingSubmission);
  const draftWorkspace = connected && selectedOrcaChatId === connected && hasSelectedView && !draftBusy
    ? chatsById.get(connected)?.workspace.id : null;
  const addExplorerPath = draftWorkspace ? (path: string, workspace: string) => {
    if (workspace !== draftWorkspace) return;
    setSelectedDraft(draft => draft.pendingSubmission ? draft : {
      ...draft, value: draft.value + (draft.value ? '\n' : '') + fileReference(path),
    });
  } : undefined;

  // The shell's props, steady (CompanionShell is memoised): a render of this window for another reason does not draw the
  // shell, its rail and its panel.
  const onShellSettings = useCallback(() => { setSettingsDestination(undefined); setSettingsOpen(true); }, []);
  const onShellOpenSettings = useCallback((destination?: string) => { setSettingsDestination(destination); setSettingsOpen(true); }, []);
  const onOpenInWorkspace = useCallback((workspace: Parameters<NonNullable<ComponentProps<typeof CompanionShell>['onOpenInWorkspace']>>[0],
    anchor: Parameters<NonNullable<ComponentProps<typeof CompanionShell>['onOpenInWorkspace']>>[1]) => {
    if (!homeOfId(workspace.id)) setOpenIn({ workspace: workspace.id, path: '', label: workspace.name, anchor });
    else if (workspace.path) setOpenIn({ path: workspace.path, label: workspace.name, anchor });
  }, []);
  const statusItems = useMemo(() => <>
    {floatingPlace === 'status' && <span className="fm-floating-status" ref={setFloatingStatus} />}
    {live.enabled && live.connected === false && <span className="fm-status-note" role="status">Reconnecting to Orca…</span>}
    {live.enabled && <LiveRestartOffer connected={live.connected === true} runtimeId={live.runtimeId} />}
  </>, [floatingPlace, live.enabled, live.connected, live.runtimeId]);
  const closeSettingsDestination = useCallback(() => setSettingsDestination(undefined), []);
  const renderSettings = useCallback((workspaceSettings: Parameters<ComponentProps<typeof CompanionShell>['renderSettings'] & {}>[0],
    rail: Parameters<ComponentProps<typeof CompanionShell>['renderSettings'] & {}>[1]) => <FireSettingsOfLane connected={connected}
    open={settingsOpen} setOpen={setSettingsOpen} onOpen={openSettingsHome} workspaceSettings={workspaceSettings} rail={rail}
    initialSection={settingsDestination} notifications={notifications} onClose={closeSettingsDestination} />,
  [connected, settingsOpen, openSettingsHome, settingsDestination, notifications, closeSettingsDestination]);
  const floorOrcaFiles = treeHome === ORCA_HOME && pickedApp === ORCA_HOME;
  // New terminals are Orca's, live (the "+", ⌘T). A phone gets none (one pane, a soft keyboard).
  const terminalsOffered = liveEnabled && floorOrcaFiles && !phone;
  const sidebarWorkspace = tree?.sidebar?.activeWorkspace ?? null;
  // One an app's own page opens is a tab in these panes too, whichever app it is (terminal-tabs.tsx).
  const terminalHost = useMemo<TerminalHost>(() => ({
    open: (target) => {
      // Search names a new one by its action ("New Terminal Tab"); the tab is the terminal's, as Orca's is.
      const title = /^New Terminal/i.test(target.title) ? 'Terminal' : target.title;
      const id = rememberTerminalTab({ home: target.home, handle: target.handle, workspace: target.workspace,
        title, binding: target.binding, canSplit: target.canSplit });
      useSplitStore.getState().openTerminal(id);
    },
    toggle: () => toggleTerminal((id) => continuityNow.current.chats.get(id)),
  }), []);
  const floorCrewDraft = liveEnabled ? crewDraft.project : undefined;
  // Each workspace group's header names the workspace (or bot) as the sidebar's block does; the same map while the names
  // are the same, so a poll that changes no name does not draw the floor.
  const groupNamesKey = useMemo(() => (!tree || treeHome !== ORCA_HOME ? '' : JSON.stringify(groupableWorkspaces(tree)
    .map((workspace) => [workspace.id, workspace.bot?.name ?? workspace.name]))), [tree, treeHome]);
  const groupNames = useMemo(() => new Map<string, string>(groupNamesKey ? JSON.parse(groupNamesKey) as [string, string][] : []), [groupNamesKey]);
  const emptyLane = useMemo(() => (scoped && door.empty ? <ScopeEmpty line={door.empty} /> : undefined), [scoped, door.empty]);
  const floor = useMemo(() => <FloorConversation orcaFiles={floorOrcaFiles} projectCrewDraft={floorCrewDraft}
    chatsById={chatsById} onHandedOff={openHandedOff} explorerOpen={explorerOpen}
    terminals={terminalsOffered} sidebarWorkspace={sidebarWorkspace} groupNames={groupNames} empty={emptyLane} />,
  [floorOrcaFiles, floorCrewDraft, chatsById, openHandedOff, explorerOpen, terminalsOffered, sidebarWorkspace, groupNames, emptyLane]);

  return (
    <OrcaLiveContext.Provider value={live}>
    <ChatLifecycleProvider liveControls={liveControls} chatState={chatState} chatTitle={chatTitle} onClosed={split.closeTab} onOpened={openOpened} refreshTree={refreshTree}>
      <FireSurface tree={tree} treeHome={treeHome} pickedHome={pickedApp} chatsById={chatsById} windowId={windowId} refreshTree={refreshTree} voiceOn={selectedOrcaChatId} layouts={layouts}
        door={door.name} label={door.label} own={door.own} brief={door.brief} />
      <FrameNotices store={layouts} />
      <AgentNotice notice={notifications.toast} />
      <WorkspaceTabDragLayer groups={everyPane} onDrop={(drag, target) => split.dropTab(drag, target)}>
        <CrewContext.Provider value={crew}>
          <ExplorerContext.Provider value={{ open: openExplorerFile, move: moveExplorerFile, remove: removeExplorerFile, clipboard, setClipboard, addToDraft: addExplorerPath }}>
          <OpenInContext.Provider value={setOpenIn}>
          <OpenBesideContext.Provider value={treeHome === ORCA_HOME && !phone ? openBeside : null}>
          <GroupWorkspacesContext.Provider value={treeHome === ORCA_HOME && !phone ? groupWorkspaces : null}>
          <CompanionShell botPagesInGroups={treeHome === ORCA_HOME} onSettings={onShellSettings} onOpenSettings={onShellOpenSettings} onOpenInWorkspace={onOpenInWorkspace}
            // Orca's organizer draws all of Orca's sidebar from its own reads: a door scoped to its folder lists the tree's.
            orcaOrganizer={!scoped}
            tree={tree} treeHome={treeHome} treeError={treeError} refreshTree={refreshTree}
            statusIndicators={windowPrefs.indicators} orcaConnection={live.connected} statusItems={statusItems}
            renderSettings={renderSettings}
            selectedId={connected} onSelect={split.openChat} onOpenBot={openBot} onShowWorkspace={split.pressWorkspace} railTools={SETUP_RAIL_BUTTON} homeSectionViews={HOME_SECTION_VIEWS}
            notificationHomes={pendingHomes} workspaceNavigator={WORKSPACE_NAVIGATOR}
            windowRows={windowRows}
            phonePairPlacement={PHONE_PAIR_PLACEMENT}
            frame={frame} blocks={door.blocks} terminalHost={terminalHost} onOpenFile={openAppFile}
            contextRailFoot={railFoot}>
            {floor}
          </CompanionShell>
          </GroupWorkspacesContext.Provider>
          </OpenBesideContext.Provider>
          <AgentDashboardShortcut />
          {floatingPlace && <FloatingWorkspace status={floatingTarget} />}
          {openIn && <Suspense fallback={null}><OpenInLauncher request={openIn} close={() => setOpenIn(null)} /></Suspense>}
          {treeHome === ORCA_HOME && !phone && <OrcaChatHistoryNotice settingsOpen={settingsOpen} />}
          </OpenInContext.Provider>
          </ExplorerContext.Provider>
        </CrewContext.Provider>
      </WorkspaceTabDragLayer>
    </ChatLifecycleProvider>
    </OrcaLiveContext.Provider>
  );
}

/** The composer's @-mentions of files and skills, on the selected draft's words. It reads them itself, and only while
 *  they hold a mention's mark (`@`, `$`, `/skill:`; FileMentions' trigger needs one), so other keystrokes don't render it. */
const MENTION_MARK = /[@$]|\/skill:/;
function DraftFileMentions({ vm, chat, agent, skills, onOpen }: {
  vm: Pick<FloorViewModel, 'drafts' | 'draftScope' | 'setSelectedDraft'>;
  chat: string; agent: string; skills: boolean; onOpen: (hit: FileMatch) => void;
}) {
  const value = useSelectedDraft(vm, (draft) => (MENTION_MARK.test(draft.value) ? draft.value : ''));
  return <FileMentions chat={chat} agent={agent} skills={skills} value={value} onOpen={onOpen} replace={(expected, next) =>
    vm.setSelectedDraft(draft => !draft.pendingSubmission && draft.value === expected ? {...draft, value: next} : draft)}/>;
}

function AgentNotice({ notice }: { notice?: { text: string; id: string } }) {
  const notify = useChatLifecycle()?.notify;
  useEffect(() => { if (notice) notify?.(notice.text); }, [notice, notify]);
  return null;
}

/** The layout's one-line notices (a file that can't be drawn, the key back) in Fire's own notice line (Orca's toast). */
function FrameNotices({ store }: { store: LayoutStore }) {
  const notify = useChatLifecycle()?.notify;
  useEffect(() => (notify ? store.onNotice(notify) : undefined), [store, notify]);
  return null;
}

/** A tab as the strip draws it: a chat with its agent's mark and status, or a file with Orca's type icon. `voiceOn`: the
 *  chat the voice is on (the focused pane's), whose tab never shows the unheard dot. */
/** The workspaces a group can show: the sidebar's (not archived, registered) and the bots' homes. A workspace not here
 *  is gone, and its group closes. */
function groupableWorkspaces(tree: NonNullable<ReturnType<typeof useOrcaTree>['tree']>): TreeWorkspace[] {
  const out = new Map<string, TreeWorkspace>();
  for (const { workspace } of browseWorkspaces(tree.projects)) out.set(workspace.id, workspace);
  for (const workspace of botHomes(tree)) if (!workspace.archived) out.set(workspace.id, workspace);
  return [...out.values()];
}

function paneTab(sessionId: string, chat: PlacedChat | undefined, voiceOn: string | null, laneWorking: boolean | null = null): PaneTab {
  if (isTerminalTab(sessionId)) return terminalPaneTab(sessionId);
  if (isBrowserTab(sessionId)) return browserPaneTab(sessionId);
  const file = parseFileTab(sessionId);
  if (file) {
    return {
      id: sessionId,
      title: file.path.split('/').pop() || file.path,
      agent: '',
      glyph: (
        <Suspense fallback={<FileGlyph aria-hidden />}>
          <FileTypeIcon filePath={file.path} />
        </Suspense>
      ),
      closeVerb: 'Close',
      hint: file.path,
    };
  }
  return chatPaneTab(sessionId, chat, voiceOn, { laneWorking });
}

/** The chat a pane is about: its tab in front, else its newest chat tab (behind a file or a terminal). */
/** The agent chat of the terminal in front of a terminal tab, when Orca sees an agent in it that the user typed there
 *  by hand (engine terminal_agents.py lists it by Orca's detected identity): Orca's tab offers "Continue in chat". */
function detectedAgentChat(tabId: string, chatOf: (id: string) => PlacedChat | undefined): string | undefined {
  const facts = terminalTabFacts(tabId);
  if (!facts) return undefined;
  const id = agentTabId(facts.home, facts.layout?.active ?? facts.handle);
  return chatOf(id)?.terminalAgent ? id : undefined;
}

/** Orca's "Continue in chat" on a terminal with a detected agent: the tab shows that agent's chat, same PTY. A tab of one
 *  terminal becomes the agent's tab in place; a split tab keeps its other terminals and the chat opens beside them. */
function continueInChat(groupId: string, tabId: string, agentId: string) {
  setAgentView(agentId, 'chat');
  const store = useSplitStore.getState();
  const facts = terminalTabFacts(tabId);
  if (facts && liveHandles(facts).length > 1) store.openChatIn(groupId, agentId);
  else store.replaceTab(tabId, agentId);
}

function paneChat(group: SplitGroup | undefined): string | undefined {
  if (!group) return undefined;
  if (isChatTab(group.activeTabId)) return group.activeTabId;
  return [...(group.recentTabIds ?? [])].reverse().find((id) => isChatTab(id) && group.tabOrder.includes(id));
}

/** Where a pane's new agent starts (its "+" and ⌘⌥T, Orca's tab.newAgent): the workspace of the pane's chat, else of the
 *  terminal in front, as Orca opens an agent in the active group's worktree whatever tab is in front. */
function paneAgentTarget(group: SplitGroup | undefined, chats: ChatsById): NewChatTarget | null {
  if (!group) return null;
  const own = paneNewChatTarget(group.id, chats.get(paneChat(group) ?? ''));
  if (own) return own;
  const workspace = group.activeTabId && isTerminalTab(group.activeTabId) ? terminalTabFacts(group.activeTabId)?.workspace : undefined;
  if (!workspace) return null;
  const sibling = [...chats.values()].find((chat) => chat.workspace.id === workspace && !chat.workspace.unregistered);
  if (sibling) return paneNewChatTarget(group.id, sibling);
  if (homeOfId(workspace)) return null;
  const path = workspace.split('::')[1] ?? null;
  return { worktreeId: workspace, name: path?.split(/[\\/]/).filter(Boolean).pop() ?? workspace, path, groupId: group.id };
}

/** Where a new terminal opens: the pane (or the focused one), in the workspace of its chat, else of the terminal in front,
 *  else the sidebar's workspace. */
function terminalPlace(state: SplitState, chats: ChatsById, fallback: string | null, groupId?: string | null): TerminalPlace | null {
  const id = groupId ?? state.focusedGroupId;
  const group = id ? state.groups[id] : undefined;
  const chat = chats.get(paneChat(group) ?? '');
  const front = group?.activeTabId && isTerminalTab(group.activeTabId) ? terminalTabFacts(group.activeTabId) : undefined;
  const workspace = (chat && !chat.workspace.unregistered ? chat.workspace.id : undefined) ?? front?.workspace ?? fallback;
  return workspace ? { home: ORCA_HOME, workspace, groupId: id ?? null } : null;
}

/** Switch between Chat UI and terminal pressed outside a terminal, as Orca's terminal.toggleNativeChat: one session in
 *  two views. An agent Orca runs in a terminal flips between its terminal and its chat view. A terminal in front of the
 *  focused pane gives way to the pane's chat. A chat shows only its own terminal, never another one of the workspace:
 *  Orca runs a chat (an agent session) without a terminal. */
function toggleTerminal(chatOf: (id: string) => PlacedChat | undefined): { said: string } | { reason: string } {
  const state = useSplitStore.getState();
  const focused = state.focusedGroupId ? state.groups[state.focusedGroupId] : undefined;
  // An agent Orca runs in a terminal: its tab flips between its terminal and its chat view (terminal-agents.tsx).
  if (focused && isAgentTab(focused.activeTabId)) {
    const shown = flipAgentView(focused.activeTabId, chatOf(focused.activeTabId));
    return { said: shown === 'terminal' ? 'The terminal shows.' : 'The chat shows.' };
  }
  if (focused && isTerminalTab(focused.activeTabId)) {
    const agent = detectedAgentChat(focused.activeTabId, chatOf);
    if (agent) {
      continueInChat(focused.id, focused.activeTabId, agent);
      return { said: 'The chat shows.' };
    }
    const chat = paneChat(focused);
    if (!chat) return { reason: 'This pane has no chat.' };
    state.activateTab(focused.id, chat);
    return { said: 'The chat shows.' };
  }
  return { reason: focused && isChatTab(focused.activeTabId) ? 'This chat has no terminal.' : 'No terminal is in front.' };
}

/** A pane's body: the chat, live or watched, and in the focused pane the composer. It reads the whole view model, as
 *  it shows the chat (the strip and wrapper around it do not: FloorConversation). With crew references on, a send is
 *  projected first, and `/fork` forks the lane's chat into the focused pane. */
const FloorPaneBody = memo(function FloorPaneBody({ projectCrewDraft, ...pane }: Omit<ComponentProps<typeof ChatFloorPane>, 'vm'> & {
  projectCrewDraft?: (text: string) => string;
}) {
  const vm = useFloorVMValue();
  const lifecycle = useChatLifecycle();
  const paneVM = useMemo(() => {
    if (!projectCrewDraft) return vm;
    const send = (deliver: FloorViewModel['sendMessage']): FloorViewModel['sendMessage'] => (text, attachments) => {
      if (text.trim() === '/fork' && !attachments?.length && vm.selectedOrcaChatId && lifecycle?.fork) {
        return lifecycle.fork(vm.selectedOrcaChatId, useSplitStore.getState().focusedGroupId ?? undefined);
      }
      return deliver(projectCrewDraft(text), attachments);
    };
    return { ...vm, sendMessage: send(vm.sendMessage), steerMessage: send(vm.steerMessage) };
  }, [vm, projectCrewDraft, lifecycle]);
  return <ChatFloorPane vm={paneVM} {...pane} />;
});

type SplitGroup = ReturnType<typeof useSplitStore.getState>['groups'][string];
type ExplorerRequest = ExplorerOpen & { tab: string; revision: number };
/** What a pane's strip does, through FloorConversation (one steady object: PaneLeaf's props stay the same). */
type LeafActions = {
  activate: (groupId: string, id: string) => void;
  close: (tabId: string) => void;
  fileMenu: (tabId: string, event: ReactMouseEvent) => void;
  zoom: (groupId: string) => void;
  opener: (groupId: string) => FileOpener;
  addToDraft: (text: string) => void;
  focusTab: (groupId: string, id: string) => void;
  openPreview: (tabId: string, groupId: string) => void;
  openFileInPane: (tabId: string, groupId: string) => void;
  makePermanent: (tabId: string) => void;
  openIn: (request: OpenInRequest) => void;
  notify: (text: string) => void;
  /** New Terminal from a pane's "+": a terminal tab in that pane. */
  newTerminal: (groupId: string) => void;
  /** Something on a page the person pointed at, for that chat's message box. */
  point: (chat: string, pointed: Pointed) => void;
};
type PaneLeafProps = LeafEdges & {
  groupId: string;
  group: SplitGroup;
  isFocused: boolean;
  hasSplitGroups: boolean;
  expanded: boolean;
  connected: string | null;
  laneChat: string | null;
  laneBusy: boolean;
  orcaFiles: boolean;
  reusePreview: boolean;
  explorer: ExplorerRequest | null;
  reveal: { line: number | null; column: number | null } | undefined;
  previewRevision: number | undefined;
  hasOpenIn: boolean;
  /** The "+" offers New Terminal (Orca live, not a phone). */
  terminals: boolean;
  chatsById: ChatsById;
  projectCrewDraft?: (text: string) => string;
  onHandedOff: (sessionId: string) => void;
  actions: LeafActions;
};

/** The chats a pane shows: its tabs', and a file tab's owner. */
const leafChatIds = (group: SplitGroup) => group.tabOrder.flatMap((id) => {
  const file = parseFileTab(id);
  return file ? [id, file.sessionId] : [id];
});

/** Same pane when every prop is the same, its own chats compared one by one (another chat's change is not this pane's). */
export function samePaneLeaf(a: PaneLeafProps, b: PaneLeafProps): boolean {
  for (const key of Object.keys(b) as (keyof PaneLeafProps)[]) {
    if (key === 'chatsById') continue;
    if (a[key] !== b[key]) return false;
  }
  return leafChatIds(b.group).every((id) => a.chatsById.get(id) === b.chatsById.get(id));
}

/** One pane: its tab strip and its body (a chat, or a file in front). Drawn again only when what it shows changes. */
const PaneLeaf = memo(function PaneLeaf({ groupId, group, isFocused, hasSplitGroups, expanded, connected, laneChat, laneBusy,
  orcaFiles, reusePreview, explorer, reveal, previewRevision, hasOpenIn, terminals, chatsById, projectCrewDraft, onHandedOff, actions,
  ...edges }: PaneLeafProps) {
  const active = group.activeTabId;
  // A terminal tab's title and working light follow its host's (terminalPaneTab reads them), so the strip draws again.
  useTerminalTabsFacts();
  useBrowserTitles();
  const file = active ? parseFileTab(active) : null;
  const newTerminal = useMemo(() => (terminals ? { run: () => actions.newTerminal(groupId) } : null), [terminals, actions, groupId]);
  const pagesChat = paneChat(group) ?? null;
  const newBrowser = useMemo(() => (pagesChat ? { run: () => { openedByHand.add(pagesChat); openBrowserTab(pagesChat); } } : null), [pagesChat]);
  const openPage = useMemo(() => (pagesChat ? (url: string) => openInBrowser(pagesChat, url) : null), [pagesChat]);
  const fileChat = file ? chatsById.get(file.sessionId) : undefined;
  const laneWorking = (id: string | null) => (id !== null && id === laneChat ? laneBusy : null);
  const tabOf = (id: string) => {
    const tab = paneTab(id, chatsById.get(id), connected, laneWorking(id));
    if (id === active && isBrowserTab(id)) return { ...tab, status: undefined }; // its question is in view
    if (!orcaFiles || !isFileTab(id)) return tab;
    return {...tab, pinnedFile: group.pinnedFileIds?.includes(id),
      makePermanent: reusePreview && group.previewFileId === id ? () => actions.makePermanent(id) : undefined};
  };
  const onFocus = useCallback(() => { if (active) actions.focusTab(groupId, active); }, [actions, groupId, active]);
  if (file && active) {
    return (
      <ChatTabGroup
        groupId={groupId}
        tabs={group.tabOrder.map(tabOf)}
        activeTabId={active}
        isFocused={false}
        dimmed={false}
        hasSplitGroups={hasSplitGroups}
        edges={edges}
        chatActions={false}
        onActivateTab={(tabId) => actions.activate(groupId, tabId)}
        onCloseTab={actions.close}
        onFileTabContextMenu={actions.fileMenu}
        newChatTarget={paneNewChatTarget(groupId, fileChat)}
        newTerminal={newTerminal}
        newBrowser={newBrowser}
      >
        <Suspense fallback={null}>
          <FileViewer
            key={active}
            sessionId={file.sessionId}
            path={file.path}
            fileTools={orcaFiles}
            workspaceId={fileChat?.workspace.id}
            previewRequest={previewRevision}
            requestedView={explorer?.mode && { mode: explorer.mode, revision: explorer.revision }}
            onAdd={actions.addToDraft}
            line={(explorer ?? reveal)?.line}
            column={(explorer ?? reveal)?.column}
            onNotice={actions.notify}
            openIn={hasOpenIn && file.sessionId && !fileChat?.workspace.railSsh ? (facts, anchor) => {
              const workspace = workspaceOfFileOwner(file.sessionId) ??
                (!homeOfId(file.sessionId) && facts.inWorkspace ? fileChat?.workspace.id : undefined);
              // Only a file Orca follows needs its workspace; one on this machine's disk opens by its full path.
              if (facts.watch && !facts.localWatch && !homeOfId(file.sessionId) && !workspace) { actions.notify('This workspace is gone'); return; }
              const path = workspace ? (facts.relativePath ?? file.path).replace(/^\//, '') : facts.path;
              actions.openIn({ path, workspace, label: facts.name, anchor });
            } : undefined}
            onOpenFile={(path) => {
              const tab = fileTabId(file.sessionId, workspaceOfFileOwner(file.sessionId) ? path.replace(/^\//, '') : path);
              if (orcaFiles && reusePreview) actions.openPreview(tab, groupId); else actions.openFileInPane(tab, groupId);
            }}
          />
        </Suspense>
      </ChatTabGroup>
    );
  }
  if (active && isAgentTab(active)) {
    return <AgentPaneLeaf groupId={groupId} group={group} active={active} chat={chatsById.get(active)} tabs={group.tabOrder.map(tabOf)}
      isFocused={isFocused} hasSplitGroups={hasSplitGroups} edges={edges} actions={actions} newTerminal={newTerminal}
      newChatTarget={paneNewChatTarget(groupId, chatsById.get(paneChat(group) ?? ''))} />;
  }
  if (active && isBrowserTab(active)) {
    const chat = chatOfBrowserTab(active);
    const owner = chatsById.get(chat ?? '');
    return (
      <ChatTabGroup groupId={groupId} tabs={group.tabOrder.map(tabOf)} activeTabId={active} isFocused={false} dimmed={false}
        hasSplitGroups={hasSplitGroups} edges={edges} chatActions={false} onActivateTab={(tabId) => actions.activate(groupId, tabId)}
        onCloseTab={actions.close} onFileTabContextMenu={actions.fileMenu} newChatTarget={paneNewChatTarget(groupId, owner)}
        newTerminal={newTerminal} newBrowser={newBrowser}>
        <BrowserTabBody id={active} working={chatWorking(owner, laneWorking(chat))} onPoint={actions.point} />
      </ChatTabGroup>
    );
  }
  if (active && isTerminalTab(active)) {
    // A terminal in front: the pane's chat stays the voice's (never the terminal), and the strip's "+" still offers both.
    const detected = detectedAgentChat(active, (id) => chatsById.get(id));
    return (
      <ChatTabGroup
        groupId={groupId}
        tabs={group.tabOrder.map(tabOf)}
        activeTabId={active}
        isFocused={false}
        dimmed={false}
        hasSplitGroups={hasSplitGroups}
        edges={edges}
        chatActions={false}
        onActivateTab={(tabId) => actions.activate(groupId, tabId)}
        onCloseTab={actions.close}
        onFileTabContextMenu={actions.fileMenu}
        newChatTarget={paneAgentTarget(group, chatsById)}
        newTerminal={newTerminal}
        newBrowser={newBrowser}
        viewSwitch={detected ? { view: 'terminal', onSwitch: () => continueInChat(groupId, active, detected) } : undefined}
      >
        <TerminalTabBody id={active} />
      </ChatTabGroup>
    );
  }
  return (
    <ChatTabGroup
      groupId={groupId}
      tabs={group.tabOrder.map(tabOf)}
      activeTabId={active}
      isFocused={isFocused}
      hasSplitGroups={hasSplitGroups}
      paneExpanded={expanded}
      onTogglePaneExpand={() => actions.zoom(groupId)}
      edges={edges}
      working={active ? chatWorking(chatsById.get(active), laneWorking(active)) : false}
      onActivateTab={(tabId) => actions.activate(groupId, tabId)}
      onCloseTab={actions.close}
      onFileTabContextMenu={actions.fileMenu}
      newChatTarget={paneNewChatTarget(groupId, active ? chatsById.get(active) : undefined)}
      newTerminal={newTerminal}
      newBrowser={newBrowser}
      onHandedOff={onHandedOff}
      forkSource={forkSourceOf(active ? chatsById.get(active) : undefined)}
    >
      <FileOpenContext.Provider value={actions.opener(groupId)}>
        <PageOpenContext.Provider value={openPage}>
          <FloorPaneBody
            projectCrewDraft={projectCrewDraft}
            sessionId={active}
            chat={active ? chatsById.get(active) : undefined}
            focused={isFocused}
            onFocus={active ? onFocus : undefined}
          />
        </PageOpenContext.Provider>
      </FileOpenContext.Provider>
    </ChatTabGroup>
  );
}, samePaneLeaf);

/** A pane whose front tab is an agent Orca runs in a terminal: its strip with Orca's switch ("Show terminal" / "Continue
 *  in chat") and its body, the agent's terminal or its transcript (terminal-agents.tsx). A click in it focuses the pane,
 *  as a chat's does; voice and typing stay on the pane's structured chat. */
function AgentPaneLeaf({ groupId, group, active, chat, tabs, isFocused, hasSplitGroups, edges, actions, newTerminal, newChatTarget }: {
  groupId: string; group: SplitGroup; active: string; chat: PlacedChat | undefined; tabs: PaneTab[]; isFocused: boolean;
  hasSplitGroups: boolean; edges: LeafEdges; actions: LeafActions; newTerminal: ComponentProps<typeof ChatTabGroup>['newTerminal'];
  newChatTarget: ComponentProps<typeof ChatTabGroup>['newChatTarget'];
}) {
  const view = useAgentView(active, chat);
  const viewSwitch = useMemo(() => ({ view, onSwitch: () => { flipAgentView(active, chat); } }), [view, active, chat]);
  // Fire's composer, as under any chat: the voice's words go into the agent's PTY (engine terminal_agents.py). In the
  // terminal view it has no text box: a strip below the terminal and the voice floating over it (terminal-voice.tsx).
  const vm = useFloorVMValue();
  const live = isFocused && active === vm.selectedOrcaChatId && !!vm.selectedView;
  return (
    <ChatTabGroup
      groupId={groupId}
      tabs={tabs}
      activeTabId={active}
      isFocused={isFocused}
      dimmed={false}
      hasSplitGroups={hasSplitGroups}
      edges={edges}
      chatActions={false}
      viewSwitch={viewSwitch}
      working={chatWorking(chat, live && vm.voiceWorking ? true : null)}
      onActivateTab={(tabId) => actions.activate(groupId, tabId)}
      onCloseTab={actions.close}
      onFileTabContextMenu={actions.fileMenu}
      newChatTarget={newChatTarget}
      newTerminal={newTerminal}
    >
      <div className="fm-agent-view" data-agent-view={view} data-tab-group={group.id}
        onPointerDownCapture={() => actions.focusTab(groupId, active)}>
        <TerminalAgentBody id={active} chat={chat} close={() => actions.close(active)} />
      </div>
      {isFocused ? (
        <TerminalAgentDock view={view}>
          <ActiveFoot vm={vm} live={live} composerPrompts={chat?.composerPrompts} />
        </TerminalAgentDock>
      ) : null}
    </ChatTabGroup>
  );
}

function LaneAttentionRow() {
  return <AttentionRow vm={useFloorVMValue()} />;
}

/** Settings, with the lane's items when the chat in view is the lane's (FireSettings' chat facts). */
function FireSettingsOfLane({ connected, ...settings }: Omit<ComponentProps<typeof FireSettings>, 'chatItems'> & { connected: string | null }) {
  const items = useFloorVMSelector((vm) => (connected && connected === vm.selectedOrcaChatId ? vm.selectedOrcaItems : undefined));
  return <FireSettings chatItems={items} {...settings} />;
}

export const FloorConversation = memo(function FloorConversation({ projectCrewDraft, chatsById, onHandedOff, orcaFiles, explorerOpen,
  terminals = false, sidebarWorkspace = null, groupNames, empty }: {
  orcaFiles: boolean;
  /** A scoped door's empty lane (ScopeEmpty) in place of the welcome (welcome.tsx); Fire's has none. */
  empty?: ReactNode;
  /** Each workspace group's header (window-groups.ts): what the sidebar names the workspace or bot it shows, by workspace. */
  groupNames?: ReadonlyMap<string, string>;
  /** New Terminal in the panes' "+" and on ⌘T (terminal-tabs.tsx). */
  terminals?: boolean;
  /** Where a terminal opens when the focused pane has no chat or terminal of a workspace. */
  sidebarWorkspace?: string | null;
  projectCrewDraft?: (text: string) => string;
  chatsById: ChatsById;
  onHandedOff: (sessionId: string) => void;
  explorerOpen: (ExplorerOpen & { tab: string; revision: number }) | null;
}) {
  const openIn = useContext(OpenInContext);
  const split = useSplitStore();
  // Workspace groups moved by their name strips (window-group-drag.ts).
  const groupDrag = useGroupDrag(split.moveGroup);
  const connected = connectedTab(split); // the chat the voice is on (A11: its tab never shows the unheard dot)
  useMeetsApp(connected);
  // The lane's own working fact for the chat it holds (what Fire's black "Working" row showed).
  // Read by selector (floor-vm-store.tsx): the strips and pane wrappers draw when these change, not on each commit of
  // the view model; the pane bodies read the rest themselves (FloorPaneBody).
  const laneChat = useFloorVMSelector((vm) => (vm.selectedView ? vm.selectedOrcaChatId : null));
  const laneBusy = useFloorVMSelector(busyLane);
  const selectedOrcaChatId = useFloorVMSelector((vm) => vm.selectedOrcaChatId);
  const hasSelectedView = useFloorVMSelector((vm) => !!vm.selectedView);
  const queuedCount = useFloorVMSelector((vm) => vm.selectedQueue.queuedMessages.length);
  const drafts = useFloorVMSelector((vm) => vm.drafts);
  const draftScope = useFloorVMSelector((vm) => vm.draftScope);
  const setSelectedDraft = useFloorVMSelector((vm) => vm.setSelectedDraft);
  const addDraftAttachment = useFloorVMSelector((vm) => vm.addDraftAttachment);
  const draftSource = useMemo(() => ({ drafts, draftScope, setSelectedDraft }), [drafts, draftScope, setSelectedDraft]);
  const laneWorking = (id: string | null) => (id !== null && id === laneChat ? laneBusy : null);

  // A tab's (x) hides the chat, which keeps running (the panel's "hidden" fold brings
  // it back); its right-click menu has "Stop and close", Orca's close (asked first when the chat works).
  const lifecycle = useChatLifecycle();
  useChatTabShortcuts(lifecycle);
  useAgentsBrowserTabs();
  const activate = (groupId: string, id: string) => {
    split.activateTab(groupId, id);
    if (lifecycle?.liveTabs && chatsById.get(id)?.tab) void activateChatTab(id).catch(() => {});
  };
  const hasSplitGroups = split.layout?.type === 'split';
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const expanded = (shortcutsEnabled || lifecycle?.liveTabs) && hasSplitGroups && expandedGroup && split.groups[expandedGroup] ? expandedGroup : null;
  // A workspace's only pane with no tab (Orca keeps it when its last tab closes) is drawn as the empty floor.
  const shownLayout = expanded ? { type: 'leaf' as const, groupId: expanded } : emptyFloor(split) ? null : split.layout;
  // ⌘⌥T: the default agent's chat for the focused pane (Orca's tab.newAgent), opened there.
  const focusedGroup = split.focusedGroupId ? split.groups[split.focusedGroupId] : undefined;
  const focusedChat = focusedGroup?.activeTabId ? chatsById.get(focusedGroup.activeTabId) : undefined;
  useNewChatShortcut(focusedChat ? paneNewChatTarget(focusedGroup!.id, focusedChat) : paneAgentTarget(focusedGroup, chatsById), terminals);
  // ⌘T: a terminal in the focused pane (Orca's tab.newTerminal).
  useNewTerminalCommand(() => (terminals ? terminalPlace(useSplitStore.getState(), chatsById, sidebarWorkspace) : null),
    (text) => lifecycle?.notify?.(text));
  // The line a link asked for, per file tab (a reopen at another line moves there); kept only while the page lives.
  const [reveals, setReveals] = useState<Readonly<Record<string, { line: number | null; column: number | null }>>>({});
  const [fileMenu, setFileMenu] = useState<FileTabMenuRequest | null>(null);
  const [pickerMode, setPickerMode] = useState<'paths'|'markdown'|null>(null);
  const [preferences, setPreferences] = useState(false);
  const [previewRequest, setPreviewRequest] = useState<{tab: string; revision: number}>();
  const editor = useEditorSettings();
  useTerminalTabsFacts();
  const tabOf = (id: string) => {
    const tab = paneTab(id, chatsById.get(id), connected, laneWorking(id));
    if (!orcaFiles || !isFileTab(id)) return tab;
    const owner = groupOfTab(split, id);
    const group = owner ? split.groups[owner] : null;
    return {...tab, pinnedFile: group?.pinnedFileIds?.includes(id),
      makePermanent: editor.reusePreview && group?.previewFileId === id ? () => split.makeFilePermanent(id) : undefined};
  };
  const openFile = orcaFiles && editor.reusePreview ? split.openPreview : split.openFile;
  const openerFor = useCallback((groupId: string): FileOpener => (request) => {
    const tabId = fileTabId(request.sessionId, request.path);
    setReveals((all) => ({ ...all, [tabId]: { line: request.line ?? null, column: request.column ?? null } }));
    openFile(tabId, groupId);
  }, [openFile]);
  const openers = useMemo(() => new Map<string, FileOpener>(), [openerFor]);
  const opener = (groupId: string): FileOpener => {
    let made = openers.get(groupId);
    if (!made) openers.set(groupId, (made = openerFor(groupId)));
    return made;
  };
  const focusedOwner = focusedGroup?.activeTabId && parseFileTab(focusedGroup.activeTabId);
  const searchChat = focusedChat ?? (focusedOwner ? chatsById.get(focusedOwner.sessionId) : undefined);
  // Go to File, Open Markdown and @file: an Orca chat's workspace, and the folder of a chat whose app finds files.
  const finds = useOffers(searchChat?.sessionId, 'search');
  const findsFiles = homeOfId(searchChat?.sessionId) === null ? orcaFiles : finds;
  const fileTarget = useRef('');
  fileTarget.current = findsFiles && searchChat ? searchChat.sessionId : '';
  const openMatch = async (item: FileMatch, current = () => true) => {
    if (!searchChat || !focusedGroup) return;
    const chat = searchChat.sessionId;
    const facts = await statFile(chat, item.path);
    if (!current() || fileTarget.current !== chat) return;
    if (isFileProblem(facts)) throw new Error('The file didn’t open');
    opener(focusedGroup.id)({sessionId: chat, path: facts.path, line: item.line, column: item.column});
    if (!item.skill) rememberFile(searchChat.workspace.id, item.path);
    setPickerMode(null);
    requestAnimationFrame(() => Array.from(document.querySelectorAll<HTMLElement>('[data-file-viewer]'))
      .find(el => el.dataset.fileViewer === facts.path)?.focus());
  };
  const closeAllFiles = (menuTab?: string) => {
    const target = menuTab && groupOfTab(split, menuTab);
    for (const group of Object.values(split.groups)) {
      if (target && group.id !== target) continue;
      for (const tab of group.tabOrder) {
        const file = parseFileTab(tab);
        if (file && !group.pinnedFileIds?.includes(tab) && (target || chatsById.get(file.sessionId)?.workspace.id === searchChat?.workspace.id)) split.closeTab(tab);
      }
    }
  };
  useEffect(() => { setPickerMode(null); }, [searchChat?.sessionId, findsFiles]);
  // The same changes as named commands (floor-commands.ts): the keys below and an agent's chats_panes_act.
  const floorHost = useRef<FloorHost>(null!);
  floorHost.current = {
    fileChat: findsFiles && searchChat ? searchChat.sessionId : null,
    picker: pickerMode,
    setPicker: setPickerMode,
    fileTabs: orcaFiles ? Object.values(split.groups).reduce((n, g) => n + g.tabOrder.filter(isFileTab).length, 0) : 0,
    closeAllFiles: () => closeAllFiles(),
    panes: split.layout && !emptyFloor(split) ? leafIds(split.layout) : [],
    zoomed: expanded,
    focused: split.focusedGroupId,
    setZoom: setExpandedGroup,
    queued: queuedCount,
    // What the pane keys did (pane.split, pane.next, pane.prev): the pane the key was pressed in, else the focused one.
    splitActive: (groupId, direction) => {
      const current = useSplitStore.getState();
      const group = current.groups[groupId];
      if (!group || group.tabOrder.length < 2 || !group.activeTabId) return false;
      const id = group.activeTabId;
      current.dropTab({ kind: 'tab', groupId: group.id, unifiedTabId: id, label: chatsById.get(id)?.title ?? '',
        agent: chatsById.get(id)?.agent ?? '' }, { groupId: group.id, zone: direction });
      return true;
    },
    focusStep: (groupId, step) => {
      const current = useSplitStore.getState();
      if (current.layout?.type !== 'split') return false;
      const ordered = leafIds(current.layout);
      const next = ordered[(ordered.indexOf(groupId) + step + ordered.length) % ordered.length];
      const active = next ? current.groups[next]?.activeTabId : undefined;
      if (!next || !active) return false;
      setExpandedGroup(null);
      current.activateTab(next, active);
      if (isChatTab(active) && chatsById.get(active)?.tab) void activateChatTab(active).catch(() => {});
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`)?.focus());
      return true;
    },
  };
  useFloorCommands(floorHost);
  const draftBusy = useSelectedDraft(draftSource, (draft) => !!draft.pendingSubmission);
  const canAdd = Boolean(connected && selectedOrcaChatId === connected && hasSelectedView && !draftBusy);
  const addToDraft = (text: string) => {
    if (!canAdd) { lifecycle?.notify?.('Open a chat first'); return; }
    setSelectedDraft(draft => draft.pendingSubmission ? draft : {...draft, value: draft.value + (draft.value ? '\n' : '') + text});
  };
  // Each pane draws when what it shows changes (PaneLeaf, memoised); its strip's handlers reach it through one steady
  // object that runs the latest of them.
  const leafActions = useRef<LeafActions>(null!);
  leafActions.current = {
    activate,
    close: (tabId) => closePaneTab(tabId, lifecycle),
    fileMenu: (tabId, event) => {
      const owner = parseFileTab(tabId);
      if (owner) setFileMenu({ tabId, sessionId: owner.sessionId, path: owner.path, x: event.clientX, y: event.clientY });
    },
    zoom: (groupId) => void runCommand('pane.zoom', { pane: (split.layout ? leafIds(split.layout) : []).indexOf(groupId) + 1 }),
    opener,
    addToDraft,
    focusTab: (groupId, id) => split.activateTab(groupId, id),
    openPreview: (tabId, groupId) => split.openPreview(tabId, groupId, true),
    openFileInPane: (tabId, groupId) => split.openFileInPane(tabId, groupId),
    makePermanent: (tabId) => split.makeFilePermanent(tabId),
    openIn: (request) => openIn?.(request),
    notify: (text) => lifecycle?.notify?.(text),
    newTerminal: (groupId) => {
      const place = terminalPlace(useSplitStore.getState(), chatsById, sidebarWorkspace, groupId);
      if (place) void openNewTerminal(place, lifecycle?.notify);
      else lifecycle?.notify?.('Choose a workspace first');
    },
    // The chat takes focus, so the next words, typed or said, go with what was pointed at.
    point: (chat, { file, name, error, more }) => {
      if (!file) { lifecycle?.notify?.(nativeChatAttachFailedNotice([name], error)); return; }
      addDraftAttachment(chat, file);
      const now = useSplitStore.getState();
      const pane = paneOfChat(now, chat);
      if (more || !pane) return;
      now.activateTab(pane, chat);
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(
        `[data-tab-group-id="${CSS.escape(pane)}"] textarea.se-composer-textarea`)?.focus());
    },
  };
  const actions = useMemo<LeafActions>(() => ({
    activate: (...args) => leafActions.current.activate(...args),
    close: (...args) => leafActions.current.close(...args),
    fileMenu: (...args) => leafActions.current.fileMenu(...args),
    zoom: (...args) => leafActions.current.zoom(...args),
    opener: (...args) => leafActions.current.opener(...args),
    addToDraft: (...args) => leafActions.current.addToDraft(...args),
    focusTab: (...args) => leafActions.current.focusTab(...args),
    openPreview: (...args) => leafActions.current.openPreview(...args),
    openFileInPane: (...args) => leafActions.current.openFileInPane(...args),
    makePermanent: (...args) => leafActions.current.makePermanent(...args),
    openIn: (...args) => leafActions.current.openIn(...args),
    notify: (...args) => leafActions.current.notify(...args),
    newTerminal: (...args) => leafActions.current.newTerminal(...args),
    point: (...args) => leafActions.current.point(...args),
  }), []);
  // Workspace groups (window-groups.ts): each group's panes are drawn from its own layout; only the focused group's
  // focused pane is the voice's, and only the focused group zooms.
  const leavesOf = (layout: SplitState, inFocus: boolean) => (groupId: string, edges: LeafEdges): ReactNode => {
    const group = layout.groups[groupId];
    if (!group) return null;
    const active = group.activeTabId;
    const file = active ? parseFileTab(active) : null;
    return (
      // The pane the window's focus is in, whatever it shows: the one pane a phone draws (TabGroupPanel's data-in-view).
      <PaneInViewContext.Provider key={groupId} value={inFocus && groupId === layout.focusedGroupId}>
      <PaneLeaf groupId={groupId} {...edges} group={group}
        // A file or terminal in front: the pane is never the voice's (not focused, not dimmed), and has no chat pieces.
        isFocused={inFocus && groupId === layout.focusedGroupId && isChatTab(active)}
        hasSplitGroups={inFocus ? hasSplitGroups : layout.layout?.type === 'split'} expanded={inFocus && expanded === groupId}
        terminals={terminals}
        connected={connected} laneChat={laneChat} laneBusy={laneBusy} orcaFiles={orcaFiles} reusePreview={editor.reusePreview}
        explorer={file && explorerOpen?.tab === active ? explorerOpen : null} reveal={active ? reveals[active] : undefined}
        previewRevision={active && previewRequest?.tab === active ? previewRequest.revision : undefined} hasOpenIn={!!openIn}
        chatsById={chatsById} projectCrewDraft={projectCrewDraft} onHandedOff={onHandedOff} actions={actions} />
      </PaneInViewContext.Provider>
    );
  };
  const renderLeaf = leavesOf(split, true);
  const windowGroups = split.windowGroups;
  const groupList = groupKeys(windowGroups);
  const framed = groupList.length > 1;
  // One group with nothing claimed (another app, or no workspace yet) draws as before, with no header.
  const grouped = framed || !!claimIn(windowGroups, MAIN_GROUP);
  const emptyLine = (workspace?: string) => (empty === undefined ? <Welcome workspace={workspace} />
    : <p className="font-body text-sm text-[var(--text-secondary)]">{empty}</p>);
  const frontOf = (key: string): string | null => {
    const layout = layoutOfGroup(split, key);
    return layout?.focusedGroupId ? layout.groups[layout.focusedGroupId]?.activeTabId ?? null : null;
  };
  // A bot with no chat open still has its tab row, for the button of its page.
  const emptyRow = (button: ReactNode) => (
    <div className="fm-empty-row shrink-0 border-b border-border bg-tab-bar" data-tab-group-strip-id=""><div className="fm-row-end" data-corner="">{button}</div></div>
  );
  const groupBody = (key: string, botHome?: string): ReactNode => {
    const inFocus = key === windowGroups.focused;
    const claim = claimIn(windowGroups, key);
    const layout = layoutOfGroup(split, key);
    const shown = inFocus ? shownLayout : layout && !emptyFloor(layout) ? layout.layout : null;
    if (!layout || !shown) {
      return (
        <div className="flex flex-1 flex-col">
          {botHome ? <BotGroupPageToggle workspaceId={botHome} around={emptyRow} /> : null}
          {inFocus ? <LaneAttentionRow /> : null}
          <div className="flex flex-1 items-center justify-center p-[var(--space-4)]">{botHome
            ? <p className="font-body text-sm text-[var(--text-secondary)]">Choose a chat</p>
            : emptyLine(claim?.kind === 'bot' ? undefined : claim?.workspaceKey)}</div>
        </div>
      );
    }
    return (
      <div className="fm-panes flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <TabGroupSplitNodeTree layout={shown} renderLeaf={inFocus ? renderLeaf : leavesOf(layout, false)}
          onRatioChange={inFocus ? split.setRatio : (path, ratio) => split.setRatioIn(key, path, ratio)} rootTouchesBottomEdge />
      </div>
    );
  };
  const groupName = (key: string): string => {
    const claim = claimIn(windowGroups, key);
    if (!claim) return '';
    const workspace = claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey;
    return groupNames?.get(workspace) ?? appNameOf(workspace);
  };
  const renderGroup = (key: string): ReactNode => {
    const claim = claimIn(windowGroups, key);
    return (
      <WindowGroupFrame key={key} groupKey={key} name={groupName(key)} framed={framed} focused={key === windowGroups.focused}
        front={frontOf(key)} onFocus={split.focusGroup} onClose={framed ? split.moveBack : undefined}
        selected={groupDrag.selected === key} dragging={groupDrag.drop?.key === key}
        dropSide={groupDrag.drop?.target === key ? groupDrag.drop.side : null} strip={groupDrag.strip}>
        {claim?.kind === 'bot' ? (
          // A bot's group holds its chat and its own page (Home, items, the bot's view), as Orca's bot window does. An
          // item link in its chats opens the item on that page (BotItemLinkScope); the page's button ends their tab row.
          <div className="fm-bot-window flex flex-row min-h-0 min-w-0 flex-1 overflow-hidden">
            <RowEndContext.Provider value={<BotGroupPageToggle workspaceId={claim.homeWorkspaceKey} />}>
              <BotItemLinkScope workspaceId={claim.homeWorkspaceKey}>{groupBody(key, claim.homeWorkspaceKey)}</BotItemLinkScope>
            </RowEndContext.Provider>
            <BotGroupSurface workspaceId={claim.homeWorkspaceKey} onFocus={() => split.focusGroup(key)} front={frontOf(key)} />
          </div>
        ) : groupBody(key)}
      </WindowGroupFrame>
    );
  };

  return (
    <div className={'compact-viewport flex h-full min-h-0 min-w-0 w-full flex-1 flex-col bg-[var(--background)]' /* token-exempt -- structural full-width flex containment */}>
      <div className="floor-workspace-body flex flex-1 overflow-hidden">
        {shownLayout || grouped ? (
          <div className="floor-conversation flex flex-1 flex-col overflow-hidden">
            {grouped ? (
              // Workspace groups side by side, each in its frame, resized as panes are (Orca's split tree, a group a leaf).
              <div className="fm-window-groups flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <TabGroupSplitNodeTree layout={windowGroups.layout} renderLeaf={renderGroup} onRatioChange={split.setGroupsRatio} rootTouchesBottomEdge />
              </div>
            ) : (
              /* Orca's split panes, in a sized flex container (TabGroupSplitNodeTree needs one). */
              <PanesInView front={split.focusedGroupId ? split.groups[split.focusedGroupId]?.activeTabId ?? null : null}>
                <TabGroupSplitNodeTree layout={shownLayout!} renderLeaf={renderLeaf} onRatioChange={split.setRatio} rootTouchesBottomEdge />
              </PanesInView>
            )}
            {findsFiles && searchChat && pickerMode && <FilePicker key={searchChat.sessionId + pickerMode} chat={searchChat.sessionId}
              workspace={searchChat.workspace.id} initialMode={pickerMode} onPick={openMatch} onClose={() => setPickerMode(null)}/>}
            {orcaFiles && preferences && <EditorPreferences onClose={() => setPreferences(false)}/>}
            {findsFiles && searchChat && canAdd && !pickerMode && <DraftFileMentions key={searchChat.sessionId} vm={draftSource} chat={searchChat.sessionId}
              agent={searchChat.agent} skills={orcaFiles} onOpen={hit => { void openMatch(hit).catch(() => lifecycle?.notify?.('The skill didn’t open')); }}/>}
            {fileMenu ? (
              <FileTabMenu
                request={fileMenu}
                tools={orcaFiles ? {
                  pinned: Object.values(split.groups).some(g => g.pinnedFileIds?.includes(fileMenu.tabId)),
                  pin: () => split.toggleFilePin(fileMenu.tabId),
                  closeAll: () => closeAllFiles(fileMenu.tabId),
                  preferences: () => setPreferences(true),
                  markdown: () => {
                    const group = groupOfTab(split, fileMenu.tabId);
                    if (group) split.activateTab(group, fileMenu.tabId);
                    setPreviewRequest(prev => ({tab: fileMenu.tabId, revision: (prev?.revision ?? 0) + 1}));
                  },
                  addPath: canAdd ? path => addToDraft(fileReference(path)) : undefined,
                } : undefined}
                onClose={() => setFileMenu(null)}
                onCloseTab={split.closeTab}
                onCloseOthers={split.closeOtherFiles}
                onNotice={lifecycle?.notify}
              />
            ) : null}
          </div>
        ) : (
          <div className="flex flex-1 flex-col">
            <LaneAttentionRow />
            <div className="flex flex-1 items-center justify-center p-[var(--space-4)]">
              {emptyLine()}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
