// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
/**
 * Addressing a supported runtime — the second form of the ONE endpoint
 * vocabulary (ADR-0120 §2).
 *
 * An Agent is `{base}/agents/{instance}`. A runtime is
 * `{base}/runtime-doors/{doorId}`. That is the entire difference, and it is
 * deliberately the only one: every verb hangs off `{root}` identically
 * (`/turn`, `/sessions`, `/sessions/{id}`, `/cancel`, `/steer`, `/consent`,
 * `/ask`, `/identity`), so the existing `/api/*` proxies and the existing
 * conversation view model reach both without learning that runtimes exist.
 *
 * **There is no species here.** These helpers exist so a runtime can be an
 * ORDINARY roster entry — persisted, selected, resumed and reloaded through the
 * same roster the Agents use. Nothing derived from them may reach a person as a
 * category: no badge, no subtitle, no type word, no shelf, no `data-runtime-*`
 * hook. What a person sees is a provider's name and mark.
 */

/** Build a runtime endpoint from the agent-independent runtime base + door id. */
export function runtimeDoorUrl(base: string, doorId: string): string {
  return `${base.replace(/\/+$/, '')}/runtime-doors/${encodeURIComponent(doorId)}`;
}

/**
 * The door id an endpoint addresses, or null when it addresses an Agent.
 *
 * Used only where a caller genuinely needs the runtime's own id — resolving a
 * provider's mark, for instance. It is never a "is this a special kind of row"
 * test, because there is no special kind of row.
 */
export function doorIdFromEndpoint(endpoint: string): string | null {
  try {
    const path = new URL(endpoint, 'http://runtime.invalid').pathname;
    const match = path.match(/\/runtime-doors\/([^/]+)\/?$/);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * The provider's own mark for one runtime kind, or undefined.
 *
 * A presentation asset map and nothing more — the same way any provider logo
 * resolves in this app. It carries no availability, no capability and no
 * behaviour, so it can never become the place a per-provider product flow
 * starts (ADR-0120 §4).
 */
const RUNTIME_MARKS: Readonly<Record<string, string>> = Object.freeze({
  codex: '/service-marks/openai.svg',
  claude: '/service-marks/anthropic.svg',
});

export function runtimeMark(runtimeKind: string): string | undefined {
  return RUNTIME_MARKS[runtimeKind];
}

/**
 * Does this endpoint have an operator-upload lane?
 *
 * A capability of the ADDRESS, not of a provider: the engine serves
 * `{root}/upload` on `/agents/{instance}` and nowhere else, so a supported
 * runtime genuinely has none. The composer names an attachment endpoint only
 * when this is true, because drawing an attach affordance whose every use is a
 * 404 is worse than not drawing one (Doctrine 1). It becomes true for runtimes
 * the day the engine serves that verb — by this returning true, never by the
 * dock forking.
 */
export function hasUploadLane(endpoint: string): boolean {
  return doorIdFromEndpoint(endpoint) === null;
}

/**
 * A runtime kind's door id, as the engine mints it: `door:{kind}:{realm}:{person}`.
 * Read from the id rather than re-derived, because the engine is the one
 * resolver for what a door id is (Doctrine 23).
 */
export function runtimeKindFromDoorId(doorId: string): string | null {
  const parts = doorId.split(':');
  return parts.length >= 2 && parts[0] === 'door' && parts[1] ? parts[1] : null;
}
