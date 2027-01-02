// Fire host file: the close / reopen / start / open-in-Orca
// flows, shared by the side panel and the pane tab strip through one context.
//   Close: Orca's close (agentSession.close + session.tabs.close). Orca's socket never asks, so Fire
//     does, in one line with the stakes, when the chat is busy ("Stop the running agent and close?"); the
//     server refuses a working chat without stop, so the question also comes when Fire's view was stale.
//   Reopen: agentSession.reveal, then the chat opens in the focused pane, history intact.
//   Start: the new-chat dialog (NewChatDialog), then the new chat opens in the focused pane.
//   Open in Orca: select the spot, bring Orca forward, say in one line what to do there.
// A close says nothing, as in Orca
// (store/slices/tabs/tabs-close-actions.ts @ ccd4592 shows no toast); the "N closed" fold is the trace. The lines
// that stay (Open in Orca's hint, an error) take Orca's toast form (sonner: a close button, 4 s) and sit above the
// control dock, where they cover no control. The same line is `notify` for other pieces
// (the image viewer's Copy as PNG words), as Orca's viewer uses its toast.
// The tab strip's "+" (Orca's new-tab menu): `launch` starts an agent's chat at once (the same start
// route as the dialog, agent.launch, with the agent's own default model) and opens it in the pane whose "+" asked,
// as Orca's launchAgentInNewTab opens it in that group; the dialog started from a "+" opens its chat there too. A
// failed launch says why in the same one line.
// A chat can disappear from view without being stopped:
// closing hides a chat, it never stops it. `hide` (the x on a pane tab and on a panel row) takes the chat out of this
// door's panes and ordinary list and leaves it running (POST .../hide; Orca is never told); it waits in its
// workspace's "hidden" fold, and `show` brings it back into the focused pane. Neither asks nor says anything (the fold
// is the trace). "Stop and close" is the close above (`requestClose`), now a separate row in a chat's menu
// (`openChatMenu`, a right-click on a pane tab or a panel row: ChatMenu.tsx), asked first when the chat works.
// The question is the user's alone (its button is human-only for an agent's
// controls walk), and the user can answer it by voice: while it shows, the engine knows the chat (close-ask.ts), a
// spoken yes stops and closes it and a no keeps it; the page then puts the question away.
// Rename by hand, the traditional way, as Orca does it: Orca @ ccd4592 renames
// a chat on its tab: "Change Title" (a pencil) in the tab menu (SortableTabContextMenu.tsx), after the close group, or
// a double-click on the title (SortableTab.tsx); the field is the title, selected; Enter or a click away keeps it,
// Escape drops it (use-sortable-tab-rename.ts). A blank name says "Enter a name" and sends nothing; a
// failure says "Couldn't rename this chat" (structured-chat-rename.ts). Here the row sits in the one chat menu (a pane
// tab's and a panel row's) and opens the field where the menu was asked for. `rename` draws the new name at once
// (chat-rename.ts) and, when the app says no, brings the old one back with the app's own words after Orca's. Another
// app's chat has the row when its app offers rename; when it doesn't, the row is greyed with the app's own words
// (its bridge's notOffered), or left out when it gave none. Nothing is checked here: the app's answer is what counts.
// Orca's ⌘R (tab.rename) is not bound: in a browser tab it is the page's reload.
'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from '@elmo/ui/dismiss';
import { CloseButton } from '@elmo/ui/CloseButton';
import {
  CloseNeedsConfirm,
  PinnedCloseNeedsConfirm,
  type PinClose,
  closeChat,
  isBusy,
  openInOrca as openInOrcaRoute,
  startBotChat as startBotChatRoute,
  continueInTerminal as continueInTerminalRoute,
  type BotChatStart,
  reopenChat,
  startChat,
  type OrcaAction,
} from '@elmo/orca-client/chat-lifecycle-api';
import { hideChat, showChat } from '@elmo/orca-client/hidden-chats-api';
import { dropTitle, holdTitle, normalizeChatName, renameChat, settleTitle } from '@elmo/orca-client/chat-rename';
import { Eye, EyeSlash, PencilSimple, SquareSplitHorizontal, StopCircle, X } from '@phosphor-icons/react';
import { NewChatDialog, type NewChatTarget } from './NewChatDialog';
import { watchView } from '@elmo/ui/view-changes';
import { clearCloseAsk, openCloseAsk, readCloseAsk, spokenOutcome } from './close-ask';
import { ChatMenu, type ChatMenuEntry } from './ChatMenu';
import { FailedLine } from '@elmo/first-run/FailedLine';
import type { Failure } from '@elmo/first-run/downloads';
import { onSayLine } from '@elmo/ui/say-line';
import { toastPlacement, useToastLine } from './toast-line';
import { LifecycleContext, launchKey, type ChatLifecycle, type ChatMenuOptions, type LaunchOptions } from './lifecycle-context';
import { homeOfId, notOfferedReason, offers } from '@elmo/orca-client/offers';
import { pickHome } from '@elmo/orca-client/homes';
import { useAppDelete } from './app-delete';
import { canOpenChatRename, requestChatRename } from './orca/components/tab-bar/use-sortable-tab-rename';
import { useLiveChatActions, type LiveTabControls } from './LiveChatActions';
import './lifecycle.css';

