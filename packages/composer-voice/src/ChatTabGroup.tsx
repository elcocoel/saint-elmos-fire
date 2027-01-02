import { useState, type ComponentProps } from 'react';
import { DotsThree, ArrowsIn, ArrowsOut, X, TerminalWindow, Chats } from '@phosphor-icons/react';
import { Tooltip } from '@elmo/ui/Tooltip';
import { ChatMenu } from '@elmo/chat-lifecycle/ChatMenu';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { PaneHandOff } from '@elmo/chat-lifecycle/orca/components/native-chat/pane/actions/HandOffButton';
import { TabBarNewChat, type NewTerminal } from '@elmo/chat-lifecycle/orca/components/tab-bar/TabBarNewChat';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import type { NewChatTarget } from '@elmo/chat-lifecycle/NewChatDialog';
import { HIDE_HINT } from '@elmo/chat-lifecycle/PanelPieces';
import { ChatSettingsButton } from '@elmo/transcript/orca/components/native-chat/ChatSettingsButton';
import TabGroupPanel from '@elmo/transcript/orca/components/tab-group/TabGroupPanel';
import type { PaneTab } from '@elmo/transcript/orca/components/tab-bar/SortableTab';
import { isAgentTab, isChatTab, isFileTab } from '@elmo/transcript/orca/store/split-model';
import { agentOf } from '@elmo/orca-client/offers';
import { agentName, rowState, STATE_WORDS, type PlacedChat } from '@elmo/orca-client/orca-tree';
import { chatTitleText } from '@elmo/orca-client/chat-title';
import { appAgentOf, appNameOf, useNoTerminalReason } from '@elmo/orca-client/homes';
import { ChatTabGlyph } from '@elmo/side-pane/ChatRowContent';
import { BotAvatar } from '@elmo/side-pane/bot-page/BotAvatar';
import { PaneTabMarks } from '@elmo/side-pane/PaneTabMarks';
import { chatWorking, marksChat } from './chat-working';

const HIDE_ACTION = { verb: 'Hide', hint: HIDE_HINT } as const;
const NO_ITEMS: readonly ItemView[] = [];

export function chatPaneTab(id: string, chat: PlacedChat | undefined, voiceOn: string | null, options?: {
  title?: string;
  labelPrefix?: string;
  agent?: string | null;
  laneWorking?: boolean | null;
}): PaneTab {
  const working = chatWorking(chat, options?.laneWorking ?? null);
  const agent = chat?.agent ?? options?.agent ?? '';
  // An Orca bot's chats: its Home's tab is "Home", and each tab shows the bot's picture, as Orca's bot page draws them.
  const bot = chat?.workspace.bot;
  const title = options?.title ?? (chat?.botHome ? 'Home' : chat?.title) ?? appNameOf(id);
  return {
    id,
    title,
    hint: chat?.tab ? `${chatTitleText(title)}\n${agentName(agentOf(id, agent))} · ${STATE_WORDS[rowState(chat)]}` : undefined,
    labelPrefix: options?.labelPrefix,
    agent,
    glyph: bot ? <span className="mr-1.5 shrink-0 inline-flex" data-bot-tab-glyph=""><BotAvatar bot={bot} /></span>
      : <ChatTabGlyph sessionId={id} agent={agent || (chat ? '' : appAgentOf(id))} chat={chat} working={working} className="mr-1.5 shrink-0" />,
    glyphIsMark: true,
    status: chat ? <PaneTabMarks chat={marksChat(chat, working)} voiceOn={id === voiceOn} /> : null,
    working,
    hostTab: chat?.tab,
    ...(chat?.botHome ? { askBeforeClose: true } : {}),
  };
}

type PanelProps = ComponentProps<typeof TabGroupPanel>;

/** A tab that asks before it closes (an Orca bot's pinned Home) asks first: Orca's "Close pinned tab?". */
export function closeAsking(tabs: readonly PaneTab[], close: ((tabId: string) => void) | undefined,
  ask: ((onConfirm: () => void) => void) | undefined): ((tabId: string) => void) | undefined {
  if (!close || !ask) return close;
  return (tabId) => (tabs.find((tab) => tab.id === tabId)?.askBeforeClose ? ask(() => close(tabId)) : close(tabId));
}

/** Fire's chat rail. Each door supplies its chats, selection and launch destination. */
/** A terminal agent's switch in its pane's title bar, as Orca's pane title actions: "Show terminal" in the chat view,
 *  "Continue in chat" in the terminal view (terminal-agents.tsx). */
export type ViewSwitch = { view: 'chat' | 'terminal'; onSwitch: () => void };

/** Orca's "Continue in terminal" (NativeChatResumeInCliButton): the chat's conversation forked into its CLI in a terminal.
 *  Where it can't work it stays in its place, greyed, and says why. */
export type ForkSource = { chat: string; workspace: string };

