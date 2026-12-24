// Fire host file: close, reopen, start, open in Orca.
// Server: fire_engine/chat_lifecycle.py.

import { homeOfId } from './offers';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The chat is working: the server refuses to close it unless asked to stop the agent. */
export class CloseNeedsConfirm extends Error {}
export class PinnedCloseNeedsConfirm extends Error {}
export type PinClose = 'protect' | 'force';

export type ModelChoice = Readonly<{
  id: string;
  label: string;
  description: string | null;
  isDefault: boolean;
  efforts: readonly Readonly<{ value: string; label: string }>[];
  defaultEffort: string | null;
}>;

async function body(response: Response): Promise<Record<string, unknown>> {
  const parsed = await response.json().catch(() => null);
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

function failure(parsed: Record<string, unknown>, status: number): Error {
  return new Error(typeof parsed.error === 'string' && parsed.error ? parsed.error : `The companion answered ${status}.`);
}

async function post(path: string, payload: unknown, fetcher: Fetch): Promise<Record<string, unknown>> {
  const response = await fetcher(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  const parsed = await body(response);
  if (response.status === 409 && parsed.needsPinConfirm === true) throw new PinnedCloseNeedsConfirm();
  if (response.status === 409 && parsed.needsConfirm === true) throw new CloseNeedsConfirm(String(parsed.error ?? ''));
  if (!response.ok || parsed.ok === false) throw failure(parsed, response.status);
  return parsed;
}

const chat = (sessionId: string, action: string) => `/api/chats/${encodeURIComponent(sessionId)}/${action}`;

/** Orca's close. Without `stop`, a working chat throws CloseNeedsConfirm. */
export async function closeChat(sessionId: string, stop: boolean, fetcher: Fetch = fetch, pin?: PinClose): Promise<{ stopped: boolean }> {
  const parsed = await post(chat(sessionId, 'close'), { stop, ...(pin ? { pin } : {}) }, fetcher);
  return { stopped: parsed.stopped === true };
}

export async function reopenChat(sessionId: string, fetcher: Fetch = fetch): Promise<void> {
  await post(chat(sessionId, 'reopen'), {}, fetcher);
}

export async function workspaceAgents(worktree: string, fetcher: Fetch = fetch): Promise<string[]> {
  const response = await fetcher(`/api/workspaces/agents?worktree=${encodeURIComponent(worktree)}`);
  const parsed = await body(response);
  if (!response.ok) throw failure(parsed, response.status);
  return Array.isArray(parsed.agents) ? (parsed.agents as string[]) : [];
}

/** Where an agent opens from a pane's "+": a chat, or its own CLI in a terminal (Orca's "Open agents as"). */
export type AgentSurface = 'chat' | 'terminal';

/** The tab strip's "+": the same agents, with Orca's default among them (null: none set or usable here), and
 *  where each opens (Orca 1.4.309: its own choice, else "Open agents as"; an agent the engine names nothing for is a
 *  chat). */
export async function workspaceAgentChoices(
  worktree: string,
  fetcher: Fetch = fetch,
): Promise<{ agents: string[]; defaultAgent: string | null; surfaces: Readonly<Record<string, AgentSurface>> }> {
  const response = await fetcher(`/api/workspaces/agents?worktree=${encodeURIComponent(worktree)}`);
  const parsed = await body(response);
  if (!response.ok) throw failure(parsed, response.status);
  const agents = Array.isArray(parsed.agents) ? (parsed.agents as string[]) : [];
  const preferred = typeof parsed.defaultAgent === 'string' ? parsed.defaultAgent : null;
  const named = parsed.surfaces && typeof parsed.surfaces === 'object' ? parsed.surfaces as Record<string, unknown> : {};
  const surfaces = Object.fromEntries(agents.map((agent) => [agent, named[agent] === 'terminal' ? 'terminal' : 'chat'] as const));
  return { agents, defaultAgent: preferred && agents.includes(preferred) ? preferred : null, surfaces };
}

export async function workspaceModels(worktree: string, agent: string, fetcher: Fetch = fetch): Promise<ModelChoice[]> {
  const response = await fetcher(`/api/workspaces/models?worktree=${encodeURIComponent(worktree)}&agent=${encodeURIComponent(agent)}`);
  const parsed = await body(response);
  if (!response.ok) throw failure(parsed, response.status);
  return Array.isArray(parsed.models) ? (parsed.models as ModelChoice[]) : [];
}

/** Make a model (or effort) the default for new chats of this workspace's app: Fire's own setting
 *, never the app's. Answers the models as they read after it. */
export async function pinDefault(
  request: { worktree: string; agent: string; key: 'model' | 'effort'; value: string | null },
  fetcher: Fetch = fetch,
): Promise<ModelChoice[]> {
  const parsed = await post('/api/workspaces/default', request, fetcher);
  return Array.isArray(parsed.models) ? (parsed.models as ModelChoice[]) : [];
}

export async function startChat(
  request: { worktree: string; agent: string; model?: string | null; effort?: string | null; prompt?: string | null; terminal?: boolean },
  fetcher: Fetch = fetch,
  command?: { home: string; name: string },
): Promise<string> {
  const { worktree, ...arguments_ } = request;
  const parsed = command ? await post('/api/commands', {
    operation: 'invoke', action: command.name, target: { home: command.home, kind: 'workspace', id: worktree },
    arguments: arguments_,
  }, fetcher) : await post('/api/workspaces/start', request, fetcher);
  const session = command ? (parsed.result as { view?: { sessionId?: unknown } } | undefined)?.view : parsed;
  if (typeof session?.sessionId !== 'string') throw new Error('Orca did not open a chat.');
  return session.sessionId;
}

/** Delete another app's chat for good, by that app's own command (`chats.<app>.delete`). */
export async function deleteChat(sessionId: string, fetcher: Fetch = fetch): Promise<void> {
  const home = homeOfId(sessionId);
  await post('/api/commands', { operation: 'invoke', action: `chats.${home}.delete`, target: { home, kind: 'chat', id: sessionId }, arguments: {} }, fetcher);
}

export type OrcaAction = 'settings' | 'add-project' | 'sign-in' | 'archive' | 'delete' | 'show' | 'accounts' | 'usage' | 'bot';

/** Select the spot over RPC, bring Orca forward; answers the one line to show. */
export async function openInOrca(
  action: OrcaAction,
  target: { worktree?: string; sessionId?: string; bot?: string } = {},
  fetcher: Fetch = fetch,
): Promise<string> {
  const parsed = await post('/api/orca/open', { action, ...target }, fetcher);
  return typeof parsed.hint === 'string' ? parsed.hint : 'Opening Orca.';
}

/** What Orca's + menu starts with a bot: a side chat on `agent` (the bot's own when absent), or a fresh Home Chat. */
export type BotChatStart = Readonly<{ agent?: string; home?: boolean }>;

/** New chat with one of Orca's bots (bots.session.start, or bots.chat.reset for a fresh Home Chat, as Orca's + menu). */
export async function startBotChat(botId: string, start: BotChatStart = {}, fetcher: Fetch = fetch): Promise<string> {
  const parsed = await post(`/api/bots/${encodeURIComponent(botId)}/chats`, start, fetcher);
  if (typeof parsed.sessionId !== 'string') throw new Error('Orca did not open a chat with the bot.');
  return parsed.sessionId;
}

/** Orca's "Continue in terminal" on a chat: Orca forks its conversation into the agent's CLI in a new terminal in the
 *  chat's workspace (engine POST /api/history/continue-in-terminal). The terminal agent's chat id (agent:orca:<handle>). */
export async function continueInTerminal(chat: string, workspace: string, fetcher: Fetch = fetch): Promise<string> {
  const parsed = await post('/api/history/continue-in-terminal', { chat, workspace }, fetcher);
  if (typeof parsed.terminal !== 'string') throw new Error('Orca did not open a terminal for this chat.');
  return `agent:orca:${parsed.terminal}`;
}

/** A chat Fire should ask about before closing: its agent is mid-turn. */
export function isBusy(state: string | null | undefined): boolean {
  return state === 'working' || state === 'blocked' || state === 'waiting';
}
