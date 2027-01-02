// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/tab-bar/tab-bar-surface.tsx (the "+" after a pane's tabs, "New tab"; its menu opens
//     at the "+"'s start edge, 6 px below, w-72, and leaves no focus on the "+" when it closes)
//   src/renderer/src/components/tab-bar/QuickLaunchButton.tsx (ProjectedAgentMenuItems: the loading placeholders,
//     "No agents detected", the default agent's shortcut on its row, "Agent settings…" at the foot)
//   src/renderer/src/components/agent/AgentLaunchPickerMenuRow.tsx (a row: the agent's icon and name, the shortcut,
//     and the "›" segment, "Configure {agent}", that opens the agent's setup; ArrowRight opens it too)
//   src/renderer/src/components/agent/AgentSettingsMenuItem.tsx
//   src/shared/keybindings/definitions-core-2.ts (tab.newAgent, "New agent tab (default agent)": Mod+Alt+T, macOS)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes ("create new chats by clicking next to the little tab on the top, just like
// you can do in Orca"):
//   1. A Fire pane holds chats only, so the menu is Orca's agent rows alone: no search entry, no terminal,
//      browser or file items, no CLI rows. The agents are Orca's chat agents installed for the pane's workspace
//      (GET /api/workspaces/agents), Orca's default first, then Orca's catalog order (tui-agent-selection.ts).
//   2. A row starts that agent's chat at once (the lifecycle's launch: agent.launch with the agent's own default
//      model) in the workspace of the pane's active chat, and the chat opens in this pane, as Orca's launch opens a
//      tab in that group. Orca's setup submenu (model, effort, a prompt) is Fire's New chat dialog, that agent
//      chosen, its chat opened in this pane too.
//   3. "Agent settings…" opens Orca's settings (Open in Orca, a one-line hint), where the default agent is set.
//   4. Orca's Radix DropdownMenu becomes a small menu in our tokens (the chat settings gear's pattern), in a portal
//      on <body> so the strip's overflow can't clip it, kept inside the window. Keyboard: the first row takes focus,
//      ArrowUp/ArrowDown/Home/End move, Enter starts, ArrowRight configures, Escape gives focus back to the "+".
//   5. After a start nothing keeps keyboard focus, so a held Space stays push-to-talk (Fire).
//   6. useNewChatShortcut: ⌘⌥T starts the default agent's chat for the focused pane, opened there (Orca's tab.newAgent;
//      macOS only, as Orca binds it).
//   7. The "+" press stops at the "+", as the gear's does: it is not a click that focuses the pane.
//   8. Phosphor icons (Plus, CaretRight, GearSix, CircleNotch) for lucide's; English labels (no i18n).
//   9. Terminals, from Orca 1.4.304's TabBarNewTabMenuContent: the menu opens with Orca's create row, its
//      icon buttons for new tabs that aren't agents, a line, then the agents. Fire's row has New Terminal alone (Orca's
//      square-terminal: Phosphor's TerminalWindow), its label and shortcut in its tooltip (tab.newTerminal, ⌘T); it opens
//      a terminal as a tab in this pane. Left and Right move along the row, Down to the agents; Orca's Customize "…" is
//      not here (one item). With no agent to start here the "+" still opens, with the row alone.
//  10. Where an agent opens, as Orca 1.4.309's "+" does it:
//      each row opens its agent where Orca's settings say (nativeChatPreferenceFor: the agent's own choice, else "Open
//      agents as"), a chat or its own CLI in a terminal (agent.launch, surface 'terminal'), opened in this pane as a tab
//      that flips between its terminal and its chat (terminal-agents.tsx). Its "›" setup offers Orca's "Open in" (Chat,
//      Terminal) for this once. ⌘⌥T opens the default agent the same way. Where the pane offers no terminals, a chat.
'use client';

