// The terminal menu's agent-session rows (Orca 1.4.309's TerminalContextMenu): Add to chat, Fork Agent Session…,
// Hand off to agent and Copy Orca Session ID. The quote, the fork prompt and names and the hand-off prompt are Orca's
// own code (packages/orca-terminal, packages/chat-lifecycle); the facts come from Orca's host through the engine
// (engine/fire_engine/terminal_menu.py). What only the window can do (a chat's composer draft, opening a chat) goes to
// it as TERMINAL_AGENT_SESSION_EVENT; apps/fire's CompanionFloor carries it out.
'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Copy, GitFork } from '@phosphor-icons/react';
import { useDismiss } from '@elmo/ui/dismiss';
import { useClearOfSigns } from '@elmo/ui/signs-edge';
import { CloseButton } from '@elmo/ui/CloseButton';
import type { PopupMenuItem } from '@elmo/ui/PopupMenu';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import {
  AgentSessionContinuationDialog,
} from '@elmo/chat-lifecycle/orca/components/agent-session-continuation/AgentSessionContinuationDialog';
import {
  buildAgentSessionContinuationPrompt,
  type AgentSessionContinuationRequest,
} from '@elmo/chat-lifecycle/orca/lib/agent-session-continuation';
import type { HandoffOptions } from '@elmo/orca-client/handoff-api';
import {
  addToChatQuoteText, addToChatTimeAgo, ADD_TO_CHAT_WORDS, forkAgentOf, forkWorkspaceNames, FORK_WORDS, HAND_OFF_WORDS,
  terminalForkPrompt,
} from '@elmo/orca-terminal/generated/terminal';

/** What the window does for a terminal's menu: put words in a chat's composer, start an agent with them there, or open
 *  a chat (a hand-off's or a fork's new one). */
export const TERMINAL_AGENT_SESSION_EVENT = 'fire:terminal-agent-session';
export type TerminalAgentSessionRequest =
  | { kind: 'quote'; chat: string; quote: string }
  | { kind: 'new-agent'; workspace: string; agent: string; quote: string }
  | { kind: 'open-chat'; chat: string; draft?: string };

export function requestWindow(detail: TerminalAgentSessionRequest) {
  window.dispatchEvent(new CustomEvent<TerminalAgentSessionRequest>(TERMINAL_AGENT_SESSION_EVENT, { detail }));
}

/** The pane's agent as Orca's hooks report it (GET /api/terminals/agent-facts). */
export type TerminalAgentFacts = {
  terminal: string; worktreeId: string; worktreeName: string | null; branch: string | null; paneKey: string | null; title: string | null; agent: string | null;
  providerSessionId: string | null; transcriptPath: string | null; cwd: string | null; lastPrompt: string | null;
  lastAssistantMessage: string | null; orcaSessionIdOffered: boolean;
};

async function json<T>(response: Response): Promise<T> {
  const parsed = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof parsed?.error === 'string' ? parsed.error : 'That didn’t work');
  return parsed as T;
}

