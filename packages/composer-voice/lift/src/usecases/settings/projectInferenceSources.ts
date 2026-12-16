// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
/**
 * The wire's sensed sources → the shape Settings renders. Nothing else.
 *
 * This replaced `projectInferenceConnections.ts` on 2026-08-18. That file
 * projected `GET /inference/routes/summary` — the ROUTER's per-family verdict —
 * onto the provider cards, and the router answered per-family status through
 * `select_babel_inference_route`, the action-time selector, which is permitted
 * to return a different family than the one asked about. With Codex healthy and
 * Claude signed out, both providers received the Codex snapshot and the same
 * route id, and a signed-out person was told they were connected.
 *
 * So the question changed, not just the plumbing. Settings no longer asks
 * "which route will my next turn take" — that is answered per action, by the
 * router, at turn time (ADR-0076 §1). It asks "what can serve me", and the
 * answer is two independently sensed sources per provider, each with its own
 * state and its own ceremony.
 *
 * Pure, so every honest case — a source that did not resolve, a provider with
 * no row at all — is testable without a browser, and it holds no policy of its
 * own: the union verdict is computed once, server-side, and read here.
 */
import type { InferenceSourceInventory } from '@/contracts/contracts.generated';
import type {
  DeviceDisclosedModelState,
  PersonCustodyProjectionState,
  ProviderReportState,
  ProviderSourcesState,
  ProviderSourceState,
} from '@/lib/domain/settings';
import type { ProviderModel } from '@/lib/domain/types';
import type { ModelsState, ProviderVerdictState } from '@/lib/domain/settings';

/** The two source kinds, one spelling each, mirrored from the engine. */
export const SOURCE_PORTABLE = 'portable';
export const SOURCE_DEVICE_NATIVE = 'device_native';
/**
 * A THIRD source authority (2026-09-03): the harness's own answer about itself.
 *
 * Not this person's Fire-held credential and not a vendor CLI on their machine
 * — Hermes's `model.options`, projected by `jarvis.hermes_model_inventory`.
 * It is a third KIND because it is a third authority, and folding it into
 * either of the other two is how one authority's answer starts standing in for
 * another's.
 */
export const SOURCE_HERMES_NATIVE = 'hermes_native';

/**
 * Project one inventory.
 *
 * An inventory that is absent (not read yet, or the read failed) projects an
 * EMPTY list — the caller keeps whatever it had and its own panel error
 * explains why. Manufacturing `usable: false` here would turn a timeout into a
 * disconnection (ADR-0041 rule 7).
 */
export function projectInferenceSources(
  inventory: InferenceSourceInventory | null | undefined,
): ProviderSourcesState[] {
  if (!inventory) return [];
  return (inventory.providers ?? []).map((provider) => ({
    providerId: provider.provider_id,
    label: provider.label,
    usable: provider.usable ?? null,
    sources: (provider.sources ?? []).map(toSourceState),
  }));
}

function toSourceState(row: InferenceSourceInventory['providers'][number]['sources'][number]): ProviderSourceState {
  return {
    kind: row.kind,
    sourceId: row.source_id,
    label: row.label,
    state: row.state,
    usable: row.usable ?? null,
    reason: row.reason ?? undefined,
    message: row.message ?? undefined,
    ceremony: row.ceremony ?? undefined,
    ceremonyAvailable: row.ceremony_available === true,
    ceremonyUnavailableReason: row.ceremony_unavailable_reason ?? undefined,
    placement: row.placement ?? undefined,
    machineId: row.machine_id ?? undefined,
    machineLabel: row.machine_label ?? undefined,
    readiness: row.readiness ?? undefined,
    presence: row.presence ?? undefined,
    signIn: row.sign_in ?? undefined,
    accountLabel: row.account_label ?? undefined,
    plan: row.plan ?? undefined,
    observedAt: row.observed_at ?? undefined,
    models: row.models?.map(toDisclosedModelState),
    modelsSource: row.models_source ?? undefined,
    modelsObservedAt: row.models_observed_at ?? undefined,
    modelsReportId: row.models_report_id ?? undefined,
    // THREE-VALUED catalog answer (Strangler pass 5, 2026-09-03): `unavailable`
    // is the store not answering, and the runtime offer renders it as such —
    // never as "disclosed nothing".
    modelsState: parseModelsState(row.models_state),
    modelsReason: row.models_reason ?? undefined,
    modelsConverged: typeof row.models_converged === 'boolean' ? row.models_converged : undefined,
    providerReports: row.provider_reports?.map(toProviderReportState),
    logoutKind: row.logout_kind ?? undefined,
    logoutTarget: row.logout_target ?? undefined,
    disconnectAvailable: row.disconnect_available === true,
    // The custody readback `state` was decided from (one read of the person's
    // own homes), and the provider's current-generation verdict beside it.
    custody: toCustodyState(row.custody),
    custodyGeneration: row.custody_generation ?? undefined,
    providerVerdict: toProviderVerdictState(row.provider_verdict),
    // THE LOSSLESS NATIVE ENVELOPE, carried whole. A source authority that
    // describes itself more richly than this projection names keeps that
    // description — so a field Hermes adds tomorrow reaches the door without a
    // Fire release. Nothing here may branch on its contents.
    native: row.native ?? undefined,
  };
}

