// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type {
  AgentFunctionDomain,
  AgentKind,
  AgentSnapshot,
  DispatchScope,
  PermissionMode,
} from '@/contracts/contracts.generated';
import {
  AGENT_FUNCTION_OPTIONS,
  DISPATCH_SCOPE_OPTIONS,
  type NativePermissionModeOption,
  type VoiceInfo,
} from '@/lib/domain/types';
import {
  BIRTH_CEREMONY_PROJECTION_VERSION,
  type BirthCeremonyFieldControlV1,
  type BirthCeremonyFieldV1,
  type BirthCeremonyMomentV1,
  type BirthCeremonyProjectionV1,
} from '@/shared/birth-widgets';

export const AGENT_IDENTITY_DRAFT_CARD_TAG = 'agent-identity-draft' as const;
export const AGENT_IDENTITY_DRAFT_SCHEMA_VERSION = 1 as const;

export interface AgentIdentityDraftV1 {
  handle: string;
  label: string;
  monogram: string;
  persona?: string;
  functions: AgentFunctionDomain[];
  agent_kind: AgentKind;
  permission_mode?: PermissionMode;
  dispatch_scope?: DispatchScope;
  voice_id?: string;
}

export interface AgentIdentityDraftCardV1 {
  schema_version: typeof AGENT_IDENTITY_DRAFT_SCHEMA_VERSION;
  identity: AgentIdentityDraftV1;
  avatar_draft_id?: string;
}

export type AgentIdentityDraftField =
  | 'handle'
  | 'label'
  | 'monogram'
  | 'persona'
  | 'functions'
  | 'agent_kind'
  | 'permission_mode'
  | 'dispatch_scope'
  | 'voice_id';

export type AgentIdentityDraftDecode =
  | { ok: true; draft: AgentIdentityDraftCardV1 }
  | { ok: false; error: string }
  | null;

export type AgentCreationStatus =
  | { kind: 'idle' }
  | { kind: 'creating' }
  | { kind: 'created'; agent: AgentSnapshot; rosterError?: string; rosterRefreshing?: boolean }
  | { kind: 'meeting'; agent: AgentSnapshot }
  | { kind: 'error'; message: string };

export interface AgentCreateCommand {
  identity: AgentIdentityDraftV1;
  avatar_draft_id?: string;
}

const CARD_KEYS = new Set(['schema_version', 'identity', 'avatar_draft_id']);
const IDENTITY_KEYS = new Set([
  'handle',
  'label',
  'monogram',
  'persona',
  'functions',
  'agent_kind',
  'permission_mode',
  'dispatch_scope',
  'voice_id',
]);
const FUNCTION_IDS = new Set(AGENT_FUNCTION_OPTIONS.map((option) => option.id));
// A permission mode is a runtime's own id (ADR-0147 §7); which ids exist is the
// engine's disclosure for the draft's family, not a list kept here.
const permissionModeShape = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().length > 0;
const DISPATCH_IDS = new Set(DISPATCH_SCOPE_OPTIONS.map((option) => option.id));
const AGENT_KINDS = new Set<AgentKind>(['concierge', 'expert']);
const HANDLE_PATTERN = /^[a-z][a-z0-9]*$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function nonNilUuid(value: unknown): value is string {
  return typeof value === 'string'
    && value.toLowerCase() !== NIL_UUID
    && UUID_PATTERN.test(value);
}

function supportedIdentityShape(identity: Record<string, unknown>): boolean {
  return Object.keys(identity).every((key) => IDENTITY_KEYS.has(key))
    && typeof identity.handle === 'string'
    && typeof identity.label === 'string'
    && typeof identity.monogram === 'string'
    && Array.isArray(identity.functions)
    && identity.functions.every((entry) => typeof entry === 'string' && FUNCTION_IDS.has(entry as AgentFunctionDomain))
    && typeof identity.agent_kind === 'string'
    && AGENT_KINDS.has(identity.agent_kind as AgentKind)
    && optionalString(identity.persona)
    && optionalString(identity.voice_id)
    && (identity.permission_mode === undefined || permissionModeShape(identity.permission_mode))
    && (identity.dispatch_scope === undefined || DISPATCH_IDS.has(identity.dispatch_scope as DispatchScope));
}