import { useOrcaComposer } from '@elmo/orca-client/orca-live';
import { menuEnd } from '@elmo/ui/signs-edge';
import { useDismiss } from '@elmo/ui/dismiss';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { CaretRight, CircleNotch, GearSix, Globe, Plus, TerminalWindow } from '@phosphor-icons/react';
import { getShortcutState, shortcutLabel, subscribeToShortcuts } from '@elmo/ui/shortcuts';
import { surfaceActions } from '@elmo/surface/actions';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { Tooltip } from '@elmo/ui/Tooltip';
import { useAskAgain } from '@elmo/orca-client/ask-again';
import { workspaceAgentChoices, type AgentSurface } from '@elmo/orca-client/chat-lifecycle-api';
import { homeOfId, notOfferedReason, offers, useNotOffered, useOffers } from '@elmo/orca-client/offers';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import { orderAgentLaunchPickerAgents, pickTuiAgent } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-selection';
import { AgentIcon, agentIconName } from '@elmo/ui/orca/components/agent/AgentIcon';
import { launchKey, useChatLifecycle, type ChatLifecycle } from '../../../lifecycle-context';
import type { NewChatTarget } from '../../../NewChatDialog';
import '../agent-session-continuation/agent-session-continuation.css'; // .fm-handoff-spin, the hand-off's spinner
import './tab-bar-new-chat.css';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { botForWorkspace, subscribeBotRegistry } from '@elmo/orca-client/bot-space-facts';
import { BotNewChatMenu } from './BotNewChatMenu';

export const NEW_TAB_LABEL = 'New tab';
export const NEW_TERMINAL_LABEL = 'New Terminal';
export const BROWSER_LABEL = 'New Browser Tab';
/** A pane's way to open a terminal as one of its tabs (the host's; none where terminals aren't offered). */
export type NewTerminal = { run: () => void };
/** Orca's tab.newAgent on macOS (Mod+Alt+T), as Orca's formatKeybinding writes it. */
export const NEW_AGENT_SHORTCUT = shortcutLabel('tab.newAgent', 'darwin');
const PLACEHOLDERS = ['60%', '50%', '66%'];
const SIDE_OFFSET = 6; // px below the "+" (Orca's sideOffset)
const WINDOW_GUTTER = 8; // px kept from the window's edges (Orca: max-w-[calc(100vw-1rem)])

type Choices =
  | { state: 'loading' }
  | { state: 'ready'; agents: string[]; defaultAgent: string | null; surfaces: Readonly<Record<string, AgentSurface>> }
  | { state: 'failed'; message: string };

/** Each workspace's last answer, so a reopened menu shows its rows at once while they are asked again. */
const lastChoices = new Map<string, Extract<Choices, { state: 'ready' }>>();

async function readChoices(worktreeId: string): Promise<Extract<Choices, { state: 'ready' }>> {
  const { agents, defaultAgent, surfaces } = await workspaceAgentChoices(worktreeId);
  const ordered = orderAgentLaunchPickerAgents(defaultAgent, agents);
  const ready = { state: 'ready' as const, agents: ordered, defaultAgent: pickTuiAgent(defaultAgent, ordered), surfaces };
  lastChoices.set(worktreeId, ready);
  return ready;
}

/** The target a pane's "+" starts in: the workspace of its active chat, opened in that pane. */
export function paneNewChatTarget(
  groupId: string,
  chat: { agent: string; workspace: { id: string; name: string; branch?: string | null; unregistered: boolean } } | undefined,
): NewChatTarget | null {
  if (!chat || chat.workspace.unregistered) return null;
  const { id, name, branch } = chat.workspace;
  return { worktreeId: id, name, ...(branch !== undefined ? { branch } : {}), path: id.split('::')[1] ?? null, preferAgent: chat.agent, groupId };
}

/** An agent of Orca's by Orca's name; an app's own by the app's. */
const label = (agent: string, workspace: string) => (homeOfId(workspace) ? null : tuiAgentDisplayName(agent)) ?? agentIconName(agent);

