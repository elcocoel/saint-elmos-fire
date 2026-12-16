'use client';

/**
 * Wire mechanics shared by every voice socket in the web family.
 *
 * A browser cannot set an Authorization header on a WebSocket, so a bearer
 * token rides the `Sec-WebSocket-Protocol` subprotocol as `bearer, <token>`;
 * the edge verifies it and echoes back the bare `bearer` marker (never the
 * token). Pure construction — URL derivation AND any deployment-specific
 * subprotocol pairs (e.g. a named runtime lane) stay with the door, which owns
 * its deployment topology; a door injects its richer builder through
 * {@link SubprotocolBuilder}.
 */
export type SubprotocolBuilder = (token: string) => string[];

export function voiceSubprotocols(token: string): string[] {
  return ['bearer', token];
}
