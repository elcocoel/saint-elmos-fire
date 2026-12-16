// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Drop storeConnection, the account-secrets write (nothing in Fire calls it), and the imports of its decoder and result type.
import type {
  AgentFunctionDomain,
  AgentKind,
  AgentProfile,
  CapabilitySnapshotView,
  DispatchScope,
  Effort,
  InferenceCustody,
  ModelLiveness,
  NativePermissionModeOption,
  PermissionMode,
  ProviderInfo,
  ProviderModel,
  ProvidersSnapshot,
  ReasoningMode,
  SettingsDraft,
  VoiceInfo,
} from '@/lib/domain/types';
import type {
  AgentChunk,
  AgentClient,
  AuthHeaders,
  ConnectorInfo,
  MaterializedFile,
  ObserveTurnRequest,
  SkillMaterializeResult,
  TurnObservationBatch,
  TurnRequest,
} from './types';
import { SettingsPutHttpError, SkillMaterializeHttpError } from './types';
import { runtimeRouteUrl } from '@/lib/domain/endpoints';
import { projectInferenceSources } from '@/usecases/settings/projectInferenceSources';
import { decodeChatChunk, decodeCommittedFrame } from '@/declared/chunkDecode';

export function makeHttpAgentClient(): AgentClient {
  return {
    async fetchIdentity(
      endpoint: string,
      authHeaders?: AuthHeaders,
      includeLiveModels = true,
    ): Promise<AgentProfile> {
      const url = `${rootOf(endpoint)}/identity?include_live_models=${includeLiveModels ? 'true' : 'false'}`;
      const res = await fetch(url, { method: 'GET', headers: { ...authHeaders } });
      if (!res.ok) {
        throw new Error(`Identity fetch failed (${res.status}) for ${url}`);
      }
      return parseIdentity((await res.json()) as Record<string, unknown>);
    },

    async *streamTurn(req: TurnRequest): AsyncIterable<AgentChunk> {
      const url = `${rootOf(req.endpoint)}/turn`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...req.authHeaders },
        body: JSON.stringify({
          conversation_id: req.conversationId,
          user_message: req.userMessage,
          overrides: req.overrides ?? {},
          ...(req.images && req.images.length > 0 ? { images: req.images } : {}),
          // Possession, bound to this exact stream by riding the request that
          // opens it. Omitted when this tab holds nothing, so an ordinary
          // turn's body is unchanged.
          ...(req.operatorOrigin ? { operatorOrigin: req.operatorOrigin } : {}),
          ...(req.workspaceResourceIds && req.workspaceResourceIds.length > 0
            ? { workspaceResourceIds: req.workspaceResourceIds }
            : {}),
          // The door's idempotency key for the gesture, so the engine's receipt
          // can name the pending send it answers.
          ...(req.correlationKey ? { correlation_key: req.correlationKey } : {}),
          // …and whether this delivery repeats a gesture whose outcome was
          // lost, so the engine asks its canonical record about the key.
          ...(req.correlationKey && req.gestureResend ? { gesture_resend: true } : {}),
          // The SELECTED SOURCE, on the one request that binds. Present only
          // for a conversation the person opened from this runtime's own list,
          // so an ordinary new turn's body is unchanged — and the engine
          // verifies it by re-derivation rather than trusting it.
          ...(req.selectedNativeSessionId
            ? { native_session_id: req.selectedNativeSessionId }
            : {}),
        }),
        signal: req.abortSignal,
      });

      if (!res.ok || !res.body) {
        const detail = await readErrorDetail(res);
        throw new Error(
          detail
            ? `Turn request failed (${res.status}) for ${url}: ${detail}`
            : `Turn request failed (${res.status}) for ${url}`,
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sepIdx;
        while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
          const rawEvent = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          const dataLine = rawEvent
            .split('\n')
            .find((l) => l.startsWith('data: '));
          if (!dataLine) continue;
          const payload = dataLine.slice(6);
          // THE TRAILING RECEIPT (device-held contract, slice 2): which frames
          // this stream already showed are now committed, and where. A
          // lifecycle fact like admission, never a chunk, so it is routed
          // before the grammar would flatten it to an unrecognized `raw`.
          if (payload.includes('"turn_committed"')) {
            const committed = decodeCommittedFrame(payload);
            if (committed) {
              req.onCommitted?.(committed);
              continue;
            }
          }
          // THE ADMISSION RECEIPT arrives ahead of this turn's own frames. It
          // is not a conversation chunk — it is the engine stating that the
          // turn exists, what its canonical id is, and where it runs — so it
          // is handed to the caller's admission sink and never decoded through
          // the chunk grammar (which would flatten it to an unknown `raw`).
          if (req.onAdmission || req.onStarted) {
            let frame: unknown = null;
            try {
              frame = JSON.parse(payload) as unknown;
            } catch {
              frame = null;
            }
            const type = (frame as { type?: unknown } | null)?.type;
            if (req.onAdmission && (type === 'turn_admitted' || type === 'turn_refused')) {
              req.onAdmission(frame);
              continue;
            }
            // …and its sibling: the engine saying this turn began EXECUTING.
            // Same reasoning, same lane, its own sink — a lifecycle frame is
            // not a conversation chunk, and decoding it through the chunk
            // grammar would flatten it to an unknown `raw`.
            if (req.onStarted && type === 'turn_started') {
              req.onStarted(frame);
              continue;
            }
          }
          const chunk = mapChunk(payload);
          yield chunk;
          if (chunk.type === 'done') return;
        }
      }
    },

    async observeTurn(req: ObserveTurnRequest): Promise<TurnObservationBatch> {
      const params = new URLSearchParams({ after_sequence: String(req.afterSequence) });
      const url = `${rootOf(req.endpoint)}/sessions/${encodeURIComponent(req.sessionId)}/turns/${encodeURIComponent(req.turnId)}/events?${params}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: { ...req.authHeaders },
        signal: req.abortSignal,
      });
      if (!res.ok) {
        const detail = await readErrorDetail(res);
        throw new Error(
          detail
            ? `Turn observation failed (${res.status}) for ${url}: ${detail}`
            : `Turn observation failed (${res.status}) for ${url}`,
        );
      }
      return decodeRuntimeTurnObservation(await res.json());
    },

    async fetchVoices(endpoint: string, authHeaders?: AuthHeaders): Promise<VoiceInfo[]> {
      const url = runtimeRouteUrl(endpoint, '/voices');
      const res = await fetch(url, { method: 'GET', headers: { ...authHeaders } });
      if (!res.ok) {
        throw new Error(`Voices fetch failed (${res.status}) for ${url}`);
      }
      const raw = (await res.json()) as { voices?: unknown[] };
      if (!Array.isArray(raw.voices)) return [];
      return raw.voices
        .map((v) => v as Record<string, unknown>)
        .filter((v) => typeof v.id === 'string')
        .map<VoiceInfo>((v) => ({
          id: String(v.id),
          label: typeof v.label === 'string' ? v.label : String(v.id),
        }));
    },

    async fetchConnectors(endpoint: string, authHeaders?: AuthHeaders): Promise<ConnectorInfo[]> {
      const url = runtimeRouteUrl(endpoint, '/connectors');
      const res = await fetch(url, { method: 'GET', headers: { ...authHeaders } });
      if (!res.ok) {
        throw new Error(`Connectors fetch failed (${res.status}) for ${url}`);
      }
      const raw = (await res.json()) as { connectors?: unknown[] };
      if (!Array.isArray(raw.connectors)) return [];
      return raw.connectors
        .map((c) => c as Record<string, unknown>)
        .filter((c) => typeof c.name === 'string')
        .map<ConnectorInfo>((c) => ({
          name: String(c.name),
          displayName:
            typeof c.display_name === 'string'
              ? c.display_name
              : typeof c.displayName === 'string'
                ? c.displayName
                : String(c.name),
          description: typeof c.description === 'string' ? c.description : undefined,
          authPattern:
            typeof c.auth_pattern === 'string'
              ? c.auth_pattern
              : typeof c.authPattern === 'string'
                ? c.authPattern
                : undefined,
          identityScope:
            typeof c.identity_scope === 'string'
              ? c.identity_scope
              : typeof c.identityScope === 'string'
                ? c.identityScope
                : undefined,
          toolCount: typeof c.tool_count === 'number' ? c.tool_count : typeof c.toolCount === 'number' ? c.toolCount : undefined,
          readToolCount:
            typeof c.read_tool_count === 'number'
              ? c.read_tool_count
              : typeof c.readToolCount === 'number'
                ? c.readToolCount
                : undefined,
          dispatchToolCount:
            typeof c.dispatch_tool_count === 'number'
              ? c.dispatch_tool_count
              : typeof c.dispatchToolCount === 'number'
                ? c.dispatchToolCount
                : undefined,
          enabled: typeof c.enabled === 'boolean' ? c.enabled : null,
          connected: typeof c.connected === 'boolean' ? c.connected : undefined,
        }));
    },

    async fetchProviders(endpoint: string, authHeaders?: AuthHeaders): Promise<ProvidersSnapshot> {
      const params = new URLSearchParams();
      const instanceMatch = endpoint.match(/\/agents\/([^/]+)/);
      if (instanceMatch) params.set('instance', instanceMatch[1]);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const url = `${runtimeRouteUrl(endpoint, '/models')}${qs}`;
      const res = await fetch(url, { method: 'GET', headers: { ...authHeaders } });
      if (!res.ok) {
        throw new Error(`Providers fetch failed (${res.status}) for ${url}`);
      }
      const raw = (await res.json()) as { providers?: unknown[] };
      if (!Array.isArray(raw.providers)) return { providers: [] };
      return { providers: raw.providers.map(parseProvider).filter(notNull) };
    },

    async putSettings(
      endpoint: string,
      draft: SettingsDraft,
      authHeaders?: AuthHeaders,
    ): Promise<AgentProfile> {
      const url = `${rootOf(endpoint)}/settings`;
      const body = toWireSettings(draft);
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        // The runtime's rejection is truthful and specific (e.g. an unoffered
        // or unresolved model_default, ADR-0076/Doctrine 23); parse it out of
        // the raw JSON error body so the real status + reason survive the
        // proxy hop instead of collapsing into a generic message.
        let message = text || url;
        try {
          const parsed = JSON.parse(text) as { error?: unknown; detail?: unknown };
          if (typeof parsed.error === 'string' && parsed.error) message = parsed.error;
          // …AND THE DETAIL BESIDE IT (2026-08-25). The engine has named both
          // sides of a provider-report disagreement since `23179aa`, precisely
          // so a persistent read/write disagreement could be told apart from an
          // ordinary staleness race. This hop dropped it, so the whole repair
          // reached nobody: the operator's bug report carried the bare sentence
          // "reload Settings and choose again" and not one of the two ids that
          // would have identified the defect in a line. A report id is a
          // content digest, not a secret.
          const detail = parsed.detail;
          if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
            const named = Object.entries(detail as Record<string, unknown>)
              .filter(([, value]) => value !== null && value !== undefined)
              .map(([key, value]) => `${key}=${String(value)}`);
            if (named.length > 0) message = `${message} [${named.join(' ')}]`;
          }
        } catch {
          // Non-JSON body — fall back to the raw text already captured.
        }
        throw new SettingsPutHttpError(res.status, message);
      }
      return parseIdentity((await res.json()) as Record<string, unknown>);
    },

    async materializeSkill(
      endpoint: string,
      handle: string,
      runtime: string,
      authHeaders?: AuthHeaders,
    ): Promise<SkillMaterializeResult> {
      const url = runtimeRouteUrl(endpoint, '/skills/materialize');
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ handle, runtime }),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const message = typeof body.error === 'string' ? body.error : `Materialize failed (${res.status})`;
        throw new SkillMaterializeHttpError(
          res.status,
          message,
          typeof body.code === 'string' ? body.code : undefined,
        );
      }
      if (
        typeof body.handle !== 'string'
        || typeof body.runtime !== 'string'
        || typeof body.provider !== 'string'
        || typeof body.materialized !== 'boolean'
        || typeof body.desiredSetSha !== 'string'
        || typeof body.mountable !== 'boolean'
        || typeof body.mountReason !== 'string'
        || !Array.isArray(body.files)
      ) {
        throw new SkillMaterializeHttpError(502, 'Materialize returned an invalid receipt.');
      }
      const files: MaterializedFile[] = body.files
        .map((f) => f as Record<string, unknown>)
        .filter((f) => typeof f.path === 'string')
        .map((f) => ({
          path: f.path as string,
          sha256: typeof f.sha256 === 'string' ? f.sha256 : undefined,
        }));
      return {
        handle: body.handle,
        runtime: body.runtime,
        provider: body.provider,
        materialized: body.materialized,
        files,
        desiredSetSha: body.desiredSetSha,
        mountable: body.mountable,
        mountReason: body.mountReason,
      };
    },
  };
}

/** `http://host/agents/babel/identity` etc. */
function rootOf(endpoint: string): string {
  return endpoint.replace(/\/$/, '');
}

function toWireSettings(draft: SettingsDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // No `conversation_id` rides a settings write (2026-09-02): the inference
  // choice is the Agent's, and a conversation owns none.
  if (draft.label !== undefined) out.label = draft.label;
  if (draft.monogram !== undefined) out.monogram = draft.monogram;
  if (draft.voiceId !== undefined) out.voice_id = draft.voiceId;
  // `null` is a VALUE here, not an absence: it is the unpinned vendor default,
  // the one lawful save for a ready runtime that disclosed no catalog. Only
  // `undefined` means "not edited" (Chain 1 law 8).
  if (draft.modelDefault !== undefined) out.model_default = draft.modelDefault;
  if (draft.inferenceCustody !== undefined) out.inference_custody = draft.inferenceCustody;
  if (draft.inferenceDeviceId !== undefined) {
    out.inference_device_id = draft.inferenceDeviceId;
  }
  // The offer this draft was built against. The engine refuses the write if the
  // world moved; omitting it is not gated.
  if (draft.capabilitySnapshotId !== undefined) {
    out.capability_snapshot_id = draft.capabilitySnapshotId;
  }
  if (draft.providerReportId !== undefined) {
    out.provider_report_id = draft.providerReportId;
  }
  // HERMES'S OWN PROVIDER SLUG for a Hermes pick — the other half of the model
  // id, which by itself does not name a provider (Hermes publishes `gpt-5.4`
  // under both `copilot` and `openai-codex`).
  if (draft.hermesProvider !== undefined) {
    out.hermes_provider = draft.hermesProvider;
  }
  if (draft.effort !== undefined) out.effort = draft.effort;
  if (draft.mcpToggles !== undefined) out.mcp_toggles = draft.mcpToggles;
  if (draft.toolToggles !== undefined) out.tool_toggles = draft.toolToggles;
  if (draft.permissionMode !== undefined) out.permission_mode = draft.permissionMode;
  if (draft.reasoningMode !== undefined) out.reasoning_mode = draft.reasoningMode;
  if (draft.hermesProfile !== undefined) out.hermes_profile = draft.hermesProfile;
  if (draft.persona !== undefined) out.persona = draft.persona;
  // Function domains are a sovereign-identity field (ADR-0043) — editable after
  // birth; the engine authors them onto the personal-space source. agent_kind is
  // NOT sent (birth-only; the engine rejects it).
  if (draft.functions !== undefined) out.functions = draft.functions;
  if (draft.dispatchScope !== undefined) out.dispatch_scope = draft.dispatchScope;
  // Promote a staged portrait onto an already-born agent (ADR-0043 birth ≡ edit):
  // the engine accepts the opaque draft id and authors the winning avatar_image.
  if (draft.avatarDraftId !== undefined) out.avatar_draft_id = draft.avatarDraftId;
  return out;
}

function parseInferenceCustody(raw: unknown): InferenceCustody | undefined {
  return raw === 'portable' || raw === 'device_native' || raw === 'hermes_native'
    ? raw
    : undefined;
}

function parseInferenceChoiceState(
  raw: unknown,
): 'authored' | 'unauthored' | 'unavailable' | undefined {
  return raw === 'authored' || raw === 'unauthored' || raw === 'unavailable' ? raw : undefined;
}

function parseRuntimeDisclosure(
  raw: unknown,
): 'exact_report' | 'login_only' | 'none' | 'unavailable' | 'not_requested' | undefined {
  return raw === 'not_requested' || raw === 'exact_report' || raw === 'login_only' || raw === 'none' || raw === 'unavailable'
    ? raw
    : undefined;
}

/**
 * The engine's capability snapshot, read verbatim.
 *
 * Strict on purpose: a row missing `snapshot_id` or `custody` is not a partial
 * snapshot to patch up, it is an engine that does not speak this contract, and
 * the honest projection is `undefined` — which every picker reads as "no offer
 * authority here", never as "offer everything".
 */
function parseCapabilitySnapshot(raw: unknown): CapabilitySnapshotView | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const snapshotId = typeof row.snapshot_id === 'string' ? row.snapshot_id : '';
  const custody = parseInferenceCustody(row.custody);
  if (!snapshotId || !custody) return undefined;
  const readiness = row.turn_readiness;
  return {
    snapshotId,
    principalId: typeof row.principal_id === 'string' ? row.principal_id : '',
    authorityId: typeof row.authority_id === 'string' ? row.authority_id : '',
    custody,
    provider: typeof row.provider === 'string' ? row.provider : '',
    runtimeId: typeof row.runtime_id === 'string' ? row.runtime_id : '',
    deviceId: typeof row.device_id === 'string' ? row.device_id : undefined,
    reasoningMode: typeof row.reasoning_mode === 'string' ? row.reasoning_mode : undefined,
    turnReadiness:
      readiness === 'ready' || readiness === 'unavailable' ? readiness : 'unknown',
    readinessReason:
      typeof row.readiness_reason === 'string' ? row.readiness_reason : undefined,
    modelsDisclosed: row.models_disclosed === true,
    offeredModels: Array.isArray(row.offered_models)
      ? row.offered_models
          .map((m) =>
            m && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string'
              ? String((m as { id: string }).id)
              : '',
          )
          .filter((id): id is string => id.length > 0)
      : [],
    modelsSource: typeof row.models_source === 'string' ? row.models_source : undefined,
    providerReportId:
      typeof row.provider_report_id === 'string' ? row.provider_report_id : undefined,
    allowsUnpinned: row.allows_unpinned === true,
  };
}

