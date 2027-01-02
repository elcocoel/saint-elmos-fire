// Fire's notification server: the one thing between a person's computer and Apple.
//
// A computer running Fire posts a phone's Apple address, a random number and one of two kinds. This signs in to Apple
// with Fire's key and passes the notification on, to Fire's app only. It keeps nothing: no account, no database, no
// queue, and it never writes a line to a log, not when a send fails either.
//
//   POST /   {"to": "<the phone's address, hex>", "number": "<32 hex digits>", "kind": "finished" | "needs-you"}
//   200 passed on · 400 not that shape · 410 Apple no longer knows the address: forget it · 429 too many · 502 Apple
//   didn't take it · 503 no key yet
//
// The number comes back to the computer when the notification is pressed; only that computer knows which chat it is.

const APPLE = 'https://api.push.apple.com';
const APP = 'com.dearsaintelmo.fire.phone';
const WORDS = { finished: 'Finished', 'needs-you': 'Needs you' };
const ADDRESS = /^[0-9a-f]{64,200}$/;
const NUMBER = /^[0-9a-f]{32}$/;
const MOST_BYTES = 512;
const EXPIRES_S = 4 * 3600;  // a phone that is off for longer gets nothing
const APPLE_MS = 10_000;
/** Apple takes a sign-in for an hour and wants the same one for 20 minutes at least. Cut to the half hour, so that
 *  every copy of this program says the same time. */
const SIGN_IN_S = 30 * 60;
/** What Apple says of an address that will never work again. */
const DEAD = new Set(['Unregistered', 'BadDeviceToken', 'DeviceTokenNotForTopic', 'ExpiredToken']);

const answer = (status) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const text = (words) => new TextEncoder().encode(words);

let signIn;  // {at, key, words}: this copy's, in memory

async function signedIn(env, now) {
  const at = Math.floor(now / 1000 / SIGN_IN_S) * SIGN_IN_S;
  if (signIn?.at === at && signIn.key === env.APNS_KEY_P8) return signIn.words;
  const pem = env.APNS_KEY_P8.replaceAll('\\n', '\n').replace(/-----[^-]+-----|\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const said = [{ alg: 'ES256', kid: env.APNS_KEY_ID }, { iss: env.APNS_TEAM_ID, iat: at }]
    .map((part) => base64url(text(JSON.stringify(part)))).join('.');
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text(said));
  signIn = { at, key: env.APNS_KEY_P8, words: `${said}.${base64url(signature)}` };
  return signIn.words;
}

/** The body, or null when it is larger than any real one. */
async function read(request) {
  let size = 0;
  const parts = [];
  for await (const part of request.body ?? []) {
    size += part.byteLength;
    if (size > MOST_BYTES) return null;
    parts.push(part);
  }
  try { return JSON.parse(await new Blob(parts).text()); } catch { return null; }
}

/** The three things and no fourth, each in its one shape. */
function takes(body) {
  return body !== null && typeof body === 'object' && Object.keys(body).sort().join() === 'kind,number,to'
    && typeof body.to === 'string' && ADDRESS.test(body.to)
    && typeof body.number === 'string' && NUMBER.test(body.number) && Object.hasOwn(WORDS, body.kind);
}

async function pass({ to, number, kind }, env, now) {
  const reply = await fetch(`${env.APPLE ?? APPLE}/3/device/${to}`, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(APPLE_MS),
    headers: {
      authorization: `bearer ${await signedIn(env, now)}`, 'content-type': 'application/json',
      'apns-topic': APP, 'apns-push-type': 'alert', 'apns-priority': '10',
      'apns-expiration': String(Math.floor(now / 1000) + EXPIRES_S), 'apns-collapse-id': number,
    },
    body: JSON.stringify({ aps: { alert: WORDS[kind], ...(kind === 'needs-you' && { sound: 'default' }) }, number }),
  });
  if (reply.status === 200) return 200;
  const why = await reply.json().then((said) => said?.reason, () => undefined);
  return reply.status === 410 || (reply.status === 400 && DEAD.has(why)) ? 410 : 502;
}

export default {
  async fetch(request, env) {
    try {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/') return answer(404);
      const sender = request.headers.get('cf-connecting-ip') ?? '';
      if (!(await env.PER_SENDER.limit({ key: sender })).success) return answer(429);
      const body = await read(request);
      if (!takes(body)) return answer(400);
      // Cloudflare counts by this for a minute: a mark made from the address, not the address.
      const mark = base64url(await crypto.subtle.digest('SHA-256', text(body.to)));
      if (!(await env.PER_PHONE.limit({ key: mark })).success) return answer(429);
      if (!env.APNS_KEY_P8 || !env.APNS_KEY_ID || !env.APNS_TEAM_ID) return answer(503);
      return answer(await pass(body, env, Date.now()));
    } catch {
      return answer(502);  // and nothing is said about it anywhere
    }
  },
};