export function decodeAgentIdentityDraftCard(card: {
  tag: string;
  payload: unknown;
}): AgentIdentityDraftDecode {
  if (card.tag !== AGENT_IDENTITY_DRAFT_CARD_TAG) return null;
  let payload = card.payload;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload) as unknown;
    } catch {
      return { ok: false, error: 'The identity draft card could not be read.' };
    }
  }
  if (!record(payload) || !record(payload.identity)) {
    return { ok: false, error: 'The identity draft card is malformed.' };
  }
  if (
    Object.keys(payload).some((key) => !CARD_KEYS.has(key))
    || Object.keys(payload.identity).some((key) => !IDENTITY_KEYS.has(key))
  ) {
    return { ok: false, error: 'The identity draft card contains unsupported fields.' };
  }
  if (
    payload.schema_version !== AGENT_IDENTITY_DRAFT_SCHEMA_VERSION
    || !optionalString(payload.avatar_draft_id)
    || !supportedIdentityShape(payload.identity)
  ) {
    return { ok: false, error: 'The identity draft card is malformed.' };
  }
  return { ok: true, draft: payload as unknown as AgentIdentityDraftCardV1 };
}

export function validateAgentIdentityDraft(draft: AgentIdentityDraftCardV1): string | null {
  const identity = draft.identity;
  if (!HANDLE_PATTERN.test(identity.handle)) {
    return 'Handle must be lowercase, start with a letter, and use letters and numbers only.';
  }
  if (!identity.label.trim()) return 'The agent needs a display name.';
  if (!identity.monogram.trim()) return 'The agent needs a monogram.';
  if (!AGENT_KINDS.has(identity.agent_kind)) {
    return 'Choose whether this agent is a Concierge or an Expert.';
  }
  if (identity.functions.length < 1 || identity.functions.length > 3) {
    return 'Choose one to three ranked functions for this agent.';
  }
  return null;
}

export function preserveAgentIdentityEdits(
  incoming: AgentIdentityDraftCardV1,
  current: AgentIdentityDraftCardV1 | null,
  claimedFields: readonly AgentIdentityDraftField[],
): AgentIdentityDraftCardV1 {
  if (!current || claimedFields.length === 0) return incoming;
  const identity = { ...incoming.identity };
  for (const field of claimedFields) {
    switch (field) {
      case 'functions':
        identity.functions = [...current.identity.functions];
        break;
      case 'handle':
      case 'label':
      case 'monogram':
        identity[field] = current.identity[field];
        break;
      case 'persona':
        identity.persona = current.identity.persona;
        break;
      case 'permission_mode':
        identity.permission_mode = current.identity.permission_mode;
        break;
      case 'dispatch_scope':
        identity.dispatch_scope = current.identity.dispatch_scope;
        break;
      case 'voice_id':
        identity.voice_id = current.identity.voice_id;
        break;
      case 'agent_kind':
        identity.agent_kind = current.identity.agent_kind;
        break;
    }
  }
  return { ...incoming, identity };
}

export function applyAgentIdentityEdit(
  draft: AgentIdentityDraftCardV1,
  field: AgentIdentityDraftField,
  value: string | readonly string[],
): AgentIdentityDraftCardV1 {
  const identity = { ...draft.identity };
  switch (field) {
    case 'functions':
      identity.functions = [...(value as readonly string[])] as AgentFunctionDomain[];
      break;
    case 'handle':
      identity.handle = String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
      break;
    case 'monogram':
      identity.monogram = String(value).slice(0, 2).toUpperCase();
      break;
    case 'agent_kind':
      identity.agent_kind = String(value) as AgentKind;
      break;
    case 'permission_mode':
      identity.permission_mode = (String(value) || undefined) as PermissionMode | undefined;
      break;
    case 'dispatch_scope':
      identity.dispatch_scope = (String(value) || undefined) as DispatchScope | undefined;
      break;
    case 'voice_id':
      identity.voice_id = String(value) || undefined;
      break;
    case 'label':
    case 'persona':
      identity[field] = String(value);
      break;
  }
  return { ...draft, identity };
}

export function toAgentCreateCommand(
  draft: AgentIdentityDraftCardV1,
  avatarDraftId: string | undefined = draft.avatar_draft_id,
): AgentCreateCommand {
  return {
    identity: draft.identity,
    ...(avatarDraftId ? { avatar_draft_id: avatarDraftId } : {}),
  };
}

export function normalizeAgentCreateBody(value: unknown):
  | { ok: true; body: AgentCreateCommand }
  | { ok: false; error: string } {
  if (!record(value)) return { ok: false, error: 'The create command must be an object.' };
  if (Object.keys(value).some((key) => key !== 'identity' && key !== 'avatar_draft_id')) {
    return { ok: false, error: 'The create command contains unsupported fields.' };
  }
  const decoded = decodeAgentIdentityDraftCard({
    tag: AGENT_IDENTITY_DRAFT_CARD_TAG,
    payload: {
      schema_version: AGENT_IDENTITY_DRAFT_SCHEMA_VERSION,
      identity: value.identity,
      ...(value.avatar_draft_id === undefined ? {} : { avatar_draft_id: value.avatar_draft_id }),
    },
  });
  if (!decoded || !decoded.ok) {
    return { ok: false, error: decoded?.error ?? 'The create command is malformed.' };
  }
  const issue = validateAgentIdentityDraft(decoded.draft);
  if (issue) return { ok: false, error: issue };
  return { ok: true, body: value as unknown as AgentCreateCommand };
}

