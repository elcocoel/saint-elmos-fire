// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { AgentReference, AgentSource } from './types';

/**
 * Local-agent endpoint helpers — Constellation capability C7 (browser side).
 *
 * No browser code may hardcode the Babel runtime port. The runtime binds an
 * ephemeral port and advertises it; `/api/babel/status`.url is the single
 * authority for the live base. These helpers build and HEAL local agent
 * endpoints against that discovered base. Pure (no I/O) so they're unit-testable
 * and safe to share across the browser surfaces.
 */

/** Build a local agent endpoint from the discovered runtime base + agent name. */
export function agentUrl(base: string, name: string): string {
  return `${base.replace(/\/+$/, '')}/agents/${encodeURIComponent(name)}`;
}

/**
 * Build a top-level runtime route while preserving a configured edge prefix.
 * Accepts either the runtime base (`…/switchboard`) or an agent endpoint
 * (`…/switchboard/agents/<instance>`). Local runtimes therefore resolve to
 * `/connections`, while edge-backed runtimes resolve to
 * `/switchboard/connections` and stay on the caller-scoped routing rail.
 */
export function runtimeRouteUrl(endpoint: string, route: string): string {
  const suffix = `/${route.replace(/^\/+/, '')}`;
  // Both address forms of the one endpoint vocabulary (ADR-0120 §2): an Agent's
  // `/agents/{instance}` and a supported runtime's `/runtime-doors/{doorId}`.
  // Stripping only the first would silently return a runtime endpoint's own
  // path as if it were the base.
  const ADDRESS = /\/(?:agents|runtime-doors)\/[^/]+\/?$/;
  try {
    const url = new URL(endpoint);
    url.pathname = url.pathname
      .replace(ADDRESS, '')
      .replace(/\/+$/, '') + suffix;
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    const base = endpoint
      .replace(ADDRESS, '')
      .replace(/\/+$/, '');
    return `${base}${suffix}`;
  }
}

/**
 * Rewrite an endpoint's ORIGIN (scheme + host + port) to `base`, preserving its
 * path (`/agents/<name>`) and query. Heals an endpoint persisted with a stale
 * local port (`:8000`, `:8181`, …) so a saved roster follows the live runtime.
 * Returns the input unchanged if either value isn't a parseable URL.
 */
export function rebaseAgentEndpoint(endpoint: string, base: string): string {
  try {
    const b = new URL(base);
    const e = new URL(endpoint);
    e.protocol = b.protocol;
    e.host = b.host; // host includes the port
    return e.toString();
  } catch {
    return endpoint;
  }
}

/**
 * Heal every LOCAL-folder roster entry onto the discovered base. Remote-url
 * agents (operator-added external URLs) are left untouched. Returns the new
 * roster and whether anything changed (so the caller only re-persists on change).
 */
export function rebaseLocalEndpoints(
  agents: AgentReference[],
  base: string,
): { next: AgentReference[]; changed: boolean } {
  let changed = false;
  const next = agents.map((agent) => {
    let shouldRebase = agent.source === 'local-folder';
    if (!shouldRebase) {
      try {
        const url = new URL(agent.endpoint);
        shouldRebase =
          url.pathname.startsWith('/agents/') &&
          (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
      } catch {
        shouldRebase = false;
      }
    }
    if (!shouldRebase) return agent;
    const rebased = rebaseAgentEndpoint(agent.endpoint, base);
    if (rebased === agent.endpoint) return agent;
    changed = true;
    const source: AgentSource = 'local-folder';
    return { ...agent, endpoint: rebased, source };
  });
  return { next, changed };
}