function parseIdentity(raw: Record<string, unknown>): AgentProfile {
  const id = String(raw.id ?? '');
  const label = String(raw.label ?? id);
  const monogram = String(raw.monogram ?? id.slice(0, 2).toUpperCase());
  const capabilitiesRaw = Array.isArray(raw.capabilities) ? raw.capabilities : ['text'];
  const capabilities = capabilitiesRaw.filter(
    (c): c is 'text' | 'audio' => c === 'text' || c === 'audio'
  );
  const cloudProvenance = raw.cloud_provenance ?? raw.cloudProvenance;
  const hasCloudProvenance =
    cloudProvenance !== null && typeof cloudProvenance === 'object' && !Array.isArray(cloudProvenance);
  const controllable = (raw.controllable_settings ?? raw.controllableSettings) as
    | { model?: string[]; editable?: string[] }
    | undefined;
  // Kept apart from `model` on purpose: a participant may declare what is
  // editable without offering any live model choice (a runtime door does
  // exactly that), and folding the two would drop the declaration whenever the
  // model list happened to be empty.
  const editableFields = Array.isArray(controllable?.editable)
    ? controllable.editable.map(String)
    : undefined;

  return {
    id,
    label,
    monogram,
    avatarImage: typeof raw.avatar_image === 'string' ? raw.avatar_image : undefined,
    persona: typeof raw.persona === 'string' ? raw.persona : undefined,
    agentKind: parseAgentKind(raw.agent_kind ?? raw.agentKind),
    functions: parseFunctions(raw.functions),
    voiceHint: typeof raw.voice_hint === 'string' ? raw.voice_hint : undefined,
    capabilities: capabilities.length > 0 ? capabilities : ['text'],
    controllableSettings:
      controllable && (Array.isArray(controllable.model) || editableFields)
        ? {
            ...(Array.isArray(controllable.model)
              ? { model: controllable.model.map(String) }
              : {}),
            ...(editableFields ? { editable: editableFields } : {}),
          }
        : undefined,
    modelDefault:
      typeof raw.model_default === 'string'
        ? raw.model_default
        : typeof raw.modelDefault === 'string'
          ? raw.modelDefault
          : undefined,
    inferenceCustody: parseInferenceCustody(raw.inference_custody ?? raw.inferenceCustody),
    inferenceDeviceId:
      typeof raw.inference_device_id === 'string' ? raw.inference_device_id : undefined,
    providerReportId:
      typeof raw.provider_report_id === 'string' ? raw.provider_report_id : undefined,
    currentProviderReportId:
      typeof raw.current_provider_report_id === 'string'
        ? raw.current_provider_report_id
        : undefined,
    currentInferenceProvider:
      typeof raw.current_inference_provider === 'string'
        ? raw.current_inference_provider
        : undefined,
    currentInferenceRuntimeId:
      typeof raw.current_inference_runtime_id === 'string'
        ? raw.current_inference_runtime_id
        : undefined,
    currentInferenceDeviceId:
      typeof raw.current_inference_device_id === 'string'
        ? raw.current_inference_device_id
        : undefined,
    capabilitySnapshot: parseCapabilitySnapshot(
      raw.capability_snapshot ?? raw.capabilitySnapshot,
    ),
    capabilitySnapshotId:
      typeof raw.capability_snapshot_id === 'string'
        ? raw.capability_snapshot_id
        : typeof raw.capabilitySnapshotId === 'string'
          ? raw.capabilitySnapshotId
          : undefined,
    modelUnpinnedAllowed:
      raw.model_unpinned_allowed === true || raw.modelUnpinnedAllowed === true,
    authoredChoice: parseAuthoredChoice(raw.authored_choice ?? raw.authoredChoice),
    authoredChoiceRefusal:
      typeof raw.authored_choice_refusal === 'string' && raw.authored_choice_refusal
        ? raw.authored_choice_refusal
        : undefined,
    inferenceChoiceState: parseInferenceChoiceState(raw.inference_choice_state),
    // HERMES'S OWN INVENTORY, through the SAME projector `/inference/sources`
    // uses — one parse, so the native offer and the sensed offer can never
    // arrive at the picker in two different shapes.
    hermesSelection: raw.hermes_selection && typeof raw.hermes_selection === 'object'
      ? raw.hermes_selection as AgentProfile['hermesSelection'] : null,
    hermesNativeOffer: Array.isArray(raw.hermes_native_offer)
      ? projectInferenceSources({ providers: raw.hermes_native_offer } as never)
      : undefined,
    runtimeDisclosure: parseRuntimeDisclosure(raw.runtime_disclosure),
    runtimeDisclosureReason:
      typeof raw.runtime_disclosure_reason === 'string' && raw.runtime_disclosure_reason.trim()
        ? raw.runtime_disclosure_reason
        : undefined,
    effort: parseEffort(raw.effort),
    voiceId:
      typeof raw.voice_id === 'string'
        ? raw.voice_id
        : typeof raw.voiceId === 'string'
          ? raw.voiceId
          : undefined,
    mcpToggles: parseToggleMap(raw.mcp_toggles ?? raw.mcpToggles),
    toolToggles: parseToggleMap(raw.tool_toggles ?? raw.toolToggles),
    permissionMode: parsePermissionMode(raw.permission_mode ?? raw.permissionMode),
    permissionFamily:
      typeof raw.permission_family === 'string' ? raw.permission_family : undefined,
    permissionModes: parsePermissionModes(raw.permission_modes ?? raw.permissionModes),
    permissionModeNative: parsePermissionMode(
      raw.permission_mode_native ?? raw.permissionModeNative,
    ),
    reasoningMode: parseReasoningMode(raw.reasoning_mode ?? raw.reasoningMode),
    effectiveReasoningMode: parseReasoningMode(
      raw.effective_reasoning_mode ?? raw.effectiveReasoningMode,
    ),
    effectiveModel:
      typeof raw.effective_model === 'string'
        ? raw.effective_model
        : typeof raw.effectiveModel === 'string'
          ? raw.effectiveModel
          : undefined,
    hermesProfile:
      typeof raw.hermes_profile === 'string'
        ? raw.hermes_profile
        : typeof raw.hermesProfile === 'string'
          ? raw.hermesProfile
          : undefined,
    dispatchScope: parseDispatchScope(raw.dispatch_scope ?? raw.dispatchScope),
    identitySource: parseIdentitySource(raw.identity_source ?? raw.identitySource),
    agentId:
      typeof raw.agent_id === 'string'
        ? raw.agent_id
        : typeof raw.agentId === 'string'
          ? raw.agentId
          : undefined,
    runtimeFamily:
      typeof raw.runtime_family === 'string'
        ? raw.runtime_family
        : typeof raw.runtimeFamily === 'string'
          ? raw.runtimeFamily
          : undefined,
    runtimeLocked:
      typeof raw.runtime_locked === 'boolean'
        ? raw.runtime_locked
        : typeof raw.runtimeLocked === 'boolean'
          ? raw.runtimeLocked
          : hasCloudProvenance || undefined,
  };
}