export function decodeAgentCreationReceipt(value: unknown):
  | { ok: true; agent: AgentSnapshot }
  | { ok: false; error: string } {
  if (
    !record(value)
    || Object.keys(value).length !== 1
    || !Object.hasOwn(value, 'agent')
    || !record(value.agent)
  ) {
    return { ok: false, error: 'The agent service returned an invalid identity receipt.' };
  }
  const agent = value.agent;
  const identity = agent.identity;
  const ownership = agent.ownership;
  const lifecycle = agent.lifecycle;
  const participatingRealmIds = record(ownership)
    && Array.isArray(ownership.participating_realm_ids)
    ? ownership.participating_realm_ids
    : null;
  if (
    !record(identity)
    || typeof identity.agent_id !== 'string'
    || !UUID4_PATTERN.test(identity.agent_id)
    || typeof identity.handle !== 'string'
    || typeof identity.label !== 'string'
    || typeof identity.monogram !== 'string'
    || !record(ownership)
    || !nonNilUuid(ownership.owner_person_id)
    || !nonNilUuid(ownership.home_realm_id)
    || participatingRealmIds === null
    || participatingRealmIds.length < 1
    || participatingRealmIds.some((realmId) => !nonNilUuid(realmId))
    || participatingRealmIds[0] !== ownership.home_realm_id
    || new Set(participatingRealmIds).size !== participatingRealmIds.length
    || !record(agent.inference)
    || !record(agent.runtime)
    || !record(agent.account)
    || !record(lifecycle)
    || (lifecycle.status !== 'active' && lifecycle.status !== 'archived')
  ) {
    return { ok: false, error: 'The agent service returned an invalid identity receipt.' };
  }
  return { ok: true, agent: agent as unknown as AgentSnapshot };
}

function field(
  draft: AgentIdentityDraftCardV1 | null,
  claimed: ReadonlySet<AgentIdentityDraftField>,
  id: AgentIdentityDraftField,
  label: string,
  control: BirthCeremonyFieldControlV1,
  note?: string,
): BirthCeremonyFieldV1 {
  const value = draft?.identity[id];
  return {
    id,
    label,
    value: Array.isArray(value) ? value : typeof value === 'string' ? value : '',
    source: claimed.has(id) ? 'operator' : 'agent',
    control,
    ...(note ? { note } : {}),
  };
}

function stateFor(fields: readonly BirthCeremonyFieldV1[], missing: readonly string[]) {
  const known = fields.some((entry) => typeof entry.value === 'string'
    ? entry.value.trim().length > 0
    : entry.value.length > 0);
  if (!known) return 'unasked' as const;
  return missing.length > 0 ? 'forming' as const : 'settled' as const;
}

function moment(
  id: string,
  title: string,
  question: string,
  fields: readonly BirthCeremonyFieldV1[],
  missing: readonly string[],
  blocksCreation: boolean,
): BirthCeremonyMomentV1 {
  return { id, title, question, fields, missing, blocksCreation, state: stateFor(fields, missing) };
}