export { useChatLifecycle } from './lifecycle-context';

type Ask = { sessionId: string; rect: DOMRect | null; pin?: PinClose };
type Menu = { sessionId: string; at: Readonly<{ x: number; y: number }>; options: ChatMenuOptions };

function anchorRect(sessionId: string, anchor?: Element | null): DOMRect | null {
  const element =
    anchor ??
    document.querySelector(`[data-tab-id="${CSS.escape(sessionId)}"]`) ??
    document.querySelector(`[data-session-id="${CSS.escape(sessionId)}"]`);
  return element ? element.getBoundingClientRect() : null;
}

/** The pane that shows this chat's tab. */
const paneOfTab = (sessionId: string) => document.querySelector(`[data-tab-id="${CSS.escape(sessionId)}"]`)
  ?.closest<HTMLElement>('[data-tab-group-id]')?.dataset.tabGroupId;

/** The context's value, the same object while what it holds stays the same (the chats in flight, those starting, the
 *  tab preferences, which actions there are): its functions call this render's own. The host's functions are new
 *  whenever its tree is, and every row in the side panel reads this context, so a new value on every tree drew every
 *  row again on every live change (performance). */
function useSteadyValue(value: ChatLifecycle): ChatLifecycle {
  const latest = useRef(value);
  latest.current = value;
  const calls = useRef(new Map<string, (...args: unknown[]) => unknown>());
  const steady = useRef<{ value: ChatLifecycle; held: readonly unknown[] } | null>(null);
  const held: unknown[] = [];
  for (const [key, field] of Object.entries(value)) held.push(key, typeof field === 'function' ? calls : field);
  const before = steady.current?.held;
  if (!steady.current || !before || before.length !== held.length || held.some((field, at) => !Object.is(field, before[at]))) {
    const next: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      if (typeof field !== 'function') { next[key] = field; continue; }
      let call = calls.current.get(key);
      if (!call) {
        call = (...args: unknown[]) => (latest.current as unknown as Record<string, (...args: unknown[]) => unknown>)[key](...args);
        calls.current.set(key, call);
      }
      next[key] = call;
    }
    steady.current = { value: next as ChatLifecycle, held };
  }
  return steady.current.value;
}

