// An Orca bot's picture: its mascot on its color's tile (the light-rimmed twin on a dark tile), its upload, its emoji,
// or its initial (Orca 1.4.301 shared/bot-avatar.ts, MIT; THIRD-PARTY-NOTICES.md). The side panel's row draws the same
// picture at the chat glyph's size; the bot page's header and hover card draw it large, as Orca's size-9 avatar.
import type { ReactNode } from 'react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';

let mascots: Record<string, string> = {};
try {
  mascots = import.meta.glob('../bot-mascots/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
} catch { /* a host without Vite's glob (a plain test run) draws the tile alone */ }

export function botPictureSource(bot: Pick<TreeBot, 'id' | 'avatar'>): string | undefined {
  const { avatar } = bot;
  return avatar.kind === 'mascot' ? mascots[`../bot-mascots/${avatar.mascot}${avatar.rim ? '-rim' : ''}.webp`]
    : avatar.kind === 'upload' ? `/api/bots/${encodeURIComponent(bot.id)}/picture?v=${encodeURIComponent(avatar.version)}`
      : undefined;
}

export function BotAvatar({ bot, large = false }: { bot: Pick<TreeBot, 'id' | 'name' | 'avatar'>; large?: boolean }) {
  const src = botPictureSource(bot);
  return (
    <span className={large ? 'fm-bot-avatar fm-bot-avatar--large' : 'fm-glyph fm-bot-picture'} style={{ background: bot.avatar.color }} aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : bot.avatar.kind === 'emoji' ? bot.avatar.emoji : bot.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** The bot's picture with an agent's mark in its corner, as Orca's + menu draws a bot's chats (BotAgentAvatar). */
export function BotAgentAvatar({ bot, agent, mark }: { bot: Pick<TreeBot, 'id' | 'name' | 'avatar'>; agent: string; mark: ReactNode }) {
  return (
    <span className="fm-bot-agent-avatar" aria-hidden="true" data-agent={agent}>
      <BotAvatar bot={bot} />
      <span className="fm-bot-agent-badge">{mark}</span>
    </span>
  );
}
