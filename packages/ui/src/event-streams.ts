// The page's event streams, on one WebSocket (the engine's /api/streams, engine/fire_engine/streams.py).
//
// A browser holds at most six HTTP/1.1 connections to one host, and an EventSource holds one while it is open. With the
// events, the mic lease, Orca's live feed and a watch for every pane beside and every open file, the page held all six
// and its other requests (a send, a pane's close) queued for good. A WebSocket is outside that pool. `openEventStream`
// opens a stream on the page's one stream socket and answers with EventSource's own surface (readyState, onopen,
// onmessage, onerror, addEventListener, close), so a call site changes `new EventSource(url)` to
// `openEventStream(url)` and nothing else.
//
// It behaves as an EventSource does: a stream that ends opens again after its retry time; one the engine refuses (not
// 200, or not an event stream) is CLOSED for good; when the socket drops, every stream turns CONNECTING (an error event)
// and opens again on the next socket. Until a socket has opened once (an engine without the route, a test that blocks
// sockets), each stream runs as its own EventSource, and moves onto the socket when one opens. Outside a browser page
// (unit tests in Node) it is a plain EventSource.

const PATH = '/api/streams';
const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;
/** EventSource's usual wait before it opens an ended stream again. */
const RETRY_MS = 3_000;
/** Between socket attempts: 0.5 s, doubling, at most this. */
const SOCKET_RETRY_MAX_MS = 5_000;

type Down = { id?: unknown; type?: unknown; data?: unknown; event?: unknown; lastEventId?: unknown; ms?: unknown; status?: unknown };

const streams = new Map<string, SocketStream>();
let socket: WebSocket | null = null;
let ready = false;
let everOpened = false;
let failures = 0;
let reconnect: ReturnType<typeof setTimeout> | undefined;
let nextId = 0;

function socketsHere(): boolean {
  if (typeof window === 'undefined' || typeof window.WebSocket !== 'function') return false;
  const where = window.location;
  return typeof where?.href === 'string' && (where.protocol === 'http:' || where.protocol === 'https:');
}

class SocketStream extends EventTarget {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSED = CLOSED;
  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSED = CLOSED;
  readonly withCredentials = false;
  readyState = CONNECTING;
  onopen: ((this: SocketStream, event: Event) => unknown) | null = null;
  onmessage: ((this: SocketStream, event: MessageEvent) => unknown) | null = null;
  onerror: ((this: SocketStream, event: Event) => unknown) | null = null;
  /** The stream's retry time: the stream's own `retry:`, else EventSource's usual. */
  retryMs = RETRY_MS;
  /** Waiting to open again after the stream ended. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Its own EventSource, while no socket has opened. */
  fallback: EventSource | undefined;

  constructor(readonly url: string, readonly id: string, readonly target: string) {
    super();
    this.addEventListener('open', (event) => this.onopen?.call(this, event));
    this.addEventListener('message', (event) => this.onmessage?.call(this, event as MessageEvent));
    this.addEventListener('error', (event) => this.onerror?.call(this, event));
  }

  close(): void {
    this.readyState = CLOSED;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.fallback?.close();
    this.fallback = undefined;
    if (streams.get(this.id) !== this) return;
    streams.delete(this.id);
    if (ready) up({ op: 'close', id: this.id });
  }
}

function up(frame: Record<string, unknown>): void {
  if (ready) socket?.send(JSON.stringify(frame));
}

function openOnSocket(stream: SocketStream): void {
  up({ op: 'open', id: stream.id, url: stream.target });
}

/** The stream as its own EventSource (no socket has opened yet). */
function openAlone(stream: SocketStream): void {
  const source = new EventSource(stream.url);
  stream.fallback = source;
  source.onopen = () => {
    if (stream.fallback !== source) return;
    stream.readyState = OPEN;
    stream.dispatchEvent(new Event('open'));
  };
  source.onmessage = (message) => {
    if (stream.fallback !== source) return;
    stream.dispatchEvent(new MessageEvent('message', { data: message.data, lastEventId: message.lastEventId, origin: message.origin }));
  };
  source.onerror = () => {
    if (stream.fallback !== source) return;
    stream.readyState = source.readyState === CLOSED ? CLOSED : CONNECTING;
    if (stream.readyState === CLOSED) {
      stream.fallback = undefined;
      streams.delete(stream.id);
    }
    stream.dispatchEvent(new Event('error'));
  };
}

