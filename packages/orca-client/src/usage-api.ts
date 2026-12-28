// Fire host file: the page's client for Orca's usage meter.
// Server: fire_engine/usage_routes.py. GET /api/usage is Orca's cached rate limits (every provider Orca reads);
// POST /api/usage/refresh is Orca's refresh ({} every provider now, {stale: true} only what is stale).

import { answered } from './request-error.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The engine's view: Orca's RateLimitState for the eleven providers (Orca's own shape), and presence-only setup facts. */
export type UsageView<Limits = unknown> = Readonly<{
  rateLimits: Readonly<Record<string, Limits | null>>;
  configured: Readonly<Record<string, boolean | number>>;
  readAt: number;
  /** Orca is switched off, not on this Mac, or closed (fire_engine/orca_home.py): no meter, and nothing wrong. */
  off?: boolean;
  /** The readings a connected app gave itself: its key above -> the app. The others are Orca's. */
  apps?: Readonly<Record<string, string>>;
  /** Connected apps' readings only (Orca gave nothing): nothing here is Orca's to set up. */
  orcaOff?: boolean;
}>;

/** Orca can't be read (the engine answered 503): the meter says so instead of showing nothing. */
export class UsageUnavailable extends Error {}

async function answer<Limits>(response: Response): Promise<UsageView<Limits>> {
  const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !parsed || parsed.ok !== true) {
    const message = parsed && typeof parsed.error === 'string' && parsed.error ? parsed.error : answered(response.status);
    throw new UsageUnavailable(message);
  }
  if (parsed.off === true) return { rateLimits: {}, configured: {}, readAt: Date.now(), off: true };
  return {
    rateLimits: (parsed.rateLimits && typeof parsed.rateLimits === 'object' ? parsed.rateLimits : {}) as UsageView<Limits>['rateLimits'],
    configured: (parsed.configured && typeof parsed.configured === 'object' ? parsed.configured : {}) as UsageView['configured'],
    readAt: typeof parsed.readAt === 'number' ? parsed.readAt : Date.now(),
    ...(parsed.apps && typeof parsed.apps === 'object' ? { apps: parsed.apps as UsageView['apps'] } : {}),
    ...(parsed.orcaOff === true ? { orcaOff: true } : {}),
  };
}

export async function readUsage<Limits = unknown>(fetcher: Fetch = fetch): Promise<UsageView<Limits>> {
  return answer<Limits>(await fetcher('/api/usage'));
}

/** Orca's refresh: every provider now, or (`stale`) only what is stale, as a page opening asks. */
export async function refreshUsage<Limits = unknown>(stale = false, fetcher: Fetch = fetch): Promise<UsageView<Limits>> {
  return answer<Limits>(await fetcher('/api/usage/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(stale ? { stale: true } : {}),
  }));
}

/** Only the selected session's reading. Unsupported hosts and sign-in states have no chat limits. */
export async function readChatUsage<Limits>(sessionId: string, signal: AbortSignal): Promise<Limits | null> {
  const response = await fetch(`/api/chats/${encodeURIComponent(sessionId)}/usage`, { signal });
  if (!response.ok) return null;
  const body = await response.json();
  return body.ok && body.status === 'ok' ? body.rateLimits ?? null : null;
}
