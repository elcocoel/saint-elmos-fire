// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import {
  applyAgentIdentityEdit,
  decodeAgentCreationReceipt,
  decodeAgentIdentityDraftCard,
  preserveAgentIdentityEdits,
  toAgentCreateCommand,
  type AgentCreationStatus,
  type AgentIdentityDraftCardV1,
  type AgentIdentityDraftField,
} from '@/components/birth/birth-ceremony-options';

/** Session-owned data. No card placement or component lifetime is part of this contract. */
export type AgentCreationDraft = {
  dedicated?: boolean;
  savedDraft?: Pick<AgentCreationDraft, 'draft' | 'claimedFields' | 'avatarDraftId'>;
  returnTo?: { endpoint: string; sessionId: string };
  draft: AgentIdentityDraftCardV1 | null;
  claimedFields: AgentIdentityDraftField[];
  avatarDraftId?: string;
  status: AgentCreationStatus;
  recovery?: { kind: 'committed'; agentId: string; handle: string } | { kind: 'unknown' };
};

export const emptyAgentCreationDraft = (): AgentCreationDraft => ({
  draft: null, claimedFields: [], status: { kind: 'idle' },
});

export function receiveCreationDraft(state: AgentCreationDraft, draft: AgentIdentityDraftCardV1): AgentCreationDraft {
  if (state.recovery || state.status.kind === 'creating' || state.status.kind === 'created') return state;
  return { ...state, draft: preserveAgentIdentityEdits(applyAgentIdentityEdit(draft, 'handle', draft.identity.handle), state.draft, state.claimedFields) };
}

export function editCreationDraft(state: AgentCreationDraft, field: AgentIdentityDraftField, value: string | readonly string[]): AgentCreationDraft {
  if (!state.draft || state.recovery || state.status.kind === 'creating' || state.status.kind === 'created') return state;
  return {
    ...state,
    draft: applyAgentIdentityEdit(state.draft, field, value),
    claimedFields: state.claimedFields.includes(field) ? state.claimedFields : [...state.claimedFields, field],
    status: state.status.kind === 'error' ? { kind: 'idle' } : state.status,
  };
}

export function isAgentCreationDraft(value: unknown): value is AgentCreationDraft {
  if (!value || typeof value !== 'object') return false;
  const state = value as AgentCreationDraft;
  if (state.dedicated !== undefined && typeof state.dedicated !== 'boolean') return false;
  if (state.returnTo && (typeof state.returnTo.endpoint !== 'string' || typeof state.returnTo.sessionId !== 'string')) return false;
  if (state.draft !== null && !decodeAgentIdentityDraftCard({ tag: 'agent-identity-draft', payload: state.draft })?.ok) return false;
  const fields = new Set(['handle', 'label', 'monogram', 'persona', 'functions', 'agent_kind', 'permission_mode', 'dispatch_scope', 'voice_id']);
  if (state.avatarDraftId !== undefined && typeof state.avatarDraftId !== 'string') return false;
  if (state.recovery && state.recovery.kind !== 'unknown' && (
    state.recovery.kind !== 'committed' || typeof state.recovery.agentId !== 'string'
    || typeof state.recovery.handle !== 'string'
  )) return false;
  if (!Array.isArray(state.claimedFields) || !state.claimedFields.every(field => fields.has(field))) return false;
  if (!state.status || typeof state.status !== 'object') return false;
  switch (state.status.kind) {
    case 'idle': case 'creating': return true;
    case 'error': return typeof state.status.message === 'string';
    case 'created': case 'meeting': return decodeAgentCreationReceipt({ agent: state.status.agent }).ok;
    default: return false;
  }
}

export class AgentCreationError extends Error {
  constructor(message: string, readonly recovery?: AgentCreationDraft['recovery']) { super(message); }
}

/** A portable text copy, never a runtime profile or a publication command. */
export function creationDraftDownload(state: AgentCreationDraft) {
  if (!state.draft) return null;
  const identity = state.draft.identity;
  return {
    filename: `${identity.handle.replace(/[^a-zA-Z0-9_-]/g, '-') || 'agent'}-draft.md`,
    content: `# ${identity.label || identity.handle}\n\nAgent identity draft\n\n`
      + Object.entries(identity).map(([key, value]) => `## ${key}\n\n${Array.isArray(value) ? value.join('\n') : value ?? ''}`).join('\n\n') + '\n',
  };
}

/** Shared transport boundary for an explicitly authorized creation action.
 * The backend remains the only identity/ownership authority. No automatic retry.
 * Conversational authorization belongs to the ceremony caller, not this transport.
 */
export async function submitAgentCreation(draft: AgentIdentityDraftCardV1, avatarDraftId?: string, fetchImpl: typeof fetch = fetch) {
  const command = toAgentCreateCommand(draft, avatarDraftId ?? draft.avatar_draft_id);
  let response: Response;
  try { response = await fetchImpl('/api/agents', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
  }); } catch {
    throw new AgentCreationError('The creation result could not be confirmed. Retry the saved creation request to recover its result.', { kind: 'unknown' });
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
      ? payload.error : `The agent could not be created (HTTP ${response.status}).`;
    const committed = payload && typeof payload === 'object' && 'code' in payload && payload.code === 'agent_creation_incomplete' && 'agent_id' in payload && typeof payload.agent_id === 'string';
    throw new AgentCreationError(message, committed
      ? { kind: 'committed', agentId: payload.agent_id as string, handle: draft.identity.handle }
      : response.status >= 500 ? { kind: 'unknown' } : undefined);
  }
  const receipt = decodeAgentCreationReceipt(payload);
  if (!receipt.ok) throw new AgentCreationError(receipt.error, { kind: 'unknown' });
  return receipt.agent;
}

export async function resumeAgentCreation(recovery: Extract<NonNullable<AgentCreationDraft['recovery']>, { kind: 'committed' }>, fetchImpl: typeof fetch = fetch) {
  const response = await fetchImpl('/api/agents/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(recovery),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : `Completion failed (HTTP ${response.status}).`);
  const receipt = decodeAgentCreationReceipt(payload);
  if (!receipt.ok) throw new Error(receipt.error);
  if (receipt.agent.identity.agent_id !== recovery.agentId) throw new Error('Completion returned a different agent. The draft has been preserved.');
  return receipt.agent;
}

/** Only explicit saves enter the draft library; pending mutations and receipts remain recoverable. */
export function persistedCreationDrafts(states: Record<string, AgentCreationDraft>): Record<string, AgentCreationDraft> {
  return Object.fromEntries(Object.entries(states).flatMap(([key, state]) => {
    if (state.recovery || state.status.kind === 'creating' || state.status.kind === 'created') return [[key, state]];
    return state.savedDraft ? [[key, { ...state, ...state.savedDraft, status: { kind: 'idle' as const } }]] : [];
  }));
}
