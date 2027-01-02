// The server against a made-up Apple on this machine, with a key made here. Nothing leaves the machine.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import worker from '../worker.js';

const to = 'ab'.repeat(32), number = '0123456789abcdef'.repeat(2);
const good = { to, number, kind: 'finished' };
let apple, env, pair, seen, says, said;

before(async () => {
  apple = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => { body += part; }).on('end', () => {
      seen.push({ path: request.url, headers: request.headers, body: JSON.parse(body) });
      response.writeHead(says[0]).end(says[1] && JSON.stringify({ reason: says[1] }));
    });
  });
  await new Promise((done) => apple.listen(0, '127.0.0.1', done));
  pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  for (const way of ['log', 'info', 'warn', 'error', 'debug']) console[way] = (...words) => said.push(words);
});
after(() => apple.close());
beforeEach(async () => {
  const counts = new Map();
  const limited = (most) => ({ limit: async ({ key }) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { success: counts.get(key) <= most };
  } });
  const pem = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  seen = []; said = []; says = [200];
  env = { APPLE: `http://127.0.0.1:${apple.address().port}`, APNS_KEY_ID: 'MADEUPKEY1', APNS_TEAM_ID: 'MADEUPTEAM',
    APNS_KEY_P8: ['BEGIN', pem, 'END'].map(part => part === pem ? pem : `-----${part} PRIVATE KEY-----`).join('\n'), PER_SENDER: limited(30), PER_PHONE: limited(6), counts };
});
const post = (body, sender = '192.0.2.1', init = {}) => worker.fetch(new Request('https://notify.test/', { method: 'POST',
  headers: { 'cf-connecting-ip': sender }, body: typeof body === 'string' ? body : JSON.stringify(body), ...init }), env);

test('passes on the kind and the number, to Fire only, and lets it expire', async () => {
  assert.equal((await post(good)).status, 200);
  assert.equal((await post({ ...good, kind: 'needs-you' })).status, 200);
  const [finished, needs] = seen;
  assert.equal(finished.path, `/3/device/${to}`);
  assert.deepEqual(finished.body, { aps: { alert: 'Finished' }, number });
  assert.deepEqual(needs.body, { aps: { alert: 'Needs you', sound: 'default' }, number });
  assert.equal(finished.headers['apns-topic'], 'com.dearsaintelmo.fire.phone');
  assert.equal(finished.headers['apns-collapse-id'], number);
  const left = finished.headers['apns-expiration'] - Date.now() / 1000;
  assert.ok(left > 4 * 3600 - 5 && left <= 4 * 3600);
  const [head, claims, signature] = finished.headers.authorization.replace('bearer ', '').split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: 'MADEUPKEY1' });
  const { iss, iat } = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.ok(iss === 'MADEUPTEAM' && iat % 1800 === 0 && Date.now() / 1000 - iat < 1800);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey,
    Buffer.from(signature, 'base64url'), Buffer.from(`${head}.${claims}`)));
  assert.equal(needs.headers.authorization, finished.headers.authorization);
});

test('takes the three things in their one shape and nothing else', async () => {
  const wrong = ['', 'no json', 'null', '[]', { ...good, to: 'AB'.repeat(32) }, { ...good, to: 'ab' }, { ...good, to: `${to}/../x` },
    { ...good, to: [to] }, { ...good, number: '7' }, { ...good, kind: 'error' }, { ...good, kind: 'toString' }, { to, number },
    { ...good, text: 'words of a chat' }, { ...good, to: 'ab'.repeat(400) }];
  for (const [i, body] of wrong.entries()) assert.equal((await post(body, `192.0.2.${i}`)).status, 400, JSON.stringify(body));
  const get = await worker.fetch(new Request('https://notify.test/'), env);
  const elsewhere = await worker.fetch(new Request('https://notify.test/x', { method: 'POST', body: '{}' }), env);
  assert.deepEqual([get.status, elsewhere.status, seen.length], [404, 404, 0]);
});

test('says of a dead address that it is gone, and of anything else that it failed', async () => {
  const cases = [[[410, 'Unregistered'], 410], [[400, 'BadDeviceToken'], 410], [[400, 'DeviceTokenNotForTopic'], 410],
    [[400, 'BadCollapseId'], 502], [[403, 'InvalidProviderToken'], 502], [[429, 'TooManyRequests'], 502], [[500], 502], [[302], 502]];
  for (const [i, [reply, status]] of cases.entries()) {
    says = reply;
    assert.equal((await post({ ...good, to: `${i}`.repeat(64) })).status, status, String(reply));
  }
  env.APPLE = 'http://127.0.0.1:1';
  assert.equal((await post({ ...good, to: 'c'.repeat(64) })).status, 502);
});

test('limits one phone and one sender, and counts a phone by a mark and not its address', async () => {
  const phone = [], sender = [];
  for (let i = 0; i < 8; i++) phone.push((await post(good, `198.51.100.${i}`)).status);
  for (let i = 0; i < 32; i++) sender.push((await post({ ...good, to: i.toString(16).padStart(64, '0') })).status);
  assert.deepEqual(phone, [200, 200, 200, 200, 200, 200, 429, 429]);
  assert.deepEqual([sender.filter((s) => s === 200).length, sender.slice(30)], [30, [429, 429]]);
  assert.ok([...env.counts.keys()].every((key) => !key.includes(to)));
});

test('sends nothing without the key, and never writes to a log', async () => {
  delete env.APNS_KEY_P8;
  assert.equal((await post(good)).status, 503);
  env.APNS_KEY_P8 = 'not a key';
  assert.equal((await post(good)).status, 502);
  assert.deepEqual([seen, said], [[], []]);
});