async function readErrorDetail(res: Response): Promise<string | null> {
  const raw = await res.text().catch(() => '');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { code?: unknown; error?: unknown; message?: unknown };
    const code = typeof parsed.code === 'string' ? parsed.code : undefined;
    const message =
      typeof parsed.error === 'string'
        ? parsed.error
        : typeof parsed.message === 'string'
          ? parsed.message
          : undefined;
    return [code, message].filter(Boolean).join(': ') || raw.slice(0, 500);
  } catch {
    return raw.slice(0, 500);
  }
}

function parseReasoningMode(raw: unknown): import('@/lib/domain/types').ReasoningMode | undefined {
  if (
    raw === 'auto' ||
    raw === 'claude_cli' ||
    raw === 'hermes_local' ||
    raw === 'hermes_acp' ||
    raw === 'codex_local'
  )
    return raw;
  return undefined;
}

function parseIdentitySource(raw: unknown): import('@/lib/domain/types').IdentitySource | undefined {
  if (raw === 'local' || raw === 'cloud') return raw;
  return undefined;
}

function parseEffort(raw: unknown): Effort | undefined {
  // THE VOCABULARY IS THE RUNTIME'S (2026-08-29 wire contract). This used to
  // admit only `low|medium|high` — the retired closed enum — so a saved `xhigh`,
  // `max` or `ultra` came back as `undefined` on every reload and the picker
  // fell to the model's default. A rung is any non-empty string the runtime
  // disclosed; the engine already bounded its length.
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return undefined;
}

