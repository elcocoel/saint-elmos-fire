import assert from 'node:assert/strict';
import test from 'node:test';

import {
  browserCredentialWakeSource,
  CREDENTIAL_REFRESH_CEILING_MS,
  CREDENTIAL_REFRESH_FLOOR_MS,
  CREDENTIAL_REFRESH_LEAD_MS,
  CREDENTIAL_WAKE_EVENTS,
  jwtExpiryMs,
  nextCredentialRefreshMs,
  shouldRenewOnWake,
} from '../src/credential-refresh.ts';
import {
  isAuthenticationLoss,
  isDefinitiveCredentialRefusal,
  VOICE_CREDENTIAL_LOST,
  VOICE_SESSION_ERROR,
} from '../src/voice-auth.ts';
import { decodeVoiceInboundEvent } from '../src/voice-protocol.ts';

/**
 * A voice socket authorizes ONCE and lives for a whole conversation, while the
 * credential it opened with lives 60 seconds and the engine spends it on a
 * canonical read for EVERY action. These are the rules that keep it fresh.
 */

const b64url = (value) =>
  Buffer.from(JSON.stringify(value), 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const tokenExpiringAt = (epochSeconds) =>
  `${b64url({ alg: 'RS256' })}.${b64url({ exp: epochSeconds })}.sig`;

test('a token is scheduled from its OWN exp, one lead ahead', () => {
  const now = 1_700_000_000_000;
  const token = tokenExpiringAt(now / 1000 + 60);
  assert.equal(jwtExpiryMs(token), now + 60_000);
  // 60s of life, renewed one lead early — comfortably before the engine's next
  // per-action canonical read can meet a dead bearer.
  assert.equal(
    nextCredentialRefreshMs(token, now),
    60_000 - CREDENTIAL_REFRESH_LEAD_MS,
  );
});

test('an already-expired token retries on the floor, never instantly', () => {
  const now = 1_700_000_000_000;
  const token = tokenExpiringAt(now / 1000 - 30);
  // Negative lead must not become a mint loop.
  assert.equal(nextCredentialRefreshMs(token, now), CREDENTIAL_REFRESH_FLOOR_MS);
});

test('an unreadable token parks on the ceiling rather than never asking', () => {
  const now = 1_700_000_000_000;
  for (const opaque of ['', 'not-a-jwt', 'a.b', `${b64url({})}.${b64url({})}.s`]) {
    assert.equal(
      nextCredentialRefreshMs(opaque, now),
      CREDENTIAL_REFRESH_CEILING_MS,
      opaque,
    );
  }
  assert.equal(jwtExpiryMs('not-a-jwt'), null);
});

test('the engine verdicts decode, and an unnamed refusal is still a refusal', () => {
  assert.deepEqual(decodeVoiceInboundEvent({ event: 'credential_accepted' }), {
    event: 'credential_accepted',
  });
  assert.deepEqual(
    decodeVoiceInboundEvent({ event: 'credential_rejected', code: 'credential_rejected' }),
    { event: 'credential_rejected', code: 'credential_rejected' },
  );
  // No code on the wire must never decode as acceptance.
  const bare = decodeVoiceInboundEvent({ event: 'credential_rejected' });
  assert.equal(bare.event, 'credential_rejected');
  assert.equal(bare.code, 'credential_rejected');
});

test('a verdict about the credential stops the loop; an outage does not', () => {
  // The engine ANSWERED about this credential — minting again says the same.
  for (const code of [
    'credential_rejected',
    'credential_subject_changed',
    'credential_unrenewable',
    'identity_unmapped',
  ]) {
    assert.equal(isDefinitiveCredentialRefusal(code), true, code);
  }
  // The authority did NOT answer. Ending a working conversation over a blip is
  // a strictly worse failure than trying again.
  for (const code of ['identity_authority_unavailable', 'identity_authority_unconfigured']) {
    assert.equal(isDefinitiveCredentialRefusal(code), false, code);
  }
});

test('losing a live conversation is not the same sentence as failing to start', () => {
  assert.notEqual(VOICE_CREDENTIAL_LOST, VOICE_SESSION_ERROR);
  assert.match(VOICE_CREDENTIAL_LOST, /renewed/);
});

test('a socket with nothing to renew stops quietly — it is not a sign-in problem', () => {
  // The proxy lane authenticates server-side and was never this client's to
  // refresh. Repeating is pointless, but alarming would invent an auth failure
  // on a session that is working perfectly.
  assert.equal(isDefinitiveCredentialRefusal('credential_unrenewable'), true);
  assert.equal(isAuthenticationLoss('credential_unrenewable'), false);
});

test('only a verdict about the PERSON is reported as authentication loss', () => {
  for (const code of [
    'credential_rejected',
    'credential_subject_changed',
    'identity_unmapped',
  ]) {
    assert.equal(isAuthenticationLoss(code), true, code);
    assert.equal(isDefinitiveCredentialRefusal(code), true, code);
  }
  // An authority that did not answer is neither: keep trying, say nothing.
  for (const code of ['identity_authority_unavailable', 'identity_authority_unconfigured']) {
    assert.equal(isAuthenticationLoss(code), false, code);
    assert.equal(isDefinitiveCredentialRefusal(code), false, code);
  }
});

// ── the wake half: a timer is not guaranteed to run ──────────────────────────
//
// MEASURED on this exact credential class 2026-08-20: WebKit left an equivalent
// timer un-run for 22.5 minutes in an occluded window, and the ~60s token
// expired behind it. A conversation stays open while backgrounded ON PURPOSE,
// so the operator returning and speaking immediately is exactly when a
// slept-through expiry turns into a turn that cannot complete.

test('every wake renews except becoming hidden', () => {
  assert.deepEqual([...CREDENTIAL_WAKE_EVENTS], [
    'visibilitychange',
    'focus',
    'pageshow',
  ]);
  // A page going away would spend a mint nobody reads.
  assert.equal(shouldRenewOnWake('visibilitychange', true), false);
  // Coming back is precisely when the timer may have slept through an expiry.
  assert.equal(shouldRenewOnWake('visibilitychange', false), true);
  // focus/pageshow have no hidden state of their own to consult.
  for (const event of ['focus', 'pageshow']) {
    assert.equal(shouldRenewOnWake(event, true), true, event);
    assert.equal(shouldRenewOnWake(event, false), true, event);
  }
});

test('a partial DOM loses only the wake it cannot offer, never the renewal', () => {
  // No `document`/`window` at all (SSR, a bare test host): subscribing must be
  // a no-op rather than a throw, because a session that throws here renews
  // nothing at all — strictly worse than the throttled timer this survives.
  const source = browserCredentialWakeSource();
  const off = source.listen(() => {});
  assert.equal(typeof off, 'function');
  assert.equal(source.hidden(), false);
  off();
});

test('the wake source subscribes and unsubscribes every event it can', () => {
  const listeners = new Map();
  const target = {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => {
      if (listeners.get(name) === fn) listeners.delete(name);
    },
  };
  globalThis.document = { ...target, visibilityState: 'hidden' };
  globalThis.window = target;
  try {
    const source = browserCredentialWakeSource();
    const seen = [];
    const off = source.listen((eventType) => seen.push(eventType));
    assert.deepEqual([...listeners.keys()].sort(), [
      'focus',
      'pageshow',
      'visibilitychange',
    ]);
    assert.equal(source.hidden(), true);
    for (const [, fn] of listeners) fn();
    assert.deepEqual(seen.sort(), ['focus', 'pageshow', 'visibilitychange']);
    off();
    // Teardown is complete: a closed conversation leaves no listener behind.
    assert.equal(listeners.size, 0);
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
});
