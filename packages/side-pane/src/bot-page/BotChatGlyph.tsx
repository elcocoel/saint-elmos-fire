// A bot chat's mark in the side panel, as Orca 1.4.301 draws it (components/bots/BotChatOriginIcon.tsx, MIT; Copyright
// (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md): a house for the Home Chat, a speech bubble for a side chat, muted.
// Changes: Phosphor's House and Chat for lucide's House and MessageSquare; the chat's live state stays on the row's own
// light (Fire's), where Orca puts a corner badge on the icon.
import { Chat, House } from '@phosphor-icons/react';

export function BotChatGlyph({ home }: { home: boolean }) {
  return (
    <span className="fm-glyph fm-bot-chat-glyph" aria-hidden="true" data-bot-chat-glyph={home ? 'home' : 'side'}>
      {home ? <House /> : <Chat />}
    </span>
  );
}