function parseModelsState(raw: unknown): ModelsState | undefined {
  return raw === 'present' || raw === 'absent' || raw === 'unavailable' ? raw : undefined;
}

function toProviderVerdictState(
  verdict: InferenceSourceInventory['providers'][number]['sources'][number]['provider_verdict'],
): ProviderVerdictState | undefined {
  if (!verdict) return undefined;
  if (verdict.outcome !== 'flowed' && verdict.outcome !== 'rejected') return undefined;
  return {
    outcome: verdict.outcome,
    providerWords: verdict.provider_words ?? undefined,
    observedAt: verdict.observed_at,
    credentialGeneration: verdict.credential_generation,
    converged: verdict.converged !== false,
  };
}

function toCustodyState(
  custody: InferenceSourceInventory['providers'][number]['sources'][number]['custody'],
): PersonCustodyProjectionState | undefined {
  if (!custody) return undefined;
  return {
    provider: custody.provider,
    custody: custody.custody,
    generation: custody.generation ?? undefined,
    homes: custody.homes?.map((home) => ({
      home: home.home,
      verdict: home.verdict,
      fields: home.fields ?? undefined,
      detail: home.detail ?? undefined,
    })),
    unobservedReason: custody.unobserved_reason ?? undefined,
  };
}

function toProviderReportState(
  report: NonNullable<
    InferenceSourceInventory['providers'][number]['sources'][number]['provider_reports']
  >[number],
): ProviderReportState {
  return {
    reportId: report.report_id,
    provider: report.provider,
    runtimeId: report.runtime_id,
    deviceId: report.device_id,
    protocol: report.protocol,
    method: report.method,
    observedAt: report.observed_at,
    processGeneration: report.process_generation,
    correlationId: report.correlation_id ?? undefined,
    runtimeLocator: report.runtime_locator ?? undefined,
    exitCode: report.exit_code ?? undefined,
    rawPayloadBase64: report.raw_payload,
    rawStderrBase64: report.raw_stderr,
    payloadSha256: report.payload_sha256,
    stderrSha256: report.stderr_sha256,
  };
}

function toDisclosedModelState(
  m: NonNullable<
    InferenceSourceInventory['providers'][number]['sources'][number]['models']
  >[number],
): DeviceDisclosedModelState {
  return {
    id: m.id,
    resolvedModel: m.resolved_model ?? undefined,
    label: m.label ?? undefined,
    description: m.description ?? undefined,
    default: m.default ?? undefined,
    // The model's OWN effort ladder, carried verbatim. Nothing here supplies a
    // rung the vendor did not, and nothing renames one it did.
    defaultReasoningEffort: m.default_reasoning_effort ?? undefined,
    supportedReasoningEfforts: m.supported_reasoning_efforts?.map((option) => ({
      effort: option.effort,
      description: option.description ?? undefined,
    })),
  };
}

/**
 * Settings provider-group id for a runtime provider id.
 *
 * Mirrors `inference_source_inventory.PROVIDER_GROUPS` — one mapping, owned
 * here, shared by the Settings Models card and every picker that joins the
 * `/models` catalog with canonical availability. A provider without a group
 * (Hermes today) returns null: no canonical claim exists for it, and the
 * caller keeps its engine-adapter signal.
 */
