// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/pane/actions/use-native-chat-hand-off.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Same flow and guards: one attempt at a time, keyed to the chat it describes (a newer chat or a
//      reset retires it), 30 s for the context, "superseded" drops the attempt, the saved context when Orca
//      has one and otherwise the chat's loaded messages (buildAgentSessionHandoffContext), and the dialog
//      only once a focused prompt can be built.
//   2. The context comes from GET /api/chats/{id}/handoff (the server calls agentSession.continuationContext
//      and lists the agents installed for the checkout) instead of callStructuredAgentSession; the chat's
//      title, agent and checkout come with it instead of from Orca's tab store.
//   3. Starting is POST /api/chats/{id}/handoff (agent.launch in the same checkout), then onStarted(newId),
//      so the host opens the new chat. Orca's toast for "no context" is the dialog's own error line.
'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { fetchHandoff, launchHandoff, type HandoffView, type HandoffOptions } from '@elmo/orca-client/handoff-api';
import type { AgentSessionContinuationRequest } from '../../../../lib/agent-session-continuation';
import { handoffRequest } from './native-chat-hand-off-request';
import { AgentSessionContinuationDialog, type ContinuationDestination } from '../../../agent-session-continuation/AgentSessionContinuationDialog';

export type HandoffDestination = ContinuationDestination & { worktreeId: string };

const CONTEXT_TIMEOUT_MS = 30_000;

export type HandoffStart = (
  sessionId: string, agent: string, prompt: string, options: HandoffOptions, requestId: string,
) => Promise<string>;

export type NativeChatHandOff = {
  /** This chat can seed another agent from its own checkout. */
  available: boolean;
  preparing: boolean;
  open: () => void;
  /** Drops a pending or open hand-off, e.g. when the conversation it describes moves on. */
  reset: () => void;
  dialog: ReactNode;
};

type Attempt = { key: string; operation: number; requestId?: string } & (
  | { phase: 'preparing' }
  | { phase: 'prepared'; defaultAgent?: string | null; request: AgentSessionContinuationRequest; agents: readonly string[] }
  | { phase: 'failed'; problem: string; agents: readonly string[] }
);

export function useNativeChatHandOff({
  sessionId,
  items,
  destination,
  onStarted,
  startRequest,
}: {
  /** The chat to hand off (the active pane's chat), or null. */
  sessionId: string | null;
  /** That chat's loaded history, for when Orca cannot give its saved context. */
  items: readonly ItemView[];
  destination?: HandoffDestination | null;
  /** The new chat exists; the host opens it. */
  onStarted?: (newSessionId: string) => void;
  startRequest?: HandoffStart;
}): NativeChatHandOff {
  const intentKey = sessionId ?? '';
  const operationSerial = useRef(0);
  const active = useRef<Attempt | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const retire = useCallback(() => {
    active.current = null;
    setAttempt(null);
  }, []);
  useEffect(() => {
    retire();
    return () => retire();
  }, [intentKey, retire]);

  const currentAttempt = attempt === active.current && attempt?.key === intentKey ? attempt : null;
  const available = Boolean(sessionId);

  const prepare = useCallback(async (): Promise<void> => {
    if (!sessionId || active.current) return;
    const current: Attempt = { key: intentKey, operation: ++operationSerial.current, phase: 'preparing',
      requestId: startRequest ? crypto.randomUUID() : undefined };
    active.current = current;
    setAttempt(current);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONTEXT_TIMEOUT_MS);
    let view: HandoffView | null = null;
    let problem: string | null = null;
    try {
      view = await fetchHandoff(sessionId, fetch, controller.signal);
    } catch (error) {
      problem = controller.signal.aborted
        ? 'Orca took too long to prepare the saved chat context.'
        : error instanceof Error ? error.message : String(error);
    } finally {
      window.clearTimeout(timer);
    }
    if (active.current !== current) return;
    if (view?.status === 'superseded') {
      retire();
      return;
    }
    const request = view ? handoffRequest(view, itemsRef.current) : null;
    const next: Attempt = request
      ? { ...current, phase: 'prepared', request, defaultAgent: view?.defaultAgent, agents: view?.agents ?? [] }
      : {
          ...current,
          phase: 'failed',
          problem: problem ?? 'No session context is available to continue in a new session.',
          agents: view?.agents ?? [],
        };
    active.current = next;
    setAttempt(next);
  }, [intentKey, retire, sessionId, startRequest]);

  const open = useCallback(() => {
    void prepare();
  }, [prepare]);

  const start = useCallback(
    async (agent: string, prompt: string, options: HandoffOptions): Promise<boolean> => {
      if (!sessionId) return false;
      let launched: string;
      if (startRequest) {
        const requestId = currentAttempt?.requestId;
        if (!requestId) return false;
        launched = await startRequest(sessionId, agent, prompt, options, requestId);
      } else {
        launched = (await launchHandoff(sessionId, agent, prompt, fetch, options)).sessionId;
      }
      onStarted?.(launched);
      return true;
    },
    [currentAttempt, onStarted, sessionId, startRequest],
  );

  return {
    available,
    preparing: currentAttempt?.phase === 'preparing',
    open,
    reset: retire,
    dialog: currentAttempt ? (
      <AgentSessionContinuationDialog
        key={currentAttempt.operation}
        open
        request={currentAttempt.phase === 'prepared' ? currentAttempt.request : null}
        defaultAgent={currentAttempt.phase === 'prepared' ? currentAttempt.defaultAgent : null}
        agents={currentAttempt.phase === 'preparing' ? [] : currentAttempt.agents}
        problem={currentAttempt.phase === 'failed' ? currentAttempt.problem : null}
        destination={currentAttempt.phase === 'prepared' && destination?.worktreeId === currentAttempt.request.worktreeId ? destination : undefined}
        onOpenChange={(isOpen) => {
          if (!isOpen && active.current === currentAttempt) retire();
        }}
        onStart={start}
      />
    ) : null,
  };
}