export function projectBirthCeremonyV1({
  begun,
  guideLabel,
  draft,
  claimedFields,
  status,
  newbornAvailable,
  newbornReady,
  voices,
  permissionOptions,
}: {
  begun: boolean;
  guideLabel: string;
  draft: AgentIdentityDraftCardV1 | null;
  claimedFields: readonly AgentIdentityDraftField[];
  status: AgentCreationStatus;
  newbornAvailable: boolean;
  newbornReady: boolean;
  voices: readonly VoiceInfo[];
  /** The newborn's runtime family's own modes (engine `/permission-modes`,
   *  picked by the draft's kind). Empty = nothing disclosed; no picker. */
  permissionOptions: readonly NativePermissionModeOption[];
}): BirthCeremonyProjectionV1 {
  const claimed = new Set(claimedFields);
  const issue = draft ? validateAgentIdentityDraft(draft) : 'Keep talking until an identity draft appears.';
  const identityFields = [
    field(draft, claimed, 'handle', 'Handle', { kind: 'text' }, 'lowercase, permanent'),
    field(draft, claimed, 'label', 'Called', { kind: 'text' }),
    field(draft, claimed, 'monogram', 'Badge', { kind: 'text' }, 'two letters'),
  ];
  const characterFields = [
    field(draft, claimed, 'persona', 'Character', { kind: 'textarea', rows: 10 }),
  ];
  const purposeFields = [
    field(draft, claimed, 'agent_kind', 'Kind', {
      kind: 'select',
      options: [
        { id: '', label: 'Choose a kind…' },
        { id: 'concierge', label: 'Concierge' },
        { id: 'expert', label: 'Expert' },
      ],
    }, 'permanent'),
    field(draft, claimed, 'functions', 'Functions', {
      kind: 'ranked',
      slots: 3,
      options: AGENT_FUNCTION_OPTIONS,
    }, 'ranked, one to three'),
  ];
  const reachFields = [
    field(draft, claimed, 'permission_mode', 'Permission', {
      kind: 'select',
      options: permissionOptions,
    }),
    field(draft, claimed, 'dispatch_scope', 'Reach', {
      kind: 'select',
      options: DISPATCH_SCOPE_OPTIONS,
    }),
  ];
  const voiceFields = [
    field(draft, claimed, 'voice_id', 'Voice', {
      kind: 'select',
      options: [{ id: '', label: 'Default' }, ...voices],
    }),
  ];

  const moments = draft
    ? [
      moment(
        'identity',
        'Who they are',
        'What do we call them?',
        identityFields,
        [
          ...(!draft.identity.handle ? ['a permanent handle'] : []),
          ...(!draft.identity.label ? ['a display name'] : []),
          ...(!draft.identity.monogram ? ['a monogram'] : []),
        ],
        true,
      ),
      moment('character', 'What they are like', 'Who are they, in their own voice?', characterFields, [], false),
      moment(
        'purpose',
        'What they are for',
        'What work is theirs?',
        purposeFields,
        [
          ...(!draft.identity.agent_kind ? ['a kind'] : []),
          ...(draft.identity.functions.length < 1 || draft.identity.functions.length > 3
            ? ['one to three ranked functions']
            : []),
        ],
        true,
      ),
      moment('reach', 'How far they may reach', 'What may they do?', reachFields, [], false),
      moment('voice', 'How they sound', 'Which voice feels like theirs?', voiceFields, [], false),
    ]
    : [];

  const created = status.kind === 'created' || status.kind === 'meeting' ? status.agent : null;
  const canCreate = Boolean(draft && !issue);
  const phase = !begun
    ? 'invitation'
    : status.kind === 'creating'
      ? 'creating'
      : status.kind === 'error'
        ? 'failed'
        : status.kind === 'created'
          ? 'created'
          : status.kind === 'meeting'
            ? 'meeting'
            : canCreate
              ? 'ready'
              : 'conversation';
  const actions = !begun
    ? [{ id: 'begin', label: 'Begin the conversation', tone: 'primary' as const }]
    : status.kind === 'created'
      ? [
        {
          id: 'meet',
          label: `Meet ${status.agent.identity.label}`,
          detail: newbornReady
            ? 'Open their ordinary conversation.'
            : newbornAvailable
              ? 'Waiting for their runtime to become ready.'
              : 'Waiting for them to join your roster.',
          tone: 'primary' as const,
          disabled: !newbornReady,
        },
        ...(status.rosterError
          ? [{
            id: 'retry-roster',
            label: status.rosterRefreshing ? 'Checking readiness…' : 'Check readiness again',
            tone: 'warning' as const,
            disabled: status.rosterRefreshing === true,
          }]
          : []),
        { id: 'roster', label: 'Return to the roster', tone: 'secondary' as const },
      ]
      : status.kind === 'meeting'
        ? [{ id: 'roster', label: 'Return to the roster', tone: 'secondary' as const }]
        : !draft
          ? []
          : status.kind === 'error'
            ? [{ id: 'review', label: 'Review the identity', tone: 'warning' as const }]
            : [{
              id: 'create',
              label: status.kind === 'creating' ? 'Creating…' : 'Create this agent',
              tone: 'primary' as const,
              disabled: !canCreate || status.kind === 'creating',
            }];

  return {
    projectionVersion: BIRTH_CEREMONY_PROJECTION_VERSION,
    phase,
    introduction: {
      eyebrow: guideLabel,
      body:
        `Talk with ${guideLabel} as you normally would. When the identity is clear, `
        + 'it will appear here for you to review. Nothing is created until you choose it.',
    },
    moments,
    focusMomentId: moments.find((entry) => entry.blocksCreation && entry.state !== 'settled')?.id ?? null,
    settled: moments.filter((entry) => entry.state === 'settled').length,
    total: moments.length,
    readiness: { canCreate, issue },
    createdAgent: created
      ? {
        agentId: created.identity.agent_id,
        handle: created.identity.handle,
        label: created.identity.label,
        monogram: created.identity.monogram,
      }
      : null,
    actions,
    notice: status.kind === 'error'
      ? status.message
      : status.kind === 'created'
        ? status.rosterError ?? null
        : null,
  };
}
