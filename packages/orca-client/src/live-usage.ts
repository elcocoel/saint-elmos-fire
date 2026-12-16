// The context wheels and usage strip share the page's existing Orca live stream.
import { useSyncExternalStore } from 'react';
import type { ChatContext } from './orca-tree';

// Orca 1.4.309: the latest turn's raw context facts (Orca's AgentSessionContextUsage) ride beside the wheel's numbers, so
// the composer's readout runs Orca's own selector on them (@elmo/orca-chat chatContextUsage).
export type ContextFacts = Readonly<Record<string, unknown>>;
type ChatReading = { sessionId?: string; context?: ChatContext | null; contextFacts?: ContextFacts | null };
export type UsageFrame = ChatReading & {
  type?: string; restarted?: boolean; key?: string; state?: string;
  chat?: ChatReading; chats?: Record<string, ChatReading>; usage?: { readAt: number } | null;
  streams?: Record<string, string>;
};

const contexts = new Map<string, ChatContext>();
const facts = new Map<string, ContextFacts>();
let accountRevision = 0;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function changed() {
  for (const listener of listeners) listener();
}

export function receiveUsageFrame(frame: UsageFrame) {
  const replace = frame.type === 'state' || (frame.type === 'runtime' && frame.restarted);
  if (replace) {
    contexts.clear();
    facts.clear();
    accountRevision = frame.usage ? accountRevision + 1 : 0;
    for (const [id, chat] of Object.entries(frame.chats ?? {})) {
      const state = frame.streams?.['chat:' + id];
      if (state === 'closed' || state === 'down') continue;
      if (chat.context) contexts.set(id, chat.context);
      if (chat.contextFacts) facts.set(id, chat.contextFacts);
    }
  } else if (frame.type === 'accounts') {
    accountRevision++;
  } else if (frame.type === 'stream' && frame.state !== 'open') {
    if (frame.key === 'accounts') accountRevision = 0;
    else if (!frame.key?.startsWith('chat:')) return;
    else {
      const id = frame.key.slice(5);
      const dropped = facts.delete(id);
      if (!contexts.delete(id) && !dropped) return;
    }
  } else if (frame.type === 'chat') {
    const data = frame.chat ?? frame;
    if (!data.sessionId || !('context' in data || 'contextFacts' in data)) return;
    if ('context' in data) {
      if (data.context) contexts.set(data.sessionId, data.context);
      else contexts.delete(data.sessionId);
    }
    if ('contextFacts' in data) {
      if (data.contextFacts) facts.set(data.sessionId, data.contextFacts);
      else facts.delete(data.sessionId);
    }
  } else return;
  changed();
}

export function useJournalContext(id: string | null | undefined) {
  return useSyncExternalStore(subscribe, () => id ? contexts.get(id) : undefined, () => undefined);
}

/** The latest turn's raw context facts, for Orca's selector. */
export function useJournalContextFacts(id: string | null | undefined) {
  return useSyncExternalStore(subscribe, () => id ? facts.get(id) : undefined, () => undefined);
}

export function useAccountRevision() {
  return useSyncExternalStore(subscribe, () => accountRevision, () => 0);
}
