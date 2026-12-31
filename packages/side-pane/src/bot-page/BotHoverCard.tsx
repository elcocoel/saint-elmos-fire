// The bot row's hover card, as Orca 1.4.301 draws it (components/bots/BotHoverDetails.tsx, BotRow's hoverDetails; MIT,
// Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md): the picture, the name, its state (Paused, Idle, Working,
// Needs you), "Open <name>'s Home", and its latest line with when it was said.
// Changes: the state words are Fire's from the bot's dot (Orca's tool previews are not read yet); Phosphor icons.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Circle, House, Pause } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { pressedByFinger } from '@elmo/ui/finger-focus';
import { hovers } from '@elmo/ui/finger-hover';
import { Tooltip } from '@elmo/ui/Tooltip';
import { BotAvatar } from './BotAvatar';

/** What the card's state line says (BotHoverDetails's `state`). */
export function botHoverState(bot: Pick<TreeBot, 'paused' | 'status'>): string {
  if (bot.paused) return 'Paused';
  if (bot.status === 'permission') return 'Needs you';
  if (bot.status === 'working') return 'Working';
  return 'Idle';
}

export function BotHoverCard({ bot, age, onOpenHome }: {
  bot: TreeBot;
  /** When its latest line was said ("1m"), or null. */
  age: string | null;
  onOpenHome: () => void;
}) {
  const state = botHoverState(bot);
  const label = `Open ${bot.name}’s Home`;
  return (
    <div className="fm-bot-hover" role="tooltip" data-bot-hover={bot.id}>
      <div className="fm-bot-hover-head">
        <BotAvatar bot={bot} large />
        <div className="fm-bot-header-text">
          <div className="fm-bot-header-name">{bot.name}</div>
          <div className="fm-bot-header-line">
            {bot.paused ? <Pause aria-hidden="true" /> : bot.status === 'active' || bot.status === 'inactive'
              ? <Circle aria-hidden="true" weight="fill" /> : null} {state}
          </div>
        </div>
        <Tooltip label={label} side="top">
          <button type="button" className="fm-ws-action" aria-label={label}
            onClick={(event) => { event.stopPropagation(); onOpenHome(); }}>
            <House aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      {bot.line ? <div className="fm-bot-hover-said">{age ? `${age} · ` : ''}{bot.line}</div> : null}
    </div>
  );
}

/** Orca's HoverCard delay before the bot's card shows (BotSidebarRow's hoverDetails). */
const HOVER_OPEN_MS = 500;
const HOVER_CLOSE_MS = 150;

/** A row with its hover card (Orca's HoverCard on a row): the card shows a moment after the pointer rests on the row (or
 *  keyboard focus), beside it on the side with room, and stays while the pointer is on the card. `card(close)` draws it.
 *  A finger has no hover (@elmo/ui/finger-hover): resting on the row to drag it opens no card, nor does the drag's end. */
export function HoverAnchor({ card, children, openMs = HOVER_OPEN_MS }: {
  card: (close: () => void) => ReactNode; children: ReactNode; openMs?: number;
}) {
  const [at, setAt] = useState<{ top: number; left?: number; right?: number } | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const place = useRef<HTMLDivElement>(null);
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const show = () => {
    clear();
    timer.current = setTimeout(() => {
      const box = (anchor.current?.firstElementChild ?? anchor.current)?.getBoundingClientRect();
      if (!box) return;
      // Beside the row, on its right unless the row sits in the window's right half (a bot's page): then on its left.
      const gap = 8; // ui-gate-ok: Orca's sideOffset beside the row
      setAt(box.left > window.innerWidth / 2 ? { top: box.top, right: window.innerWidth - box.left + gap }
        : { top: box.top, left: box.right + gap });
    }, openMs);
  };
  const hide = () => { clear(); timer.current = setTimeout(() => setAt(null), HOVER_CLOSE_MS); };
  // A row's menu that closes under the pointer takes the row's pointerleave with it (Bot settings…), and the card would
  // stay over the window: the first thing outside the row and the card that the pointer enters ends the hover too.
  const watched = useRef<AbortController | null>(null);
  const unwatch = () => { watched.current?.abort(); watched.current = null; };
  const watch = () => {
    watched.current = new AbortController();
    document.addEventListener('pointerover', ({ target }) => {
      if (anchor.current?.contains(target as Node) || place.current?.contains(target as Node)) return;
      unwatch();
      hide();
    }, { signal: watched.current.signal });
  };
  useEffect(() => () => { clear(); unwatch(); }, []);
  return (
    <div ref={anchor} className="fm-bot-hover-anchor" onPointerEnter={(event) => { if (hovers(event)) show(); }} onPointerLeave={hide}
      onPointerOver={(event) => { if (hovers(event) && !watched.current) watch(); }}
      onFocus={() => { if (!pressedByFinger()) show(); }} onBlur={hide}>
      {children}
      {at ? createPortal(
        <div ref={place} className="fm-bot-hover-place" style={at} onPointerEnter={clear} onPointerLeave={hide}>
          {card(() => setAt(null))}
        </div>, document.body) : null}
    </div>
  );
}

/** The bot row with its hover card (BotSidebarRow's hoverDetails). */
export function BotHoverAnchor({ bot, age, onOpenHome, children }: {
  bot: TreeBot; age: string | null; onOpenHome: () => void; children: ReactNode;
}) {
  return (
    <HoverAnchor card={(close) => <BotHoverCard bot={bot} age={age} onOpenHome={() => { close(); onOpenHome(); }} />}>
      {children}
    </HoverAnchor>
  );
}