function parseAuthoredChoice(
  raw: unknown,
): import('@/lib/domain/types').AuthoredInferenceChoice | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown): string | undefined =>
    typeof v === 'string' && v.trim() ? v : undefined;
  const revisionId = text(r.revision_id);
  const provider = text(r.provider);
  const runtimeId = text(r.runtime_id);
  const custody = parseInferenceCustody(r.custody);
  const providerReportId = text(r.provider_report_id);
  if (!revisionId || !provider || !runtimeId || !custody || !providerReportId) return undefined;
  return {
    revisionId,
    provider,
    runtimeId,
    custody,
    deviceId: text(r.device_id) ?? null,
    model: text(r.provider_model) ?? null,
    // A schema-1 record carries no `provider_effort`; that reads as "none
    // pinned", the same fact a real null states.
    effort: text(r.provider_effort) ?? null,
    providerReportId,
    issuedAt: typeof r.issued_at === 'number' ? r.issued_at : 0,
  };
}

export function parsePermissionMode(raw: unknown): PermissionMode | undefined {
  // A runtime's own mode id, verbatim (ADR-0147 §7). Which ids exist is the
  // runtime's disclosure (`permission_modes`), not a list kept here.
  return typeof raw === 'string' && raw.trim() ? raw : undefined;
}