const post = (path: string, body: unknown) => fetch(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

export function fetchAgentFacts(terminal: string, signal?: AbortSignal): Promise<TerminalAgentFacts> {
  return fetch(`/api/terminals/agent-facts?terminal=${encodeURIComponent(terminal)}`, { signal }).then(json<TerminalAgentFacts>);
}

/** Copy Orca Session ID: Orca's terminal.agentId, resolved by the pane's host at click (null fails, as Orca's row). */
export async function resolveOrcaSessionId(terminal: string, paneKey: string | null): Promise<string | null> {
  const answer = await post('/api/terminals/orca-session-id', { terminal, paneKey }).then(json<{ orcaSessionId: string | null }>);
  return answer.orcaSessionId;
}

// ── Add to chat ──────────────────────────────────────────────────────────────────────────────────────────────────

/** One live agent in the workspace, from the window's tree (Orca's deriveNotesSendAgentTargets reads its store). */
export type AddToChatChat = { sessionId: string; title: string; agent: string; state: string; lastActiveAt?: number | null };

/** Orca's AddToChatTargets: the live agents of the workspace, then "New agent" with each agent that can start there;
 *  a pick puts the quote, unsent, where that agent takes input. `notice`: the hidden characters taken out, if any. */
export function addToChatItems(quote: string, workspace: string, chats: readonly AddToChatChat[], agents: readonly string[],
  now = Date.now()): { notice: string | null; items: PopupMenuItem[] } {
  const { text, notice } = addToChatQuoteText(quote);
  const label = (agent: string) => tuiAgentDisplayName(agent) ?? agent;
  const state = (value: string) => value === 'working' ? 'Working' : value === 'waiting' ? 'Waiting' : value === 'done' ? 'Done' : 'Idle';
  const items: PopupMenuItem[] = chats.map((chat) => {
    const when = chat.lastActiveAt ? addToChatTimeAgo(chat.lastActiveAt, now) : null;
    const name = chat.title.trim();
    return {
      key: `chat:${chat.sessionId}`,
      label: [name || label(chat.agent), [name ? label(chat.agent) : null, state(chat.state), when].filter(Boolean).join(' · ')].join(' — '),
      action: () => requestWindow({ kind: 'quote', chat: chat.sessionId, quote: text }),
    };
  });
  agents.forEach((agent, index) => items.push({
    key: `agent:${agent}`, label: index === 0 ? `${ADD_TO_CHAT_WORDS.newAgent}: ${label(agent)}` : label(agent),
    separatorBefore: index === 0 && chats.length > 0,
    action: () => requestWindow({ kind: 'new-agent', workspace, agent, quote: text }),
  }));
  return { notice, items };
}

// ── Fork Agent Session… ──────────────────────────────────────────────────────────────────────────────────────────

export type PreparedFork = { prompt: string; agent: string | null; terminal: string; sourceName: string | null; sourceBranch: string };

/** prepareAgentSessionForkFromPane: the fork prompt from the pane's text, or Orca's "No terminal context to fork". */
export function prepareFork(facts: TerminalAgentFacts, capturedText: string, sourceName: string | null,
  sourceBranch: string): PreparedFork | string {
  const agent = forkAgentOf(facts.agent, null);
  const prompt = terminalForkPrompt(capturedText, facts.paneKey ?? facts.terminal, agent);
  return prompt ? { prompt, agent, terminal: facts.terminal, sourceName, sourceBranch } : FORK_WORDS.noContext;
}

/** Orca's TerminalAgentSessionForkDialog: Copy context, or Create fork (startAgentSessionFork). */
export function ForkDialog({ fork, copy, say, onClose }: {
  fork: PreparedFork; copy: (text: string) => Promise<void>; say: (text: string) => void; onClose: () => void;
}): ReactNode {
  const titleId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useClearOfSigns(head);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const close = () => { if (!busyRef.current) onClose(); };
  useDismiss(true, close, [frame], { outside: false });

  async function run(action: () => Promise<boolean>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { if (await action()) { busyRef.current = false; onClose(); } }
    finally { busyRef.current = false; setBusy(false); }
  }
  const copyContext = async () => {
    try { await copy(fork.prompt); say(FORK_WORDS.contextCopied); return true; }
    catch (error) { say(error instanceof Error && error.message ? error.message : FORK_WORDS.copyFailed); return false; }
  };
  const createFork = async () => {
    const { name, displayName } = forkWorkspaceNames(fork.sourceName, fork.sourceBranch);
    let created: { worktreeId: string; sessionId: string | null; warning?: string };
    try {
      created = await post('/api/terminals/fork', { terminal: fork.terminal, name, displayName, agent: fork.agent })
        .then(json<{ worktreeId: string; sessionId: string | null; warning?: string }>);
    } catch (error) { say(error instanceof Error && error.message ? error.message : FORK_WORDS.createFailed); return false; }
    if (!created.sessionId) return copyContext();  // no agent, or it did not start: Orca copies the context
    requestWindow({ kind: 'open-chat', chat: created.sessionId, draft: fork.prompt });
    say(FORK_WORDS.opened);
    return true;
  };

  return createPortal(
    <div className="fm-backdrop" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => {
      event.stopPropagation();
      if (event.target === event.currentTarget) close();
    }}>
      <div ref={frame} className="fm-window fm-handoff" role="dialog" aria-modal="true" aria-labelledby={titleId}
        aria-describedby={`${titleId}-description`}>
        <div ref={head} className="fm-window-head">
          <h2 id={titleId} className="fm-window-title fm-handoff-title"><GitFork aria-hidden="true" />{FORK_WORDS.title}</h2>
          <CloseButton onClose={close} />
        </div>
        <div className="fm-handoff-body">
          <p className="fm-handoff-description" id={`${titleId}-description`}>{FORK_WORDS.description}</p>
          <div className="fm-handoff-source">
            <div className="fm-handoff-source-name">{FORK_WORDS.topLevel}</div>
            <div className="fm-handoff-source-agent">{FORK_WORDS.topLevelBody}</div>
          </div>
        </div>
        <div className="fm-handoff-foot">
          <button type="button" className="fm-handoff-button" disabled={busy} onClick={() => void run(copyContext)}>
            <Copy aria-hidden="true" />{FORK_WORDS.copyContext}
          </button>
          <button type="button" className="fm-handoff-button fm-handoff-button--primary" disabled={busy}
            onClick={() => void run(createFork)}>
            <GitFork aria-hidden="true" />{busy ? FORK_WORDS.creating : FORK_WORDS.createFork}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── Hand off to agent ───────────────────────────────────────────────────────────────────────────────────────────

type HandoffFacts = TerminalAgentFacts & {
  workingDirectory: string | null; workspacePath: string | null; agents: string[]; defaultAgent: string | null;
};

/** prepareAgentSessionContinuationFromPane, then Fire's hand-off dialog (the chats' own); the new chat opens. */
export function TerminalHandOff({ terminal, capture, say, onClose }: {
  terminal: string; capture: () => string; say: (text: string) => void; onClose: () => void;
}): ReactNode {
  const [prepared, setPrepared] = useState<{ request: AgentSessionContinuationRequest; agents: string[]; defaultAgent: string | null }>();
  const [problem, setProblem] = useState<string | null>(null);
  const captureRef = useRef(capture);
  captureRef.current = capture;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const sayRef = useRef(say);
  sayRef.current = say;
  useEffect(() => {
    const abort = new AbortController();
    fetch(`/api/terminals/handoff?terminal=${encodeURIComponent(terminal)}`, { signal: abort.signal }).then(json<HandoffFacts>).then((facts) => {
      // Why the transcript first: a same-host transcript spares reading a large scrollback (Orca's own note).
      const transcriptPath = facts.transcriptPath;
      const workspacePath = facts.workspacePath ?? '';
      const source = {
        capturedText: transcriptPath ? '' : captureRef.current(),
        sourceAgent: facts.agent,
        sourceLabel: facts.paneKey ?? terminal,
        sourceWorkingDirectory: facts.workingDirectory || workspacePath,
        transcriptPath,
        lastPrompt: facts.lastPrompt,
        lastAssistantMessage: facts.lastAssistantMessage,
      };
      if (!buildAgentSessionContinuationPrompt(source, 'focused')) {
        sayRef.current(HAND_OFF_WORDS.noContext);
        closeRef.current();
        return;
      }
      setPrepared({
        request: { source, worktreeId: facts.worktreeId, workspacePath, initialCwd: facts.workingDirectory || workspacePath,
          launchSource: 'terminal_context_menu' },
        agents: facts.agents, defaultAgent: facts.defaultAgent,
      });
    }, (error: unknown) => {
      if (!abort.signal.aborted) setProblem(error instanceof Error ? error.message : String(error));
    });
    return () => abort.abort();
  }, [terminal]);

  const start = async (agent: string, prompt: string, options: HandoffOptions) => {
    const launched = await post('/api/terminals/handoff', { terminal, agent, prompt, ...options }).then(json<{ sessionId: string }>);
    requestWindow({ kind: 'open-chat', chat: launched.sessionId });
    return true;
  };
  return <AgentSessionContinuationDialog open request={prepared?.request ?? null} agents={prepared?.agents ?? []}
    defaultAgent={prepared?.defaultAgent ?? null} problem={problem} onOpenChange={(open) => { if (!open) onClose(); }}
    onStart={start} />;
}
