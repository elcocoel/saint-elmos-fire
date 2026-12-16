import type { ItemView } from './companion-api';

export type ChatTabFacts = Readonly<{ id: string; pinned: boolean; color: string | null }>;
export type SplitDirection = 'left' | 'right' | 'up' | 'down';
type ChatIdentity = { sessionId: string };
export type ClosedChatPreview = {
  title: string | null;
  agent: string | null;
  model: string | null;
  branch: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  totalTokens: number | null;
  firstPrompt: string | null;
  recentPrompt: string | null;
  providerSessionId: string | null;
  workspaceId: string | null;
  cwd: string | null;
  logPath: string | null;
  artifactPath: string | null;
  localFiles: boolean;
  resumeCommand: string | null;
  items: ItemView[];
  subagents?: { id: string; name: string }[];
};

type HandoffStatus = {
  owner: 'native' | 'none';
  phase: 'idle' | 'switching' | 'failed';
  stage: string | null;
};

const chat = (id: string, action: string) => `/api/chats/${encodeURIComponent(id)}/${action}`;
const tab = (id: string, action: string) => `/api/orca/chat-tabs/${encodeURIComponent(id)}/${action}`;
const crew = (id: string, action: string) => `/api/orca/crew/${encodeURIComponent(id)}/${action}`;

async function call<T>(path: string, fields?: object): Promise<T> {
  const response = await fetch(path, fields === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.ok === false) {
    throw new Error(typeof body?.error === 'string' ? body.error : "Orca couldn't complete that action.");
  }
  return body as T;
}

export const forkChat = (id: string) => call<ChatIdentity>(chat(id, 'fork'), {});
export const regenerateName = (id: string) => call(chat(id, 'regenerate-name'), {});
export const setTabProps = (id: string, patch: Partial<Pick<ChatTabFacts, 'pinned' | 'color'>>) =>
  call(tab(id, 'props'), patch);
export const activateChatTab = (id: string) => call<ChatIdentity>(tab(id, 'activate'), {});
export const splitChatTab = (id: string, direction: SplitDirection) => call(tab(id, 'split'), { direction });
export const readHandoffStatus = (id: string) => call<HandoffStatus>(chat(id, 'handoff-status'));
export const revealSavedLocation = (id: string, kind: 'log' | 'workspace' | 'artifacts') =>
  call(chat(id, 'reveal-saved-location'), { kind });
export const closedChatPreview = (id: string) => call<ClosedChatPreview>(chat(id, 'closed-preview'));
export const crewAddress = (id: string) => call<{ orcaSessionId: string }>(crew(id, 'address'));
export const openCrewParty = (address: string) => call<ChatIdentity>('/api/orca/crew/open', { address });
export const workerAutoClose = (id: string) => call<{ autoClose: { kept: boolean } | null }>(crew(id, 'auto-close'));
export const allowWorkerAutoClose = (id: string) => call(crew(id, 'auto-close'), {});
