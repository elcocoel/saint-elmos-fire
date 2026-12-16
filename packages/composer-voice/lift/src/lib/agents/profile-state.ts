// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { InferenceSourcesState } from '@/viewmodels/useInferenceSources';
import type { ProviderSourcesState } from '../domain/settings';
import type { AgentProfile, SettingsDraft, VoiceInfo } from '../domain/types';
import type { ConnectorInfo } from './types';
import type { AgentSnapshotsState } from '../runtime/agent-snapshots';
import type { District, DistrictDiagnostics } from '@/shared/districts/district';
import type { AgentCard, Authored, AvatarReference, RosterDistrict } from '@/shared/districts/roster';
import { rosterKeys } from '@/shared/districts/roster';
import type { CommandState } from '@/shared/districts/presence';
import { parseAgentKind, parseDispatchScope, parseFunctions, parsePermissionMode, parseToggleMap } from './http';

type CatalogData = { voices: VoiceInfo[]; connectors: ConnectorInfo[] };
type CatalogState<T> = { kind: 'loading' } | { kind: 'ready'; data: T } | { kind: 'error'; message: string };
type Catalogs = { [K in keyof CatalogData]?: CatalogState<CatalogData[K]> };
type Profiles = Record<string, AgentProfile | null>;

/**
 * The store's contract: six named slices (state distribution, design §18.1). A reader
 * names the slice it needs and is woken only when THAT slice moved — the same shape
 * `district.ts` implements, so `useSlice` reads this store unchanged. Every write path
 * below replaces exactly the slices it moved and leaves the others' identity alone;
 * that discipline, not a deep comparison, is what makes a slice identity-stable.
 */
export type ProfileState = {
  inferenceSources: Record<string, InferenceSourcesState>;
  catalogs: Record<string, Catalogs>;
  snapshots: Record<string, AgentSnapshotsState>;
  profiles: Profiles;
  savedProfiles: Profiles;
  errors: Record<string, string>;
};
export type ProfileSlice = keyof ProfileState;
const SLICES: readonly ProfileSlice[] = ['inferenceSources', 'catalogs', 'snapshots', 'profiles', 'savedProfiles', 'errors'];

export type ProfileCommands = Readonly<{
  setProfiles(update: Profiles | ((prev: Profiles) => Profiles)): void;
  loadInferenceSources(root: string, read: () => Promise<ProviderSourcesState[]>): Promise<void>;
  loadCatalog<K extends keyof CatalogData>(root: string, kind: K): Promise<void>;
  saveSnapshots(base: string, snapshot: AgentSnapshotsState): void;
  acknowledgeSaved(expected: Profiles): void;
  retain(agents: { endpoint: string; agentId?: string }[]): void;
  refresh(endpoint: string, live: boolean, force?: boolean): Promise<void>;
  saveAuthored(endpoint: string, draft: SettingsDraft): Promise<CommandState | null>;
}>;

/**
 * The shared profile store IS a district in all but name (design §18.1): it owns a
 * fact others read, publishes named slices, and accepts commands. `District`'s read
 * surface (`subscribe(key)`, `slice(key)`, `inspect()`, `diagnostics()`) is what the
 * door's one hook binds; the commands are also exposed at the top level because
 * every existing caller reaches them there.
 */
export type AgentProfilesStore = District<ProfileState, ProfileCommands> & ProfileCommands & Readonly<{
  readProfiles: () => Profiles;
  readSavedProfiles: () => Profiles;
}>;

/** An unrelated write need not discard observations for the same verified
 * choice. A changed choice or permission family must request new disclosure. */