function parsePermissionModes(raw: unknown): NativePermissionModeOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const modes = raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const { id, label, hint, effective_id, effective_hint, selectable } = entry as Record<string, unknown>;
    return typeof id === 'string' && typeof label === 'string' && typeof hint === 'string'
      ? [{ id, label, hint, ...(typeof effective_id === 'string' ? { effectiveId: effective_id } : {}), ...(typeof effective_hint === 'string' ? { effectiveHint: effective_hint } : {}), ...(typeof selectable === 'boolean' ? { selectable } : {}) }]
      : [];
  });
  return modes;
}

export function parseDispatchScope(raw: unknown): DispatchScope | undefined {
  if (raw === 'full' || raw === 'read_only' || raw === 'none') return raw;
  return undefined;
}

export function parseAgentKind(raw: unknown): AgentKind | undefined {
  return raw === 'concierge' || raw === 'expert' ? raw : undefined;
}

const AGENT_FUNCTION_SET = new Set<AgentFunctionDomain>([
  'strategy',
  'tactics',
  'design',
  'copywriting',
  'production',
  'distribution',
  'evaluation',
]);

/** Parse function domains honestly: only valid domains, de-duplicated, order
 *  preserved, clamped to the contract's 1–3 bound. Unset stays undefined. */
export function parseFunctions(raw: unknown): AgentFunctionDomain[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen: AgentFunctionDomain[] = [];
  for (const item of raw) {
    if (
      typeof item === 'string' &&
      AGENT_FUNCTION_SET.has(item as AgentFunctionDomain) &&
      !seen.includes(item as AgentFunctionDomain)
    ) {
      seen.push(item as AgentFunctionDomain);
    }
  }
  return seen.length > 0 ? seen.slice(0, 3) : undefined;
}