/** Whether `agent` opens in a terminal from this "+": Orca says so, and the pane offers terminals. */
const inTerminal = (ready: Extract<Choices, { state: 'ready' }>, agent: string, terminals: boolean) =>
  terminals && ready.surfaces[agent] === 'terminal';

function blurActive(): void {
  (document.activeElement as HTMLElement | null)?.blur?.(); // a held Space goes to push-to-talk
}

/** The "+" at the end of a pane's tab strip and its menu: New Terminal (when the pane offers it), then the agents.
 *  Nothing when neither a chat nor a terminal can start here. */
export function TabBarNewChat({ target, newTerminal, newBrowser }: { target: NewChatTarget | null; newTerminal?: NewTerminal | null;
  /** The browser page beside the pane's chat. */
  newBrowser?: NewTerminal | null }) {
  const lifecycle = useChatLifecycle();
  const [open, setOpen] = useState(false);
  const [askHome, setAskHome] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // An Orca bot's pane: Orca's bot menu (New Home Chat, side chats on each agent), not the workspace's agents.
  const bot = useSyncExternalStore(subscribeBotRegistry, () => botForWorkspace(target?.worktreeId));
  const placeBotMenu = useCallback((): CSSProperties => {
    const trigger = button.current?.getBoundingClientRect();
    if (!trigger) return { visibility: 'hidden' };
    return { top: trigger.bottom + SIDE_OFFSET, left: Math.max(WINDOW_GUTTER, Math.min(trigger.left, menuEnd(trigger.bottom) - WINDOW_GUTTER - 288)) }; // ui-gate-ok: Orca's w-72 menu, as NewChatMenu keeps it inside the window
  }, []);
  // A new chat is core: another app's chat has the +; when that app can't start one, the + says why.
  const canStart = useOffers(target?.worktreeId, 'start');
  const cannot = useNotOffered(target?.worktreeId, 'start');
  const chats = !!lifecycle?.launch && !!target && (canStart || !!cannot);
  if (!lifecycle || (!chats && !newTerminal && !newBrowser)) return null;
  const busy = (target && lifecycle.launching?.has(launchKey(target))) ?? false;
  const opens = (chats && canStart) || !!newTerminal || !!newBrowser;
  return (
    <>
      <Tooltip label={opens ? NEW_TAB_LABEL : cannot ?? NEW_TAB_LABEL} side="bottom">
        <button
          ref={button}
          type="button"
          className="fm-tab-new"
          aria-label={NEW_TAB_LABEL}
          aria-haspopup={opens ? 'menu' : undefined}
          aria-disabled={opens ? undefined : true}
          aria-expanded={open}
          aria-busy={busy || undefined}
          data-tab-new-button=""
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            if (!opens) {
              if (cannot) lifecycle.notify?.(cannot); // the app's own reason, in one line; nothing starts
              blurActive();
              return;
            }
            setOpen((was) => !was);
          }}
        >
          {busy ? <CircleNotch className="fm-handoff-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
        </button>
      </Tooltip>
      {open && bot && target ? (
        <BotNewChatMenu bot={bot} lifecycle={lifecycle} groupId={target.groupId ?? null} anchor={button} place={placeBotMenu}
          onClose={(returnFocus) => {
            setOpen(false);
            if (returnFocus) button.current?.focus();
            else blurActive();
          }}
          onNewHomeChat={() => {
            const start = () => lifecycle.startBotChat?.(bot.id, { home: true }, target.groupId ?? null);
            // Orca's confirmation dialog in the window's own; at the "+" where the window has none.
            if (lifecycle.askConfirm) lifecycle.askConfirm('Start a new Home Chat?', `${bot.name} keeps its soul and memory, but not this conversation.`, 'New Home Chat', start);
            else setAskHome(true);
          }} />
      ) : null}
      {askHome && bot && button.current ? (
        <ActionConfirm destructive={false}
          pending={{ action: { label: 'New Home Chat' }, trigger: button.current, title: 'Start a new Home Chat?',
            question: `${bot.name} keeps its soul and memory, but not this conversation.` }}
          onClose={() => setAskHome(false)}
          onConfirm={() => { setAskHome(false); lifecycle.startBotChat?.(bot.id, { home: true }, target?.groupId ?? null); }} />
      ) : null}
      {open && !(bot && target) ? (
        <NewChatMenu
          lifecycle={lifecycle}
          target={chats && canStart ? target : null}
          newTerminal={newTerminal ?? null}
          newBrowser={newBrowser ?? null}
          anchor={button}
          onClose={(returnFocus) => {
            setOpen(false);
            if (returnFocus) button.current?.focus();
            else blurActive();
          }}
        />
      ) : null}
    </>
  );
}