function preserveOffers(previous: AgentProfile | null | undefined, next: AgentProfile | null) {
  if (!previous || !next || next.runtimeDisclosure !== 'not_requested'
      || previous.runtimeDisclosure === 'not_requested'
      || !previous.authoredChoice?.revisionId
      || previous.authoredChoice.revisionId !== next.authoredChoice?.revisionId
      || next.authoredChoiceRefusal
      || previous.agentId !== next.agentId
      || previous.reasoningMode !== next.reasoningMode
      || previous.hermesProfile !== next.hermesProfile
      || previous.permissionMode !== next.permissionMode) return next;
  return { ...next,
    hermesNativeOffer: previous.hermesNativeOffer,
    runtimeDisclosure: previous.runtimeDisclosure,
    runtimeDisclosureReason: previous.runtimeDisclosureReason,
    modelUnpinnedAllowed: previous.modelUnpinnedAllowed,
    currentProviderReportId: previous.currentProviderReportId,
    currentInferenceProvider: previous.currentInferenceProvider,
    currentInferenceRuntimeId: previous.currentInferenceRuntimeId,
    currentInferenceDeviceId: previous.currentInferenceDeviceId,
    effectiveModel: previous.effectiveModel,
    effectiveReasoningMode: previous.effectiveReasoningMode,
    permissionFamily: previous.permissionFamily,
    permissionModes: previous.permissionModes,
    permissionModeNative: previous.permissionModeNative,
    controllableSettings: { ...next.controllableSettings, model: previous.controllableSettings?.model },
  };
}

// ── the authored branch, owned by the roster district (state distribution, design §14) ──
//
// `/api/identity` and `/api/settings` each carry TWO facts with two owners (census
// §6.3): the AUTHORED identity — label, monogram, portrait, persona, functions, voice,
// toggles, permission mode, reach — which the canonical plane owns and the roster
// district holds; and the RUNTIME-DOOR branch — the engine's declaration of what is
// editable, its live offers, disclosure and effective model — which stays with the
// engine and this store's live read. Below, the district supplies the authored half:
// a card seeds a profile with no network read, the held document is merged in as it
// moves, and an authored-only save is the roster's `edit` command whose committed
// value returns down the same path. The live read still asks the engine for every
// runtime fact; only its second copy of the authored half is no longer adopted over
// the owner's for an agent the roster names (`ownAuthored`).

/** The draft keys the canonical identity document owns. Anything else is the engine's. */
const AUTHORED_DRAFT_KEYS: ReadonlySet<keyof SettingsDraft> = new Set<keyof SettingsDraft>([
  'label', 'monogram', 'persona', 'functions', 'voiceId', 'mcpToggles', 'toolToggles', 'permissionMode', 'dispatchScope', 'avatarDraftId',
]);

/** True when every edited field is authored — the whole draft belongs to the roster district. */
export function isAuthoredOnlyDraft(draft: SettingsDraft): boolean {
  const edited = (Object.keys(draft) as (keyof SettingsDraft)[]).filter((key) => draft[key] !== undefined);
  return edited.length > 0 && edited.every((key) => AUTHORED_DRAFT_KEYS.has(key));
}

/** Why an authored save did not commit, as the error the drawer already shows. */
export function authoredSaveError(state: CommandState): Error & { writeCommitted?: boolean } {
  switch (state.phase) {
    case 'refused': {
      const { code, message } = state.trouble;
      if (code === 'mutation_in_progress') return new Error('Another edit to this agent is still committing.');
      return new Error(message || `Settings ${code}`);
    }
    case 'conflicted':
      return new Error('This agent changed elsewhere while you were editing. Reopen to reload.');
    default:
      return new Error('Settings were not saved.');
  }
}

/** The winning portrait URL, as the engine resolves it: uploaded over generated, or the resolved image. */
function avatarUrl(avatar: AvatarReference | null): string | undefined {
  return avatar?.image ?? avatar?.uploaded ?? avatar?.generated ?? undefined;
}

/**
 * A profile for an agent the roster district names, from its card alone. `id` is the
 * canonical handle, which the engine requires to equal the runtime instance. Audio is
 * a runtime fact the live read supplies; until then the profile says what every agent
 * can do, which gates voice exactly as an unread profile did.
 */