function parseProvider(raw: unknown): ProviderInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const reasoningMode = parseReasoningMode(r.reasoning_mode ?? r.reasoningMode);
  const provider = typeof r.provider === 'string' ? r.provider : null;
  const label = typeof r.label === 'string' ? r.label : provider;
  if (!provider || !label || !reasoningMode) return null;

  const modelsRaw = Array.isArray(r.models) ? r.models : [];
  const models: ProviderModel[] = modelsRaw
    .map((m) => parseProviderModel(m, provider))
    .filter(notNull);

  return {
    provider,
    label,
    reasoningMode,
    cliInstalled: r.cli_installed === true,
    cliAuthed: r.cli_authed === true,
    authHint: typeof r.auth_hint === 'string' ? r.auth_hint : undefined,
    lastCheckedIso:
      typeof r.last_checked_iso === 'string' ? r.last_checked_iso : undefined,
    latencyMs: typeof r.latency_ms === 'number' ? r.latency_ms : undefined,
    message: typeof r.message === 'string' ? r.message : undefined,
    models,
  };
}

function parseProviderModel(raw: unknown, provider: string): ProviderModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : null;
  const label = typeof r.label === 'string' ? r.label : id;
  if (!id || !label) return null;
  return {
    id,
    label,
    provider: typeof r.provider === 'string' ? r.provider : provider,
    status: parseModelLiveness(r.status),
    message: typeof r.message === 'string' ? r.message : undefined,
  };
}

