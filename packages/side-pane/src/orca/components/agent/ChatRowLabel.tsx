// Fire host file: a side panel chat row's words: its title, and, when "Show model line"
// is on, the facts Orca has about it on a second line (chat-facts.ts), in the item type's quieter tone.
'use client';

import { useChatFacts, useModelLine } from '@elmo/orca-client/chat-facts';

export function ChatRowLabel({ sessionId, title }: { sessionId: string; title: string }) {
  const [modelLine] = useModelLine();
  const facts = useChatFacts(sessionId, modelLine);
  // Off, or Orca has nothing to say about this chat: the title alone, one row high.
  if (!modelLine || facts === null) return <span className="fm-label">{title}</span>;
  return (
    <span className="fm-row-text">
      <span className="fm-label">{title}</span>
      {/* The line keeps its height while its facts load, so rows do not jump. */}
      <span className="fm-row-facts">{facts ?? ' '}</span>
    </span>
  );
}