export function providerGroupIdForRuntimeProvider(runtimeProviderId: string): string | null {
  if (runtimeProviderId === 'codex') return 'openai';
  if (runtimeProviderId === 'claude') return 'anthropic';
  return null;
}

/**
 * The canonical union verdict for a runtime provider id, three-valued.
 *
 * `undefined` — no canonical claim exists (ungrouped provider, or the
 * inventory has not been read): the caller falls back to its own signal.
 * `true` / `false` / `null` — the sensed group verdict, verbatim.
 */
export function usableForRuntimeProvider(
  groups: readonly ProviderSourcesState[],
  runtimeProviderId: string,
): boolean | null | undefined {
  const groupId = providerGroupIdForRuntimeProvider(runtimeProviderId);
  if (!groupId) return undefined;
  const group = groups.find((g) => g.providerId === groupId);
  if (!group) return undefined;
  return group.usable;
}

/** The sensed group for one settings provider id, or undefined when unread. */
export function sourcesForProvider(
  providerSources: readonly ProviderSourcesState[],
  providerId: string,
): ProviderSourcesState | undefined {
  return providerSources.find((group) => group.providerId === providerId);
}

/** One group's source of a given kind, in the engine's declared order. */
export function sourceOfKind(
  group: ProviderSourcesState | undefined,
  kind: string,
): ProviderSourceState | undefined {
  return group?.sources.find((source) => source.kind === kind);
}

/**
 * Whether an AUTHORIZATION exists on this source — a different question from
 * whether inference has been witnessed on it.
 *
 * `connected` is the vault's own word: a credential of the right shape is
 * stored for this person. `usable` is stronger and rarer — a positively
 * witnessed flowing route. A stored-but-unproven credential is honestly
 * `usable: null`, so any surface that tests only `usable` tells a person who
 * just completed a ceremony that nothing happened, and greys out the one action
 * that could have produced the witness.
 *
 * This lives HERE, beside the projection, because three surfaces ask it —
 * Settings' rows, the composer's source control, and the catalog join below —
 * and three copies of one rule is how this file's own history says drift starts.
 */
export function sourceAuthorized(source: ProviderSourceState): boolean {
  return source.usable === true || source.state === 'connected';
}

/** Whether ANY avenue in this group is authorized. Connected means at least one
 * usable avenue exists — CLI, portable, or both (operator ruling, 2026-08-29). */
export function groupAuthorized(group: ProviderSourcesState): boolean {
  return group.usable === true || group.sources.some(sourceAuthorized);
}

/**
 * Prefer a provider group's OWN disclosed model catalog over the `/models`
 * host-catalog rows — the join, at the boundary each picker already owns.
 *
 * `/models` answers "which models does the ENGINE ADAPTER know" — a
 * hand-maintained host catalog, identical for every caller. When this person's
 * own source (`GET /inference/sources`) disclosed one, only that exact
 * source may speak for the provider at this boundary. Its `models` list
 * replaces the host rows even when absent or empty: silence is not a negative
 * provider verdict, but it is also not permission to substitute a different
 * runtime's catalog. Pure; the providers list shape is preserved verbatim
 * apart from `models`.
 *
 * **Both sources answer here now (operator ruling, 2026-08-29).** This used to
 * read the device-native row alone, so a person with no device fell through to
 * `/models` — a probe of whichever box served the request, which its own
 * docstring calls "never a claim about the calling person's own account". A
 * browser person with a working subscription was shown the container's models
 * and told they were theirs. The portable row now carries its own
 * provider-native report and answers for itself.
 *
 * **Status is `unknown`, never `live` (ADR-0133 corrective pass, 2026-08-20).**
 * The first cut stamped `live` on every disclosed row. That conflated two
 * different facts: a vendor CATALOG disclosure says "this id exists and my CLI
 * accepts it", which is not the same claim as ADR-0041's liveness — a
 * positively witnessed, currently-usable route. The device row carrying these
 * models can itself be `usable: null` (signed in but never advertising an
 * armed handler, `device_dispatch_unavailable`), and painting its catalog
 * green said a provider was live on the strength of a file read. `unknown` is
 * the existing `ModelLiveness` word for exactly this: witnessed as existing,
 * not witnessed as usable. Liveness continues to arrive where it always did —
 * the provider group's own `usable` verdict, which the pickers already gate on.
 */
