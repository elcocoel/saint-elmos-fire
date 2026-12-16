// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Edge voice-WS posture — the `wss://` twin of the HTTP edge (`RUNTIME_EDGE_URL`).
 *
 * In the deployed/cloud posture the browser dials Babel's voice sockets
 * (`/ws` per-agent, `/stt` room mic) cross-origin THROUGH the switchboard edge,
 * which verifies the Clerk JWT (carried on the `Sec-WebSocket-Protocol`
 * subprotocol — a browser can't set an Authorization header on a WebSocket) and
 * relays to the user's host. The same-origin Next proxy (`/api/ws`, `/api/stt`)
 * CANNOT serve this on Vercel — serverless can't hold a WebSocket upgrade and
 * `server.mjs` is bypassed there — so the direct edge dial is the only working
 * cloud path. (Locally, with no origin set, the proxy path is the default.)
 *
 * `NEXT_PUBLIC_BABEL_WSS_ORIGIN` is the public wss origin (e.g.
 * `wss://api.elementarycomplexity.dev`). The edge serves the switchboard — incl.
 * the voice sockets — under the `/switchboard` base path (matching the
 * `RUNTIME_EDGE_URL` suffix and the edge server's `base_path`). We append that
 * base here when the origin doesn't already carry it, so ONE env var works
 * whether it is set as the bare origin or the full base. Empty origin → the
 * same-origin proxy posture.
 */

const WSS_ORIGIN = (process.env.NEXT_PUBLIC_BABEL_WSS_ORIGIN || '').replace(/\/+$/, '');
// Must match the edge server's `base_path` (jarvis/switchboard/edge_server.py)
// and the `/switchboard` suffix on `RUNTIME_EDGE_URL`.
const EDGE_BASE_PATH = '/switchboard';

/**
 * The lane this deployment's voice sockets ask for, by name.
 *
 * A browser cannot set a header on a WebSocket upgrade, and the edge otherwise
 * infers the lane from the PATH (`/ws`,`/stt`,`/bridge` → the "voice"
 * capability). A door that named a lane for its HTTP calls but not its socket
 * would look staged while its turns were not, so a named lane rides the
 * subprotocol list exactly the way the bearer token already does, and the edge
 * is fail-closed on it: the socket is refused, never downgraded to production.
 *
 * Empty on the PUBLIC and STAGING doors (ADR-0096 §6, repealed 2026-08-05):
 * staging is a real production build and intentionally uses path inference to
 * reach the one live voice runtime, exactly as production does.
 *
 * Fire Blue is the one door that does name a lane: `scripts/deploy-blue-web.sh`
 * bakes `inference-blue` in, because Blue is a genuinely separate persistent
 * runtime and a Blue socket landing on the production engine would make the door
 * look Blue while the turn was not.
 */
const RUNTIME_CAPABILITY = (process.env.NEXT_PUBLIC_SE_RUNTIME_CAPABILITY || '').trim();

/**
 * The lane this door names on a voice socket — its OWN lane, unchanged.
 *
 * A door names a lane. It does not name that lane's conversation half, because
 * it is not the authority for the pairing: `conversation_capability`
 * (`switchboard/conversation_lane.py`) is, and that table exists so two readers
 * cannot come to disagree about what a conversation is (ADR-0112). `route_ws`
 * puts every named lane through it before picking a host, exactly as
 * `_http_lane` does for the same conversation's HTTP verbs.
 *
 * The door therefore hands over the base lane unchanged. For Blue the Edge maps
 * `inference-blue` to the required native `inference-blue-voice` conversation
 * runtime; for production the door names no lane and path inference resolves
 * `voice`. Keeping the pairing in one Edge table prevents the web bundle and
 * runtime registry from drifting into different conversation topologies.
 */
export function socketLaneCapability(base = RUNTIME_CAPABILITY): string {
  return (base || '').trim();
}

/**
 * The subprotocol list for a voice socket: the bearer pair, then the lane pair
 * when this deployment has a lane. ONE place builds it, so the per-agent `/ws`
 * and the room `/stt` cannot ask for different lanes.
 */
export function voiceSubprotocols(token: string): string[] {
  const protocols = ['bearer', token];
  const lane = socketLaneCapability();
  if (lane) protocols.push('capability', lane);
  return protocols;
}

/** True when voice should dial Babel directly through the edge (no proxy hop). */
export function isDirectEdgeWs(): boolean {
  return WSS_ORIGIN.startsWith('ws://') || WSS_ORIGIN.startsWith('wss://');
}

/**
 * The edge voice-WS base (origin + `/switchboard`), or `''` in the proxy
 * posture. Append `/ws` or `/stt` to reach a specific socket.
 */
export function edgeWsBase(): string {
  if (!isDirectEdgeWs()) return '';
  return WSS_ORIGIN.endsWith(EDGE_BASE_PATH) ? WSS_ORIGIN : `${WSS_ORIGIN}${EDGE_BASE_PATH}`;
}