function NewChatMenu({
  lifecycle,
  target,
  newTerminal,
  newBrowser,
  anchor,
  onClose,
}: {
  lifecycle: ChatLifecycle;
  /** The agents' place; null: the create row alone. */
  target: NewChatTarget | null;
  newTerminal: NewTerminal | null;
  newBrowser: NewTerminal | null;
  anchor: RefObject<HTMLButtonElement | null>;
  /** `returnFocus`: an Escape gives focus back to the "+"; anything else leaves no focus behind. */
  onClose: (returnFocus: boolean) => void;
}) {
  useSyncExternalStore(subscribeToShortcuts, getShortcutState);
  const shortcut = shortcutLabel('tab.newAgent');
  const terminalShortcut = shortcutLabel('tab.newTerminal');
  const root = useRef<HTMLDivElement>(null);
  const worktreeId = target?.worktreeId ?? '';
  const liveComposer = useOrcaComposer(worktreeId);
  const [choices, setChoices] = useState<Choices>(() => (target ? lastChoices.get(worktreeId) ?? { state: 'loading' }
    : { state: 'ready', agents: [], defaultAgent: null, surfaces: {} }));
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });

  useEffect(() => {
    if (!target) return;
    let live = true;
    readChoices(target.worktreeId)
      .then((ready) => live && setChoices(ready))
      .catch((error: unknown) => {
        if (!live || lastChoices.has(target.worktreeId)) return;
        setChoices({ state: 'failed', message: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      live = false;
    };
  }, [target]);
  useAskAgain(target && choices.state === 'ready' && !choices.agents.length ? target.worktreeId : null, readChoices, setChoices);

  // Under the "+", its start edge first, kept inside the window.
  const placeMenu = useCallback(() => {
    const trigger = anchor.current?.getBoundingClientRect();
    const menu = root.current?.getBoundingClientRect();
    if (!trigger || !menu) return;
    const left = Math.max(WINDOW_GUTTER, Math.min(trigger.left, menuEnd(trigger.bottom) - WINDOW_GUTTER - menu.width));
    setPlace({ top: trigger.bottom + SIDE_OFFSET, left });
  }, [anchor]);
  useLayoutEffect(placeMenu, [placeMenu, choices]);
  useEffect(() => {
    window.addEventListener('resize', placeMenu);
    return () => window.removeEventListener('resize', placeMenu);
  }, [placeMenu]);

  useDismiss(true, (how) => onClose(how === 'escape'), [root, anchor]);

  // The first row takes focus once the rows are there (Radix focuses the content on open); with the create row, its
  // first button (Orca's row takes the keys first).
  const focused = useRef(false);
  useEffect(() => {
    if (focused.current || (choices.state === 'loading' && !newTerminal && !newBrowser)) return;
    const first = root.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])');
    if (first) {
      first.focus({ focusVisible: false } as FocusOptions);
      focused.current = true;
    }
  }, [choices, newTerminal, newBrowser]);

  const start = (agent: string) => {
    onClose(false);
    const terminal = choices.state === 'ready' && inTerminal(choices, agent, !!newTerminal);
    if (target) lifecycle.launch?.(target, agent, terminal ? { terminal: true } : undefined);
  };
  const configure = (agent: string) => {
    onClose(false);
    if (target) lifecycle.startIn({ ...target, preferAgent: agent, ...(newTerminal && choices.state === 'ready' ? { surfaces: choices.surfaces } : {}) });
  };
  const openTerminal = () => {
    onClose(false);
    newTerminal?.run();
  };
  const openBrowser = () => {
    onClose(false);
    newBrowser?.run();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = (index: number) => {
      event.preventDefault();
      items[(index + items.length) % items.length]?.focus();
    };
    const inRow = !!(document.activeElement as HTMLElement | null)?.closest('.fm-tab-new-create');
    if (inRow && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      // the create row: Left and Right choose along it, as Orca's row does
      const row = items.filter((item) => item.closest('.fm-tab-new-create'));
      const here = row.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      row[(here + (event.key === 'ArrowRight' ? 1 : -1) + row.length) % row.length]?.focus();
      return;
    }
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at < 0 ? items.length - 1 : at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(items.length - 1);
    else if (event.key === 'ArrowRight') {
      const agent = (document.activeElement as HTMLElement | null)?.dataset.agent;
      if (agent) {
        event.preventDefault();
        configure(agent);
      }
    } else if (event.key === 'Tab') {
      event.preventDefault();
      onClose(true);
    }
  };

  return createPortal(
    <div
      ref={root}
      className="fm-tab-new-menu"
      role="menu"
      aria-label={NEW_TAB_LABEL}
      style={place}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      {newTerminal || newBrowser ? (
        <>
          <div className="fm-tab-new-create" role="group" aria-label="New tab actions">
            {newTerminal ? <Tooltip label={terminalShortcut ? `${NEW_TERMINAL_LABEL} ${terminalShortcut}` : NEW_TERMINAL_LABEL} side="bottom">
              <button
                type="button"
                role="menuitem"
                className="fm-tab-new-create-item"
                aria-label={NEW_TERMINAL_LABEL}
                aria-keyshortcuts={terminalShortcut || undefined}
                data-create-row-item="terminal"
                onClick={openTerminal}
              >
                <TerminalWindow aria-hidden="true" />
              </button>
            </Tooltip> : null}
            {newBrowser ? <Tooltip label={BROWSER_LABEL} side="bottom">
              <button type="button" role="menuitem" className="fm-tab-new-create-item" aria-label={BROWSER_LABEL}
                data-create-row-item="browser" onClick={openBrowser}>
                <Globe aria-hidden="true" />
              </button>
            </Tooltip> : null}
          </div>
          {target ? <div className="fm-tab-new-separator" role="separator" /> : null}
        </>
      ) : null}
      {!target ? null : <>
      {choices.state === 'loading'
        ? PLACEHOLDERS.map((width) => (
            <div key={width} className="fm-tab-new-item" role="menuitem" aria-disabled="true" aria-label="Loading agents">
              <span className="fm-tab-new-placeholder" style={{ width }} aria-hidden="true" />
            </div>
          ))
        : null}
      {choices.state === 'failed' ? (
        <div className="fm-tab-new-item fm-tab-new-item--note" role="menuitem" aria-disabled="true" title={choices.message}>
          Couldn’t list agents for this workspace
        </div>
      ) : null}
      {choices.state === 'ready' && choices.agents.length === 0 ? (
        <div className="fm-tab-new-item fm-tab-new-item--note" role="menuitem" aria-disabled="true">
          No agents detected
        </div>
      ) : null}
      {choices.state === 'ready'
        ? choices.agents.map((agent) => (
            <div key={agent} className="fm-tab-new-row">
              <button
                type="button"
                role="menuitem"
                className="fm-tab-new-item"
                data-agent={agent}
                data-surface={inTerminal(choices, agent, !!newTerminal) ? 'terminal' : 'chat'}
                title={inTerminal(choices, agent, !!newTerminal) ? `New ${label(agent, worktreeId)} in a terminal in ${target.name}` : `New ${label(agent, worktreeId)} chat in ${target.name}`}
                onClick={() => start(agent)}
              >
                <span className="fm-glyph" aria-hidden="true"><AgentIcon agent={agent} /></span>
                <span className="fm-tab-new-label">{label(agent, worktreeId)}</span>
                {agent === choices.defaultAgent && shortcut ? <span className="fm-tab-new-shortcut">{shortcut}</span> : null}
              </button>
              <Tooltip label={`Configure ${label(agent, worktreeId)}`} side="right">
                <button
                  type="button"
                  className="fm-tab-new-configure"
                  tabIndex={-1}
                  aria-label={`Configure ${label(agent, worktreeId)}`}
                  data-configure-agent={agent}
                  onClick={() => configure(agent)}
                >
                  <CaretRight aria-hidden="true" />
                </button>
              </Tooltip>
            </div>
          ))
        : null}
      <button
        type="button"
        role="menuitem"
        className="fm-tab-new-item"
        data-agent-settings=""
        onClick={() => {
          onClose(false);
          if (liveComposer) lifecycle.startIn({ ...target, showLaunchDefaults: true });
          else lifecycle.openInOrca('settings');
        }}
      >
        <GearSix className="fm-tab-new-icon" aria-hidden="true" />
        <span className="fm-tab-new-label">Agent settings…</span>
      </button>
      </>}
    </div>,
    document.body,
  );
}