export function ChatLifecycleProvider({
  children,
  chatState,
  chatTitle,
  onClosed,
  onOpened,
  refreshTree,
  orderLabel,
  startRequest,
  liveControls,
}: {
  children: ReactNode;
  /** The tree's status word for a chat (working, blocked, waiting, …), to ask before stopping it. */
  chatState: (sessionId: string) => string | null | undefined;
  /** The chat's title, for the spoken answer's words ("Stopped and closed <title>."). */
  chatTitle?: (sessionId: string) => string | null | undefined;
  /** The chat left Orca: take it out of the panes. */
  onClosed: (sessionId: string) => void;
  /** A chat to show: in `groupId`'s pane when given (a pane's "+"), else in the focused pane (reopened or new). */
  onOpened: (sessionId: string, groupId?: string | null) => void;
  refreshTree: () => Promise<void>;
  orderLabel?: string;
  liveControls?: LiveTabControls;
  startRequest?: (request: Parameters<typeof startChat>[0], target: NewChatTarget, requestId: string) => Promise<string>;
}) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [newChat, setNewChat] = useState<{ target: NewChatTarget; requestId?: string } | null>(null);
  const startIn = useCallback((target: NewChatTarget) => {
    setNewChat({ target, requestId: startRequest ? crypto.randomUUID() : undefined });
  }, [startRequest]);
  const [launching, setLaunching] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const recentlyClosed = useRef<string[]>([]);
  // When each closed chat closed, so Reopen Closed Tab can weigh the newest against a closed terminal (Orca's one stack).
  const closedTimes = useRef(new Map<string, number>());
  const previousPanes = useRef(new Map<string, string>());
  // Those whose closed tab only hid them (they kept running): they come back by being shown again.
  const hiddenTabs = useRef(new Set<string>());
  const remember = useCallback((sessionId: string, groupId: string | undefined, hidden: boolean) => {
    if (groupId) previousPanes.current.set(sessionId, groupId);
    if (hidden) hiddenTabs.current.add(sessionId); else hiddenTabs.current.delete(sessionId);
    recentlyClosed.current = [sessionId, ...recentlyClosed.current.filter((id) => id !== sessionId)];
    closedTimes.current.set(sessionId, Date.now());
  }, []);
  const { line: toast, say, dismiss: dismissToast } = useToastLine();
  const [failure, setFailure] = useState<{ failure: Failure; closed?: () => void } | null>(null);
  const notifyFailure = useCallback((next: Failure | null, closed?: () => void) => setFailure((now) => (
    !next ? null : now && now.failure.error === next.error && now.failure.errorDetails === next.errorDetails ? now : { failure: next, closed })), []);
  useEffect(() => onSayLine(say), [say]);
  const mark = useCallback((sessionId: string, on: boolean) => {
    setPending((was) => {
      const next = new Set(was);
      if (on) next.add(sessionId); else next.delete(sessionId);
      return next;
    });
  }, []);

  const doClose = useCallback(async (sessionId: string, stop: boolean, rect: DOMRect | null, pin?: PinClose) => {
    mark(sessionId, true);
    try {
      const groupId = pin ? paneOfTab(sessionId) : undefined;
      await closeChat(sessionId, stop, fetch, pin);
      remember(sessionId, groupId, false);
      onClosed(sessionId);
      await refreshTree();
    } catch (error) {
      if (error instanceof CloseNeedsConfirm) setAsk({ sessionId, rect, pin });
      else if (error instanceof PinnedCloseNeedsConfirm) say("Pinned. Unpin it to close");
      else say(error instanceof Error ? error.message : String(error));
    } finally {
      mark(sessionId, false);
    }
  }, [mark, onClosed, refreshTree, remember, say]);

  // The x. Out of the panes and the ordinary list; the chat keeps running in Orca. A tab closed so can be reopened.
  const hide = useCallback((sessionId: string, closedTab = false) => {
    const groupId = closedTab ? paneOfTab(sessionId) : undefined;
    mark(sessionId, true);
    void hideChat(sessionId)
      .then(async () => {
        if (closedTab) remember(sessionId, groupId, true);
        onClosed(sessionId);
        await refreshTree();
      })
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)))
      .finally(() => mark(sessionId, false));
  }, [mark, onClosed, refreshTree, remember, say]);

  // From the hidden fold back into the focused pane (listed first, so the panes' prune keeps it).
  const show = useCallback((sessionId: string) => {
    recentlyClosed.current = recentlyClosed.current.filter((id) => id !== sessionId);
    mark(sessionId, true);
    void showChat(sessionId)
      .then(async () => {
        await refreshTree();
        onOpened(sessionId);
      })
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)))
      .finally(() => mark(sessionId, false));
  }, [mark, onOpened, refreshTree, say]);

  // While the question shows, the user can answer it by voice (close-ask.ts): the engine knows the chat, the page
  // watches for the spoken answer, and the question is cleared when it goes, however it goes.
  const askedId = ask?.pin === 'force' ? null : ask?.sessionId ?? null;
  const titleRef = useRef(chatTitle);
  titleRef.current = chatTitle;
  useEffect(() => {
    if (!askedId) return;
    const opened = openCloseAsk(askedId, titleRef.current?.(askedId) ?? null);
    const { stop } = watchView('close', async () => {
      await opened;
      return readCloseAsk();
    }, (state) => {
      const outcome = spokenOutcome(state, askedId);
      if (!outcome) return;
      setAsk((current) => (current?.sessionId === askedId ? null : current));
      if (outcome === 'closed') {
        onClosed(askedId);
        void refreshTree().catch(() => {});
      }
    });
    return () => {
      stop();
      void opened.then(() => clearCloseAsk(askedId));
    };
  }, [askedId, onClosed, refreshTree]);

  const openChatMenu = useCallback((sessionId: string, at: Readonly<{ x: number; y: number }>, options: ChatMenuOptions = {}) => {
    setMenu({ sessionId, at, options });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);

  // Rename by hand: the new name at once; the app's answer settles it, or brings the old one back with its words.
  const rename = useCallback((sessionId: string, title: string) => {
    const name = normalizeChatName(title);
    if (name === null) {
      say("Enter a name"); // Orca's words: clearing would leave the chat with no name
      return;
    }
    const token = holdTitle(sessionId, name);
    void renameChat(sessionId, name)
      .then(async () => {
        settleTitle(sessionId, token);
        await refreshTree();
      })
      .catch((error: unknown) => {
        dropTitle(sessionId, token);
        const words = error instanceof Error ? error.message : String(error);
        say(words ? `Couldn't rename this chat. ${words}` : "Couldn't rename this chat");
      });
  }, [refreshTree, say]);

  const bringBack = useCallback((sessionId: string, home: string | null) => {
    recentlyClosed.current = recentlyClosed.current.filter((id) => id !== sessionId);
    mark(sessionId, true);
    void (hiddenTabs.current.has(sessionId) ? showChat(sessionId) : reopenChat(sessionId))
      .then(async () => {
        if (home) pickHome(home); // each app has its own panes: the chat comes back in its own app's
        await refreshTree();
        const groupId = previousPanes.current.get(sessionId);
        const original = groupId && document.querySelector(`[data-tab-group-id="${CSS.escape(groupId)}"]`);
        onOpened(sessionId, original ? groupId : undefined);
        previousPanes.current.delete(sessionId);
      })
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)))
      .finally(() => mark(sessionId, false));
  }, [mark, onOpened, refreshTree, say]);
  const reopen = useCallback((sessionId: string) => bringBack(sessionId, null), [bringBack]);

  const launch = useCallback((target: NewChatTarget, agent: string, options?: LaunchOptions) => {
    const key = launchKey(target);
    if (inFlight.current.has(key)) return; // one start per pane at a time
    inFlight.current.add(key);
    setLaunching(new Set(inFlight.current));
    const request = { worktree: target.worktreeId, agent };
    // An agent that opens in a terminal (Orca's "Open agents as"): its own CLI, through the engine's start (surface 'terminal').
    const started = options?.terminal ? startChat({ ...request, terminal: true })
      : startRequest ? startRequest(request, target, crypto.randomUUID()) : startChat(request, fetch, target.launchCommand);
    void started
      .then(async (sessionId) => {
        await refreshTree();
        onOpened(sessionId, target.groupId);
        options?.opened?.(sessionId);
      })
      .catch((error: unknown) => (options?.failed ?? say)(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        inFlight.current.delete(key);
        setLaunching(new Set(inFlight.current));
      });
  }, [onOpened, refreshTree, say, startRequest]);

  const startBotChat = useCallback((botId: string, start: BotChatStart = {}, groupId?: string | null) => {
    const key = `bot:${botId}`;
    if (inFlight.current.has(key)) return; // one start per bot at a time
    inFlight.current.add(key);
    setLaunching(new Set(inFlight.current));
    void startBotChatRoute(botId, start)
      .then(async (sessionId) => {
        await refreshTree();
        onOpened(sessionId, groupId);
      })
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        inFlight.current.delete(key);
        setLaunching(new Set(inFlight.current));
      });
  }, [onOpened, refreshTree, say]);

  const continueInTerminal = useCallback((chat: string, workspace: string, groupId?: string | null) => {
    const key = `fork:${chat}`;
    if (inFlight.current.has(key)) return; // one fork per chat at a time, as Orca's button waits
    inFlight.current.add(key);
    setLaunching(new Set(inFlight.current));
    void continueInTerminalRoute(chat, workspace)
      .then(async (sessionId) => {
        await refreshTree();
        onOpened(sessionId, groupId);
      })
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        inFlight.current.delete(key);
        setLaunching(new Set(inFlight.current));
      });
  }, [onOpened, refreshTree, say]);

  const openInOrca = useCallback((action: OrcaAction, target: { worktree?: string; sessionId?: string; bot?: string } = {}) => {
    void openInOrcaRoute(action, target)
      .then(say)
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)));
  }, [say]);

  const live = useLiveChatActions({
    controls: liveControls, menu, say, refreshTree, onOpened, reopen,
    closeOthers: async (ids) => {
      const close = ids.filter((id) => !liveControls?.tab(id)?.pinned);
      for (const id of close) await doClose(id, true, null, 'protect');
    },
  });

  const askPinned = liveControls ? live.askPinned : undefined;
  const confirmActive = liveControls ? live.prefs.confirmActive : true;
  const confirmPinned = liveControls ? live.prefs.confirmPinned : false;
  const requestClose = useCallback((sessionId: string, anchor?: Element | null, state?: string | null) => {
    const rect = anchorRect(sessionId, anchor);
    const close = (pin?: PinClose) => {
      const busy = isBusy(state ?? chatState(sessionId));
      if (busy && confirmActive) setAsk({ sessionId, rect, pin });
      else void doClose(sessionId, !confirmActive, rect, pin);
    };
    if (confirmPinned && liveControls?.tab(sessionId)?.pinned && askPinned) askPinned(() => close('force'));
    else close(liveControls ? (confirmPinned ? 'protect' : 'force') : undefined);
  }, [askPinned, chatState, confirmActive, confirmPinned, doClose, liveControls]);
  const reopenLast = () => {
    // One that undo already brought back is no longer closed.
    recentlyClosed.current = recentlyClosed.current.filter((id) => !hiddenTabs.current.has(id) || !paneOfTab(id));
    const id = recentlyClosed.current[0];
    if (!id) return null;
    bringBack(id, liveControls ? null : homeOfId(id));
    return id;
  };
  const closedAt = () => {
    const id = recentlyClosed.current[0];
    return id ? closedTimes.current.get(id) ?? null : null;
  };

  const base = useMemo<ChatLifecycle>(
    () => ({ requestClose, hide, show, openChatMenu, rename, reopen, startIn, launch, launching, openInOrca, startBotChat, continueInTerminal, pending, notify: say, notifyFailure }),
    [requestClose, hide, show, openChatMenu, rename, reopen, startIn, launch, launching, openInOrca, startBotChat, continueInTerminal, pending, say, notifyFailure],
  );
  // Without the live tabs a chat of an app connected on its own still comes back (its app reopens it), and so does any chat
  // its closed tab only hid; one of Orca's own that was closed doesn't.
  const lastClosed = recentlyClosed.current[0];
  // The question before an action is the window's own, with the live tabs or without: a terminal of any app asks it.
  const always = { ...base, askConfirm: live.askConfirm };
  const value = useSteadyValue(liveControls ? {
    ...always, liveTabs: live.prefs, setTabPreferences: live.savePreferences, closeSplitPane: live.closeSplitPane,
    previewClosed: live.preview, openCrewParty: live.openParty, fork: live.fork, reopenLast, lastClosedAt: closedAt, askPinnedClose: live.askPinned,
    sessionHistory: live.history,
  } : lastClosed && homeOfId(lastClosed) === null && !hiddenTabs.current.has(lastClosed) ? always : { ...always, reopenLast, lastClosedAt: closedAt });

  const appDelete = useAppDelete(menu, { title: (id) => titleRef.current?.(id), say, refreshTree });

  const menuItems = (open: Menu): ChatMenuEntry[] => {
    const { sessionId, options } = open;
    return [
      options.hidden
        ? { key: 'show', label: 'Show', icon: <Eye />, onSelect: () => show(sessionId) }
        : { key: 'hide', label: 'Hide', icon: <EyeSlash />, onSelect: () => hide(sessionId) },
      ...(options.openBeside ? [{ key: 'open-beside', label: 'Open Beside', icon: <SquareSplitHorizontal />, onSelect: options.openBeside }] : []),
      // Every layer for any app: another app's chat closes here only when that app offers close and reopen.
      ...(offers(sessionId, 'closeReopen')
        ? ['separator' as const, { key: 'stop-and-close', label: 'Stop and close', icon: <StopCircle />, onSelect: () => requestClose(sessionId, options.anchor, options.state) }]
        : []),
      ...renameRow(sessionId, options.anchor),
      ...appDelete.entries(open),
      ...live.entries(sessionId, options),
    ];
  };

  return (
    <LifecycleContext.Provider value={value}>
      {children}
      {live.dialog}
      {appDelete.question}
      {menu ? <ChatMenu key={`${menu.sessionId}:${menu.at.x}:${menu.at.y}`} at={menu.at} items={menuItems(menu)} onClose={closeMenu} /> : null}
      {ask ? (
        <CloseConfirm
          rect={ask.rect}
          onCancel={() => setAsk(null)}
          onConfirm={() => {
            const { sessionId, rect, pin } = ask;
            setAsk(null);
            void doClose(sessionId, true, rect, pin);
          }}
        />
      ) : null}
      {newChat ? (
        <NewChatDialog
          target={newChat.target}
          orderLabel={orderLabel}
          startRequest={startRequest && newChat.requestId
            ? (request) => startRequest(request, newChat.target, newChat.requestId!)
            : undefined}
          onClose={() => setNewChat(null)}
          onAdded={refreshTree}
          onStarted={async (sessionId) => {
            setNewChat((current) => current === newChat ? null : current);
            await refreshTree();
            onOpened(sessionId, newChat.target.groupId);
          }}
        />
      ) : null}
      {toast ? <Toast key={toast.key} onDismiss={dismissToast}><span className="fm-line-text">{toast.text}</span></Toast>
        : failure ? <Toast stays onDismiss={() => { setFailure(null); failure.closed?.(); }}><FailedLine className="fm-line-text" failure={failure.failure} /></Toast> : null}
    </LifecycleContext.Provider>
  );
}