export function profileFromCard(card: AgentCard, prior: AgentProfile | null | undefined): AgentProfile {
  const handle = card.handle ?? card.id;
  const base: AgentProfile = prior ?? {
    id: handle,
    label: card.name ?? handle,
    monogram: card.monogram ?? handle.slice(0, 2).toUpperCase(),
    capabilities: ['text'],
    runtimeDisclosure: 'not_requested',
    agentId: card.id,
  };
  const next: AgentProfile = {
    ...base,
    label: card.name ?? base.label,
    monogram: card.monogram ?? base.monogram,
    avatarImage: avatarUrl(card.avatar) ?? base.avatarImage,
    agentKind: parseAgentKind(card.kind) ?? base.agentKind,
    agentId: card.id,
  };
  return prior && samePresentation(prior, next) ? prior : next;
}

function samePresentation(a: AgentProfile, b: AgentProfile): boolean {
  return a.label === b.label && a.monogram === b.monogram && a.avatarImage === b.avatarImage && a.agentKind === b.agentKind && a.agentId === b.agentId;
}

/** The held authored document merged over a profile: the document is the authority for every field it carries. */
function mergeAuthored(prior: AgentProfile, doc: Authored): AgentProfile {
  const identity = doc.identity;
  if (!identity) return prior;
  const functions = parseFunctions(identity.functions);
  return {
    ...prior,
    id: identity.handle,
    label: identity.label,
    monogram: identity.monogram,
    persona: identity.persona ?? undefined,
    functions: functions ?? undefined,
    agentKind: parseAgentKind(identity.agentKind) ?? prior.agentKind,
    avatarImage: avatarUrl(identity.avatar) ?? prior.avatarImage,
    voiceId: identity.voiceId ?? undefined,
    mcpToggles: parseToggleMap(identity.mcpToggles),
    toolToggles: parseToggleMap(identity.toolToggles),
    permissionMode: parsePermissionMode(identity.permissionMode) ?? prior.permissionMode,
    dispatchScope: parseDispatchScope(identity.dispatchScope) ?? prior.dispatchScope,
    agentId: doc.id || prior.agentId,
  };
}

/** How long a committed authored save waits for its readback before returning anyway. */
const AUTHORED_READBACK_WAIT_MS = 8_000;

/** Keep `map` minus the endpoints outside `allowed`; the same object when nothing left. */
function keep<T>(map: Record<string, T>, allowed: ReadonlySet<string>): Record<string, T> {
  const kept = Object.fromEntries(Object.entries(map).filter(([endpoint]) => allowed.has(endpoint)));
  return Object.keys(kept).length === Object.keys(map).length ? map : kept;
}

/**
 * Ephemeral read state owned by one mounted, verified SwitchBoard authority.
 *
 * `standalone` names a store no provider gave: a runtime-door or lab surface holding
 * its own, with no roster district. It behaves exactly as before and says so in its
 * diagnostics, so an orphaned consumer is visible rather than silent (design §18.1c).
 */
