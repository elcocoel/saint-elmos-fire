/**
 * WHEN a live conversation mints its next bearer — the rule, not the plumbing.
 *
 * A voice socket authorizes ONCE and then lives for a whole conversation, but
 * the credential it opened with is a session JWT whose lifetime is 60 seconds
 * (the issuer's default). The service spends that bearer on a canonical
 * configuration read over the network for EVERY action, so without renewal a
 * conversation stops working about a minute in — measured 2026-09-04: the read
 * succeeded 13s into the socket and was refused 30s in.
 *
 * This is deliberately the same shape as the device-runtime token rule
 * (`DeviceRuntimeTokenBridge.nextRefreshDelayMs`): arm the next mint from the
 * token's OWN `exp`, never on a guessed cadence, and re-arm from a COMPLETED
 * mint rather than from a callback of its own. It is a separate small rule
 * rather than a shared import because that one owns a device lease file and
 * this one owns a socket — same arithmetic, different subject, and neither
 * should be able to change the other's timing by being edited.
 */

/** How long before `exp` to mint the replacement. */
export const CREDENTIAL_REFRESH_LEAD_MS = 15_000;
/** Never hammer: the shortest gap between two mints. */
export const CREDENTIAL_REFRESH_FLOOR_MS = 5_000;
/** Never sleep through a rotation we cannot see (an opaque or absent `exp`). */
export const CREDENTIAL_REFRESH_CEILING_MS = 240_000;

/**
 * `exp` of a JWT in epoch milliseconds, without verifying it.
 *
 * The engine is the verifier — this only decides WHEN to ask for the next one,
 * so a token whose payload cannot be read is not an error here. It simply
 * yields `null` and the caller falls back to the ceiling.
 */
export function jwtExpiryMs(token: string): number | null {
  const segments = token.split('.');
  if (segments.length !== 3) return null;
  try {
    const payload = segments[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4);
    const decoded = JSON.parse(
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(padded, 'base64').toString('utf-8'),
    ) as { exp?: unknown };
    return typeof decoded.exp === 'number' ? decoded.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * Milliseconds until this conversation should mint its next bearer.
 *
 * Clamped at both ends: the floor stops a near-expired or already-expired
 * token from becoming a mint loop, and the ceiling stops an unreadable one
 * from parking the conversation on a credential it can no longer reason about.
 */
export function nextCredentialRefreshMs(token: string, now = Date.now()): number {
  const expiry = jwtExpiryMs(token);
  if (expiry === null) return CREDENTIAL_REFRESH_CEILING_MS;
  const lead = expiry - now - CREDENTIAL_REFRESH_LEAD_MS;
  return Math.min(
    CREDENTIAL_REFRESH_CEILING_MS,
    Math.max(CREDENTIAL_REFRESH_FLOOR_MS, lead),
  );
}

/**
 * The wake events that must ALSO renew — because the timer is not guaranteed
 * to run.
 *
 * MEASURED on this exact credential class, 2026-08-20: a packaged, signed-in
 * build with a live session and days left on it went 22.5 minutes without a
 * mint, reporting no usable token the whole time, then recovered on its own.
 * Nothing had gone wrong with the person's identity — the `setTimeout` chain
 * simply did not run for long enough that the ~60s token expired. WebKit
 * throttles or suspends timers in occluded windows.
 *
 * A conversation is exactly the wrong thing to leave exposed to that: it stays
 * open while backgrounded ON PURPOSE, so the operator can come back and speak
 * immediately — which is the precise moment a slept-through expiry becomes a
 * turn that cannot complete. The timer stays (it is the right shape when it
 * runs); what changes is that it is no longer the ONLY trigger, because a
 * throttled timer is a single point of failure for a whole conversation, and
 * these are the moments a page un-throttles.
 */
export const CREDENTIAL_WAKE_EVENTS = [
  'visibilitychange',
  'focus',
  'pageshow',
] as const;

/**
 * Should this wake renew? Everything except becoming HIDDEN.
 *
 * A page going away does not need a fresh credential and would spend a mint
 * nobody reads; a page coming back is precisely the moment its timer may have
 * been asleep through an expiry.
 */
export function shouldRenewOnWake(eventType: string, hidden: boolean): boolean {
  if (eventType === 'visibilitychange') return !hidden;
  return true;
}

/**
 * Where wake signals come from — injected so the renewal can be exercised
 * without a DOM, and so the ONE place that knows which host object carries
 * which event is this file rather than a test's imagination.
 */
export type CredentialWakeSource = {
  /** Subscribe to every {@link CREDENTIAL_WAKE_EVENTS} member; returns teardown. */
  listen: (handler: (eventType: string) => void) => () => void;
  /** Is the page currently hidden? */
  hidden: () => boolean;
};

/**
 * The real one: `visibilitychange` is a document event, the rest are window's.
 *
 * Every subscription is individually optional. A host, an SSR pass, or a test
 * harness that provides only part of a DOM must lose only the wake it cannot
 * offer — never the renewal itself, because a session that throws here renews
 * nothing at all, which is strictly worse than the throttled timer this exists
 * to survive.
 */
export function browserCredentialWakeSource(): CredentialWakeSource {
  const targetFor = (name: string): EventTarget | null => {
    const candidate = name === 'visibilitychange'
      ? (typeof document === 'undefined' ? null : document)
      : (typeof window === 'undefined' ? null : window);
    return typeof candidate?.addEventListener === 'function' ? candidate : null;
  };
  return {
    listen: (handler) => {
      const bound = CREDENTIAL_WAKE_EVENTS.flatMap((name) => {
        const target = targetFor(name);
        if (!target) return [];
        const fn = () => handler(name);
        target.addEventListener(name, fn);
        return [() => target.removeEventListener(name, fn)];
      });
      return () => bound.forEach((off) => off());
    },
    hidden: () =>
      typeof document !== 'undefined' && document?.visibilityState === 'hidden',
  };
}