export function preferSourceDisclosedModels<
  P extends { provider: string; models: ProviderModel[] },
>(providers: readonly P[], groups: readonly ProviderSourcesState[]): P[] {
  return providers.map((provider) => {
    const groupId = providerGroupIdForRuntimeProvider(provider.provider);
    // An UNGROUPED provider (Hermes today) makes no canonical account claim, so
    // `/models` is the honest fact about it and stays. That is the one surviving
    // use of the host catalog at a user-facing boundary, and it is an internal
    // runtime fact, not an entitlement claim.
    if (!groupId) return provider;
    const group = groups.find((g) => g.providerId === groupId);
    // NOT READ ≠ NOTHING THERE. With no group at all the inventory has not
    // resolved; manufacturing an empty catalog from a failed read is the same
    // error as manufacturing `usable: false` from a timeout (ADR-0041 rule 7),
    // and the caller's own panel error explains the unread state.
    if (!group) return provider;
    return { ...provider, models: unionDisclosedModels(group, provider.provider) };
  });
}

/**
 * The union of every avenue's honestly disclosed catalog, one row per model.
 *
 * NO AVENUE WINS DURING CATALOG CONSTRUCTION (operator ruling, 2026-08-29).
 * The previous rule was "a device still wins when there is one", justified by
 * placement — its catalog is the machine the turn would reach. But placement is
 * the ROUTER's decision, made per action at turn time, and pre-empting it here
 * meant a person's own subscription catalog was hidden behind whichever machine
 * happened to be connected. Portable and device are capability AVENUES, not
 * separately authored inference modes: the picker shows what this person can
 * actually run, once, and the router chooses how it runs.
 *
 * Rows are merged in the engine's declared source order, so the first avenue to
 * disclose a model supplies its human-facing words and the evidence that
 * authored them. `avenues` records every avenue that disclosed it — internal
 * reachability evidence for routing, never a control. `preferredAvenue` is the
 * routing tie-break the ruling names (portable when several can execute), and
 * it is likewise internal: no surface offers it as a choice.
 *
 * An empty result is an honest answer, not a fallback trigger: a group that is
 * present and disclosed nothing means this person's providers have not told us
 * what they can run. The host `/models` catalog is NOT substituted — it
 * describes the engine adapter's own CLI and never the calling person's account
 * (its own docstring says so), and presenting it as entitlement is exactly the
 * defect this ruling closed.
 *
 * **Status is `unknown`, never `live` (ADR-0133 corrective pass, 2026-08-20).**
 * A vendor CATALOG disclosure says "this id exists and my CLI accepts it",
 * which is not ADR-0041's liveness — a positively witnessed, currently-usable
 * route. Liveness continues to arrive where it always did: the provider group's
 * own `usable` verdict, which the pickers already gate on.
 */
export function unionDisclosedModels(
  group: ProviderSourcesState,
  runtimeProviderId: string,
): ProviderModel[] {
  const merged = new Map<string, ProviderModel>();
  for (const source of group.sources) {
    for (const disclosed of source.models ?? []) {
      const id = disclosed.id.trim();
      if (!id) continue;
      const already = merged.get(id);
      if (already) {
        // The same model, reachable a second way. Record the avenue; do not
        // restate the row — a model appears ONCE even when several avenues can
        // execute it.
        already.avenues = [...(already.avenues ?? []), source.kind];
        if (source.kind === SOURCE_PORTABLE) already.preferredAvenue = SOURCE_PORTABLE;
        continue;
      }
      merged.set(id, {
        id,
        label: disclosed.label ?? id,
        provider: runtimeProviderId,
        // Catalog evidence, not a liveness verdict — see the note above.
        status: 'unknown',
        description: disclosed.description,
        resolvedModel: disclosed.resolvedModel,
        default: disclosed.default,
        // The model's OWN effort ladder rides with the model, because that is
        // what it belongs to: two models on one provider advertise different
        // rungs and different defaults.
        defaultReasoningEffort: disclosed.defaultReasoningEffort,
        supportedReasoningEfforts: disclosed.supportedReasoningEfforts,
        disclosedBy: source.machineLabel ?? source.machineId,
        catalogSource: source.modelsSource,
        catalogObservedAt: source.modelsObservedAt,
        providerReportId: source.modelsReportId,
        avenues: [source.kind],
        preferredAvenue: source.kind,
      });
    }
  }
  return [...merged.values()];
}

