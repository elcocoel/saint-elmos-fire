import assert from 'node:assert/strict';
import test from 'node:test';

// The page's event streams on one socket (src/event-streams.ts), with a fake socket and a fake EventSource. Each test
// imports its own copy of the module: the socket and its streams are the page's, one per module.
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
type Frame = { op: string; id: string; url?: string };
const [CONNECTING, OPEN, CLOSED] = [0, 1, 2]; // EventSource's readyState values

function page() {
  const sockets: FakeSocket[] = [];
  const sources: FakeSource[] = [];
  class FakeSocket {
    readonly sent: Frame[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(readonly url: string) { sockets.push(this); }
    send(data: string) { this.sent.push(JSON.parse(data)); }
    open() { this.onopen?.(); }
    down(frame: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(frame) }); }
    drop() { this.onclose?.(); }
  }
  class FakeSource {
    readyState = 0;
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string; lastEventId: string; origin: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) { sources.push(this); }
    close() { this.closed = true; this.readyState = 2; }
  }
  const location = { href: 'http://127.0.0.1:8848/', origin: 'http://127.0.0.1:8848', protocol: 'http:' };
  Object.assign(globalThis, { window: { WebSocket: FakeSocket, location }, WebSocket: FakeSocket, EventSource: FakeSource });
  return { sockets, sources };
}

function leave() {
  for (const key of ['window', 'WebSocket', 'EventSource']) Reflect.deleteProperty(globalThis, key);
}

let copies = 0;
const fresh = async () => (await import(`../src/event-streams.ts?copy=${++copies}`)) as typeof import('../src/event-streams');

test('every stream rides the one socket, with the surface an EventSource has', async () => {
  const { sockets } = page();
  try {
    const { openEventStream } = await fresh();
    const events = openEventStream('/api/events');
    const watch = openEventStream('/api/chats/a%20b/watch?x=1');
    assert.equal(sockets.length, 1, 'one socket for the page');
    assert.equal(sockets[0].url, 'ws://127.0.0.1:8848/api/streams');
    assert.equal(events.readyState, CONNECTING);
    assert.equal(events.url, 'http://127.0.0.1:8848/api/events');
    sockets[0].open();
    assert.deepEqual(sockets[0].sent, [{ op: 'open', id: 's1', url: '/api/events' }, { op: 'open', id: 's2', url: '/api/chats/a%20b/watch?x=1' }]);

    const seen: string[] = [];
    events.onopen = () => seen.push('open');
    events.onmessage = (message) => seen.push(`message ${message.data}`);
    events.addEventListener('message', (message) => seen.push(`listener ${(message as MessageEvent).data}`));
    events.addEventListener('named', (message) => seen.push(`named ${(message as MessageEvent).data}`));
    sockets[0].down({ id: 's1', type: 'message', data: 'too early' }); // before its open: dropped, as EventSource does
    sockets[0].down({ id: 's1', type: 'open' });
    sockets[0].down({ id: 's1', type: 'message', data: '{"event":"x"}' });
    sockets[0].down({ id: 's1', type: 'message', data: 'n', event: 'named' });
    sockets[0].down({ id: 's9', type: 'message', data: 'nobody' });
    assert.equal(events.readyState, OPEN);
    assert.deepEqual(seen, ['open', 'message {"event":"x"}', 'listener {"event":"x"}', 'named n']);
    assert.equal(watch.readyState, CONNECTING, 'each stream has its own state');

    watch.close();
    assert.equal(watch.readyState, CLOSED);
    assert.deepEqual(sockets[0].sent.at(-1), { op: 'close', id: 's2' });
    events.close();
  } finally {
    leave();
  }
});

test('an ended stream opens again after its retry; a refused one is closed for good', async () => {
  const { sockets } = page();
  try {
    const { openEventStream } = await fresh();
    const lease = openEventStream('/api/lease?tab=t');
    const plain = openEventStream('/api/plain');
    sockets[0].open();
    let errors = 0;
    lease.onerror = () => { errors++; };
    plain.onerror = () => { errors++; };
    sockets[0].down({ id: 's1', type: 'open' });
    sockets[0].down({ id: 's1', type: 'retry', ms: 20 });
    sockets[0].down({ id: 's1', type: 'end' });
    assert.equal(lease.readyState, CONNECTING);
    sockets[0].down({ id: 's2', type: 'fail', status: 404 });
    assert.equal(plain.readyState, CLOSED);
    assert.equal(errors, 2);
    await wait(40);
    assert.deepEqual(sockets[0].sent.slice(2), [{ op: 'open', id: 's1', url: '/api/lease?tab=t' }], 'only the ended one opens again');
    lease.close();
  } finally {
    leave();
  }
});

test('a dropped socket leaves every stream connecting, and the next socket opens them all again', async () => {
  const { sockets } = page();
  try {
    const { openEventStream } = await fresh();
    const one = openEventStream('/api/one');
    const two = openEventStream('/api/two');
    sockets[0].open();
    sockets[0].down({ id: 's1', type: 'open' });
    let errors = 0;
    one.onerror = () => { errors++; };
    two.onerror = () => { errors++; };
    sockets[0].drop();
    assert.equal(one.readyState, CONNECTING);
    assert.equal(errors, 2);
    await wait(550);
    assert.equal(sockets.length, 2, 'a new socket after a short wait');
    sockets[1].open();
    assert.deepEqual(sockets[1].sent.map((f) => f.id), ['s1', 's2']);
    one.close();
    two.close();
  } finally {
    leave();
  }
});

test('until a socket opens, each stream is its own EventSource; then it moves onto the socket', async () => {
  const { sockets, sources } = page();
  try {
    const { openEventStream } = await fresh();
    const one = openEventStream('/api/one');
    const seen: string[] = [];
    one.onopen = () => seen.push('open');
    one.onmessage = (message) => seen.push(message.data);
    sockets[0].drop(); // refused before it opened: an engine without the route, or a test that blocks sockets
    assert.equal(sources.length, 1);
    sources[0].readyState = 1;
    sources[0].onopen?.();
    sources[0].onmessage?.({ data: 'over http', lastEventId: '', origin: 'http://127.0.0.1:8848' });
    const two = openEventStream('/api/two');
    assert.equal(sources.length, 2, 'a stream opened meanwhile starts on its own too');
    await wait(550);
    sockets[1].open();
    assert.ok(sources.every((source) => source.closed), 'its EventSource goes');
    assert.deepEqual(sockets[1].sent.map((f) => f.url), ['/api/one', '/api/two']);
    sockets[1].down({ id: 's1', type: 'open' });
    sockets[1].down({ id: 's1', type: 'message', data: 'over the socket' });
    assert.deepEqual(seen, ['open', 'over http', 'open', 'over the socket']);
    one.close();
    two.close();
  } finally {
    leave();
  }
});

test('outside a browser page it is a plain EventSource', async () => {
  const { sources } = page();
  Reflect.deleteProperty(globalThis, 'window');
  try {
    const { openEventStream } = await fresh();
    openEventStream('/api/events');
    assert.equal(sources.length, 1);
    assert.equal(sources[0].url, '/api/events');
  } finally {
    leave();
  }
});
