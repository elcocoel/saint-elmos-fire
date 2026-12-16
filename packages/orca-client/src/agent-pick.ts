// In-chat agent switching, as Orca 1.4.309 has it (use-native-chat-harness-switch.ts): the user picks another agent
// (and its model) in the model popover; the chat's next sends carry it as `targetSelection` until the chat runs that
// agent, and the host switches with the conversation's context. A pick of the agent the chat runs clears it, and a
// pick made while the chat ran another agent no longer applies.
//
// Changes from Orca: the pick lives in the engine per chat (GET / POST /api/chats/{id}/agent-pick, orca_requests.py),
// not in the composer's draft, so every send (typed, voice, a pane's own) carries it; a chat with no pick sends what
// it always sent (Orca sends `{agent: <its own agent>}` on every send).
import { useCallback, useEffect, useSyncExternalStore } from 'react';

/** The pick of another agent, as the engine holds it (Orca's NativeChatComposerTargetSelection). */
export type AgentPick = Readonly<{
  agent: string;
  options?: Readonly<Record<string, string>>;
  permissionMode?: string;
  modelLabel?: string;
  pickedFromAgent: string;
}>;

export type AgentPickState = Readonly<{
  /** The agent the chat runs, as Orca records it; '' when Orca names none (or the engine wasn't asked). */
  activeAgent: string;
  /** The pick the next send carries, or null. */
  pick: AgentPick | null;
}>;

/** What the popover reads when it opens: whether this Orca switches agents, and the agents the chat's workspace has. */
export type AgentSwitchChoices = AgentPickState & Readonly<{
  supported: boolean;
  worktree: string | null;
  agents: readonly string[];
}>;

export type AgentPickRequest = Readonly<{
  agent: string;
  options?: Readonly<Record<string, string>>;
  permissionMode?: string;
  modelLabel?: string;
}>;

const states = new Map<string, AgentPickState>();
const listeners = new Map<string, Set<() => void>>();

function publish(chat: string, state: AgentPickState) {
  states.set(chat, state);
  listeners.get(chat)?.forEach((listener) => listener());
}

type Answer = Partial<AgentSwitchChoices> & { ok?: boolean; error?: string };

async function answer(response: Response): Promise<Answer> {
  const value = await response.json().catch(() => null) as Answer | null;
  if (!response.ok || !value || value.ok === false) throw new Error(value?.error ?? 'Orca did not take the pick.');
  return value;
}

const stateOf = (value: Answer): AgentPickState => ({ activeAgent: value.activeAgent ?? '', pick: value.pick ?? null });

export async function readAgentPick(chat: string): Promise<AgentPickState> {
  const state = stateOf(await answer(await fetch(`/api/chats/${encodeURIComponent(chat)}/agent-pick`)));
  publish(chat, state);
  return state;
}

/** The popover's read: the pick, and the agents this chat can switch to (none where Orca can't switch). */
export async function readAgentSwitchChoices(chat: string): Promise<AgentSwitchChoices> {
  const value = await answer(await fetch(`/api/chats/${encodeURIComponent(chat)}/agent-pick?agents=true`));
  const state = stateOf(value);
  publish(chat, state);
  return {
    ...state,
    supported: value.supported === true,
    worktree: typeof value.worktree === 'string' ? value.worktree : null,
    agents: Array.isArray(value.agents) ? value.agents.filter((agent): agent is string => typeof agent === 'string') : [],
  };
}

/** Picks the agent the chat's next sends target; the chat's own agent clears the pick. */
export async function setAgentPick(chat: string, pick: AgentPickRequest): Promise<AgentPickState> {
  const state = stateOf(await answer(await fetch(`/api/chats/${encodeURIComponent(chat)}/agent-pick`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pick),
  })));
  publish(chat, state);
  return state;
}

/** The chat's pick, shared by the model trigger and its popover; read when the chat is shown. */
export function useAgentPick(chat: string | null | undefined): AgentPickState | null {
  const subscribe = useCallback((listener: () => void) => {
    if (!chat) return () => {};
    const set = listeners.get(chat) ?? new Set();
    set.add(listener);
    listeners.set(chat, set);
    return () => { set.delete(listener); };
  }, [chat]);
  const state = useSyncExternalStore(subscribe, () => (chat ? states.get(chat) ?? null : null));
  useEffect(() => {
    if (chat) readAgentPick(chat).catch(() => {});
  }, [chat]);
  return state;
}
