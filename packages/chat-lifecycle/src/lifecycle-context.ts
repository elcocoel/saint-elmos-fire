// Fire host file: the lifecycle context on its own (no CSS), so the
// panel's pieces can read it anywhere, tests included. The provider is ChatLifecycle.tsx.
'use client';

import { createContext, useContext } from 'react';
import type { NewChatTarget } from './NewChatDialog';
import type { CrewRow } from '@elmo/orca-client/crew';
import type { TabPreferences } from './LiveChatActions';
import type { Failure } from '@elmo/first-run/downloads';
import type { BotChatStart, OrcaAction } from '@elmo/orca-client/chat-lifecycle-api';

/** Where a chat's menu opens (the pointer), and what it knows of the chat. */
export type ChatMenuOptions = Readonly<{
  /** The chat sits in its workspace's "hidden" fold: the menu offers Show instead of Hide. */
  hidden?: boolean;
  /** The chat's status word (working, blocked, …), so "Stop and close" asks first when it works. */
  state?: string | null;
  /** What was right-clicked: the question after "Stop and close" opens next to it. */
  anchor?: Element | null;
  groupId?: string;
  otherTabs?: readonly string[];
  crewParty?: CrewRow;
  crewMembers?: readonly CrewRow[];
  splitPane?: boolean;
  /** Open Beside (Orca's Open in New Window): the chat's workspace in a group on the right, on this chat. */
  openBeside?: () => void;
}>;

export type ChatLifecycle = {
  /** "Stop and close": Orca's close; asks first when the chat is busy (`state`, else the
   *  provider's own view, else the engine's refusal). `anchor` places the question. */
  requestClose: (sessionId: string, anchor?: Element | null, state?: string | null) => void;
  /** The x. The chat leaves this door's panes and ordinary list and keeps running; it waits in
   *  its workspace's "hidden" fold. Never asks, never reaches Orca. Optional, so older test providers still type. */
  hide?: (sessionId: string, closedTab?: boolean) => void;
  /** A hidden chat back in the ordinary list, opened in the focused pane. */
  show?: (sessionId: string) => void;
  /** A chat's menu (right-click on a pane tab or a panel row): Hide (or Show), then "Stop and close", then
   *  Orca's "Change Title". */
  openChatMenu?: (sessionId: string, at: Readonly<{ x: number; y: number }>, options?: ChatMenuOptions) => void;
  /** Rename by hand (Orca's tab rename): the chat's one name in its app. The name shows at once and comes
   *  back, with the app's words, if the app says no; a blank name says so and sends nothing. Optional, so older test
   *  providers still type. */
  rename?: (sessionId: string, title: string) => void;
  reopen: (sessionId: string) => void;
  liveTabs?: TabPreferences;
  setTabPreferences?: (next: TabPreferences) => void;
  closeSplitPane?: (ids: readonly string[]) => void;
  previewClosed?: (sessionId: string) => void;
  openCrewParty?: (address: string) => void;
  fork?: (sessionId: string, groupId?: string) => Promise<boolean>;
  /** Opens the chat closed last again: its id, or null when none was closed. */
  reopenLast?: () => string | null;
  /** When the chat reopenLast would bring back was closed (ms), or null when none was. */
  lastClosedAt?: () => number | null;
  /** Opens the new-chat dialog for a workspace. */
  startIn: (target: NewChatTarget) => void;
  /** The tab strip's "+" (Orca's new-tab menu): start `agent`'s chat in the target's workspace at once, with
   *  the agent's own default model, and open it in the target's pane. `opened` is told the new chat; `failed` takes the
   *  reason instead of the notice line. Optional, so older test providers still type. */
  launch?: (target: NewChatTarget, agent: string, options?: LaunchOptions) => void;
  /** Targets with a launch in flight, by `launchKey` (their "+" shows it). */
  launching?: ReadonlySet<string>;
  openInOrca: (action: OrcaAction, target?: { worktree?: string; sessionId?: string; bot?: string }) => void;
  /** New chat with one of Orca's bots (its + in the Bots group): started at once on the bot's own agent, then opened.
   *  Optional, so older test providers still type. */
  startBotChat?: (botId: string, start?: BotChatStart, groupId?: string | null) => void;
  /** Orca's "Continue in terminal": the chat's conversation forked into its CLI in a terminal, opened in that pane.
   *  Optional, so older test providers still type. */
  continueInTerminal?: (chat: string, workspace: string, groupId?: string | null) => void;
  /** Orca's "Close pinned tab?": `onConfirm` runs on Close Tab (an Orca bot's Home asks before it closes). */
  askPinnedClose?: (onConfirm: () => void) => void;
  /** Orca's Agent Session History on a chat that really ended (an Orca bot's Chats tab): its row opens it again. */
  sessionHistory?: (sessionId: string) => void;
  /** A question before an action, in the window's dialog: `onConfirm` runs on `label` (an Orca bot's New Home Chat). */
  askConfirm?: (title: string, text: string, label: string, onConfirm: () => void) => void;
  /** Chats with a close or reopen in flight (their rows show it). */
  pending: ReadonlySet<string>;
  /** The one-line notice (Orca's toast form), for other pieces' words: attachments A3, the image viewer's
   *  "Copied as PNG" / "Could not copy image". Optional, so older test providers still type. */
  notify?: (text: string) => void;
  /** A failure of the window's own (an app update that didn't go through), in the notice's place: the sentence, with
   *  Copy for the machine's text. It stays until the user closes it (`closed`) or null takes it away. */
  notifyFailure?: (failure: Failure | null, closed?: () => void) => void;
};

export type LaunchOptions = Readonly<{ terminal?: boolean; opened?: (sessionId: string) => void; failed?: (reason: string) => void }>;

/** A launch's key: its pane when it has one, else its workspace. */
export function launchKey(target: NewChatTarget): string {
  return target.groupId ?? target.worktreeId;
}

export const LifecycleContext = createContext<ChatLifecycle | null>(null);

/** The flows, or null where no provider is mounted (tests, previews): callers then show no actions. */
export function useChatLifecycle(): ChatLifecycle | null {
  return useContext(LifecycleContext);
}
