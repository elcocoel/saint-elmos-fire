/**
 * The roster district — which agents this account may reach, and each one's authored
 * identity (design §5, §13.4). The `agents` table was read 5,857 times a day against
 * 24 rows in FIVE different query projections at the time of the census: many callers
 * each asking for their own shape of the same thing. This district is the one shape.
 *
 * Reads `agents/index` and the request-shaped `agent/{home}/{id}/authored` family.
 * Membership in `agents` means an accessible AUTHORED entity — never a live or
 * reachable runtime. Reachability, sessions, runtime state and inference offers keep
 * their existing owners (contract §8: "do not turn the whole roster object into an
 * elevator value"); a component composes them with this district's cards.
 *
 * Writes: `edit` (the authored identity/settings save), `archive`, `unarchive` — each
 * a command answered by a receipt. The edited document arrives back through its slice.
 */

import { addresses, type AccountOwner } from '../account-owner/accountOwner';
import { createDistrict, newMutationId, type District } from "./district";
import { commandStateOf, mapPresence, presenceOf, type CommandState, type Presence } from "./presence";

// ── the contract ──

export type AvatarReference = Readonly<{ image: string | null; generated: string | null; uploaded: string | null }>;

export type AgentCard = Readonly<{
  /** The canonical agent id. Endpoints and names are routing aliases, never this. */
  id: string;
  handle: string | null;
  name: string | null;
  monogram: string | null;
  kind: string | null;
  status: string | null;
  disposition: string | null;
  avatar: AvatarReference | null;
  homeRealmId: string | null;
  ownerPersonId: string | null;
  revision: number | null;
}>;

export type AuthoredIdentity = Readonly<{
  handle: string;
  label: string;
  monogram: string;
  agentKind: string | null;
  persona: string | null;
  functions: readonly string[];
  avatar: AvatarReference | null;
  voiceId: string | null;
  voiceProvider: string | null;
  permissionMode: string | null;
  dispatchScope: string | null;
  /** Per-agent connector and built-in tool allowlists — authored, and edited from the drawer. */
  mcpToggles: Readonly<Record<string, boolean>>;
  toolToggles: Readonly<Record<string, boolean>>;
}>;

export type Authored = Readonly<{
  id: string;
  homeRealmId: string | null;
  revision: number | null;
  identity: AuthoredIdentity | null;
  status: string | null;
  disposition: string | null;
}>;

export type RosterContract = {
  agents: Presence<readonly AgentCard[]>;
  [key: `authored/${string}`]: Presence<Authored>;
};

export type RosterCommands = Readonly<{
  /**
   * Save an authored edit. `endpoint` is the runtime alias the existing settings
   * writer routes by; `draft` is the field set that writer accepts. The committed
   * document arrives through `authored/{agentId}`, never as this call's return.
   */
  edit(ask: Readonly<{ agentId: string; endpoint: string; draft: unknown }>): Promise<CommandState>;
  archive(agentId: string): Promise<CommandState>;
  unarchive(agentId: string): Promise<CommandState>;
  /**
   * An act this door committed OUTSIDE the district moved the index — a birth or a
   * completion through the existing creation workflow (contract §8: "adopt committed
   * agent creation/completion into index/authored state", never "orchestrate birth").
   * The index is re-read now rather than at its next notice or cadence. Resolves when
   * the read has settled; it never invents a card.
   */
  reconcile(): Promise<void>;
}>;

export type RosterDistrict = District<RosterContract, RosterCommands>;

export const rosterKeys = Object.freeze({
  authored: (agentId: string): `authored/${string}` => `authored/${agentId}`,
});

// ── the authorities' vocabulary, which stops here ──

type IndexValue = Readonly<{ agents?: unknown }>;
type AuthoredValue = Readonly<{
  agent_id?: unknown; row_id?: unknown; home_realm_id?: unknown; identity_revision?: unknown; identity?: unknown; status?: unknown; disposition?: unknown;
}>;

const str = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const strings = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const toggles = (value: unknown): Readonly<Record<string, boolean>> => {
  const r = record(value);
  if (!r) return {};
  const out: Record<string, boolean> = {};
  for (const [key, flag] of Object.entries(r)) if (typeof flag === 'boolean') out[key] = flag;
  return out;
};

function avatarOf(raw: unknown): AvatarReference | null {
  const r = record(raw);
  if (!r) return null;
  const image = str(r.image);
  const generated = str(r.generated);
  const uploaded = str(r.uploaded);
  if (!image && !generated && !uploaded) return null;
  return { image, generated, uploaded };
}

export function selectAgents(value: IndexValue): readonly AgentCard[] {
  if (!Array.isArray(value.agents)) return [];
  return value.agents.map((raw): AgentCard | null => {
    const r = record(raw);
    if (!r) return null;
    // THE ROW ID IS THE IDENTITY (ADR-0116). `stable_id` on a pre-allocation row is
    // the legacy v5 alias derived from person+handle — a locator, never the agent's
    // id — and the engine's own `cloud_agent_id`, the rail, the profile store and the
    // picker all key by the row id. Until 2026-09-16 this card took the alias first,
    // so for every agent born before allocation the roster named an id nobody else
    // used and `authored/{canonicalId}` matched no card and never asked (design §27).
    const id = str(r.id) ?? str(r.stable_id);
    if (!id) return null;
    return {
      id,
      handle: str(r.handle) ?? str(r.slug),
      name: str(r.name),
      monogram: str(r.monogram),
      kind: str(r.agent_kind),
      status: str(r.status),
      disposition: str(r.disposition),
      avatar: avatarOf(r.avatar),
      homeRealmId: str(r.home_realm_id) ?? str(r.realm_id),
      ownerPersonId: str(r.owner_person_id),
      revision: num(r.identity_revision),
    };
  }).filter((c): c is AgentCard => c !== null);
}

