// The "+" menu on an Orca bot's pane, as Orca 1.4.301 draws it in a bot's home (components/bots/BotNewChatMenuItems.tsx,
// use-bot-new-chat-launch.ts, bot-home-chat-confirm.tsx; MIT, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md):
// "New Home Chat · starts fresh" (row 35; asked first: "Start a new Home Chat?"), then "Side chats with <name>": a
// "New <agent> Chat" for each agent the bot can be (row 36) (bots.agentChoices, the bot's own first), then "Agent settings…",
// which opens the bot's settings view on its Agent page in the bot's panel (side-pane bot-page/settings).
// Changes: Fire's menu pieces and tokens (TabBarNewChat's); the bot's picture with the agent's icon beside it for
// Orca's BotAgentAvatar; the confirm is Fire's ActionConfirm at the "+"; "Don't ask again" is not offered yet.
'use client';

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { GearSix } from '@phosphor-icons/react';
import { BotAgentAvatar } from '@elmo/side-pane/bot-page/BotAvatar';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { readBotPage } from '@elmo/orca-client/bot-page';
import { openBotSettings } from '@elmo/orca-client/bot-settings';
import { useDismiss } from '@elmo/ui/dismiss';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import type { ChatLifecycle } from '../../../lifecycle-context';

/** Orca's botAgentLabel: Claude is "Claude Code" here; every other agent by its own name. */
export function botAgentLabel(agent: string): string {
  return agent === 'claude' ? 'Claude Code' : tuiAgentDisplayName(agent) ?? agent;
}

/** Each bot's agents, as last read, so a reopened menu lists them at once. */
const lastAgents = new Map<string, readonly string[]>();

export function BotNewChatMenu({ bot, lifecycle, groupId, anchor, place, onClose, onNewHomeChat }: {
  bot: TreeBot;
  lifecycle: ChatLifecycle;
  groupId: string | null;
  anchor: RefObject<HTMLButtonElement | null>;
  place: () => CSSProperties;
  onClose: (returnFocus: boolean) => void;
  /** New Home Chat was picked: the "+" asks first. */
  onNewHomeChat: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [agents, setAgents] = useState<readonly string[] | null>(() => lastAgents.get(bot.id) ?? null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' });
  useEffect(() => {
    let live = true;
    readBotPage(bot.id).then((page) => {
      const next = (page as { agents?: string[] }).agents ?? (bot.agent ? [bot.agent] : []);
      lastAgents.set(bot.id, next);
      if (live) setAgents(next);
    }, () => { if (live && !lastAgents.has(bot.id)) setAgents(bot.agent ? [bot.agent] : []); });
    return () => { live = false; };
  }, [bot.id, bot.agent]);
  useLayoutEffect(() => setStyle(place()), [place, agents]);
  useDismiss(true, (how) => onClose(how === 'escape'), [root, anchor]);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ focusVisible: false } as FocusOptions);
  }, []);
  const start = (agent: string) => {
    onClose(false);
    lifecycle.startBotChat?.(bot.id, { agent }, groupId);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = (index: number) => { event.preventDefault(); items[(index + items.length) % items.length]?.focus(); };
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at < 0 ? items.length - 1 : at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(items.length - 1);
    else if (event.key === 'Tab') { event.preventDefault(); onClose(true); }
  };
  return createPortal(
    <div ref={root} className="fm-tab-new-menu" role="menu" aria-label="New tab" style={style} onKeyDown={onKeyDown}
      onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} data-bot-menu={bot.id}>
      <button type="button" role="menuitem" className="fm-tab-new-item" data-new-home-chat=""
        onClick={() => { onClose(false); onNewHomeChat(); }}>
        <BotAgentAvatar bot={bot} agent={bot.agent ?? ''} mark={bot.agent ? <AgentIcon agent={bot.agent} /> : null} />
        <span className="fm-tab-new-label">New Home Chat</span>
        <span className="fm-tab-new-shortcut">starts fresh</span>
      </button>
      <div className="fm-tab-new-separator" role="separator" />
      <div className="fm-tab-new-heading" role="presentation">Side chats with {bot.name}</div>
      {agents === null ? <div className="fm-tab-new-item" role="menuitem" aria-disabled="true" aria-label="Loading agents">
        <span className="fm-tab-new-placeholder" aria-hidden="true" /></div> : null}
      {(agents ?? []).map((agent) => {
        const label = `New ${botAgentLabel(agent)} Chat`;
        const full = `New chat with ${bot.name} · ${botAgentLabel(agent)}`;
        return (
          <button key={agent} type="button" role="menuitem" className="fm-tab-new-item" data-agent={agent}
            aria-label={full} title={full} onClick={() => start(agent)}>
            <BotAgentAvatar bot={bot} agent={agent} mark={<AgentIcon agent={agent} />} />
            <span className="fm-tab-new-label">{label}</span>
          </button>
        );
      })}
      <div className="fm-tab-new-separator" role="separator" />
      <button type="button" role="menuitem" className="fm-tab-new-item" data-agent-settings=""
        onClick={() => { onClose(false); openBotSettings(bot.id, 'agent'); }}>
        <GearSix className="fm-tab-new-icon" aria-hidden="true" />
        <span className="fm-tab-new-label">Agent settings…</span>
      </button>
    </div>,
    document.body,
  );
}
