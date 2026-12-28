// Fire host file: the two hand-off routes.
//   GET  /api/chats/{id}/handoff   read-only: Orca's continuation context, the chat's checkout,
//                                  and the agents installed there that can take over
//   POST /api/chats/{id}/handoff   {agent, prompt}: a NEW Orca chat in the same checkout (a write)

import { answered } from './request-error.ts';
import type { ModelChoice } from './chat-lifecycle-api';

export type HandoffOptions = Readonly<{ model?: string; effort?: string }>;
export type HandoffModels = Readonly<{
  models: readonly ModelChoice[];
  defaultModel?: string | null;
  defaultEffort?: string | null;
}>;

export type HandoffView = Readonly<{
  sessionId: string;
  agent: string;
  title: string | null;
  worktreeId: string;
  workingDirectory: string | null;
  /** Orca's answer: "current" (context below), "superseded", or "unavailable" (the page falls back). */
  status: string;
  capturedText: string | null;
  transcriptPath: string | null;
  error: string | null;
  agents: readonly string[];
  defaultAgent?: string | null;
}>;

export type HandoffLaunch = Readonly<{ ok: true; sessionId: string; agent: string; warning: string | null }>;

const listeners = new Set<(sessionId: string) => void>();

export function onHandoffChange(listener: (sessionId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function changed(sessionId: string): void {
  for (const listener of listeners) listener(sessionId);
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function body(response: Response): Promise<Record<string, unknown>> {
  const parsed = await response.json().catch(() => null);
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

function failure(parsed: Record<string, unknown>, status: number): Error {
  const text = typeof parsed.error === 'string' && parsed.error.trim() ? parsed.error : answered(status);
  return new Error(text);
}

export async function fetchHandoff(sessionId: string, fetcher: Fetch = fetch, signal?: AbortSignal): Promise<HandoffView> {
  const response = await fetcher(`/api/chats/${encodeURIComponent(sessionId)}/handoff`, { signal });
  const parsed = await body(response);
  if (!response.ok) throw failure(parsed, response.status);
  return parsed as unknown as HandoffView;
}

/** New chat's workspace catalog with Orca's structured launch defaults for the hand-off picker. */
export async function fetchHandoffModels(worktree: string, agent: string, signal: AbortSignal): Promise<HandoffModels> {
  const query = new URLSearchParams({ worktree, agent, handoff: 'true' });
  const response = await fetch(`/api/workspaces/models?${query}`, { signal });
  const parsed = await body(response);
  if (!response.ok) throw failure(parsed, response.status);
  return parsed as HandoffModels;
}

export async function launchHandoff(
  sessionId: string,
  agent: string,
  prompt: string,
  fetcher: Fetch = fetch,
  options: HandoffOptions = {},
): Promise<HandoffLaunch> {
  changed(sessionId);
  try {
    const response = await fetcher(`/api/chats/${encodeURIComponent(sessionId)}/handoff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent, prompt, ...options }),
    });
    const parsed = await body(response);
    if (!response.ok || parsed.ok !== true || typeof parsed.sessionId !== 'string') throw failure(parsed, response.status);
    return parsed as unknown as HandoffLaunch;
  } finally {
    changed(sessionId);
  }
}