function parseModelLiveness(raw: unknown): ModelLiveness {
  if (
    raw === 'live' ||
    raw === 'rate_limited' ||
    raw === 'unauthorized' ||
    raw === 'down' ||
    raw === 'unknown' ||
    raw === 'uninstalled'
  )
    return raw;
  return 'unknown';
}

function notNull<T>(v: T | null): v is T {
  return v !== null;
}

export function parseToggleMap(raw: unknown): Record<string, boolean> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'boolean') out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function decodeRuntimeTurnObservation(raw: unknown): TurnObservationBatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Malformed turn observation response');
  }
  const body = raw as Record<string, unknown>;
  const cursor = body.cursor;
  if (typeof cursor !== 'number' || !Number.isInteger(cursor) || cursor < 0) {
    throw new Error('Malformed turn observation cursor');
  }
  if (!Array.isArray(body.events)) {
    throw new Error('Malformed turn observation events');
  }
  const chunks = body.events.map((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Malformed turn observation event');
    }
    const event = value as Record<string, unknown>;
    const sequence = event.sequence;
    const turnId = event.turnId;
    const chunk = event.chunk;
    if (
      typeof sequence !== 'number' ||
      !Number.isInteger(sequence) ||
      sequence < 1 ||
      typeof turnId !== 'string' ||
      !chunk ||
      typeof chunk !== 'object' ||
      Array.isArray(chunk)
    ) {
      throw new Error('Malformed turn observation event');
    }
    return decodeChatChunk({
      ...(chunk as Record<string, unknown>),
      eventId: typeof event.eventId === 'string' ? event.eventId : undefined,
      turnId,
      eventSequence: sequence,
      // The rest of the committed-event receipt (return-circuit A3), from the
      // replay record rather than the chunk. Replay rebuilds a terminal and a
      // tool receipt from the durable row, so the chunk cannot be its own
      // witness here — the row is.
      eventKind: typeof event.eventKind === 'string' ? event.eventKind : undefined,
      eventSessionId:
        typeof event.eventSessionId === 'string' ? event.eventSessionId : undefined,
      committedAt: typeof event.committedAt === 'string' ? event.committedAt : undefined,
    });
  });
  return { cursor, terminal: body.terminal === true, chunks };
}

// Exported so the voice (WS) transport parses Hermes events through the SAME
// faithful validator as the SSE turn path — one seam, no divergence.
//
// `speaker` (the council instance tag) is parsed once here and folded onto every
// lane, so the same validator serves both the one-on-one `/turn` path (no
// speaker) and the `/council/turn` multiplex (speaker per chunk).
export function mapChunk(payload: unknown): AgentChunk {
  return decodeChatChunk(payload);
}