/**
 * A target provider family's exact model offer, from whichever avenue can make
 * one.
 *
 * The identity capability snapshot names the family that would run NOW. It
 * cannot, by itself, authorize a switch to a different family: treating that
 * mismatch as an empty offer hid a ready Codex `model/list` report whenever an
 * `auto` agent currently resolved to Claude. `/inference/sources` already
 * carries the missing target-family proof — the exact avenue, the exact
 * provider report, and the rows derived from that report. This projects that
 * proof as one object so a picker cannot render the rows without carrying the
 * same authority identity into its settings draft.
 *
 * **PORTABLE ANSWERS HERE TOO, AND FIRST (operator ruling, 2026-08-29).** This
 * read the device-native row alone, so a browser person with a connected
 * subscription could never be offered another family at all: the one avenue
 * they had was structurally invisible to the offer. Portable is preferred when
 * both can make an offer — the ruling's internal routing tie-break — and that
 * preference is never surfaced as a choice. This is evidence a picker CARRIES,
 * not a mode a person AUTHORS.
 *
 * `deviceId` is null on the portable avenue, honestly: there is no machine, and
 * naming one would be the device assumption this ruling removed. What the
 * settings authority re-validates on that avenue is the credential and the
 * exact report, which is what it was ever really checking.
 *
 * AUTHORIZATION MAKES THE OFFER; EVIDENCE ONLY DECORATES IT (2026-09-20,
 * operator direction). Authorization is `sourceAuthorized`, not `usable ===
 * true`: a stored-but-unwitnessed credential is exactly the case that could
 * never prove itself, and the offer is the precondition for the attempt that
 * would.
 *
 * Until today this ALSO required a `modelsReportId` and at least one row, so an
 * authorized source that had disclosed no catalog produced no offer at all —
 * which meant `provenanceFromGroup` returned null, the draft carried no custody
 * and no device, and the engine answered `409 provider_report_absent`. A person
 * whose runtime was signed in and ready could not pin a model because FIRE had
 * not witnessed one. The holder is a fact about authorization; it does not stop
 * being known because a catalog has not been sealed yet.
 *
 * `providerReportId` is therefore nullable: present when a disclosure was in
 * front of the person, `null` when there was none. Nothing is invented to fill
 * it. Legacy normalized model rows still cannot regain authority through this
 * door (ADR-0138) — they simply are not evidence, and now they do not have to
 * be for the holder to be named.
 */
export type ExactDeviceModelOffer = {
  custody: 'device_native' | 'portable';
  deviceId: string | null;
  providerReportId: string | null;
  modelIds: string[];
};

export function offerFromSource(
  source: ProviderSourceState | undefined,
): ExactDeviceModelOffer | null {
  if (!source || !sourceAuthorized(source)) return null;
  const providerReportId = source.modelsReportId?.trim() ?? '';
  const modelIds = (source.models ?? []).map((model) => model.id.trim()).filter(Boolean);
  const deviceId = source.machineId?.trim() ?? '';
  // A device avenue without a machine cannot be ROUTED to — that is the one
  // remaining precondition, and it is about reaching the runtime, not about
  // having witnessed its catalog. A portable avenue has no machine BY
  // CONSTRUCTION and must not be asked for one.
  if (source.kind === SOURCE_DEVICE_NATIVE && !deviceId) return null;
  return {
    custody: source.kind === SOURCE_PORTABLE ? SOURCE_PORTABLE : SOURCE_DEVICE_NATIVE,
    deviceId: deviceId || null,
    providerReportId: providerReportId || null,
    modelIds,
  };
}

export function exactSourceModelOfferForRuntimeProvider(
  groups: readonly ProviderSourcesState[],
  runtimeProviderId: string,
): ExactDeviceModelOffer | null {
  const groupId = providerGroupIdForRuntimeProvider(runtimeProviderId);
  const group = groupId
    ? groups.find((candidate) => candidate.providerId === groupId)
    : undefined;
  return (
    offerFromSource(sourceOfKind(group, SOURCE_PORTABLE))
    ?? offerFromSource(sourceOfKind(group, SOURCE_DEVICE_NATIVE))
  );
}