export function selectAuthored(value: AuthoredValue): Authored {
  const identity = record(value.identity);
  const handle = identity ? str(identity.handle) : null;
  const label = identity ? str(identity.label) : null;
  const monogram = identity ? str(identity.monogram) : null;
  return {
    // Same rule as the card: the authority's `row_id` is the identity; `agent_id`
    // may still carry the legacy alias for a pre-allocation row.
    id: str(value.row_id) ?? str(value.agent_id) ?? '',
    homeRealmId: str(value.home_realm_id),
    revision: num(value.identity_revision),
    identity: identity && handle && label && monogram
      ? {
          handle,
          label,
          monogram,
          agentKind: str(identity.agent_kind),
          persona: typeof identity.persona === 'string' ? identity.persona : null,
          functions: strings(identity.functions),
          avatar: avatarOf(identity.avatar),
          voiceId: str(identity.voice_id),
          voiceProvider: str(identity.voice_provider),
          permissionMode: str(identity.permission_mode),
          dispatchScope: str(identity.dispatch_scope),
          mcpToggles: toggles(identity.mcp_toggles),
          toolToggles: toggles(identity.tool_toggles),
        }
      : null,
    status: str(value.status),
    disposition: str(value.disposition),
  };
}

// ── the district ──

export function createRosterDistrict(owner: AccountOwner, clock: () => number = () => Date.now()): RosterDistrict {
  const retained = new Map<string, () => void>();
  const asking = new Set<string>();

  /** The authored address for an agent — known only once the index names its home realm. */
  const authoredAddress = (agentId: string): string | null => {
    const index = owner.read<IndexValue>('agents/index');
    if (!index?.value) return null;
    const card = selectAgents(index.value).find((c) => c.id === agentId);
    return card?.homeRealmId ? addresses.authored(card.homeRealmId, agentId) : null;
  };

  /**
   * Acquire a wanted document once the index names its home realm. A local
   * subscription creates an entry without acquiring it (right 1), so "held" is not
   * "asked": the first time a wanted key resolves to an address the owner is always
   * asked (`ensure` is local when current, re-reads when dirty); afterwards only an
   * entry that has never been answered is asked again. One ask per flight.
   */
  const ask = (key: string): string | null => {
    const agentId = key.slice('authored/'.length);
    const address = authoredAddress(agentId);
    if (!address) return null;
    const first = !retained.has(key);
    if (first) retained.set(key, owner.subscribe(address, () => {}));
    const held = owner.read(address);
    if (owner.currentLogin && !asking.has(address) && (first || held === undefined || held.status === 'initializing')) {
      asking.add(address);
      void owner.ensure(address).catch(() => undefined).finally(() => { asking.delete(address); });
    }
    return address;
  };

  const refused = (code: string, message: string, mutationId: string): CommandState => ({
    phase: 'refused',
    trouble: { code, message, retryable: false, at: clock() },
    mutationId,
  });

  return createDistrict<RosterContract, RosterCommands>({
    name: 'roster',
    attach: (changed) => owner.subscribeAll(changed),
    derive(wanted) {
      const out: Partial<RosterContract> = {
        agents: mapPresence(presenceOf(owner.read('agents/index')) as Presence<IndexValue>, selectAgents),
      };
      for (const key of wanted) {
        if (typeof key !== 'string' || !key.startsWith('authored/')) continue;
        // The index may have arrived after the reader: resolve and ask on every derivation
        // until the address is known. Once held, this is a local read.
        const address = ask(key);
        if (!address) continue;
        out[key as `authored/${string}`] = mapPresence(presenceOf(owner.read(address)) as Presence<AuthoredValue>, selectAuthored);
      }
      return out;
    },
    onWanted(key) {
      if (typeof key !== 'string' || !key.startsWith('authored/')) return;
      ask(key);
      return () => {
        retained.get(key)?.();
        retained.delete(key);
      };
    },
    commands: {
      async edit({ agentId, endpoint, draft }) {
        const mutationId = newMutationId('edit');
        const address = authoredAddress(agentId);
        if (!address) return refused('agent_unknown', 'the roster names no such agent', mutationId);
        const expected = owner.read(address)?.sourceVersion ?? null;
        const receipt = await owner.mutate(address, 'agent.identity.edit', { endpoint, draft }, expected, mutationId);
        return commandStateOf(receipt, mutationId, clock());
      },
      async archive(agentId) {
        const mutationId = newMutationId('archive');
        const receipt = await owner.mutate('agents/index', 'agent.archive', { agentId }, null, mutationId);
        return commandStateOf(receipt, mutationId, clock());
      },
      async unarchive(agentId) {
        const mutationId = newMutationId('unarchive');
        const receipt = await owner.mutate('agents/index', 'agent.unarchive', { agentId }, null, mutationId);
        return commandStateOf(receipt, mutationId, clock());
      },
      reconcile() {
        return owner.reconcile(['agents/index'], 'mutation');
      },
    },
  });
}