function ContinueInTerminalButton({ source, groupId }: { source: ForkSource; groupId: string }) {
  const lifecycle = useChatLifecycle();
  const label = 'Continue in terminal';
  const reason = useNoTerminalReason(source.chat);
  const pending = lifecycle?.launching?.has(`fork:${source.chat}`) ?? false;
  if (!lifecycle?.continueInTerminal) return null;
  return (
    <Tooltip label={reason ?? label} side="bottom">
      <button type="button" className="fm-handoff-trigger" aria-label={label} data-continue-in-terminal
        aria-disabled={reason ? true : undefined} aria-description={reason ?? undefined}
        disabled={pending} aria-busy={pending || undefined}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); if (!reason) lifecycle?.continueInTerminal?.(source.chat, source.workspace, groupId); }}>
        <TerminalWindow aria-hidden />
      </button>
    </Tooltip>
  );
}

function ViewSwitchButton({ view, onSwitch }: ViewSwitch) {
  const label = view === 'chat' ? 'Show terminal' : 'Continue in chat';
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className="fm-handoff-trigger" aria-label={label} data-agent-view-switch={view}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); onSwitch(); }}>
        {view === 'chat' ? <TerminalWindow aria-hidden /> : <Chats aria-hidden />}
      </button>
    </Tooltip>
  );
}

export function ChatTabGroup({ newChatTarget, newTerminal, newBrowser, handoff, handoffAvailable = true, chatActions = true, onHandedOff,
  onCloseTab, onFileTabContextMenu, paneExpanded, onTogglePaneExpand, viewSwitch, forkSource, ...panel }: Omit<
  PanelProps, 'actions' | 'newTab' | 'closeAction' | 'onTabContextMenu'
> & {
  newChatTarget: NewChatTarget | null;
  /** The "+" menu's New Terminal for this pane (Fire's floor); none where terminals aren't offered. */
  newTerminal?: NewTerminal | null;
  /** The "+" menu's Browser: the page beside this pane's chat; none without a chat. */
  newBrowser?: NewTerminal | null;
  handoff?: ComponentProps<typeof PaneHandOff>['startRequest'];
  handoffAvailable?: boolean;
  chatActions?: boolean;
  onHandedOff?: (sessionId: string) => void;
  onFileTabContextMenu?: PanelProps['onTabContextMenu'];
  paneExpanded?: boolean;
  onTogglePaneExpand?: () => void;
  viewSwitch?: ViewSwitch | null;
  /** The chat in front, when Orca can continue it in a terminal (its title bar's "Continue in terminal"). */
  forkSource?: ForkSource | null;
}) {
  const lifecycle = useChatLifecycle();
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number } | null>(null);
  const closePane = lifecycle?.closeSplitPane;
  const showPaneMenu = panel.isFocused && panel.hasSplitGroups && !!closePane;
  return (
    <TabGroupPanel
      {...panel}
      onCloseTab={closeAsking(panel.tabs, onCloseTab ?? (lifecycle ? lifecycle.hide ?? lifecycle.requestClose : undefined),
        lifecycle?.askPinnedClose)}
      closeAction={lifecycle?.hide ? HIDE_ACTION : undefined}
      onTabContextMenu={(sessionId, event) => {
        event.preventDefault();
        if (isFileTab(sessionId)) onFileTabContextMenu?.(sessionId, event);
        else if (!isChatTab(sessionId) || isAgentTab(sessionId)) return; // a terminal's or a terminal agent's: no chat menu
        else lifecycle?.openChatMenu?.(sessionId, { x: event.clientX, y: event.clientY }, { anchor: event.currentTarget, groupId: panel.groupId, splitPane: panel.hasSplitGroups, otherTabs: panel.tabs.filter((tab) => tab.id !== sessionId).map((tab) => tab.id) });
      }}
      newTab={<TabBarNewChat target={newChatTarget} newTerminal={newTerminal} newBrowser={newBrowser} />}
      actions={chatActions ? (
        <>
          {showPaneMenu ? <>
            <button type="button" className="fm-handoff-trigger" aria-label="Pane Actions" title="Pane Actions"
              aria-haspopup="menu" aria-expanded={!!paneMenu} onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                setPaneMenu((open) => open ? null : { x: rect.left, y: rect.bottom });
              }}><DotsThree aria-hidden weight="bold" /></button>
            {paneMenu ? <ChatMenu at={paneMenu} onClose={() => setPaneMenu(null)} items={[
              ...(onTogglePaneExpand ? [{
                key: 'pane-expand', label: paneExpanded ? 'Collapse pane' : 'Expand pane',
                icon: paneExpanded ? <ArrowsIn /> : <ArrowsOut />, onSelect: onTogglePaneExpand,
              }] : []),
              { key: 'split-close', label: 'Close split pane', icon: <X />, onSelect: () => closePane(panel.tabs.map((tab) => tab.id)) },
            ]} /> : null}
          </> : null}
          {forkSource && forkSource.chat === panel.activeTabId ? <ContinueInTerminalButton source={forkSource} groupId={panel.groupId} /> : null}
          {panel.isFocused && panel.activeTabId && handoffAvailable ? (
            <PaneHandOff sessionId={panel.activeTabId} items={NO_ITEMS} destination={newChatTarget}
              onStarted={onHandedOff} startRequest={handoff} />
          ) : null}
          <ChatSettingsButton />
        </>
      ) : viewSwitch ? <ViewSwitchButton {...viewSwitch} /> : undefined}
    />
  );
}
