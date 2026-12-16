// fire tests: the page side of the mic lease (src/door-lease.ts), with a fake stream and
// a fake post. Nothing here touches a microphone, a socket or a server.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createDoorLease, LEASE_URL, readLeaseFrame, type LeaseStream } from '../src/door-lease.ts';

function harness(post: (url: string, body: string) => Promise<{ ok: boolean }> = async () => ({ ok: true }), keep = false) {
  const opened: string[] = [];
  const posts: Array<{ url: string; body: string }> = [];
  const changes: boolean[] = [];
  const stream: LeaseStream & { closed: boolean } = { onmessage: null, onerror: null, closed: false, close() { this.closed = true; } };
  const lease = createDoorLease({
    tab: 'tab one',
    open: (url) => { opened.push(url); return stream; },
    post: (url, body) => { posts.push({ url, body }); return post(url, body); },
    onChange: (holds) => changes.push(holds),
    keep,
  });
  const frame = (yours: boolean) => stream.onmessage?.({ data: JSON.stringify({ event: 'lease', door: 'fire', tab: 't', epoch: 1, yours }) });
  return { lease, stream, opened, posts, changes, frame };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('holds the lease until the engine says otherwise, then follows the stream', () => {
  const h = harness();
  assert.equal(h.lease.holds(), true);
  assert.deepEqual(h.opened, [`${LEASE_URL}?tab=tab%20one`]);
  h.frame(false);
  assert.equal(h.lease.holds(), false);
  h.frame(false);
  h.frame(true);
  assert.deepEqual(h.changes, [false, true]); // told only on a change
});

test('any error answers "you hold it"', async () => {
  const h = harness();
  h.frame(false);
  h.stream.onerror?.();
  assert.equal(h.lease.holds(), true);
  h.frame(false);
  h.stream.onmessage?.({ data: 'not json' });
  assert.equal(h.lease.holds(), true);

  const refused = harness(async () => ({ ok: false }));
  refused.frame(false);
  refused.lease.claim();
  await settle();
  assert.equal(refused.lease.holds(), true);

  const down = harness(async () => { throw new Error('engine down'); });
  down.frame(false);
  down.lease.claim();
  await settle();
  assert.equal(down.lease.holds(), true);
});

test('a claim posts this tab; close ends the stream and stops listening', async () => {
  const h = harness();
  h.lease.claim();
  assert.deepEqual(h.posts, [{ url: LEASE_URL, body: JSON.stringify({ tab: 'tab one' }) }]);
  h.lease.close();
  assert.equal(h.stream.closed, true);
  h.frame(false);
  h.lease.claim();
  assert.equal(h.posts.length, 1);
  assert.deepEqual(h.changes, []);
});

test('a stream that cannot open still answers "you hold it"', () => {
  const lease = createDoorLease({
    tab: 't',
    open: () => { throw new Error('no EventSource'); },
    post: async () => ({ ok: true }),
    onChange: () => assert.fail('nothing to change'),
  });
  assert.equal(lease.holds(), true);
  lease.close();
});

test('readLeaseFrame reads only lease frames', () => {
  assert.equal(readLeaseFrame('{"event":"lease","door":null,"tab":null,"epoch":0,"yours":true}')?.yours, true);
  assert.equal(readLeaseFrame('{"event":"chat_state"}'), null);
  assert.equal(readLeaseFrame('{"event":"lease","yours":"yes"}'), null);
  assert.equal(readLeaseFrame(42), null);
});

test('the HUD keeps the lease: it claims with keep once its stream answers, and again after the stream comes back', () => {
  const h = harness(undefined, true);
  assert.deepEqual(h.posts, []); // the engine keeps the lease for an open stream only: wait for it
  h.frame(false);
  h.frame(false);
  assert.deepEqual(h.posts.map(p => JSON.parse(p.body)), [{ tab: 'tab one', keep: true }]);
  h.stream.onerror?.();
  h.frame(true);
  assert.equal(h.posts.length, 2);
  h.lease.claim();
  assert.deepEqual(JSON.parse(h.posts[2].body), { tab: 'tab one', keep: true });
});
