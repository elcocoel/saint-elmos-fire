// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * BabelToken — a one-function bridge that hands the boardroom mic a fresh Clerk
 * session JWT without coupling the voice layer directly to Clerk.
 *
 * Why a context and not `useAuth()` directly: Clerk's `useAuth` only works
 * INSIDE a `<ClerkProvider>`. The required provider tree feeds a `getToken`
 * getter into this context, and consumers call {@link useBabelToken}
 * unconditionally without importing Clerk.
 *
 * The token exists for ONE reason: the boardroom room mic dials Babel's `/stt`
 * directly (cross-origin), and a browser cannot set an Authorization header on a
 * WebSocket — so the JWT rides the `Sec-WebSocket-Protocol` subprotocol instead
 * (see `lib/voice/room-stt.ts`). 1:1 voice rides the same-origin proxy, which
 * injects auth server-side, and never touches this.
 */

import { createContext, useContext } from 'react';

/**
 * Resolve the active Clerk bearer token for Babel.
 *
 * `skipCache` is forwarded to Clerk verbatim. A live voice conversation renews
 * this credential before every expiry, and Clerk's cache would otherwise hand
 * back the very token that is about to lapse — so the renewal path asks for a
 * genuinely new one. Nothing else passes options; the default stays cached.
 */
export type BabelTokenGetter = (
  options?: { skipCache?: boolean },
) => Promise<string | null>;

const BabelTokenContext = createContext<BabelTokenGetter | null>(null);

export const BabelTokenProvider = BabelTokenContext.Provider;

/**
 * The current Babel bearer-token getter. Missing provider wiring is a deployment
 * error, not a second identity posture.
 */
export function useBabelToken(): BabelTokenGetter {
  const getter = useContext(BabelTokenContext);
  if (!getter) throw new Error('useBabelToken must be used within BabelTokenProvider.');
  return getter;
}