export function createAgentProfiles(fetchImpl: typeof fetch = fetch, roster: RosterDistrict | null = null, options: { standalone?: boolean } = {}): AgentProfilesStore {
  let state: ProfileState = { inferenceSources: {}, catalogs: {}, snapshots: {}, profiles: {}, savedProfiles: {}, errors: {} };
  const listeners = new Map<ProfileSlice, Set<() => void>>();
  const moves: Record<string, number> = {};
  let publications = 0;
  let recalculations = 0;
  const versions = new Map<string, number>();
  const identities = new Map<string, string>();
  const pending = new Map<string, Promise<void>>();
  /** Endpoints whose held document is watched: the edited ones, released with the endpoint. */
  const authoredWatches = new Map<string, () => void>();
  /**
   * The document revision each endpoint's profile last adopted. The index row lags the
   * document until the source announces the new revision, so a card older than the
   * adopted document may not re-seed over it — the finer authority stands.
   */
  const adoptedRevision = new Map<string, number>();
  let cardById = new Map<string, AgentCard>();
  let stopCards: (() => void) | null = null;
  /**
   * Publish the next state and wake only the readers whose slice moved. Every caller
   * builds `next` by spreading `state` and replacing the slices it changed, so an
   * unmoved slice keeps its identity and its readers stay asleep.
   */
  const publish = (next: ProfileState) => {
    const previous = state;
    state = next;
    publications += 1;
    let moved = false;
    let failure: unknown = null;
    for (const key of SLICES) {
      if (Object.is(previous[key], next[key])) continue;
      moved = true;
      moves[key] = (moves[key] ?? 0) + 1;
      const set = listeners.get(key);
      if (!set) continue;
      for (const listener of [...set]) {
        try { listener(); } catch (error) { failure ??= error; }
      }
    }
    if (moved) recalculations += 1;
    if (failure !== null) throw failure;
  };
  /**
   * Mint a version for an endpoint: every writer of `state.profiles` calls this, so
   * an answer captured before the write is stale by construction (design §18.1b) —
   * a card re-seed, an adopted document, a consumer's replacement and an eviction all
   * order the same way. The in-flight reads it invalidates are forgotten so the next
   * ask is a real one.
   */
  const bump = (endpoint: string) => {
    versions.set(endpoint, (versions.get(endpoint) ?? 0) + 1);
    pending.delete(`${endpoint}::true`);
    pending.delete(`${endpoint}::false`);
  };
  const cardFor = (endpoint: string): AgentCard | undefined => {
    const agentId = identities.get(endpoint);
    return agentId ? cardById.get(agentId) : undefined;
  };
  /** Seed or re-seed every named endpoint from its card, in ONE publication. */
  const seedFromCards = (endpoints: Iterable<string>) => {
    let profiles: Profiles | null = null;
    const seeded: string[] = [];
    for (const endpoint of endpoints) {
      const card = cardFor(endpoint);
      if (!card) continue;
      const adopted = adoptedRevision.get(endpoint);
      if (adopted !== undefined && (card.revision === null || card.revision < adopted)) continue;
      const prior = state.profiles[endpoint];
      const next = profileFromCard(card, prior);
      if (next === prior) continue;
      profiles ??= { ...state.profiles };
      profiles[endpoint] = next;
      seeded.push(endpoint);
    }
    if (!profiles) return;
    for (const endpoint of seeded) bump(endpoint);
    publish({ ...state, profiles });
  };
  /** Adopt a held authored document into the endpoint's profile — confirmed data, so the home card patches from it. */
  const adoptAuthored = (endpoint: string) => {
    const agentId = identities.get(endpoint);
    if (!roster || !agentId) return;
    const held = roster.slice(rosterKeys.authored(agentId));
    if (held.have !== 'value') return;
    const card = cardById.get(agentId);
    const prior = state.profiles[endpoint] ?? (card ? profileFromCard(card, null) : null);
    if (!prior) return;
    const merged = mergeAuthored(prior, held.value);
    if (held.value.revision !== null) adoptedRevision.set(endpoint, held.value.revision);
    if (merged === prior) return;
    bump(endpoint);
    publish({ ...state, profiles: { ...state.profiles, [endpoint]: merged }, savedProfiles: { ...state.savedProfiles, [endpoint]: merged } });
  };
  const watchAuthored = (endpoint: string) => {
    const agentId = identities.get(endpoint);
    if (!roster || !agentId || authoredWatches.has(endpoint)) return;
    authoredWatches.set(endpoint, roster.subscribe(rosterKeys.authored(agentId), () => adoptAuthored(endpoint)));
    adoptAuthored(endpoint);
  };
  const unwatchAuthored = (endpoint: string) => {
    authoredWatches.get(endpoint)?.();
    authoredWatches.delete(endpoint);
    adoptedRevision.delete(endpoint);
  };
  /**
   * An engine answer with its authored half re-taken from the owner.
   *
   * `/api/identity` carries BOTH facts in ONE body (design §18.6), so a live read
   * cannot ask for the runtime branch alone — but it need not ADOPT the engine's
   * second copy of the authored one. For an agent the roster names, the presentation
   * comes back from the card and then from the held document — the same two writers in
   * the same order `seedFromCards` and `adoptAuthored` already use, so the finer
   * authority still wins every field it carries. Everything else in the answer is the
   * engine's and is kept as answered: capabilities, the declaration of what is editable,
   * offers, disclosure, effective model, permission families, reachability.
   *
   * Why it is needed: the engine projects `avatar_image`, `agent_kind` and `persona`
   * from the runtime's own `identity.json` (`server.py` `agent_identity`), so an answer
   * thinner than the canonical document used to DROP a portrait and a family the owner
   * was holding — the seed was replaced whole.
   *
   * No `adoptedRevision` guard here, unlike `seedFromCards`: the document is applied
   * after the card, so a card older than the adopted revision cannot reach a field the
   * document carries. Where the document is NOT held — denied, missing, unreachable
   * with nothing retained — the card is the only authored fact the owner has, and it is
   * still the owner's; falling back to the engine's copy there would be the wrong way.
   *
   * Acquires nothing. A district derives on notice and on a wanted-set change, never on
   * read (`district.ts`), so an unheld document is simply not applied, and an agent the
   * roster cannot name (a runtime door, a remote URL) keeps the engine's answer entire.
   */
  const ownAuthored = (endpoint: string, answered: AgentProfile): AgentProfile => {
    const card = cardFor(endpoint);
    if (!card) return answered;
    const seeded = profileFromCard(card, answered);
    const held = roster?.slice(rosterKeys.authored(card.id));
    return held?.have === 'value' ? mergeAuthored(seeded, held.value) : seeded;
  };
  if (roster) {
    const onCards = () => {
      const cards = roster.slice('agents');
      cardById = new Map(cards.have === 'value' ? cards.value.map((card) => [card.id, card]) : []);
      seedFromCards(identities.keys());
    };
    stopCards = roster.subscribe('agents', onCards);
    onCards();
  }
  /**
   * One read of the identity route. `reasked` marks the single re-ask a stale live
   * answer is allowed (see below), so a second stale answer is dropped, not looped.
   */
  const ask = (endpoint: string, live: boolean, force: boolean, reasked: boolean): Promise<void> => {
    const key = `${endpoint}::${live}`;
    if (pending.has(key)) return pending.get(key)!;
    const prior = state.profiles[endpoint];
    if (!force && prior && (!live || prior.runtimeDisclosure !== 'not_requested')) return Promise.resolve();
    // The authored presentation is the roster district's: an agent it names is
    // seeded from its card and costs no read. The live read is still the engine's.
    if (!live && !force && !prior && cardFor(endpoint)) {
      seedFromCards([endpoint]);
      return Promise.resolve();
    }
    const version = versions.get(endpoint) ?? 0;
    versions.set(endpoint, version);
    const request = fetchImpl(`/api/identity?endpoint=${encodeURIComponent(endpoint)}&include_live_models=${live}`)
      .then(async response => {
        if (!response.ok) {
          if ([401,403,404].includes(response.status) && versions.get(endpoint) === version) {
            commands.setProfiles(prev => { const next = { ...prev }; delete next[endpoint]; return next; });
            publish({ ...state, errors: { ...state.errors, [endpoint]: `Identity ${response.status}` } });
          }
          throw new Error(`Identity ${response.status}`);
        }
        return await response.json() as AgentProfile;
      }).then((profile): void | Promise<void> => {
        if (versions.get(endpoint) !== version) {
          // The profile moved while the route was answering, so this answer is stale
          // by construction and is never applied over the fresher one. A thin answer
          // carried only the authored half, which the store now holds newer: dropped.
          // A live answer carried the engine's half, which is still wanted: the change
          // that made it stale triggers ONE more read, while someone still holds the
          // endpoint (an evicted one is gone, not re-asked).
          if (live && !reasked && state.profiles[endpoint]) return ask(endpoint, true, true, true);
          return;
        }
        const current = state.profiles[endpoint];
        if (!live && current && current.runtimeDisclosure !== 'not_requested') return;
        // The engine's runtime facts, the owner's authored presentation.
        const owned = ownAuthored(endpoint, profile);
        if (endpoint in state.errors) {
          const errors = { ...state.errors }; delete errors[endpoint];
          publish({ ...state, profiles: { ...state.profiles, [endpoint]: owned }, errors });
        } else {
          publish({ ...state, profiles: { ...state.profiles, [endpoint]: owned } });
        }
      }).catch(error => {
        if (versions.get(endpoint) !== version) return;
        publish({ ...state, errors: { ...state.errors, [endpoint]: String(error.message ?? error) } });
      }).finally(() => { if (pending.get(key) === request) pending.delete(key); });
    pending.set(key, request);
    return request;
  };
  const commands: ProfileCommands = {
    setProfiles(update) {
      const requested = typeof update === 'function' ? update(state.profiles) : update;
      if (requested === state.profiles) return;
      const next = Object.fromEntries(Object.entries(requested).map(([endpoint, profile]) =>
        [endpoint, profile === state.profiles[endpoint] ? profile : preserveOffers(state.profiles[endpoint], profile)]));
      const savedProfiles = { ...state.savedProfiles };
      let savedMoved = false;
      for (const endpoint of new Set([...Object.keys(next), ...Object.keys(state.profiles)])) {
        if (next[endpoint] !== state.profiles[endpoint]) {
          bump(endpoint);
          if (next[endpoint]) { savedProfiles[endpoint] = next[endpoint]; savedMoved = true; }
          else if (endpoint in savedProfiles) { delete savedProfiles[endpoint]; savedMoved = true; }
        }
      }
      publish({ ...state, profiles: next, savedProfiles: savedMoved ? savedProfiles : state.savedProfiles });
    },
    loadInferenceSources(root, read) {
      const key = `inference-sources::${root}`;
      if (pending.has(key)) return pending.get(key)!;
      const put = (value: InferenceSourcesState) => publish({ ...state,
        inferenceSources: { ...state.inferenceSources, [root]: value },
      });
      if (state.inferenceSources[root]?.kind !== 'ready') put({ kind: 'loading', groups: [] });
      const request = read().then(groups => put({ kind: 'ready', groups }))
        .catch(() => put({ kind: 'error', groups: [] }))
        .finally(() => { if (pending.get(key) === request) pending.delete(key); });
      pending.set(key, request);
      return request;
    },
    loadCatalog<K extends keyof CatalogData>(root: string, kind: K): Promise<void> {
      const key = `catalog::${root}::${kind}`;
      if (pending.has(key)) return pending.get(key)!;
      const put = (value: CatalogState<CatalogData[K]>) => publish({ ...state,
        catalogs: { ...state.catalogs, [root]: { ...state.catalogs[root], [kind]: value } },
      });
      if (state.catalogs[root]?.[kind]?.kind !== 'ready') put({ kind: 'loading' });
      const request = fetchImpl(`/api/${kind}?endpoint=${encodeURIComponent(root)}`)
        .then(async response => {
          if (!response.ok) throw new Error(`${kind} ${response.status}`);
          const body = await response.json() as Partial<CatalogData>;
          put({ kind: 'ready', data: (body[kind] ?? []) as CatalogData[K] });
        }).catch(error => put({ kind: 'error', message: String(error.message ?? error) }))
        .finally(() => { if (pending.get(key) === request) pending.delete(key); });
      pending.set(key, request);
      return request;
    },
    saveSnapshots(base, snapshot) {
      if (state.snapshots[base] !== snapshot) publish({ ...state, snapshots: { ...state.snapshots, [base]: snapshot } });
    },
    acknowledgeSaved(expected) {
      const savedProfiles = { ...state.savedProfiles };
      for (const [endpoint, profile] of Object.entries(expected)) {
        if (savedProfiles[endpoint] === profile) delete savedProfiles[endpoint];
      }
      if (Object.keys(savedProfiles).length !== Object.keys(state.savedProfiles).length) publish({ ...state, savedProfiles });
    },
    retain(agents) {
      const allowed = new Set(agents.map(agent => agent.endpoint));
      const replaced = new Set<string>();
      for (const agent of agents) {
        if (agent.agentId) {
          const previous = identities.get(agent.endpoint);
          if (previous && previous !== agent.agentId) { bump(agent.endpoint); replaced.add(agent.endpoint); unwatchAuthored(agent.endpoint); }
          identities.set(agent.endpoint, agent.agentId);
        }
      }
      for (const endpoint of identities.keys()) if (!allowed.has(endpoint)) { identities.delete(endpoint); unwatchAuthored(endpoint); }
      for (const endpoint of replaced) allowed.delete(endpoint);
      for (const endpoint of versions.keys()) if (!allowed.has(endpoint)) bump(endpoint);
      const profiles = keep(state.profiles, allowed);
      const errors = keep(state.errors, allowed);
      const savedProfiles = keep(state.savedProfiles, allowed);
      if (profiles !== state.profiles || errors !== state.errors || savedProfiles !== state.savedProfiles) publish({ ...state, profiles, errors, savedProfiles });
      // Every agent the district names has a presentation before anyone asks the route.
      seedFromCards(agents.map((agent) => agent.endpoint));
    },
    refresh(endpoint, live, force = false) {
      return ask(endpoint, live, force, false);
    },
    /**
     * Save an authored-only draft through the roster district's `edit` command. `null`
     * means the district cannot own this save — no district, an agent the roster does
     * not name (a runtime door), or a draft carrying an engine-owned field — and the
     * caller takes the existing settings route. On commit, waits for the committed
     * document to return down the read path (bounded) so the caller's next read is current.
     */
    async saveAuthored(endpoint, draft) {
      const agentId = identities.get(endpoint);
      if (!roster || !agentId || !isAuthoredOnlyDraft(draft)) return null;
      const key = rosterKeys.authored(agentId);
      watchAuthored(endpoint);
      const before = roster.slice(key);
      const result = await roster.commands.edit({ agentId, endpoint, draft });
      if (result.phase !== 'committed') return result;
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => { if (done) return; done = true; stop(); clearTimeout(timer); resolve(); };
        const stop = roster.subscribe(key, () => { if (roster.slice(key) !== before) finish(); });
        const timer = setTimeout(finish, AUTHORED_READBACK_WAIT_MS);
        if (roster.slice(key) !== before) finish();
      });
      return result;
    },
  };
  const store: AgentProfilesStore = {
    name: options.standalone ? 'profiles:standalone' : 'profiles',
    commands,
    ...commands,
    readProfiles: () => state.profiles,
    readSavedProfiles: () => state.savedProfiles,
    /** Cached and identity-stable: the slice IS the held record, replaced only when it moved. */
    slice<K extends ProfileSlice>(key: K): ProfileState[K] {
      return state[key];
    },
    /** The whole state — diagnostics and tests ONLY. A component reads a slice. */
    inspect(): ProfileState {
      return state;
    },
    subscribe<K extends ProfileSlice>(key: K, listener: () => void): () => void {
      let set = listeners.get(key);
      if (!set) { set = new Set(); listeners.set(key, set); }
      set.add(listener);
      return () => {
        const held = listeners.get(key);
        if (!held) return;
        held.delete(listener);
        if (held.size === 0) listeners.delete(key);
      };
    },
    diagnostics(): DistrictDiagnostics {
      const subscribers: Record<string, number> = {};
      for (const [key, set] of listeners) subscribers[key] = set.size;
      // `notifications` counts publications; `derivations` counts the ones that moved
      // a slice — the store derives nothing, so a recalculation IS a moved slice.
      return Object.freeze({ name: store.name, derivations: recalculations, notifications: publications, moves: Object.freeze({ ...moves }), subscribers: Object.freeze(subscribers) });
    },
    close() {
      stopCards?.();
      stopCards = null;
      for (const endpoint of [...authoredWatches.keys()]) unwatchAuthored(endpoint);
      listeners.clear();
    },
  };
  return store;
}