/** Orca's "Change Title", after a separator: on Orca's chats, and on another app's when it offers rename; greyed with
 *  the app's own words when it doesn't, left out when it gave none, or when no place draws the chat's name as a field
 *  (a hidden row). */
function renameRow(sessionId: string, anchor?: Element | null): ChatMenuEntry[] {
  const label = 'Change title';
  if (!canOpenChatRename(sessionId)) return [];
  if (offers(sessionId, 'rename')) {
    return ['separator', { key: 'rename', label, icon: <PencilSimple />, onSelect: () => requestChatRename(sessionId, anchor ?? null) }];
  }
  const why = notOfferedReason(sessionId, 'rename');
  return why ? ['separator', { key: 'rename', label, icon: <PencilSimple />, disabled: true, detail: why }] : [];
}

/** One line with the stakes, next to what was clicked. Escape or a click away cancels. */
function CloseConfirm({ rect, onCancel, onConfirm }: { rect: DOMRect | null; onCancel: () => void; onConfirm: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useDismiss(true, onCancel, [root]);
  useEffect(() => {
    root.current?.querySelector<HTMLButtonElement>('[data-confirm]')?.focus({ focusVisible: false } as FocusOptions);
  }, []);
  const style = rect
    ? { top: Math.min(rect.bottom + 6, window.innerHeight - 56), left: Math.max(8, Math.min(rect.left, window.innerWidth - 340)) }
    : { top: 72, left: Math.max(8, window.innerWidth / 2 - 160) };
  return createPortal(
    <div
      ref={root}
      className="fm-close-confirm"
      role="alertdialog"
      aria-modal="true"
      aria-label="Stop the running agent and close?"
      style={style}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span className="fm-close-confirm-text">Stop the running agent and close?</span>
      {/* The user's own answer; an agent's controls walk never clicks it (@elmo/surface/controls). */}
      <button type="button" className="fm-overlay-control fm-overlay-control--danger" data-confirm="" data-surface-human-only="" onClick={onConfirm}>
        Stop and close
      </button>
      <CloseButton onClose={onCancel} small />
    </div>,
    document.body,
  );
}

/**
 * The one-line notice, in Orca's toast form (sonner with closeButton, components/ui/sonner.tsx @ ccd4592): the
 * line and a close button; it goes by itself after TOAST_MS (useToastLine). Placed above the control dock
 * (toastPlacement), centred on it, so it never covers a control; with no dock, near the window's foot. A failure
 * (`stays`) takes the same place while no such line is up, and goes only with its close button.
 */
function Toast({ children, stays = false, onDismiss }: { children: ReactNode; stays?: boolean; onDismiss: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useDismiss(!stays, onDismiss, [root]);
  const [style, setStyle] = useState(() => toastPlacement(dockTop(), window.innerHeight));
  useEffect(() => {
    const place = () => setStyle(toastPlacement(dockTop(), window.innerHeight));
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, []);
  // One that stays can be up before a chat opens: it moves above that chat's dock when the floor draws it, and goes
  // along when the dock changes its size, or the transcript does as the chat's line comes and goes.
  useEffect(() => {
    if (!stays) return;
    let frame = 0;
    const place = () => {
      const next = toastPlacement(dockTop(), window.innerHeight);
      setStyle((now) => (now?.left === next?.left && now?.bottom === next?.bottom ? now : next));
    };
    const sizes = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); });
    for (const part of [dockItself()?.parentElement, ...document.querySelectorAll('.fm-rail-host')]) if (part) sizes.observe(part);
    place();
    return () => { cancelAnimationFrame(frame); sizes.disconnect(); };
  });
  return createPortal(
    <div ref={root} className="fm-line fm-lifecycle-toast" role="status" style={style ?? undefined}>
      {children}
      <CloseButton onClose={onDismiss} small />
    </div>,
    document.body,
  );
}

// A chat's own line at its foot (ChatFloor AttentionRow, below the transcript) stands on the dock, or in its place: the
// notice goes above that too, so neither covers the other.
const dockEdge = () => document.querySelector('.fm-rail-host ~ .fm-attention-line') ?? dockItself();
const dockItself = () => document.querySelector('.se-control-dock-resize-handle') ?? document.querySelector('[role="region"][aria-label^="Message "]');

/** The control dock's top edge and centre, read where the page draws it (the chat's line on it, its resize line, else the composer). */
function dockTop(): { top: number; centre: number } | null {
  const edge = dockEdge();
  if (!edge) return null;
  const box = edge.getBoundingClientRect();
  return { top: box.top, centre: box.left + box.width / 2 };
}
