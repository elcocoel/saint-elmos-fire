type Change = (value?: unknown) => void;
type Subscription = { topic: string; change: Change; fallbackMs: number; next: number };

const subscriptions = new Set<Subscription>();
let socket: WebSocket | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let fallback: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let ready = false;

function repair() {
  clearTimeout(fallback);
  if (ready || !subscriptions.size) return;
  const next = Math.min(...[...subscriptions].map((sub) => sub.next));
  fallback = setTimeout(() => {
    const now = Date.now();
    for (const sub of subscriptions) {
      if (sub.next > now) continue;
      sub.next = now + sub.fallbackMs;
      if (typeof document === 'undefined' || !document.hidden) sub.change();
    }
    repair();
  }, Math.max(0, next - Date.now()));
  (fallback as unknown as { unref?: () => void }).unref?.();
}

/** The engine ends a removed phone's lines with this (phone_door.py); the app then asks the Mac at once (BoxBridge.swift). */
function tellRemoved(event?: CloseEvent) {
  if (event?.code !== 1008 || event.reason !== 'removed') return;
  (window as { webkit?: { messageHandlers?: { fireBox?: { postMessage(word: object): void } } } })
    .webkit?.messageHandlers?.fireBox?.postMessage({ word: 'removed' });
}

function connect() {
  if (socket || !subscriptions.size || typeof window === 'undefined' || !window.WebSocket || !window.location?.href) return;
  const url = new URL('/ws/view-changes', window.location.href);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const current = new window.WebSocket(url);
  socket = current;
  current.onmessage = ({ data }) => {
    if (socket !== current) return;
    let frame: { reset?: boolean; topic?: string; value?: unknown };
    try { frame = JSON.parse(data); } catch { return; }
    if (!frame || typeof frame !== 'object') return;
    if (frame.reset) {
      ready = true;
      failures = 0;
      clearTimeout(fallback);
    }
    for (const sub of subscriptions) {
      if (frame.reset || sub.topic === frame.topic) sub.change(frame.value);
    }
  };
  current.onclose = (event) => {
    if (socket !== current) return;
    tellRemoved(event);
    socket = undefined;
    ready = false;
    if (!failures) {
      const now = Date.now();
      for (const sub of subscriptions) sub.next = now + sub.fallbackMs;
    }
    repair();
    retry = setTimeout(() => { retry = undefined; connect(); }, Math.min(30_000, 500 * 2 ** Math.min(failures++, 6)));
  };
}

/** A single feed per page. Each view still owns its initial read and recovers by rereading after a gap. */
export function onViewChange(topic: string, change: Change, fallbackMs = 30_000): () => void {
  const sub = { topic, change, fallbackMs, next: Date.now() + fallbackMs };
  subscriptions.add(sub);
  if (retry === undefined) connect();
  repair();
  return () => {
    subscriptions.delete(sub);
    if (subscriptions.size) {
      repair();
      return;
    }
    clearTimeout(retry);
    clearTimeout(fallback);
    retry = undefined;
    const current = socket;
    socket = undefined;
    ready = false;
    failures = 0;
    current?.close();
  };
}

/** Coalesce changes that arrive during a read into one subsequent read. An answer a change overtook is skipped once,
 *  never twice in a row: a topic that keeps changing (an app reading thousands of old chats) still shows. */
export function watchView<T>(topic: string, read: () => Promise<T>, apply: (data: T) => void, fallbackMs?: number) {
  let stopped = false;
  let pending: Promise<void> | undefined;
  let dirty = false;
  const refresh = (): Promise<void> => {
    if (pending) {
      dirty = true;
      return pending;
    }
    pending = (async () => {
      let skipped = false;
      do {
        dirty = false;
        try {
          const data = await read();
          skipped = dirty && !skipped;
          if (!stopped && !skipped) apply(data);
        } catch { /* retain the last snapshot */ }
      } while (!stopped && dirty);
    })().finally(() => { pending = undefined; });
    return pending;
  };
  const off = onViewChange(topic, () => void refresh(), fallbackMs);
  void refresh();
  return { refresh, stop: () => { stopped = true; off(); } };
}
