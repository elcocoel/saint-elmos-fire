// Fire (new): an agent Orca runs in a terminal, as one tab with two views, as Orca's terminal tab flips its
// viewMode (terminal.toggleNativeChat):
//   - When Orca's "Open agents as" is Terminal, a chat Fire starts is the agent's own CLI in a terminal (engine:
//     terminal_agents.py). It is listed as a chat, `agent:orca:<handle>`, and opens as one tab.
//   - The terminal view is TerminalPane on the agent's own PTY (its handle): every key goes to the agent as typed.
//   - The chat view is the agent's own transcript (Orca's nativeChat), drawn by Fire's transcript (ChatPane, watched).
//   - "Show terminal" / "Continue in chat" in the pane's title bar, and ⌘⇧J, flip the tab in place. Same session, same PTY.
//   - The view is Fire's, per tab (Orca's own window keeps its own); it starts as Orca's viewMode.
import { lazy, Suspense, useSyncExternalStore } from 'react';
import { ChatPane } from '@elmo/composer-voice/ChatFloor';
import { useFloorVMValue } from '@elmo/composer-voice/floor-vm-store';
import type { PlacedChat } from '@elmo/orca-client/orca-tree';
import { parseAgentTab } from '@elmo/transcript/orca/store/split-model';
import { ORCA_TERMINAL_BINDING } from '@elmo/side-pane/terminal-tabs';
import './terminal-agents.css';
import type { TerminalPaneTarget } from '@elmo/side-pane/TerminalPane';

const TerminalPane = lazy(() => import('@elmo/side-pane/TerminalPane'));

export type AgentView = 'chat' | 'terminal';

const KEY = 'fire.agent-views';
const LIMIT = 64;
const listeners = new Set<() => void>();
let views: Record<string, AgentView> | null = null;

function all(): Record<string, AgentView> {
  if (views) return views;
  views = {};
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    for (const [id, view] of Object.entries(raw ?? {})) if (view === 'chat' || view === 'terminal') views[id] = view;
  } catch { /* a browser that keeps nothing starts with Orca's views */ }
  return views;
}

/** The view a terminal agent's tab shows: the user's last choice in Fire, else Orca's viewMode. */
export function agentView(id: string, chat: PlacedChat | undefined): AgentView {
  return all()[id] ?? chat?.terminalAgent?.viewMode ?? 'terminal';
}

export function setAgentView(id: string, view: AgentView) {
  const ids = Object.keys(all()).filter((other) => other !== id);
  views = { ...Object.fromEntries(ids.slice(-(LIMIT - 1)).map((other) => [other, all()[other]!])), [id]: view };
  try { localStorage.setItem(KEY, JSON.stringify(views)); } catch { /* this window keeps it */ }
  for (const listener of listeners) listener();
}

/** Flip the tab between its views; what it shows now. */
export function flipAgentView(id: string, chat: PlacedChat | undefined): AgentView {
  const next = agentView(id, chat) === 'terminal' ? 'chat' : 'terminal';
  setAgentView(id, next);
  return next;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAgentView(id: string, chat: PlacedChat | undefined): AgentView {
  return useSyncExternalStore(subscribe, () => agentView(id, chat));
}

/** The words for the title bar's switch, as Orca's: the view it goes to. */
export const SHOW_TERMINAL = 'Show terminal';
export const CONTINUE_IN_CHAT = 'Continue in chat';

/** A pane's body while a terminal agent's tab is in front: its terminal, or its transcript. `close`: the tab leaves the
 *  pane and waits in the hidden fold while the agent keeps running in its app. */
export function TerminalAgentBody({ id, chat, close }: { id: string; chat: PlacedChat | undefined; close: () => void }) {
  const view = useAgentView(id, chat);
  const vm = useFloorVMValue();
  const parsed = parseAgentTab(id);
  if (!parsed) return null;
  if (view === 'chat') return <ChatPane vm={vm} sessionId={id} chat={chat} live={false} />;
  const target: TerminalPaneTarget = {
    home: parsed.home, handle: chat?.terminalAgent?.handle ?? parsed.handle, workspace: chat?.workspace.id,
    binding: ORCA_TERMINAL_BINDING, title: chat?.title ?? 'Agent', canSplit: false, onStopped: () => {},
  };
  return (
    <Suspense fallback={<p role="status" className="fm-terminal-status">Opening terminal…</p>}>
      <TerminalPane key={id} target={target} chrome="tab" dismiss={close}
        leave={() => { setAgentView(id, 'chat'); return true; }} agentChat agentSessionId={chat?.terminalAgent?.sessionId ?? null} />
    </Suspense>
  );
}

/** Orca 1.4.309's AI_VAULT_AGENTS (shared/ai-vault/contracts/ai-vault-types.ts): the agents whose conversations its
 *  history reads. Orca's chat title bar offers "Continue in terminal" (NativeChatResumeInCliButton) only for these. */
const AI_VAULT_AGENTS = new Set(['claude', 'codebuddy', 'qoder', 'codex', 'hermes', 'pi', 'omp', 'prime-agent', 'cursor',
  'gemini', 'antigravity', 'rovo', 'copilot', 'opencode', 'opencode2', 'zcode']);

/** Where a chat's "Continue in terminal" forks from: one of Orca's structured chats, in its workspace. */
export function forkSourceOf(chat: PlacedChat | undefined): { chat: string; workspace: string } | null {
  if (!chat || chat.terminalAgent || chat.continues || !chat.selectable || !AI_VAULT_AGENTS.has(chat.agent)) return null;
  return chat.workspace.id ? { chat: chat.sessionId, workspace: chat.workspace.id } : null;
}