function receive(data: unknown): void {
  let frame: Down;
  try {
    frame = JSON.parse(String(data)) as Down;
  } catch {
    return;
  }
  const stream = typeof frame?.id === 'string' ? streams.get(frame.id) : undefined;
  if (!stream || stream.fallback || stream.timer !== undefined) return;
  switch (frame.type) {
    case 'open':
      stream.readyState = OPEN;
      stream.dispatchEvent(new Event('open'));
      return;
    case 'message':
      if (typeof frame.data !== 'string' || stream.readyState !== OPEN) return;
      stream.dispatchEvent(new MessageEvent(typeof frame.event === 'string' ? frame.event : 'message', {
        data: frame.data,
        lastEventId: typeof frame.lastEventId === 'string' ? frame.lastEventId : '',
        origin: window.location.origin,
      }));
      return;
    case 'retry':
      if (typeof frame.ms === 'number' && frame.ms >= 0) stream.retryMs = frame.ms;
      return;
    case 'end':
      stream.readyState = CONNECTING;
      stream.timer = setTimeout(() => {
        stream.timer = undefined;
        if (streams.get(stream.id) === stream) openOnSocket(stream);
      }, stream.retryMs);
      stream.dispatchEvent(new Event('error'));
      return;
    case 'fail':
      stream.readyState = CLOSED;
      streams.delete(stream.id);
      stream.dispatchEvent(new Event('error'));
      return;
  }
}

function connect(): void {
  if (socket || reconnect !== undefined) return;
  const address = new URL(PATH, window.location.href);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  const current = new WebSocket(address.href);
  socket = current;
  current.onopen = () => {
    if (socket !== current) return;
    ready = true;
    everOpened = true;
    failures = 0;
    for (const stream of [...streams.values()]) {
      if (stream.fallback) {
        // Onto the socket: its EventSource goes, without an error; the socket's stream starts with a fresh snapshot.
        stream.fallback.close();
        stream.fallback = undefined;
      }
      if (stream.timer === undefined) openOnSocket(stream);
    }
  };
  current.onmessage = (event) => {
    if (socket === current) receive(event.data);
  };
  current.onclose = () => {
    if (socket !== current) return;
    socket = null;
    ready = false;
    for (const stream of [...streams.values()]) {
      if (stream.fallback || streams.get(stream.id) !== stream) continue;
      clearTimeout(stream.timer);
      stream.timer = undefined;
      if (!everOpened) {
        openAlone(stream);
        continue;
      }
      stream.readyState = CONNECTING;
      stream.dispatchEvent(new Event('error'));
    }
    if (!streams.size) return; // the next stream connects again
    reconnect = setTimeout(() => {
      reconnect = undefined;
      connect();
    }, Math.min(SOCKET_RETRY_MAX_MS, 500 * 2 ** failures++));
  };
}

/** An event stream of this page's engine, as `new EventSource(url)` would open it, on the page's one stream socket. */
export function openEventStream(url: string): EventSource {
  if (!socketsHere()) return new EventSource(url);
  const address = new URL(url, window.location.href);
  if (address.origin !== window.location.origin) return new EventSource(url);
  const stream = new SocketStream(address.href, `s${++nextId}`, address.pathname + address.search);
  streams.set(stream.id, stream);
  if (ready) openOnSocket(stream);
  else if (!everOpened && failures > 0) openAlone(stream); // the socket hasn't opened yet: on its own until it does
  connect();
  // Every member of EventSource is here; the cast only spells the handlers' `this` as EventSource.
  return stream as unknown as EventSource;
}