/**
 * ⌘⌥T: the default agent for `target` (the focused pane), started at once where it opens (its "+" row: a chat, or in a
 * terminal where `terminals`) and opened in that pane, as Orca’s
 * tab.newAgent opens one in the active group. No target or no lifecycle: the chord does nothing.
 */
export function useNewChatShortcut(target: NewChatTarget | null, terminals = false): void {
  const lifecycle = useChatLifecycle();
  const latest = useRef({ lifecycle, target, terminals });
  latest.current = { lifecycle, target, terminals };
  // The keys run this command (the window as data): Herdr's tab.new. New Chat starts the default agent; an
  // agent's own key (New Claude tab, …) names it. chats.start starts many, or with a prompt.
  useEffect(() => surfaceActions.register(action('tab.new', "Start an agent's chat for the focused pane and open it there (New Chat; an agent's own New … tab with agent), as Orca's tab.newAgent opens one in the active group: the default agent, or the one named. chats.start starts several, with a prompt.", {
    agent: { type: 'string', description: 'The agent to start (its id, as in New Claude tab: claude); the default agent when left out.' },
  }, [], (args, context) => {
    const selected = typeof args.agent === 'string' && args.agent ? args.agent : undefined;
    // An agent's own key is the user's (Orca's: a trusted key only).
    if (selected && context.key && !context.key.event.isTrusted) return fail('unavailable', 'Only the user’s own key starts this agent.');
    const { lifecycle: flows, target: where, terminals: here } = latest.current;
    if (!flows?.launch || !where) return fail('unavailable', 'No pane can start a chat now.');
    if (!offers(where.worktreeId, 'start')) {
      const why = notOfferedReason(where.worktreeId, 'start');
      if (!why) return fail('unavailable', 'This place starts no chats.');
      flows.notify?.(why);
      return ok({ said: why });
    }
    const cached = lastChoices.get(where.worktreeId);
    const go = (ready: Extract<Choices, { state: 'ready' }>) => {
      const agent = selected ? ready.agents.find(offered => offered === selected) : ready.defaultAgent;
      if (agent) flows.launch?.(where, agent, inTerminal(ready, agent, here) ? { terminal: true } : undefined);
      else flows.notify?.(selected ? `${label(selected, where.worktreeId)} is unavailable in this workspace.` : 'No agents detected');
    };
    if (cached) {
      go(cached);
      void readChoices(where.worktreeId).catch(() => {});
      return ok({ said: 'A new chat is starting in the focused pane.' });
    }
    readChoices(where.worktreeId)
      .then(go)
      .catch((error: unknown) => flows.notify?.(error instanceof Error ? error.message : String(error)));
    return ok({ said: 'A new chat is starting in the focused pane.' });
  })), []);
}
