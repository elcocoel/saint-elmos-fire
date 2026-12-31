// The Fire check (saint-elmo/1.0 on AHP 1.1.0). Built from packages/saint-elmo-contract/check/ by build.mjs;
// do not edit by hand. Runs on plain Node 22: node check.mjs <home id> [--homes <folder>].
//
// Bundles @microsoft/agent-host-protocol 1.1.0 (https://github.com/microsoft/agent-host-protocol):
// MIT License, Copyright (c) Microsoft Corporation. Permission is hereby granted, free of charge, to any person
// obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software
// without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so,
// subject to the following conditions: The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.

// check/main.ts
import { spawn } from "node:child_process";
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";

// check/checks.ts
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// ahp-1.1.0/test-cases/version-negotiation.json
var version_negotiation_default = [
  { offered: [], expected: null },
  { offered: ["0.9.0"], expected: "0.9.0" },
  { offered: ["1.0.0"], expected: "1.0.0" },
  { offered: ["0.9.0", "1.0.0"], expected: "1.0.0" },
  { offered: ["1.0.0", "0.9.0"], expected: "1.0.0" },
  { offered: ["0.9.8", "0.9.10"], expected: "0.9.10" },
  { offered: ["1.1.0", "1.10.0", "1.2.99"], expected: "1.10.0" },
  { offered: ["1.2.99", "1.10.0", "1.1.0"], expected: "1.10.0" },
  { offered: ["2.0.0", "0.10.0", "0.8.99"], expected: null },
  { offered: ["2.0.0", "0.10.0", "0.9.1"], expected: "0.9.1" },
  { offered: ["1.0.0", "1.0.0"], expected: "1.0.0" },
  { offered: ["1.0"], invalid: true },
  { offered: ["1.0.0.0"], invalid: true },
  { offered: ["01.0.0"], invalid: true },
  { offered: ["1.00.0"], invalid: true },
  { offered: ["1.0.01"], invalid: true },
  { offered: ["1.0.0-beta"], invalid: true },
  { offered: ["1.0.0+build"], invalid: true },
  { offered: [" 1.0.0"], invalid: true },
  { offered: ["1.0.0\n"], invalid: true },
  { offered: ["1.-1.0"], invalid: true },
  { offered: ["1.0.0", "invalid"], invalid: true }
];

// node_modules/@microsoft/agent-host-protocol/dist/types/common/errors.js
var JsonRpcErrorCodes = {
  /** Invalid JSON */
  ParseError: -32700,
  /** Not a valid JSON-RPC request */
  InvalidRequest: -32600,
  /** Unknown method name */
  MethodNotFound: -32601,
  /** Invalid method parameters */
  InvalidParams: -32602,
  /** Unspecified server error */
  InternalError: -32603
};

// node_modules/@microsoft/agent-host-protocol/dist/client/async-queue.js
var AsyncBroadcastQueue = class {
  buffer = [];
  /** Absolute logical position of `buffer[0]` (entries below have been dropped). */
  base = 0;
  cursors = /* @__PURE__ */ new Set();
  closed = false;
  bufferLimit;
  constructor(bufferLimit = 4096) {
    this.bufferLimit = bufferLimit;
  }
  /** Whether the queue has been closed. New readers see immediate end-of-stream. */
  get isClosed() {
    return this.closed;
  }
  /** Whether at least one reader is attached. */
  get hasReaders() {
    return this.cursors.size > 0;
  }
  /** Publish a value to every attached reader. */
  publish(value) {
    if (this.closed)
      return;
    this.buffer.push(value);
    if (this.buffer.length > this.bufferLimit) {
      const drop = this.buffer.length - this.bufferLimit;
      this.buffer.splice(0, drop);
      this.base += drop;
      for (const cursor of this.cursors) {
        if (cursor.position < this.base)
          cursor.position = this.base;
      }
    }
    const lastPos = this.base + this.buffer.length - 1;
    for (const cursor of this.cursors) {
      if (cursor.waiter && cursor.position <= lastPos) {
        const idx = cursor.position - this.base;
        const item = this.buffer[idx];
        cursor.position += 1;
        const w = cursor.waiter;
        cursor.waiter = null;
        w.resolve({ value: item, done: false });
      }
    }
    this.trim();
  }
  /**
   * Close the queue. New readers see immediate end-of-stream. Existing
   * readers can still drain values that were published before close;
   * once their cursor reaches the end of the buffer they see end-of-stream.
   */
  close() {
    if (this.closed)
      return;
    this.closed = true;
    for (const cursor of this.cursors) {
      if (cursor.waiter && cursor.position - this.base >= this.buffer.length) {
        const w = cursor.waiter;
        cursor.waiter = null;
        w.resolve({ value: void 0, done: true });
      }
    }
  }
  /** Create a new independent reader. */
  reader() {
    const cursor = {
      position: this.base + this.buffer.length,
      waiter: null,
      detached: this.closed
    };
    if (!this.closed)
      this.cursors.add(cursor);
    const queue = this;
    const detach = () => {
      if (!cursor.detached) {
        cursor.detached = true;
        queue.cursors.delete(cursor);
        queue.trim();
      }
    };
    const iter = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (cursor.detached) {
          return Promise.resolve({ value: void 0, done: true });
        }
        const idx = cursor.position - queue.base;
        if (idx >= 0 && idx < queue.buffer.length) {
          const item = queue.buffer[idx];
          cursor.position += 1;
          queue.trim();
          return Promise.resolve({ value: item, done: false });
        }
        if (queue.closed) {
          return Promise.resolve({ value: void 0, done: true });
        }
        return new Promise((resolve) => {
          cursor.waiter = { resolve };
        });
      },
      return() {
        detach();
        return Promise.resolve({ value: void 0, done: true });
      }
    };
    return iter;
  }
  [Symbol.asyncIterator]() {
    return this.reader();
  }
  /** Drop buffer entries that every cursor has already consumed. */
  trim() {
    if (this.cursors.size === 0) {
      const dropped = this.buffer.length;
      if (dropped > 0) {
        this.buffer = [];
        this.base += dropped;
      }
      return;
    }
    let minPos = Infinity;
    for (const cursor of this.cursors) {
      if (cursor.position < minPos)
        minPos = cursor.position;
    }
    const drop = minPos - this.base;
    if (drop > 0) {
      this.buffer.splice(0, drop);
      this.base += drop;
    }
  }
};

// node_modules/@microsoft/agent-host-protocol/dist/client/error.js
var AhpClientError = class extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "AhpClientError";
  }
};
var RpcError = class extends AhpClientError {
  /** JSON-RPC numeric error code. See `JsonRpcErrorCodes` and `AhpErrorCodes`. */
  code;
  /** Optional structured payload included in the response. */
  data;
  constructor(code, message, data) {
    super(`RPC error ${code}: ${message}`);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
};
var RpcTimeoutError = class extends AhpClientError {
  /** The JSON-RPC method name that timed out. */
  method;
  /** The configured timeout in milliseconds that was exceeded. */
  timeoutMs;
  constructor(method, timeoutMs) {
    super(`Request "${method}" timed out after ${timeoutMs}ms`);
    this.name = "RpcTimeoutError";
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
};
var TransportError = class extends AhpClientError {
  /** What kind of transport failure this represents. */
  kind;
  constructor(kind, message, options) {
    super(message, options);
    this.name = "TransportError";
    this.kind = kind;
  }
};
var ClientClosedError = class extends AhpClientError {
  constructor(message = "client shut down") {
    super(message);
    this.name = "ClientClosedError";
  }
};

// node_modules/@microsoft/agent-host-protocol/dist/client/transport.js
function decodeMessage(text) {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new TransportError("protocol", `invalid JSON: ${cause.message}`, { cause });
  }
}

// node_modules/@microsoft/agent-host-protocol/dist/client/client.js
var DEFAULT_REQUEST_TIMEOUT_MS = 3e4;
var DEFAULT_SUBSCRIPTION_BUFFER = 4096;
function noop() {
}
var Subscription = class {
  /** Channel URI this subscription is bound to. */
  uri;
  /** @internal */
  inner;
  /** @internal */
  constructor(uri, inner) {
    this.uri = uri;
    this.inner = inner;
  }
  next() {
    return this.inner.next();
  }
  return() {
    return this.inner.return ? this.inner.return() : Promise.resolve({ value: void 0, done: true });
  }
  [Symbol.asyncIterator]() {
    return this;
  }
  /** Terminate this consumer's iterator. Does not unsubscribe server-side. */
  async close() {
    await this.return();
  }
};
function createResourceRequestHandler(handlers) {
  return (async (method, params) => {
    const handler = handlers[method];
    if (!handler) {
      throw new RpcError(JsonRpcErrorCodes.MethodNotFound, `no handler for server method "${method}"`);
    }
    return handler(params);
  });
}
var AhpClient = class {
  transport;
  requestTimeoutMs;
  subscriptionBuffer;
  pending = /* @__PURE__ */ new Map();
  subscriptions = /* @__PURE__ */ new Map();
  allEvents = new AsyncBroadcastQueue();
  stateQueue = new AsyncBroadcastQueue();
  nextRequestId = 1;
  nextClientSeq = 1;
  state = { status: "idle" };
  receiveLoop = null;
  serverRequestHandler = null;
  constructor(transport, config = {}) {
    this.transport = transport;
    const timeout = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.requestTimeoutMs = timeout > 0 ? timeout : 0;
    const buffer = config.subscriptionBuffer ?? DEFAULT_SUBSCRIPTION_BUFFER;
    this.subscriptionBuffer = buffer >= 1 ? Math.floor(buffer) : 1;
  }
  /** Current connection state. */
  get connectionState() {
    return this.state;
  }
  /** AsyncIterable stream of connection-state transitions. */
  stateChanges() {
    return this.stateQueue.reader();
  }
  /**
   * Top-level fan-in stream of every inbound event from this client.
   *
   * Each call returns a fresh independent iterator. Events are also
   * delivered to the matching per-URI {@link Subscription}.
   */
  events() {
    return this.allEvents.reader();
  }
  /**
   * Install a handler for server-initiated requests
   * ({@link ServerCommandMap}). If no handler is installed, the client
   * responds with a JSON-RPC `MethodNotFound` error so the server does
   * not leak pending requests.
   */
  setServerRequestHandler(handler) {
    this.serverRequestHandler = handler;
  }
  /**
   * Install typed per-method handlers for inbound server-initiated resource
   * requests ({@link ServerCommandMap}). Sugar over
   * {@link AhpClient.setServerRequestHandler} +
   * {@link createResourceRequestHandler}: a method left undefined is reported
   * to the peer as JSON-RPC `MethodNotFound`. Pass `null` to clear the
   * installed handler.
   */
  setResourceRequestHandlers(handlers) {
    this.setServerRequestHandler(handlers ? createResourceRequestHandler(handlers) : null);
  }
  /**
   * Start the inbound receive loop. Idempotent — calling more than once
   * is a no-op.
   */
  connect() {
    if (this.receiveLoop)
      return;
    this.setState({ status: "connected" });
    this.receiveLoop = this.driveTransport();
  }
  /**
   * Gracefully shut down the client. Closes the transport, rejects every
   * pending request with {@link ClientClosedError}, and terminates all
   * subscription and event streams.
   */
  async shutdown() {
    if (this.state.status === "closing" || this.state.status === "closed")
      return;
    this.setState({ status: "closing" });
    this.tearDown({ type: "shutdown" });
    try {
      await this.transport.close();
    } catch {
    }
    if (this.receiveLoop) {
      try {
        await this.receiveLoop;
      } catch {
      }
    }
  }
  // ─── Typed protocol helpers ────────────────────────────────────────────────
  /**
   * Send the `initialize` handshake. MUST be the first request after
   * {@link AhpClient.connect}.
   */
  async initialize(args) {
    const params = {
      channel: "ahp-root://",
      clientId: args.clientId,
      protocolVersions: [...args.protocolVersions],
      ...args.initialSubscriptions && args.initialSubscriptions.length > 0 ? { initialSubscriptions: [...args.initialSubscriptions] } : {},
      ...args.locale !== void 0 ? { locale: args.locale } : {}
    };
    return this.request("initialize", params);
  }
  /** Re-establish a dropped connection. */
  async reconnect(args) {
    const params = {
      channel: "ahp-root://",
      clientId: args.clientId,
      lastSeenServerSeq: args.lastSeenServerSeq,
      subscriptions: [...args.subscriptions]
    };
    return this.request("reconnect", params);
  }
  /**
   * Subscribe to a URI and obtain a {@link Subscription} that streams
   * subsequent events. The returned subscription is registered locally
   * before the `subscribe` request is sent, so no events delivered during
   * the round-trip are missed.
   */
  async subscribe(uri, options = {}) {
    const subscription = this.attachSubscription(uri);
    try {
      const params = {
        channel: uri,
        ...options.delivery ? { delivery: options.delivery } : {},
        ...options.view ? { view: options.view } : {}
      };
      const result = await this.request("subscribe", params);
      return { result, subscription };
    } catch (err) {
      await subscription.close();
      throw err;
    }
  }
  /**
   * Attach a new local {@link Subscription} without sending a `subscribe`
   * request — use this when the URI was included in `initialSubscriptions`
   * during {@link AhpClient.initialize}, or to add an additional consumer
   * for a URI that is already subscribed.
   *
   * Throws {@link ClientClosedError} after the client has been shut down.
   */
  attachSubscription(uri) {
    this.assertOpen();
    let queue = this.subscriptions.get(uri);
    if (!queue) {
      queue = new AsyncBroadcastQueue(this.subscriptionBuffer);
      this.subscriptions.set(uri, queue);
    }
    return new Subscription(uri, queue.reader());
  }
  /**
   * Send an `unsubscribe` notification and drop the local fan-out for
   * this URI. Any active {@link Subscription} iterators terminate.
   *
   * No-op after the client has been shut down.
   */
  async unsubscribe(uri) {
    if (this.isClosed())
      return;
    const queue = this.subscriptions.get(uri);
    if (queue) {
      this.subscriptions.delete(uri);
      queue.close();
    }
    const params = { channel: uri };
    this.notify("unsubscribe", params);
    return Promise.resolve();
  }
  /**
   * Fire a write-ahead `dispatchAction` notification.
   *
   * If `clientSeq` is omitted, the client uses its internal monotonic
   * counter. If supplied, the counter advances to `max(current,
   * clientSeq + 1)` so subsequent auto-assigned sequences remain
   * monotonic.
   *
   * Throws {@link ClientClosedError} after the client has been shut down.
   */
  dispatch(channel, action, clientSeq) {
    this.assertOpen();
    const seq = clientSeq ?? this.nextClientSeq;
    if (clientSeq !== void 0) {
      if (seq + 1 > this.nextClientSeq)
        this.nextClientSeq = seq + 1;
    } else {
      this.nextClientSeq = seq + 1;
    }
    const params = { channel, clientSeq: seq, action };
    this.notify("dispatchAction", params);
    return { clientSeq: seq };
  }
  /**
   * Protocol-level liveness ping. Useful in browsers, which cannot send
   * WebSocket ping frames directly.
   *
   * `ping` is a connection-level command; its channel is always
   * `ahp-root://`.
   */
  async ping() {
    const params = { channel: "ahp-root://" };
    await this.request("ping", params);
  }
  // ─── Resource commands ─────────────────────────────────────────────────────
  //
  // Typed convenience wrappers over the symmetrical `resource*` family. Each
  // targets the root channel (`ahp-root://`), so callers omit `channel`. The
  // reverse direction — a server calling these on the client — is handled via
  // {@link AhpClient.setResourceRequestHandlers}.
  /** Read the content of a resource by URI (`resourceRead`). */
  async resourceRead(params) {
    return this.request("resourceRead", { ...params, channel: "ahp-root://" });
  }
  /** Write content to a file on the receiver's filesystem (`resourceWrite`). */
  async resourceWrite(params) {
    return this.request("resourceWrite", { ...params, channel: "ahp-root://" });
  }
  /** List directory entries at a file URI (`resourceList`). */
  async resourceList(params) {
    return this.request("resourceList", { ...params, channel: "ahp-root://" });
  }
  /** Copy a resource from one URI to another (`resourceCopy`). */
  async resourceCopy(params) {
    return this.request("resourceCopy", { ...params, channel: "ahp-root://" });
  }
  /** Delete a resource at a URI (`resourceDelete`). */
  async resourceDelete(params) {
    return this.request("resourceDelete", { ...params, channel: "ahp-root://" });
  }
  /** Move (rename) a resource from one URI to another (`resourceMove`). */
  async resourceMove(params) {
    return this.request("resourceMove", { ...params, channel: "ahp-root://" });
  }
  /** Resolve a resource — `stat` + `realpath` (`resourceResolve`). */
  async resourceResolve(params) {
    return this.request("resourceResolve", { ...params, channel: "ahp-root://" });
  }
  /** Create a directory with `mkdir -p` semantics (`resourceMkdir`). */
  async resourceMkdir(params) {
    return this.request("resourceMkdir", { ...params, channel: "ahp-root://" });
  }
  /** Request permission to access a resource (`resourceRequest`). */
  async resourceRequest(params) {
    return this.request("resourceRequest", { ...params, channel: "ahp-root://" });
  }
  /**
   * Create a resource watcher (`createResourceWatch`). Returns the
   * `ahp-resource-watch:/<id>` channel URI; {@link AhpClient.subscribe} to it
   * to receive change events, and {@link AhpClient.unsubscribe} to release the
   * watcher.
   */
  async createResourceWatch(params) {
    return this.request("createResourceWatch", {
      ...params,
      channel: "ahp-root://"
    });
  }
  // ─── Completions commands ──────────────────────────────────────────────────
  /**
   * Request inline completion items for a partially-typed input
   * (`completions`), e.g. to power `@`-mention pickers. Unlike the `resource*`
   * wrappers, the caller-supplied `channel` (the chat URI the completion is
   * scoped to) is preserved. Debounce calls to avoid flooding the server on
   * every keystroke.
   */
  async completions(params) {
    return this.request("completions", params);
  }
  /**
   * Query the server for allowed values of a dynamic session config property
   * (`sessionConfigCompletions`). Targets the root channel, so callers omit
   * `channel`.
   */
  async sessionConfigCompletions(params) {
    return this.request("sessionConfigCompletions", {
      ...params,
      channel: "ahp-root://"
    });
  }
  // ─── Lower-level JSON-RPC ──────────────────────────────────────────────────
  /** Send a JSON-RPC request and await its result. */
  async request(method, params) {
    this.assertOpen();
    const id = this.nextRequestId++;
    const msg = {
      jsonrpc: "2.0",
      id,
      method,
      params
    };
    return new Promise((resolve, reject) => {
      const pending = {
        resolve: (value) => resolve(value),
        reject,
        method,
        timer: null
      };
      this.pending.set(id, pending);
      if (this.requestTimeoutMs > 0) {
        pending.timer = setTimeout(() => {
          if (this.pending.delete(id)) {
            reject(new RpcTimeoutError(method, this.requestTimeoutMs));
          }
        }, this.requestTimeoutMs);
      }
      this.sendMessage(msg).catch((err) => {
        if (this.pending.delete(id)) {
          if (pending.timer)
            clearTimeout(pending.timer);
          reject(err);
        }
      });
    });
  }
  /**
   * Send a JSON-RPC notification (fire-and-forget).
   *
   * Throws {@link ClientClosedError} after the client has been shut down.
   * Transport-level send failures surface synchronously via
   * {@link AhpClient.connectionState} (the receive loop also tears down
   * on the next inbound failure).
   */
  notify(method, params) {
    this.assertOpen();
    const msg = {
      jsonrpc: "2.0",
      method,
      params
    };
    this.sendMessage(msg).catch(noop);
  }
  // ─── Internals ─────────────────────────────────────────────────────────────
  isClosed() {
    return this.state.status === "closing" || this.state.status === "closed";
  }
  assertOpen() {
    if (this.isClosed())
      throw new ClientClosedError();
  }
  async sendMessage(msg) {
    try {
      await this.transport.send(msg);
    } catch (err) {
      const te = err instanceof TransportError ? err : new TransportError("io", `transport send failed: ${err.message}`, { cause: err });
      this.tearDown({ type: "transport", error: te });
      throw te;
    }
  }
  setState(next) {
    this.state = next;
    this.stateQueue.publish(next);
  }
  tearDown(reason) {
    if (this.state.status === "closed")
      return;
    this.setState({ status: "closed", reason });
    const failure = reason.type === "shutdown" ? new ClientClosedError() : reason.error;
    for (const [id, pending] of this.pending) {
      if (pending.timer)
        clearTimeout(pending.timer);
      try {
        pending.reject(failure);
      } catch {
      }
      this.pending.delete(id);
    }
    for (const queue of this.subscriptions.values())
      queue.close();
    this.subscriptions.clear();
    this.allEvents.close();
    this.stateQueue.close();
  }
  async driveTransport() {
    try {
      while (this.state.status === "connected") {
        const frame = await this.transport.recv();
        if (frame === null) {
          this.tearDown({ type: "transport", error: new TransportError("closed", "transport closed") });
          return;
        }
        this.handleFrame(frame);
      }
    } catch (err) {
      const te = err instanceof TransportError ? err : new TransportError("io", `transport recv failed: ${err.message}`, { cause: err });
      this.tearDown({ type: "transport", error: te });
    }
  }
  handleFrame(frame) {
    let message;
    try {
      switch (frame.kind) {
        case "parsed":
          message = frame.message;
          break;
        case "text":
          message = decodeMessage(frame.text);
          break;
        case "binary": {
          const text = new TextDecoder("utf-8").decode(frame.data);
          message = decodeMessage(text);
          break;
        }
      }
    } catch (err) {
      console.warn(`AhpClient: malformed inbound frame: ${err.message}`);
      return;
    }
    this.dispatchInbound(message);
  }
  dispatchInbound(message) {
    if ("id" in message && "result" in message) {
      const success = message;
      const pending = this.pending.get(success.id);
      if (pending) {
        this.pending.delete(success.id);
        if (pending.timer)
          clearTimeout(pending.timer);
        pending.resolve(success.result);
      }
      return;
    }
    if ("id" in message && "error" in message) {
      const failure = message;
      const pending = this.pending.get(failure.id);
      if (pending) {
        this.pending.delete(failure.id);
        if (pending.timer)
          clearTimeout(pending.timer);
        pending.reject(new RpcError(failure.error.code, failure.error.message, failure.error.data));
      }
      return;
    }
    if ("id" in message && "method" in message) {
      void this.handleServerRequest(message);
      return;
    }
    if ("method" in message) {
      this.handleNotification(message);
      return;
    }
  }
  async handleServerRequest(req) {
    if (this.serverRequestHandler) {
      try {
        const handler = this.serverRequestHandler;
        const result = await handler(req.method, req.params);
        const response2 = {
          jsonrpc: "2.0",
          id: req.id,
          result
        };
        this.sendMessage(response2).catch(noop);
      } catch (err) {
        const code = err instanceof RpcError ? err.code : JsonRpcErrorCodes.InternalError;
        const message = err instanceof Error ? err.message : String(err);
        const data = err instanceof RpcError ? err.data : void 0;
        const response2 = {
          jsonrpc: "2.0",
          id: req.id,
          error: data !== void 0 ? { code, message, data } : { code, message }
        };
        this.sendMessage(response2).catch(noop);
      }
      return;
    }
    const response = {
      jsonrpc: "2.0",
      id: req.id,
      error: {
        code: JsonRpcErrorCodes.MethodNotFound,
        message: `no handler for server method "${req.method}"`
      }
    };
    this.sendMessage(response).catch(noop);
  }
  handleNotification(n) {
    const params = n.params ?? {};
    const channel = params.channel;
    switch (n.method) {
      case "action": {
        const env = n.params;
        this.fanOut(env.channel, { type: "action", params: env });
        break;
      }
      case "root/sessionAdded": {
        const p = n.params;
        this.fanOut(p.channel, { type: "sessionAdded", params: p });
        break;
      }
      case "root/sessionRemoved": {
        const p = n.params;
        this.fanOut(p.channel, { type: "sessionRemoved", params: p });
        break;
      }
      case "root/sessionSummaryChanged": {
        const p = n.params;
        this.fanOut(p.channel, { type: "sessionSummaryChanged", params: p });
        break;
      }
      case "auth/required": {
        const p = n.params;
        this.fanOut(p.channel, { type: "authRequired", params: p });
        break;
      }
      default:
        void channel;
        break;
    }
  }
  fanOut(channel, event) {
    const queue = this.subscriptions.get(channel);
    if (queue)
      queue.publish(event);
    this.allEvents.publish({ channel, event });
  }
};

// node_modules/@microsoft/agent-host-protocol/dist/types/common/actions.js
var ActionType;
(function(ActionType2) {
  ActionType2["RootAgentsChanged"] = "root/agentsChanged";
  ActionType2["RootActiveSessionsChanged"] = "root/activeSessionsChanged";
  ActionType2["SessionReady"] = "session/ready";
  ActionType2["SessionCreationFailed"] = "session/creationFailed";
  ActionType2["SessionChatAdded"] = "session/chatAdded";
  ActionType2["SessionChatRemoved"] = "session/chatRemoved";
  ActionType2["SessionChatUpdated"] = "session/chatUpdated";
  ActionType2["SessionChatsReordered"] = "session/chatsReordered";
  ActionType2["SessionDefaultChatChanged"] = "session/defaultChatChanged";
  ActionType2["ChatTurnStarted"] = "chat/turnStarted";
  ActionType2["ChatDelta"] = "chat/delta";
  ActionType2["ChatResponsePart"] = "chat/responsePart";
  ActionType2["ChatToolCallStart"] = "chat/toolCallStart";
  ActionType2["ChatToolCallDelta"] = "chat/toolCallDelta";
  ActionType2["ChatToolCallReady"] = "chat/toolCallReady";
  ActionType2["ChatToolCallConfirmed"] = "chat/toolCallConfirmed";
  ActionType2["ChatToolCallComplete"] = "chat/toolCallComplete";
  ActionType2["ChatToolCallResultConfirmed"] = "chat/toolCallResultConfirmed";
  ActionType2["ChatToolCallContentChanged"] = "chat/toolCallContentChanged";
  ActionType2["ChatToolCallAuthRequired"] = "chat/toolCallAuthRequired";
  ActionType2["ChatToolCallAuthResolved"] = "chat/toolCallAuthResolved";
  ActionType2["ChatTurnComplete"] = "chat/turnComplete";
  ActionType2["ChatTurnCancelled"] = "chat/turnCancelled";
  ActionType2["ChatError"] = "chat/error";
  ActionType2["ChatTurnResume"] = "chat/turnResume";
  ActionType2["ChatActivityChanged"] = "chat/activityChanged";
  ActionType2["ChatBackgroundWorkSet"] = "chat/backgroundWorkSet";
  ActionType2["ChatBackgroundWorkRemoved"] = "chat/backgroundWorkRemoved";
  ActionType2["ChatMovableChanged"] = "chat/movableChanged";
  ActionType2["ChatChangesetsChanged"] = "chat/changesetsChanged";
  ActionType2["ChatCanvasesChanged"] = "chat/canvasesChanged";
  ActionType2["CanvasStateChanged"] = "canvas/stateChanged";
  ActionType2["ChatWorkingDirectorySet"] = "chat/workingDirectorySet";
  ActionType2["ChatWorkingDirectoryRemoved"] = "chat/workingDirectoryRemoved";
  ActionType2["SessionTitleChanged"] = "session/titleChanged";
  ActionType2["ChatUsage"] = "chat/usage";
  ActionType2["ChatReasoning"] = "chat/reasoning";
  ActionType2["SessionServerToolsChanged"] = "session/serverToolsChanged";
  ActionType2["SessionActiveClientSet"] = "session/activeClientSet";
  ActionType2["SessionActiveClientRemoved"] = "session/activeClientRemoved";
  ActionType2["SessionWorkingDirectorySet"] = "session/workingDirectorySet";
  ActionType2["SessionWorkingDirectoryRemoved"] = "session/workingDirectoryRemoved";
  ActionType2["SessionWorkingDirectoryReplaced"] = "session/workingDirectoryReplaced";
  ActionType2["SessionInputNeededSet"] = "session/inputNeededSet";
  ActionType2["SessionInputNeededRemoved"] = "session/inputNeededRemoved";
  ActionType2["ChatPendingMessageSet"] = "chat/pendingMessageSet";
  ActionType2["ChatPendingMessageRemoved"] = "chat/pendingMessageRemoved";
  ActionType2["ChatQueuedMessagesReordered"] = "chat/queuedMessagesReordered";
  ActionType2["ChatDraftChanged"] = "chat/draftChanged";
  ActionType2["ChatIsReadChanged"] = "chat/isReadChanged";
  ActionType2["ChatIsArchivedChanged"] = "chat/isArchivedChanged";
  ActionType2["ChatConfigChanged"] = "chat/configChanged";
  ActionType2["ChatMoved"] = "chat/moved";
  ActionType2["ChatInputRequested"] = "chat/inputRequested";
  ActionType2["ChatInputAnswerChanged"] = "chat/inputAnswerChanged";
  ActionType2["ChatInputCompleted"] = "chat/inputCompleted";
  ActionType2["SessionCustomizationsChanged"] = "session/customizationsChanged";
  ActionType2["SessionCustomizationToggled"] = "session/customizationToggled";
  ActionType2["SessionCustomizationUpdated"] = "session/customizationUpdated";
  ActionType2["SessionCustomizationRemoved"] = "session/customizationRemoved";
  ActionType2["SessionMcpServerStateChanged"] = "session/mcpServerStateChanged";
  ActionType2["SessionMcpServerStartRequested"] = "session/mcpServerStartRequested";
  ActionType2["SessionMcpServerStopRequested"] = "session/mcpServerStopRequested";
  ActionType2["SessionMcpServerBackgroundRequested"] = "session/mcpServerBackgroundRequested";
  ActionType2["ChatTruncated"] = "chat/truncated";
  ActionType2["ChatTurnsLoaded"] = "chat/turnsLoaded";
  ActionType2["SessionIsReadChanged"] = "session/isReadChanged";
  ActionType2["SessionIsArchivedChanged"] = "session/isArchivedChanged";
  ActionType2["SessionActivityChanged"] = "session/activityChanged";
  ActionType2["SessionChangesetsChanged"] = "session/changesetsChanged";
  ActionType2["SessionConfigChanged"] = "session/configChanged";
  ActionType2["SessionMetaChanged"] = "session/metaChanged";
  ActionType2["ChangesetStatusChanged"] = "changeset/statusChanged";
  ActionType2["ChangesetFileSet"] = "changeset/fileSet";
  ActionType2["ChangesetFileRemoved"] = "changeset/fileRemoved";
  ActionType2["ChangesetFilesReviewChanged"] = "changeset/filesReviewChanged";
  ActionType2["ChangesetContentChanged"] = "changeset/contentChanged";
  ActionType2["ChangesetOperationsChanged"] = "changeset/operationsChanged";
  ActionType2["ChangesetOperationStatusChanged"] = "changeset/operationStatusChanged";
  ActionType2["ChangesetCleared"] = "changeset/cleared";
  ActionType2["AnnotationsSet"] = "annotations/set";
  ActionType2["AnnotationsUpdated"] = "annotations/updated";
  ActionType2["AnnotationsRemoved"] = "annotations/removed";
  ActionType2["AnnotationsEntrySet"] = "annotations/entrySet";
  ActionType2["AnnotationsEntryRemoved"] = "annotations/entryRemoved";
  ActionType2["RootTerminalsChanged"] = "root/terminalsChanged";
  ActionType2["RootConfigChanged"] = "root/configChanged";
  ActionType2["TerminalData"] = "terminal/data";
  ActionType2["TerminalInput"] = "terminal/input";
  ActionType2["TerminalResized"] = "terminal/resized";
  ActionType2["TerminalClaimed"] = "terminal/claimed";
  ActionType2["TerminalTitleChanged"] = "terminal/titleChanged";
  ActionType2["TerminalCwdChanged"] = "terminal/cwdChanged";
  ActionType2["TerminalExited"] = "terminal/exited";
  ActionType2["TerminalCleared"] = "terminal/cleared";
  ActionType2["TerminalCommandDetectionAvailable"] = "terminal/commandDetectionAvailable";
  ActionType2["TerminalCommandExecuted"] = "terminal/commandExecuted";
  ActionType2["TerminalCommandFinished"] = "terminal/commandFinished";
  ActionType2["ResourceWatchChanged"] = "resourceWatch/changed";
  ActionType2["AutomationCreateRequested"] = "automation/createRequested";
  ActionType2["AutomationUpdateRequested"] = "automation/updateRequested";
  ActionType2["AutomationSet"] = "automation/set";
  ActionType2["AutomationRemoved"] = "automation/removed";
  ActionType2["AutomationRunLifecycleChanged"] = "automationRun/lifecycleChanged";
  ActionType2["AutomationRunSessionSet"] = "automationRun/sessionSet";
  ActionType2["AutomationRunSessionRemoved"] = "automationRun/sessionRemoved";
  ActionType2["AutomationRunPrimarySessionChanged"] = "automationRun/primarySessionChanged";
  ActionType2["AutomationRunCancelRequested"] = "automationRun/cancelRequested";
})(ActionType || (ActionType = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-changeset/state.js
var ChangesetStatus;
(function(ChangesetStatus2) {
  ChangesetStatus2["Computing"] = "computing";
  ChangesetStatus2["Recomputing"] = "recomputing";
  ChangesetStatus2["Ready"] = "ready";
  ChangesetStatus2["Error"] = "error";
})(ChangesetStatus || (ChangesetStatus = {}));
var ChangesetFileStatus;
(function(ChangesetFileStatus2) {
  ChangesetFileStatus2[ChangesetFileStatus2["Editing"] = 1] = "Editing";
})(ChangesetFileStatus || (ChangesetFileStatus = {}));
var ChangesetOperationStatus;
(function(ChangesetOperationStatus2) {
  ChangesetOperationStatus2["Idle"] = "idle";
  ChangesetOperationStatus2["Running"] = "running";
  ChangesetOperationStatus2["Error"] = "error";
  ChangesetOperationStatus2["Disabled"] = "disabled";
})(ChangesetOperationStatus || (ChangesetOperationStatus = {}));
var ChangesetOperationScope;
(function(ChangesetOperationScope2) {
  ChangesetOperationScope2["Changeset"] = "changeset";
  ChangesetOperationScope2["Resource"] = "resource";
  ChangesetOperationScope2["Range"] = "range";
})(ChangesetOperationScope || (ChangesetOperationScope = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/action-origin.generated.js
var IS_CLIENT_DISPATCHABLE = {
  [ActionType.RootAgentsChanged]: false,
  [ActionType.RootActiveSessionsChanged]: false,
  [ActionType.RootTerminalsChanged]: false,
  [ActionType.RootConfigChanged]: true,
  [ActionType.SessionReady]: false,
  [ActionType.SessionCreationFailed]: false,
  [ActionType.SessionChatAdded]: false,
  [ActionType.SessionChatRemoved]: false,
  [ActionType.SessionChatUpdated]: false,
  [ActionType.SessionChatsReordered]: false,
  [ActionType.SessionDefaultChatChanged]: false,
  [ActionType.SessionTitleChanged]: true,
  [ActionType.SessionServerToolsChanged]: false,
  [ActionType.SessionActiveClientSet]: true,
  [ActionType.SessionActiveClientRemoved]: true,
  [ActionType.SessionWorkingDirectorySet]: true,
  [ActionType.SessionWorkingDirectoryRemoved]: true,
  [ActionType.SessionWorkingDirectoryReplaced]: true,
  [ActionType.SessionInputNeededSet]: false,
  [ActionType.SessionInputNeededRemoved]: false,
  [ActionType.SessionCustomizationsChanged]: false,
  [ActionType.SessionCustomizationToggled]: true,
  [ActionType.SessionCustomizationUpdated]: false,
  [ActionType.SessionCustomizationRemoved]: false,
  [ActionType.SessionMcpServerStateChanged]: false,
  [ActionType.SessionMcpServerStartRequested]: true,
  [ActionType.SessionMcpServerStopRequested]: true,
  [ActionType.SessionMcpServerBackgroundRequested]: true,
  [ActionType.SessionIsReadChanged]: true,
  [ActionType.SessionIsArchivedChanged]: true,
  [ActionType.SessionActivityChanged]: false,
  [ActionType.SessionChangesetsChanged]: false,
  [ActionType.SessionConfigChanged]: true,
  [ActionType.SessionMetaChanged]: false,
  [ActionType.ChatTurnStarted]: true,
  [ActionType.ChatDelta]: false,
  [ActionType.ChatResponsePart]: false,
  [ActionType.ChatToolCallStart]: false,
  [ActionType.ChatToolCallDelta]: false,
  [ActionType.ChatToolCallReady]: false,
  [ActionType.ChatToolCallConfirmed]: true,
  [ActionType.ChatToolCallComplete]: true,
  [ActionType.ChatToolCallResultConfirmed]: true,
  [ActionType.ChatToolCallContentChanged]: true,
  [ActionType.ChatToolCallAuthRequired]: false,
  [ActionType.ChatToolCallAuthResolved]: false,
  [ActionType.ChatTurnComplete]: false,
  [ActionType.ChatTurnCancelled]: true,
  [ActionType.ChatError]: false,
  [ActionType.ChatTurnResume]: true,
  [ActionType.ChatActivityChanged]: false,
  [ActionType.ChatBackgroundWorkSet]: false,
  [ActionType.ChatBackgroundWorkRemoved]: false,
  [ActionType.ChatMovableChanged]: false,
  [ActionType.ChatChangesetsChanged]: false,
  [ActionType.ChatCanvasesChanged]: false,
  [ActionType.CanvasStateChanged]: false,
  [ActionType.ChatWorkingDirectorySet]: true,
  [ActionType.ChatWorkingDirectoryRemoved]: true,
  [ActionType.ChatUsage]: false,
  [ActionType.ChatReasoning]: false,
  [ActionType.ChatPendingMessageSet]: true,
  [ActionType.ChatPendingMessageRemoved]: true,
  [ActionType.ChatQueuedMessagesReordered]: true,
  [ActionType.ChatDraftChanged]: true,
  [ActionType.ChatIsReadChanged]: true,
  [ActionType.ChatIsArchivedChanged]: true,
  [ActionType.ChatConfigChanged]: true,
  [ActionType.ChatMoved]: false,
  [ActionType.ChatInputRequested]: false,
  [ActionType.ChatInputAnswerChanged]: true,
  [ActionType.ChatInputCompleted]: true,
  [ActionType.ChatTruncated]: true,
  [ActionType.ChatTurnsLoaded]: false,
  [ActionType.ChangesetStatusChanged]: false,
  [ActionType.ChangesetFileSet]: false,
  [ActionType.ChangesetFileRemoved]: false,
  [ActionType.ChangesetFilesReviewChanged]: true,
  [ActionType.ChangesetContentChanged]: false,
  [ActionType.ChangesetOperationsChanged]: false,
  [ActionType.ChangesetOperationStatusChanged]: false,
  [ActionType.ChangesetCleared]: false,
  [ActionType.AnnotationsSet]: true,
  [ActionType.AnnotationsUpdated]: true,
  [ActionType.AnnotationsRemoved]: true,
  [ActionType.AnnotationsEntrySet]: true,
  [ActionType.AnnotationsEntryRemoved]: true,
  [ActionType.TerminalData]: false,
  [ActionType.TerminalInput]: true,
  [ActionType.TerminalResized]: true,
  [ActionType.TerminalClaimed]: true,
  [ActionType.TerminalTitleChanged]: true,
  [ActionType.TerminalCwdChanged]: false,
  [ActionType.TerminalExited]: false,
  [ActionType.TerminalCleared]: true,
  [ActionType.TerminalCommandDetectionAvailable]: false,
  [ActionType.TerminalCommandExecuted]: false,
  [ActionType.TerminalCommandFinished]: false,
  [ActionType.ResourceWatchChanged]: false,
  [ActionType.AutomationCreateRequested]: true,
  [ActionType.AutomationUpdateRequested]: true,
  [ActionType.AutomationSet]: false,
  [ActionType.AutomationRemoved]: true,
  [ActionType.AutomationRunLifecycleChanged]: false,
  [ActionType.AutomationRunSessionSet]: false,
  [ActionType.AutomationRunSessionRemoved]: false,
  [ActionType.AutomationRunPrimarySessionChanged]: false,
  [ActionType.AutomationRunCancelRequested]: true
};

// node_modules/@microsoft/agent-host-protocol/dist/types/common/reducer-helpers.js
function softAssertNever(value, log) {
  const msg = `Unhandled action type: ${JSON.stringify(value)}`;
  (log ?? console.warn)(msg);
}

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-root/reducer.js
function rootReducer(state, action, log) {
  switch (action.type) {
    case ActionType.RootAgentsChanged:
      return { ...state, agents: action.agents };
    case ActionType.RootActiveSessionsChanged:
      return { ...state, activeSessions: action.activeSessions };
    case ActionType.RootTerminalsChanged:
      return { ...state, terminals: action.terminals };
    case ActionType.RootConfigChanged:
      if (!state.config) {
        return state;
      }
      return {
        ...state,
        config: {
          ...state.config,
          values: action.replace ? { ...action.config } : { ...state.config.values, ...action.config }
        }
      };
    default:
      softAssertNever(action, log);
      return state;
  }
}

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-session/state.js
var SessionLifecycle;
(function(SessionLifecycle2) {
  SessionLifecycle2["Creating"] = "creating";
  SessionLifecycle2["Ready"] = "ready";
  SessionLifecycle2["Failed"] = "failed";
})(SessionLifecycle || (SessionLifecycle = {}));
var SessionStatus;
(function(SessionStatus2) {
  SessionStatus2[SessionStatus2["Idle"] = 1] = "Idle";
  SessionStatus2[SessionStatus2["Error"] = 2] = "Error";
  SessionStatus2[SessionStatus2["InProgress"] = 8] = "InProgress";
  SessionStatus2[SessionStatus2["InputNeeded"] = 24] = "InputNeeded";
  SessionStatus2[SessionStatus2["IsRead"] = 32] = "IsRead";
  SessionStatus2[SessionStatus2["IsArchived"] = 64] = "IsArchived";
})(SessionStatus || (SessionStatus = {}));
var SessionOriginKind;
(function(SessionOriginKind2) {
  SessionOriginKind2["Automation"] = "automation";
})(SessionOriginKind || (SessionOriginKind = {}));
var SessionInputRequestKind;
(function(SessionInputRequestKind2) {
  SessionInputRequestKind2["ChatInput"] = "chatInput";
  SessionInputRequestKind2["ToolConfirmation"] = "toolConfirmation";
  SessionInputRequestKind2["ToolClientExecution"] = "toolClientExecution";
  SessionInputRequestKind2["ToolAuthentication"] = "toolAuthentication";
})(SessionInputRequestKind || (SessionInputRequestKind = {}));
var CustomizationType;
(function(CustomizationType2) {
  CustomizationType2["Plugin"] = "plugin";
  CustomizationType2["Directory"] = "directory";
  CustomizationType2["Agent"] = "agent";
  CustomizationType2["Skill"] = "skill";
  CustomizationType2["Prompt"] = "prompt";
  CustomizationType2["Rule"] = "rule";
  CustomizationType2["Hook"] = "hook";
  CustomizationType2["McpServer"] = "mcpServer";
})(CustomizationType || (CustomizationType = {}));
var CustomizationEnablementKind;
(function(CustomizationEnablementKind2) {
  CustomizationEnablementKind2["Global"] = "global";
  CustomizationEnablementKind2["Workspace"] = "workspace";
  CustomizationEnablementKind2["Session"] = "session";
})(CustomizationEnablementKind || (CustomizationEnablementKind = {}));
var CustomizationLoadStatus;
(function(CustomizationLoadStatus2) {
  CustomizationLoadStatus2["Loading"] = "loading";
  CustomizationLoadStatus2["Loaded"] = "loaded";
  CustomizationLoadStatus2["Degraded"] = "degraded";
  CustomizationLoadStatus2["Error"] = "error";
})(CustomizationLoadStatus || (CustomizationLoadStatus = {}));
var McpServerStatus;
(function(McpServerStatus2) {
  McpServerStatus2["Starting"] = "starting";
  McpServerStatus2["Ready"] = "ready";
  McpServerStatus2["AuthRequired"] = "authRequired";
  McpServerStatus2["Error"] = "error";
  McpServerStatus2["Stopped"] = "stopped";
})(McpServerStatus || (McpServerStatus = {}));
var McpAuthRequiredReason;
(function(McpAuthRequiredReason2) {
  McpAuthRequiredReason2["Required"] = "required";
  McpAuthRequiredReason2["Expired"] = "expired";
  McpAuthRequiredReason2["InsufficientScope"] = "insufficientScope";
})(McpAuthRequiredReason || (McpAuthRequiredReason = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-session/reducer.js
var STATUS_ACTIVITY_MASK = (1 << 5) - 1;
function withStatusFlag(status, flag, set) {
  return set ? status | flag : status & ~flag;
}
function awaitsUser(request) {
  return request.kind !== SessionInputRequestKind.ToolClientExecution;
}
function withInputNeededStatus(status, inputNeeded) {
  if (inputNeeded.some(awaitsUser)) {
    return status & ~STATUS_ACTIVITY_MASK | SessionStatus.InputNeeded;
  }
  return status & ~(SessionStatus.InputNeeded & ~SessionStatus.InProgress);
}
function updateMcpServerCustomization(state, id, update) {
  const list = state.customizations;
  if (!list) {
    return state;
  }
  const topIdx = list.findIndex((c) => c.id === id);
  if (topIdx >= 0) {
    const entry = list[topIdx];
    if (entry.type !== CustomizationType.McpServer) {
      return state;
    }
    const updated2 = list.slice();
    updated2[topIdx] = update(entry);
    return { ...state, customizations: updated2 };
  }
  let changed = false;
  const updated = list.map((container) => {
    if (container.type === CustomizationType.McpServer) {
      return container;
    }
    const children = container.children;
    if (!children) {
      return container;
    }
    const childIdx = children.findIndex((c) => c.id === id);
    if (childIdx < 0) {
      return container;
    }
    const child = children[childIdx];
    if (child.type !== CustomizationType.McpServer) {
      return container;
    }
    changed = true;
    const newChildren = children.slice();
    newChildren[childIdx] = update(child);
    return { ...container, children: newChildren };
  });
  if (!changed) {
    return state;
  }
  return { ...state, customizations: updated };
}
function applyCustomizationEnablement(customization, enablement) {
  switch (customization.type) {
    case CustomizationType.Plugin:
    case CustomizationType.McpServer: {
      if (enablement.length > 0) {
        return { ...customization, enablement: [...enablement] };
      }
      const { enablement: _enablement, ...withoutEnablement } = customization;
      return withoutEnablement;
    }
    default:
      return { ...customization, enabled: enablement[0]?.enabled ?? true };
  }
}
function toggleMcpServerSkill(server, id, enablement) {
  const skills = server.children;
  const skillIdx = skills ? skills.findIndex((c) => c.id === id) : -1;
  if (!skills || skillIdx < 0) {
    return void 0;
  }
  const newSkills = skills.slice();
  newSkills[skillIdx] = { ...skills[skillIdx], enabled: enablement[0]?.enabled ?? true };
  return { ...server, children: newSkills };
}
function toggleContainerChild(container, id, enablement) {
  const children = container.children;
  if (!children) {
    return void 0;
  }
  const childIdx = children.findIndex((c) => c.id === id);
  const newChildren = children.slice();
  if (childIdx >= 0) {
    newChildren[childIdx] = applyCustomizationEnablement(children[childIdx], enablement);
    return { ...container, children: newChildren };
  }
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const toggled = child.type === CustomizationType.McpServer ? toggleMcpServerSkill(child, id, enablement) : void 0;
    if (toggled) {
      newChildren[i] = toggled;
      return { ...container, children: newChildren };
    }
  }
  return void 0;
}
function sessionReducer(state, action, log) {
  switch (action.type) {
    // ── Lifecycle ──────────────────────────────────────────────────────────
    case ActionType.SessionReady:
      return { ...state, lifecycle: SessionLifecycle.Ready };
    case ActionType.SessionCreationFailed:
      return {
        ...state,
        lifecycle: SessionLifecycle.Failed,
        creationError: action.error
      };
    case ActionType.SessionChatAdded: {
      const list = state.chats;
      const idx = list.findIndex((c) => c.resource === action.summary.resource);
      if (idx < 0) {
        return { ...state, chats: [...list, action.summary] };
      }
      const updated = list.slice();
      updated[idx] = action.summary;
      return { ...state, chats: updated };
    }
    case ActionType.SessionChatRemoved: {
      const list = state.chats;
      const idx = list.findIndex((c) => c.resource === action.chat);
      if (idx < 0) {
        return state;
      }
      const updated = list.slice();
      updated.splice(idx, 1);
      const next = { ...state, chats: updated };
      if (state.defaultChat === action.chat) {
        delete next.defaultChat;
      }
      return next;
    }
    case ActionType.SessionChatUpdated: {
      const list = state.chats;
      const idx = list.findIndex((c) => c.resource === action.chat);
      if (idx < 0) {
        return state;
      }
      const { resource: _resource, provider: _provider, ...changes } = action.changes;
      const updated = list.slice();
      updated[idx] = { ...list[idx], ...changes };
      return { ...state, chats: updated };
    }
    case ActionType.SessionChatsReordered: {
      const list = state.chats;
      if (action.chats.length !== list.length || new Set(action.chats).size !== list.length) {
        return state;
      }
      const summaries = new Map(list.map((summary2) => [summary2.resource, summary2]));
      const reordered = [];
      for (const resource of action.chats) {
        const summary2 = summaries.get(resource);
        if (!summary2) {
          return state;
        }
        reordered.push(summary2);
      }
      if (reordered.every((summary2, index) => summary2 === list[index])) {
        return state;
      }
      return { ...state, chats: reordered };
    }
    case ActionType.SessionDefaultChatChanged:
      return { ...state, defaultChat: action.defaultChat };
    // ── Metadata ──────────────────────────────────────────────────────────
    case ActionType.SessionTitleChanged:
      return { ...state, title: action.title };
    case ActionType.SessionIsReadChanged:
      return {
        ...state,
        status: withStatusFlag(state.status, SessionStatus.IsRead, action.isRead)
      };
    case ActionType.SessionIsArchivedChanged:
      return {
        ...state,
        status: withStatusFlag(state.status, SessionStatus.IsArchived, action.isArchived)
      };
    case ActionType.SessionActivityChanged:
      return { ...state, activity: action.activity };
    case ActionType.SessionChangesetsChanged: {
      const { changesets: _omit, ...stateWithoutChangesets } = state;
      return action.changesets ? { ...stateWithoutChangesets, changesets: action.changesets } : stateWithoutChangesets;
    }
    case ActionType.SessionConfigChanged:
      if (!state.config) {
        return state;
      }
      return {
        ...state,
        config: {
          ...state.config,
          values: action.replace ? { ...action.config } : { ...state.config.values, ...action.config }
        }
      };
    case ActionType.SessionMetaChanged:
      return { ...state, _meta: action._meta };
    case ActionType.SessionServerToolsChanged:
      return { ...state, serverTools: action.tools };
    case ActionType.SessionActiveClientSet: {
      const list = state.activeClients;
      const idx = list.findIndex((c) => c.clientId === action.activeClient.clientId);
      if (idx < 0) {
        return { ...state, activeClients: [...list, action.activeClient] };
      }
      const updated = list.slice();
      updated[idx] = action.activeClient;
      return { ...state, activeClients: updated };
    }
    case ActionType.SessionActiveClientRemoved: {
      const list = state.activeClients;
      const idx = list.findIndex((c) => c.clientId === action.clientId);
      if (idx < 0) {
        return state;
      }
      const updated = list.slice();
      updated.splice(idx, 1);
      return { ...state, activeClients: updated };
    }
    // ── Working Directories ─────────────────────────────────────────────
    case ActionType.SessionWorkingDirectorySet: {
      const list = state.workingDirectories ?? [];
      if (list.includes(action.directory)) {
        return state;
      }
      return { ...state, workingDirectories: [...list, action.directory] };
    }
    case ActionType.SessionWorkingDirectoryRemoved: {
      const list = state.workingDirectories;
      if (!list) {
        return state;
      }
      const idx = list.indexOf(action.directory);
      if (idx < 0) {
        return state;
      }
      const updated = list.slice();
      updated.splice(idx, 1);
      return { ...state, workingDirectories: updated };
    }
    case ActionType.SessionWorkingDirectoryReplaced: {
      const list = state.workingDirectories;
      if (!list) {
        return state;
      }
      const idx = list.indexOf(action.directory);
      if (idx < 0) {
        return state;
      }
      const replacementIdx = list.indexOf(action.replacement);
      if (replacementIdx >= 0 && replacementIdx < idx) {
        return {
          ...state,
          workingDirectories: list.filter((_, index) => index !== idx)
        };
      }
      return {
        ...state,
        workingDirectories: list.map((directory, index) => index === idx ? action.replacement : directory).filter((directory, index) => index === idx || directory !== action.replacement)
      };
    }
    // ── Input Needed ────────────────────────────────────────────────────
    case ActionType.SessionInputNeededSet: {
      const list = state.inputNeeded ?? [];
      const idx = list.findIndex((r) => r.id === action.request.id);
      const inputNeeded = idx < 0 ? [...list, action.request] : list.slice();
      if (idx >= 0) {
        inputNeeded[idx] = action.request;
      }
      return { ...state, inputNeeded, status: withInputNeededStatus(state.status, inputNeeded) };
    }
    case ActionType.SessionInputNeededRemoved: {
      const list = state.inputNeeded;
      if (!list) {
        return state;
      }
      const idx = list.findIndex((r) => r.id === action.id);
      if (idx < 0) {
        return state;
      }
      const remaining = list.slice();
      remaining.splice(idx, 1);
      const next = { ...state, status: withInputNeededStatus(state.status, remaining) };
      if (remaining.length > 0) {
        next.inputNeeded = remaining;
      } else {
        delete next.inputNeeded;
      }
      return next;
    }
    // ── Customizations ──────────────────────────────────────────────────
    case ActionType.SessionCustomizationsChanged:
      return { ...state, customizations: action.customizations };
    case ActionType.SessionCustomizationToggled: {
      const list = state.customizations;
      if (!list) {
        return state;
      }
      const topIdx = list.findIndex((c) => c.id === action.id);
      if (topIdx >= 0) {
        const updated = list.slice();
        updated[topIdx] = applyCustomizationEnablement(list[topIdx], action.enablement);
        return { ...state, customizations: updated };
      }
      for (let i = 0; i < list.length; i++) {
        const container = list[i];
        const toggled = container.type === CustomizationType.McpServer ? toggleMcpServerSkill(container, action.id, action.enablement) : toggleContainerChild(container, action.id, action.enablement);
        if (toggled) {
          const updated = list.slice();
          updated[i] = toggled;
          return { ...state, customizations: updated };
        }
      }
      return state;
    }
    case ActionType.SessionCustomizationUpdated: {
      const list = state.customizations ?? [];
      const idx = list.findIndex((c) => c.id === action.customization.id);
      if (idx < 0) {
        return { ...state, customizations: [...list, action.customization] };
      }
      const updated = [...list];
      updated[idx] = action.customization;
      return { ...state, customizations: updated };
    }
    case ActionType.SessionCustomizationRemoved: {
      const list = state.customizations;
      if (!list) {
        return state;
      }
      const topIdx = list.findIndex((c) => c.id === action.id);
      if (topIdx >= 0) {
        const updated2 = list.slice();
        updated2.splice(topIdx, 1);
        return { ...state, customizations: updated2 };
      }
      let changed = false;
      const updated = list.map((container) => {
        if (container.type === CustomizationType.McpServer) {
          return container;
        }
        const children = container.children;
        if (!children) {
          return container;
        }
        const childIdx = children.findIndex((c) => c.id === action.id);
        if (childIdx < 0) {
          return container;
        }
        changed = true;
        const newChildren = children.slice();
        newChildren.splice(childIdx, 1);
        return { ...container, children: newChildren };
      });
      if (!changed) {
        return state;
      }
      return { ...state, customizations: updated };
    }
    case ActionType.SessionMcpServerStateChanged: {
      return updateMcpServerCustomization(state, action.id, (entry) => ({
        ...entry,
        state: action.state,
        channel: action.channel
      }));
    }
    case ActionType.SessionMcpServerStartRequested: {
      return updateMcpServerCustomization(state, action.id, (entry) => ({
        ...entry,
        state: { kind: McpServerStatus.Starting },
        channel: void 0
      }));
    }
    case ActionType.SessionMcpServerBackgroundRequested: {
      return updateMcpServerCustomization(state, action.id, (entry) => entry.state.kind === McpServerStatus.Starting && entry.state.blocking ? { ...entry, state: { ...entry.state, blocking: false } } : entry);
    }
    case ActionType.SessionMcpServerStopRequested: {
      return updateMcpServerCustomization(state, action.id, (entry) => ({
        ...entry,
        state: { kind: McpServerStatus.Stopped },
        channel: void 0
      }));
    }
    default:
      softAssertNever(action, log);
      return state;
  }
}

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-terminal/state.js
var TerminalLifecycleStatus;
(function(TerminalLifecycleStatus2) {
  TerminalLifecycleStatus2["Running"] = "running";
  TerminalLifecycleStatus2["Exited"] = "exited";
})(TerminalLifecycleStatus || (TerminalLifecycleStatus = {}));
var TerminalClaimKind;
(function(TerminalClaimKind2) {
  TerminalClaimKind2["Client"] = "client";
  TerminalClaimKind2["Session"] = "session";
})(TerminalClaimKind || (TerminalClaimKind = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/common/state.js
var ChannelRecoveryKind;
(function(ChannelRecoveryKind2) {
  ChannelRecoveryKind2["Snapshot"] = "snapshot";
  ChannelRecoveryKind2["Replay"] = "replay";
  ChannelRecoveryKind2["Live"] = "live";
})(ChannelRecoveryKind || (ChannelRecoveryKind = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-root/state.js
var PolicyState;
(function(PolicyState2) {
  PolicyState2["Enabled"] = "enabled";
  PolicyState2["Disabled"] = "disabled";
  PolicyState2["Unconfigured"] = "unconfigured";
})(PolicyState || (PolicyState = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-chat/state.js
var BackgroundWorkKind;
(function(BackgroundWorkKind2) {
  BackgroundWorkKind2["Shell"] = "shell";
  BackgroundWorkKind2["Subagent"] = "subagent";
})(BackgroundWorkKind || (BackgroundWorkKind = {}));
var ChatOriginKind;
(function(ChatOriginKind2) {
  ChatOriginKind2["User"] = "user";
  ChatOriginKind2["Fork"] = "fork";
  ChatOriginKind2["SideChat"] = "sideChat";
  ChatOriginKind2["Tool"] = "tool";
})(ChatOriginKind || (ChatOriginKind = {}));
var ChatInteractivity;
(function(ChatInteractivity2) {
  ChatInteractivity2["Full"] = "full";
  ChatInteractivity2["ReadOnly"] = "read-only";
  ChatInteractivity2["Hidden"] = "hidden";
})(ChatInteractivity || (ChatInteractivity = {}));
var PendingMessageKind;
(function(PendingMessageKind2) {
  PendingMessageKind2["Steering"] = "steering";
  PendingMessageKind2["Queued"] = "queued";
})(PendingMessageKind || (PendingMessageKind = {}));
var ChatInputResponseKind;
(function(ChatInputResponseKind2) {
  ChatInputResponseKind2["Accept"] = "accept";
  ChatInputResponseKind2["Decline"] = "decline";
  ChatInputResponseKind2["Cancel"] = "cancel";
})(ChatInputResponseKind || (ChatInputResponseKind = {}));
var ChatInputQuestionKind;
(function(ChatInputQuestionKind2) {
  ChatInputQuestionKind2["Text"] = "text";
  ChatInputQuestionKind2["Number"] = "number";
  ChatInputQuestionKind2["Integer"] = "integer";
  ChatInputQuestionKind2["Boolean"] = "boolean";
  ChatInputQuestionKind2["SingleSelect"] = "single-select";
  ChatInputQuestionKind2["MultiSelect"] = "multi-select";
})(ChatInputQuestionKind || (ChatInputQuestionKind = {}));
var ChatInputAnswerValueKind;
(function(ChatInputAnswerValueKind2) {
  ChatInputAnswerValueKind2["Text"] = "text";
  ChatInputAnswerValueKind2["Number"] = "number";
  ChatInputAnswerValueKind2["Boolean"] = "boolean";
  ChatInputAnswerValueKind2["Selected"] = "selected";
  ChatInputAnswerValueKind2["SelectedMany"] = "selected-many";
})(ChatInputAnswerValueKind || (ChatInputAnswerValueKind = {}));
var ChatInputAnswerState;
(function(ChatInputAnswerState2) {
  ChatInputAnswerState2["Draft"] = "draft";
  ChatInputAnswerState2["Submitted"] = "submitted";
  ChatInputAnswerState2["Skipped"] = "skipped";
})(ChatInputAnswerState || (ChatInputAnswerState = {}));
var TurnState;
(function(TurnState2) {
  TurnState2["Complete"] = "complete";
  TurnState2["Cancelled"] = "cancelled";
  TurnState2["Error"] = "error";
})(TurnState || (TurnState = {}));
var MessageAttachmentKind;
(function(MessageAttachmentKind2) {
  MessageAttachmentKind2["Simple"] = "simple";
  MessageAttachmentKind2["EmbeddedResource"] = "embeddedResource";
  MessageAttachmentKind2["Resource"] = "resource";
  MessageAttachmentKind2["Annotations"] = "annotations";
  MessageAttachmentKind2["Chat"] = "chat";
})(MessageAttachmentKind || (MessageAttachmentKind = {}));
var MessageKind;
(function(MessageKind2) {
  MessageKind2["User"] = "user";
  MessageKind2["Agent"] = "agent";
  MessageKind2["Tool"] = "tool";
  MessageKind2["Automation"] = "automation";
  MessageKind2["SystemNotification"] = "systemNotification";
})(MessageKind || (MessageKind = {}));
var ResponsePartKind;
(function(ResponsePartKind2) {
  ResponsePartKind2["Markdown"] = "markdown";
  ResponsePartKind2["ContentRef"] = "contentRef";
  ResponsePartKind2["ToolCall"] = "toolCall";
  ResponsePartKind2["Reasoning"] = "reasoning";
  ResponsePartKind2["SystemNotification"] = "systemNotification";
  ResponsePartKind2["InputRequest"] = "inputRequest";
  ResponsePartKind2["Error"] = "error";
})(ResponsePartKind || (ResponsePartKind = {}));
var ToolCallStatus;
(function(ToolCallStatus2) {
  ToolCallStatus2["Streaming"] = "streaming";
  ToolCallStatus2["PendingConfirmation"] = "pending-confirmation";
  ToolCallStatus2["Running"] = "running";
  ToolCallStatus2["AuthRequired"] = "auth-required";
  ToolCallStatus2["PendingResultConfirmation"] = "pending-result-confirmation";
  ToolCallStatus2["Completed"] = "completed";
  ToolCallStatus2["Cancelled"] = "cancelled";
})(ToolCallStatus || (ToolCallStatus = {}));
var ToolCallConfirmationReason;
(function(ToolCallConfirmationReason2) {
  ToolCallConfirmationReason2["NotNeeded"] = "not-needed";
  ToolCallConfirmationReason2["UserAction"] = "user-action";
  ToolCallConfirmationReason2["Setting"] = "setting";
})(ToolCallConfirmationReason || (ToolCallConfirmationReason = {}));
var ToolCallRiskAssessmentKind;
(function(ToolCallRiskAssessmentKind2) {
  ToolCallRiskAssessmentKind2["Judge"] = "judge";
})(ToolCallRiskAssessmentKind || (ToolCallRiskAssessmentKind = {}));
var ToolCallRiskAssessmentStatus;
(function(ToolCallRiskAssessmentStatus2) {
  ToolCallRiskAssessmentStatus2["Loading"] = "loading";
  ToolCallRiskAssessmentStatus2["Complete"] = "complete";
})(ToolCallRiskAssessmentStatus || (ToolCallRiskAssessmentStatus = {}));
var ToolCallCancellationReason;
(function(ToolCallCancellationReason2) {
  ToolCallCancellationReason2["Denied"] = "denied";
  ToolCallCancellationReason2["Skipped"] = "skipped";
  ToolCallCancellationReason2["ResultDenied"] = "result-denied";
})(ToolCallCancellationReason || (ToolCallCancellationReason = {}));
var ConfirmationOptionKind;
(function(ConfirmationOptionKind2) {
  ConfirmationOptionKind2["Approve"] = "approve";
  ConfirmationOptionKind2["Deny"] = "deny";
})(ConfirmationOptionKind || (ConfirmationOptionKind = {}));
var ToolCallContributorKind;
(function(ToolCallContributorKind2) {
  ToolCallContributorKind2["Client"] = "client";
  ToolCallContributorKind2["MCP"] = "mcp";
})(ToolCallContributorKind || (ToolCallContributorKind = {}));
var ToolResultContentType;
(function(ToolResultContentType2) {
  ToolResultContentType2["Text"] = "text";
  ToolResultContentType2["EmbeddedResource"] = "embeddedResource";
  ToolResultContentType2["Resource"] = "resource";
  ToolResultContentType2["FileEdit"] = "fileEdit";
  ToolResultContentType2["Terminal"] = "terminal";
  ToolResultContentType2["Subagent"] = "subagent";
})(ToolResultContentType || (ToolResultContentType = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-resource-watch/state.js
var ResourceChangeType;
(function(ResourceChangeType2) {
  ResourceChangeType2["Added"] = "added";
  ResourceChangeType2["Updated"] = "updated";
  ResourceChangeType2["Deleted"] = "deleted";
})(ResourceChangeType || (ResourceChangeType = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-automation/state.js
var AutomationOperation;
(function(AutomationOperation2) {
  AutomationOperation2["Update"] = "update";
  AutomationOperation2["Remove"] = "remove";
  AutomationOperation2["Run"] = "run";
})(AutomationOperation || (AutomationOperation = {}));
var AutomationMisfirePolicy;
(function(AutomationMisfirePolicy2) {
  AutomationMisfirePolicy2["Skip"] = "skip";
  AutomationMisfirePolicy2["RunOnce"] = "runOnce";
})(AutomationMisfirePolicy || (AutomationMisfirePolicy = {}));
var AutomationTriggerKind;
(function(AutomationTriggerKind2) {
  AutomationTriggerKind2["Schedule"] = "schedule";
  AutomationTriggerKind2["Event"] = "event";
})(AutomationTriggerKind || (AutomationTriggerKind = {}));
var AutomationDisableConditionKind;
(function(AutomationDisableConditionKind2) {
  AutomationDisableConditionKind2["AfterRuns"] = "afterRuns";
  AutomationDisableConditionKind2["AfterDate"] = "afterDate";
})(AutomationDisableConditionKind || (AutomationDisableConditionKind = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-automation-run/state.js
var AutomationRunStatus;
(function(AutomationRunStatus2) {
  AutomationRunStatus2["Pending"] = "pending";
  AutomationRunStatus2["Running"] = "running";
  AutomationRunStatus2["Completed"] = "completed";
  AutomationRunStatus2["Failed"] = "failed";
  AutomationRunStatus2["Cancelled"] = "cancelled";
})(AutomationRunStatus || (AutomationRunStatus = {}));
var AutomationRunOriginKind;
(function(AutomationRunOriginKind2) {
  AutomationRunOriginKind2["Manual"] = "manual";
  AutomationRunOriginKind2["Trigger"] = "trigger";
})(AutomationRunOriginKind || (AutomationRunOriginKind = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/window-exempt.generated.js
var WINDOW_EXEMPT_METHODS = [
  "channel/credit",
  "tcp/reset",
  "unsubscribe"
];
var windowExemptMethods = new Set(WINDOW_EXEMPT_METHODS);

// node_modules/@microsoft/agent-host-protocol/dist/types/common/commands.js
var PathStyle;
(function(PathStyle2) {
  PathStyle2["Posix"] = "posix";
  PathStyle2["Windows"] = "windows";
})(PathStyle || (PathStyle = {}));
var ReconnectResultType;
(function(ReconnectResultType2) {
  ReconnectResultType2["Replay"] = "replay";
  ReconnectResultType2["Snapshot"] = "snapshot";
})(ReconnectResultType || (ReconnectResultType = {}));
var ContentEncoding;
(function(ContentEncoding2) {
  ContentEncoding2["Base64"] = "base64";
  ContentEncoding2["Utf8"] = "utf-8";
})(ContentEncoding || (ContentEncoding = {}));
var ResourceWriteMode;
(function(ResourceWriteMode2) {
  ResourceWriteMode2["Truncate"] = "truncate";
  ResourceWriteMode2["Append"] = "append";
  ResourceWriteMode2["Insert"] = "insert";
})(ResourceWriteMode || (ResourceWriteMode = {}));
var ResourceType;
(function(ResourceType2) {
  ResourceType2["File"] = "file";
  ResourceType2["Directory"] = "directory";
  ResourceType2["Symlink"] = "symlink";
})(ResourceType || (ResourceType = {}));
var AuthenticateTargetKind;
(function(AuthenticateTargetKind2) {
  AuthenticateTargetKind2["McpServer"] = "mcpServer";
})(AuthenticateTargetKind || (AuthenticateTargetKind = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-session/commands.js
var CompletionItemKind;
(function(CompletionItemKind2) {
  CompletionItemKind2["UserMessage"] = "userMessage";
})(CompletionItemKind || (CompletionItemKind = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-chat/commands.js
var ChatSourceKind;
(function(ChatSourceKind2) {
  ChatSourceKind2["Fork"] = "fork";
  ChatSourceKind2["SideChat"] = "sideChat";
})(ChatSourceKind || (ChatSourceKind = {}));
var ChatMoveDestinationKind;
(function(ChatMoveDestinationKind2) {
  ChatMoveDestinationKind2["Session"] = "session";
  ChatMoveDestinationKind2["NewSession"] = "newSession";
})(ChatMoveDestinationKind || (ChatMoveDestinationKind = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-changeset/commands.js
var ChangesetOperationTargetKind;
(function(ChangesetOperationTargetKind2) {
  ChangesetOperationTargetKind2["Resource"] = "resource";
  ChangesetOperationTargetKind2["Range"] = "range";
})(ChangesetOperationTargetKind || (ChangesetOperationTargetKind = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/common/notifications.js
var AuthRequiredReason;
(function(AuthRequiredReason2) {
  AuthRequiredReason2["Required"] = "required";
  AuthRequiredReason2["Expired"] = "expired";
})(AuthRequiredReason || (AuthRequiredReason = {}));

// node_modules/@microsoft/agent-host-protocol/dist/types/version/registry.js
var SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  "1.0.0",
  "0.9.0"
]);
var ACTION_INTRODUCED_IN = {
  [ActionType.RootAgentsChanged]: "0.1.0",
  [ActionType.RootActiveSessionsChanged]: "0.1.0",
  [ActionType.SessionReady]: "0.1.0",
  [ActionType.SessionCreationFailed]: "0.1.0",
  [ActionType.SessionChatAdded]: "0.4.0",
  [ActionType.SessionChatRemoved]: "0.4.0",
  [ActionType.SessionChatUpdated]: "0.4.0",
  [ActionType.SessionChatsReordered]: "0.9.0",
  [ActionType.SessionDefaultChatChanged]: "0.4.0",
  [ActionType.SessionTitleChanged]: "0.1.0",
  [ActionType.SessionServerToolsChanged]: "0.1.0",
  [ActionType.SessionActiveClientSet]: "0.5.0",
  [ActionType.SessionActiveClientRemoved]: "0.5.0",
  [ActionType.SessionWorkingDirectorySet]: "0.7.0",
  [ActionType.SessionWorkingDirectoryRemoved]: "0.7.0",
  [ActionType.SessionWorkingDirectoryReplaced]: "0.8.0",
  [ActionType.SessionInputNeededSet]: "0.5.1",
  [ActionType.SessionInputNeededRemoved]: "0.5.1",
  [ActionType.SessionCustomizationsChanged]: "0.1.0",
  [ActionType.SessionCustomizationToggled]: "0.1.0",
  [ActionType.SessionCustomizationUpdated]: "0.1.0",
  [ActionType.SessionCustomizationRemoved]: "0.2.0",
  [ActionType.SessionMcpServerStateChanged]: "0.3.0",
  [ActionType.SessionMcpServerStartRequested]: "0.5.2",
  [ActionType.SessionMcpServerStopRequested]: "0.5.2",
  [ActionType.SessionMcpServerBackgroundRequested]: "0.9.0",
  [ActionType.SessionIsReadChanged]: "0.1.0",
  [ActionType.SessionIsArchivedChanged]: "0.1.0",
  [ActionType.SessionActivityChanged]: "0.1.0",
  [ActionType.SessionChangesetsChanged]: "0.2.0",
  [ActionType.SessionConfigChanged]: "0.1.0",
  [ActionType.SessionMetaChanged]: "0.1.0",
  [ActionType.ChatTurnStarted]: "0.4.0",
  [ActionType.ChatDelta]: "0.4.0",
  [ActionType.ChatResponsePart]: "0.4.0",
  [ActionType.ChatToolCallStart]: "0.4.0",
  [ActionType.ChatToolCallDelta]: "0.4.0",
  [ActionType.ChatToolCallReady]: "0.4.0",
  [ActionType.ChatToolCallConfirmed]: "0.4.0",
  [ActionType.ChatToolCallComplete]: "0.4.0",
  [ActionType.ChatToolCallResultConfirmed]: "0.4.0",
  [ActionType.ChatToolCallContentChanged]: "0.4.0",
  [ActionType.ChatToolCallAuthRequired]: "0.6.0",
  [ActionType.ChatToolCallAuthResolved]: "0.6.0",
  [ActionType.ChatTurnComplete]: "0.4.0",
  [ActionType.ChatTurnCancelled]: "0.4.0",
  [ActionType.ChatError]: "0.4.0",
  [ActionType.ChatTurnResume]: "0.9.0",
  [ActionType.ChatActivityChanged]: "0.5.0",
  [ActionType.ChatBackgroundWorkSet]: "0.9.0",
  [ActionType.ChatBackgroundWorkRemoved]: "0.9.0",
  [ActionType.ChatMovableChanged]: "0.9.0",
  [ActionType.ChatChangesetsChanged]: "0.9.0",
  [ActionType.ChatCanvasesChanged]: "0.10.0",
  [ActionType.CanvasStateChanged]: "0.10.0",
  [ActionType.ChatWorkingDirectorySet]: "0.7.0",
  [ActionType.ChatWorkingDirectoryRemoved]: "0.7.0",
  [ActionType.ChatUsage]: "0.4.0",
  [ActionType.ChatReasoning]: "0.4.0",
  [ActionType.ChatPendingMessageSet]: "0.4.0",
  [ActionType.ChatPendingMessageRemoved]: "0.4.0",
  [ActionType.ChatQueuedMessagesReordered]: "0.4.0",
  [ActionType.ChatDraftChanged]: "0.5.0",
  [ActionType.ChatIsReadChanged]: "0.9.0",
  [ActionType.ChatIsArchivedChanged]: "0.9.0",
  [ActionType.ChatConfigChanged]: "1.1.0",
  [ActionType.ChatMoved]: "1.1.0",
  [ActionType.ChatInputRequested]: "0.4.0",
  [ActionType.ChatInputAnswerChanged]: "0.4.0",
  [ActionType.ChatInputCompleted]: "0.4.0",
  [ActionType.ChatTruncated]: "0.4.0",
  [ActionType.ChatTurnsLoaded]: "0.5.1",
  [ActionType.ChangesetStatusChanged]: "0.2.0",
  [ActionType.ChangesetFileSet]: "0.2.0",
  [ActionType.ChangesetFileRemoved]: "0.2.0",
  [ActionType.ChangesetFilesReviewChanged]: "0.6.0",
  [ActionType.ChangesetContentChanged]: "0.4.0",
  [ActionType.ChangesetOperationsChanged]: "0.2.0",
  [ActionType.ChangesetOperationStatusChanged]: "0.3.0",
  [ActionType.ChangesetCleared]: "0.2.0",
  [ActionType.AnnotationsSet]: "0.4.0",
  [ActionType.AnnotationsUpdated]: "0.4.0",
  [ActionType.AnnotationsRemoved]: "0.4.0",
  [ActionType.AnnotationsEntrySet]: "0.4.0",
  [ActionType.AnnotationsEntryRemoved]: "0.4.0",
  [ActionType.RootTerminalsChanged]: "0.1.0",
  [ActionType.RootConfigChanged]: "0.1.0",
  [ActionType.TerminalData]: "0.1.0",
  [ActionType.TerminalInput]: "0.1.0",
  [ActionType.TerminalResized]: "0.1.0",
  [ActionType.TerminalClaimed]: "0.1.0",
  [ActionType.TerminalTitleChanged]: "0.1.0",
  [ActionType.TerminalCwdChanged]: "0.1.0",
  [ActionType.TerminalExited]: "0.1.0",
  [ActionType.TerminalCleared]: "0.1.0",
  [ActionType.TerminalCommandDetectionAvailable]: "0.1.0",
  [ActionType.TerminalCommandExecuted]: "0.1.0",
  [ActionType.TerminalCommandFinished]: "0.1.0",
  [ActionType.ResourceWatchChanged]: "0.2.0",
  [ActionType.AutomationCreateRequested]: "0.8.0",
  [ActionType.AutomationUpdateRequested]: "0.8.0",
  [ActionType.AutomationSet]: "0.8.0",
  [ActionType.AutomationRemoved]: "0.8.0",
  [ActionType.AutomationRunLifecycleChanged]: "0.8.0",
  [ActionType.AutomationRunSessionSet]: "0.8.0",
  [ActionType.AutomationRunSessionRemoved]: "0.8.0",
  [ActionType.AutomationRunPrimarySessionChanged]: "0.8.0",
  [ActionType.AutomationRunCancelRequested]: "0.8.0"
};

// node_modules/@microsoft/agent-host-protocol/dist/types/common/timestamps.js
function addMillisecondsToTimestamp(timestamp, duration) {
  return new Date(Date.parse(timestamp) + duration).toISOString();
}

// node_modules/@microsoft/agent-host-protocol/dist/types/channels-chat/reducer.js
function tcBase(tc) {
  return {
    toolCallId: tc.toolCallId,
    toolName: tc.toolName,
    displayName: tc.displayName,
    intention: tc.intention,
    contributor: tc.contributor,
    _meta: tc._meta
  };
}
function tcBaseWithMeta(tc, meta) {
  return {
    ...tcBase(tc),
    _meta: meta ?? tc._meta
  };
}
function refineToolCallContributor(current, next, log) {
  if (!next) {
    return current;
  }
  if (current?.kind === ToolCallContributorKind.Client) {
    if (next.kind === ToolCallContributorKind.Client && next.clientId === current.clientId) {
      return next;
    }
    log?.(`Ignoring contributor change for client tool call from '${current.clientId}'`);
    return current;
  }
  if (next.kind === ToolCallContributorKind.Client) {
    log?.(`Ignoring late client contributor '${next.clientId}' because client execution ownership must be established at tool call start`);
    return current;
  }
  return next;
}
function resolveSelectedOption(options, id) {
  if (!id || !options) {
    return void 0;
  }
  return options.find((o) => o.id === id);
}
function hasBlockingToolCall(state) {
  if (!state.activeTurn) {
    return false;
  }
  return state.activeTurn.responseParts.some((part) => part.kind === ResponsePartKind.ToolCall && (part.toolCall.status === ToolCallStatus.PendingConfirmation || part.toolCall.status === ToolCallStatus.PendingResultConfirmation || part.toolCall.status === ToolCallStatus.AuthRequired));
}
function hasOpenInputRequest(state) {
  return state.activeTurn?.responseParts.some((part) => part.kind === ResponsePartKind.InputRequest && part.response === void 0) ?? false;
}
function findOpenInputRequestPart(responseParts, requestId) {
  const index = responseParts.findIndex((part2) => part2.kind === ResponsePartKind.InputRequest && part2.response === void 0 && part2.request.id === requestId);
  if (index < 0) {
    return void 0;
  }
  const part = responseParts[index];
  return part.kind === ResponsePartKind.InputRequest ? { index, part } : void 0;
}
function hasResumableError(turn) {
  const part = turn.responseParts[turn.responseParts.length - 1];
  return part?.kind === ResponsePartKind.Error && part.resumable === true;
}
function isErrorResponsePart(part) {
  return part.kind === ResponsePartKind.Error;
}
var STATUS_ACTIVITY_MASK2 = (1 << 5) - 1;
function withStatusFlag2(status, flag, set) {
  return set ? status | flag : status & ~flag;
}
function summaryStatus(state, terminalStatus) {
  let activity;
  if (terminalStatus) {
    activity = terminalStatus;
  } else if (hasOpenInputRequest(state) || hasBlockingToolCall(state)) {
    activity = SessionStatus.InputNeeded;
  } else if (state.activeTurn) {
    activity = SessionStatus.InProgress;
  } else {
    activity = SessionStatus.Idle;
  }
  return state.status & ~STATUS_ACTIVITY_MASK2 | activity;
}
function refreshSummaryStatus(state) {
  const status = summaryStatus(state);
  if (status === state.status) {
    return state;
  }
  return { ...state, status };
}
function endTurn(state, turnId, turnState, duration, terminalStatus, errorPart) {
  if (!state.activeTurn || state.activeTurn.id !== turnId) {
    return state;
  }
  const active = state.activeTurn;
  const responseParts = active.responseParts.map((part) => {
    if (part.kind !== ResponsePartKind.ToolCall) {
      return part;
    }
    const tc = part.toolCall;
    if (tc.status === ToolCallStatus.Completed || tc.status === ToolCallStatus.Cancelled) {
      return part;
    }
    return {
      kind: ResponsePartKind.ToolCall,
      toolCall: {
        status: ToolCallStatus.Cancelled,
        ...tcBase(tc),
        invocationMessage: tc.status === ToolCallStatus.Streaming ? tc.invocationMessage ?? "" : tc.invocationMessage,
        toolInput: tc.status === ToolCallStatus.Streaming ? void 0 : tc.toolInput,
        reason: ToolCallCancellationReason.Skipped
      }
    };
  });
  if (errorPart) {
    responseParts.push(errorPart);
  }
  const turn = {
    id: active.id,
    startedAt: active.startedAt,
    // Defensive clamp: the duration is producer-supplied and opaque to this
    // reducer, but a negative value would be nonsensical to display.
    duration: Math.max(0, duration),
    message: active.message,
    responseParts,
    usage: active.usage,
    state: turnState
  };
  const next = {
    ...state,
    turns: [...state.turns, turn],
    activeTurn: void 0,
    modifiedAt: addMillisecondsToTimestamp(active.startedAt, turn.duration ?? 0)
  };
  return {
    ...next,
    status: summaryStatus(next, terminalStatus)
  };
}
function upsertInputRequestPart(state, request) {
  const activeTurn = state.activeTurn;
  if (!activeTurn) {
    return state;
  }
  const existing = findOpenInputRequestPart(activeTurn.responseParts, request.id);
  const responseParts = [...activeTurn.responseParts];
  const part = {
    kind: ResponsePartKind.InputRequest,
    request
  };
  if (existing) {
    part.request = {
      ...request,
      answers: request.answers ?? existing.part.request.answers
    };
    responseParts[existing.index] = part;
  } else {
    responseParts.push(part);
  }
  const next = {
    ...state,
    activeTurn: {
      ...activeTurn,
      responseParts
    }
  };
  return { ...next, status: withStatusFlag2(summaryStatus(next), SessionStatus.IsRead, false) };
}
function updateToolCallInParts(state, turnId, toolCallId, updater) {
  const activeTurn = state.activeTurn;
  if (!activeTurn || activeTurn.id !== turnId) {
    return state;
  }
  let found = false;
  const responseParts = activeTurn.responseParts.map((part) => {
    if (part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === toolCallId) {
      const updated = updater(part.toolCall);
      if (updated === part.toolCall) {
        return part;
      }
      found = true;
      return { ...part, toolCall: updated };
    }
    return part;
  });
  if (!found) {
    return state;
  }
  return {
    ...state,
    activeTurn: { ...activeTurn, responseParts }
  };
}
function updateResponsePart(state, turnId, partId, updater) {
  const activeTurn = state.activeTurn;
  if (!activeTurn || activeTurn.id !== turnId) {
    return state;
  }
  let found = false;
  const responseParts = activeTurn.responseParts.map((part) => {
    if (!found) {
      const id = part.kind === ResponsePartKind.ToolCall ? part.toolCall.toolCallId : "id" in part ? part.id : void 0;
      if (id === partId) {
        found = true;
        return updater(part);
      }
    }
    return part;
  });
  if (!found) {
    return state;
  }
  return {
    ...state,
    activeTurn: { ...activeTurn, responseParts }
  };
}
function chatReducer(state, action, log) {
  switch (action.type) {
    // ── Turn Lifecycle ────────────────────────────────────────────────────
    case ActionType.ChatTurnStarted: {
      let next = {
        ...state,
        activeTurn: {
          id: action.turnId,
          startedAt: action.startedAt,
          message: action.message,
          responseParts: [],
          usage: void 0
        }
      };
      next = {
        ...next,
        status: withStatusFlag2(summaryStatus(next), SessionStatus.IsRead, false),
        modifiedAt: action.startedAt
      };
      if (action.queuedMessageId !== void 0) {
        if (next.steeringMessage?.id === action.queuedMessageId) {
          next = { ...next, steeringMessage: void 0 };
        }
        if (next.queuedMessages) {
          const filtered = next.queuedMessages.filter((m) => m.id !== action.queuedMessageId);
          next = { ...next, queuedMessages: filtered.length > 0 ? filtered : void 0 };
        }
      }
      return next;
    }
    case ActionType.ChatDelta:
      return updateResponsePart(state, action.turnId, action.partId, (part) => {
        if (part.kind === ResponsePartKind.Markdown) {
          return { ...part, content: part.content + action.content };
        }
        return part;
      });
    case ActionType.ChatResponsePart:
      if (!state.activeTurn || state.activeTurn.id !== action.turnId) {
        return state;
      }
      if (isErrorResponsePart(action.part)) {
        return state;
      }
      return {
        ...state,
        activeTurn: {
          ...state.activeTurn,
          responseParts: [...state.activeTurn.responseParts, action.part]
        }
      };
    case ActionType.ChatTurnComplete:
      return endTurn(state, action.turnId, TurnState.Complete, action.duration);
    case ActionType.ChatTurnCancelled:
      return endTurn(state, action.turnId, TurnState.Cancelled, action.duration);
    case ActionType.ChatError:
      return endTurn(state, action.turnId, TurnState.Error, action.duration, SessionStatus.Error, action.part);
    case ActionType.ChatTurnResume: {
      if (state.activeTurn) {
        return state;
      }
      const turnIndex = state.turns.length - 1;
      const turn = state.turns[turnIndex];
      if (!turn || turn.id !== action.turnId || turn.state !== TurnState.Error || !hasResumableError(turn)) {
        return state;
      }
      const turns = state.turns.slice();
      turns.splice(turnIndex, 1);
      const next = {
        ...state,
        turns,
        activeTurn: {
          id: turn.id,
          startedAt: turn.startedAt ?? state.modifiedAt,
          message: turn.message,
          responseParts: turn.responseParts,
          usage: turn.usage
        }
      };
      return {
        ...next,
        status: withStatusFlag2(summaryStatus(next), SessionStatus.IsRead, false)
      };
    }
    case ActionType.ChatActivityChanged:
      return { ...state, activity: action.activity };
    case ActionType.ChatBackgroundWorkSet: {
      const list = state.backgroundWork ?? [];
      const idx = list.findIndex((work) => work.id === action.work.id);
      const next = list.slice();
      if (idx < 0) {
        next.push(action.work);
      } else {
        next[idx] = action.work;
      }
      return { ...state, backgroundWork: next };
    }
    case ActionType.ChatBackgroundWorkRemoved: {
      const list = state.backgroundWork ?? [];
      const idx = list.findIndex((work) => work.id === action.id);
      if (idx < 0) {
        return state;
      }
      const next = list.slice();
      next.splice(idx, 1);
      return { ...state, backgroundWork: next };
    }
    case ActionType.ChatMovableChanged:
      return { ...state, movable: action.movable };
    case ActionType.ChatChangesetsChanged: {
      const { changesets: _omit, ...stateWithoutChangesets } = state;
      return action.changesets ? { ...stateWithoutChangesets, changesets: action.changesets } : stateWithoutChangesets;
    }
    case ActionType.ChatCanvasesChanged: {
      const { canvases: _omit, ...stateWithoutCanvases } = state;
      return action.canvases ? { ...stateWithoutCanvases, canvases: action.canvases } : stateWithoutCanvases;
    }
    // ── Working Directories ───────────────────────────────────────────────
    case ActionType.ChatWorkingDirectorySet: {
      const list = state.workingDirectories ?? [];
      if (list.includes(action.directory)) {
        return state;
      }
      return { ...state, workingDirectories: [...list, action.directory] };
    }
    case ActionType.ChatWorkingDirectoryRemoved: {
      const list = state.workingDirectories;
      if (!list) {
        return state;
      }
      const idx = list.indexOf(action.directory);
      if (idx < 0) {
        return state;
      }
      const updated = list.slice();
      updated.splice(idx, 1);
      return { ...state, workingDirectories: updated };
    }
    // ── Tool Call State Machine ───────────────────────────────────────────
    case ActionType.ChatToolCallStart:
      if (!state.activeTurn || state.activeTurn.id !== action.turnId) {
        return state;
      }
      return {
        ...state,
        activeTurn: {
          ...state.activeTurn,
          responseParts: [
            ...state.activeTurn.responseParts,
            {
              kind: ResponsePartKind.ToolCall,
              toolCall: {
                toolCallId: action.toolCallId,
                toolName: action.toolName,
                displayName: action.displayName,
                intention: action.intention,
                contributor: action.contributor,
                _meta: action._meta,
                status: ToolCallStatus.Streaming
              }
            }
          ]
        }
      };
    case ActionType.ChatToolCallDelta:
      return updateToolCallInParts(state, action.turnId, action.toolCallId, (tc) => {
        if (tc.status !== ToolCallStatus.Streaming) {
          return tc;
        }
        return {
          ...tc,
          ...action._meta !== void 0 ? { _meta: action._meta } : {},
          ...action.content !== void 0 ? { partialInput: (tc.partialInput ?? "") + action.content } : {},
          invocationMessage: action.invocationMessage ?? tc.invocationMessage
        };
      });
    case ActionType.ChatToolCallReady:
      return refreshSummaryStatus(updateToolCallInParts(state, action.turnId, action.toolCallId, (tc) => {
        if (tc.status !== ToolCallStatus.Streaming && tc.status !== ToolCallStatus.Running && tc.status !== ToolCallStatus.PendingConfirmation) {
          return tc;
        }
        const base = {
          ...tcBaseWithMeta(tc, action._meta),
          contributor: refineToolCallContributor(tc.contributor, action.contributor, log),
          intention: action.intention ?? tc.intention
        };
        const toolInput = action.toolInput ?? (tc.status === ToolCallStatus.Streaming ? void 0 : tc.toolInput);
        if (action.confirmed) {
          return {
            status: ToolCallStatus.Running,
            ...base,
            invocationMessage: action.invocationMessage,
            toolInput,
            confirmed: action.confirmed
          };
        }
        const pending = tc.status === ToolCallStatus.PendingConfirmation ? tc : void 0;
        const options = action.options ?? pending?.options;
        return {
          status: ToolCallStatus.PendingConfirmation,
          ...base,
          invocationMessage: action.invocationMessage,
          toolInput,
          confirmationTitle: action.confirmationTitle ?? pending?.confirmationTitle,
          riskAssessment: action.riskAssessment ?? pending?.riskAssessment,
          edits: action.edits ?? pending?.edits,
          editable: action.editable ?? pending?.editable,
          ...options ? { options } : {}
        };
      }));
    case ActionType.ChatToolCallConfirmed:
      return refreshSummaryStatus(updateToolCallInParts(state, action.turnId, action.toolCallId, (tc) => {
        if (tc.status !== ToolCallStatus.PendingConfirmation) {
          return tc;
        }
        const base = tcBaseWithMeta(tc, action._meta);
        const selectedOption = resolveSelectedOption(tc.options, action.selectedOptionId);
        if (action.approved) {
          const toolInput = action.editedToolInput !== void 0 && typeof tc.toolInput === "string" ? action.editedToolInput : tc.toolInput;
          return {
            status: ToolCallStatus.Running,
            ...base,
            invocationMessage: tc.invocationMessage,
            toolInput,
            confirmed: action.confirmed,
            ...selectedOption ? { selectedOption } : {}
          };
        }
        return {
          status: ToolCallStatus.Cancelled,
          ...base,
          invocationMessage: tc.invocationMessage,
          toolInput: tc.toolInput,
          reason: action.reason,
          reasonMessage: action.reasonMessage,
          userSuggestion: action.userSuggestion,
          ...selectedOption ? { selectedOption } : {}
        };
      }));
    case ActionType.ChatToolCallComplete:
      return refreshSummaryStatus(updateToolCallInParts(state, action.turnId, action.toolCallId, (tc) => {
        if (tc.status !== ToolCallStatus.Running && tc.status !== ToolCallStatus.PendingConfirmation && tc.status !== ToolCallStatus.AuthRequired) {
          return tc;
        }
        if (tc.status === ToolCallStatus.AuthRequired && action.result.success) {
          return tc;
        }
        const base = tcBaseWithMeta(tc, action._meta);
        const confirmed = tc.status === ToolCallStatus.Running || tc.status === ToolCallStatus.AuthRequired ? tc.confirmed : ToolCallConfirmationReason.NotNeeded;
        const selectedOption = tc.status === ToolCallStatus.Running || tc.status === ToolCallStatus.AuthRequired ? tc.selectedOption : void 0;
        const preAuthContent = tc.status === ToolCallStatus.AuthRequired ? tc.content : void 0;
        if (action.requiresResultConfirmation && tc.status !== ToolCallStatus.AuthRequired) {
          return {
            status: ToolCallStatus.PendingResultConfirmation,
            ...base,
            invocationMessage: tc.invocationMessage,
            toolInput: tc.toolInput,
            confirmed,
            ...selectedOption ? { selectedOption } : {},
            ...preAuthContent ? { content: preAuthContent } : {},
            ...action.result
          };
        }
        return {
          status: ToolCallStatus.Completed,
          ...base,
          invocationMessage: tc.invocationMessage,
          toolInput: tc.toolInput,
          confirmed,
          ...selectedOption ? { selectedOption } : {},
          ...preAuthContent ? { content: preAuthContent } : {},
          ...action.result
        };
      }));
    case ActionType.ChatToolCallResultConfirmed:
      return refreshSummaryStatus(updateToolCallInParts(state, action.turnId, action.toolCallId, (tc) => {
        if (tc.status !== ToolCallStatus.PendingResultConfirmation) {
          return tc;
        }
        const base = tcBaseWithMeta(tc, action._meta);
        if (action.approved) {
          return {
            status: ToolCallStatus.Completed,
            ...base,
            invocationMessage: tc.invocationMessage,
            toolInput: tc.toolInput,
            confirmed: tc.confirmed,
            ...tc.selectedOption ? { selectedOption: tc.selectedOption } : {},
            success: tc.success,
            pastTenseMessage: tc.pastTenseMessage,
            content: tc.content,
            structuredContent: tc.structuredContent,
            resultMetadata: tc.resultMetadata,
            error: tc.error
          };
        }
        return {
          status: ToolCallStatus.Cancelled,
          ...base,
          invocationMessage: tc.invocationMessage,
          toolInput: tc.toolInput,
          reason: ToolCallCancellationReason.ResultDenied,
          ...tc.selectedOption ? { selectedOption: tc.selectedOption } : {}
        };
      }));
    case ActionType.ChatToolCallContentChanged:
      return updateToolCallInParts(state, action.turnId, action.toolCallId, (tc) => {
        if (tc.status !== ToolCallStatus.Running) {
          return tc;
        }
        return {
          ...tc,
          ...action._meta !== void 0 ? { _meta: action._meta } : {},
          content: action.content
        };
      });
    case ActionType.ChatToolCallAuthRequired:
      return refreshSummaryStatus(updateToolCallInParts(state, action.turnId, action.toolCallId, (tc) => {
        if (tc.status !== ToolCallStatus.Running) {
          return tc;
        }
        if (!tc.contributor || tc.contributor.kind !== ToolCallContributorKind.MCP) {
          return tc;
        }
        const base = tcBaseWithMeta(tc, action._meta);
        return {
          status: ToolCallStatus.AuthRequired,
          ...base,
          contributor: tc.contributor,
          invocationMessage: tc.invocationMessage,
          toolInput: tc.toolInput,
          confirmed: tc.confirmed,
          ...tc.selectedOption ? { selectedOption: tc.selectedOption } : {},
          ...tc.content ? { content: tc.content } : {},
          auth: action.auth
        };
      }));
    case ActionType.ChatToolCallAuthResolved:
      return refreshSummaryStatus(updateToolCallInParts(state, action.turnId, action.toolCallId, (tc) => {
        if (tc.status !== ToolCallStatus.AuthRequired) {
          return tc;
        }
        const base = tcBaseWithMeta(tc, action._meta);
        return {
          status: ToolCallStatus.Running,
          ...base,
          invocationMessage: tc.invocationMessage,
          toolInput: tc.toolInput,
          confirmed: tc.confirmed,
          ...tc.selectedOption ? { selectedOption: tc.selectedOption } : {},
          ...tc.content ? { content: tc.content } : {}
        };
      }));
    case ActionType.ChatUsage:
      if (!state.activeTurn || state.activeTurn.id !== action.turnId) {
        return state;
      }
      return {
        ...state,
        activeTurn: { ...state.activeTurn, usage: action.usage }
      };
    case ActionType.ChatReasoning:
      return updateResponsePart(state, action.turnId, action.partId, (part) => {
        if (part.kind === ResponsePartKind.Reasoning) {
          return {
            ...part,
            content: part.content + action.content,
            ...action.startedAt !== void 0 ? { startedAt: action.startedAt } : {},
            ...action.duration !== void 0 ? { duration: action.duration } : {}
          };
        }
        return part;
      });
    // ── Truncation ────────────────────────────────────────────────────────
    case ActionType.ChatTruncated: {
      let turns;
      if (action.turnId === void 0) {
        turns = [];
      } else {
        const idx = state.turns.findIndex((t) => t.id === action.turnId);
        if (idx < 0) {
          return state;
        }
        turns = state.turns.slice(0, idx + 1);
      }
      const next = {
        ...state,
        turns,
        activeTurn: void 0
      };
      if (action.turnId === void 0) {
        delete next.turnsNextCursor;
      }
      return {
        ...next,
        status: summaryStatus(next)
      };
    }
    case ActionType.ChatTurnsLoaded: {
      const existingIds = new Set(state.turns.map((turn) => turn.id));
      const olderTurns = action.turns.filter((turn) => !existingIds.has(turn.id));
      return {
        ...state,
        turns: [...olderTurns, ...state.turns],
        turnsNextCursor: action.turnsNextCursor
      };
    }
    // ── Session Input Requests ─────────────────────────────────────────────
    case ActionType.ChatInputRequested:
      return upsertInputRequestPart(state, action.request);
    case ActionType.ChatInputAnswerChanged: {
      const activeTurn = state.activeTurn;
      const existing = activeTurn ? findOpenInputRequestPart(activeTurn.responseParts, action.requestId) : void 0;
      if (!activeTurn || !existing) {
        return state;
      }
      const { index, part } = existing;
      const request = part.request;
      const answers = { ...request.answers ?? {} };
      if (action.answer === void 0) {
        delete answers[action.questionId];
      } else {
        answers[action.questionId] = action.answer;
      }
      const responseParts = [...activeTurn.responseParts];
      responseParts[index] = {
        ...part,
        request: {
          ...request,
          answers: Object.keys(answers).length > 0 ? answers : void 0
        }
      };
      return {
        ...state,
        activeTurn: {
          ...activeTurn,
          responseParts
        }
      };
    }
    case ActionType.ChatInputCompleted: {
      const activeTurn = state.activeTurn;
      const existing = activeTurn ? findOpenInputRequestPart(activeTurn.responseParts, action.requestId) : void 0;
      if (!activeTurn || !existing) {
        return state;
      }
      const { index, part } = existing;
      const finalAnswers = { ...part.request.answers ?? {}, ...action.answers ?? {} };
      const responseParts = [...activeTurn.responseParts];
      responseParts[index] = {
        ...part,
        request: {
          ...part.request,
          answers: Object.keys(finalAnswers).length > 0 ? finalAnswers : void 0
        },
        response: action.response
      };
      const next = {
        ...state,
        activeTurn: {
          ...activeTurn,
          responseParts
        }
      };
      return {
        ...next,
        status: summaryStatus(next)
      };
    }
    // ── Pending Messages ──────────────────────────────────────────────────
    case ActionType.ChatPendingMessageSet: {
      const entry = { id: action.id, kind: action.kind, message: action.message };
      const existing = state.queuedMessages ?? [];
      const idx = existing.findIndex((m) => m.id === action.id);
      const next = existing.slice();
      if (idx < 0) {
        next.push(entry);
      } else {
        next[idx] = entry;
      }
      const nextState = { ...state, queuedMessages: next };
      if (action.kind === PendingMessageKind.Steering) {
        nextState.steeringMessage = entry;
      } else if (state.steeringMessage?.id === action.id) {
        nextState.steeringMessage = void 0;
      }
      return nextState;
    }
    case ActionType.ChatPendingMessageRemoved: {
      let next = state;
      if (action.kind === PendingMessageKind.Steering && state.steeringMessage?.id === action.id) {
        next = { ...next, steeringMessage: void 0 };
      }
      const existing = state.queuedMessages ?? [];
      const idx = existing.findIndex((m) => m.id === action.id && (m.kind ?? PendingMessageKind.Queued) === action.kind);
      if (idx < 0) {
        return next;
      }
      const queuedMessages = existing.slice();
      queuedMessages.splice(idx, 1);
      return { ...next, queuedMessages: queuedMessages.length > 0 ? queuedMessages : void 0 };
    }
    case ActionType.ChatQueuedMessagesReordered: {
      const existing = state.queuedMessages;
      if (!existing) {
        return state;
      }
      const byId = new Map(existing.map((m) => [m.id, m]));
      const ordered = /* @__PURE__ */ new Set();
      const reordered = action.order.filter((id) => {
        if (byId.has(id) && !ordered.has(id)) {
          ordered.add(id);
          return true;
        }
        return false;
      }).map((id) => byId.get(id));
      for (const m of existing) {
        if (!ordered.has(m.id)) {
          reordered.push(m);
        }
      }
      return { ...state, queuedMessages: reordered };
    }
    // ── Draft ─────────────────────────────────────────────────────────────
    case ActionType.ChatDraftChanged:
      return { ...state, draft: action.draft };
    case ActionType.ChatIsReadChanged:
      return { ...state, status: withStatusFlag2(state.status, SessionStatus.IsRead, action.isRead) };
    case ActionType.ChatIsArchivedChanged:
      return { ...state, status: withStatusFlag2(state.status, SessionStatus.IsArchived, action.isArchived) };
    // ── Config ────────────────────────────────────────────────────────────
    case ActionType.ChatConfigChanged:
      return {
        ...state,
        config: {
          ...state.config,
          values: action.replace || !state.config ? { ...action.config } : { ...state.config.values, ...action.config }
        }
      };
    case ActionType.ChatMoved: {
      const { provider: _provider, config, ...rest } = state;
      const next = action.provider === void 0 ? rest : { ...rest, provider: action.provider };
      if (config) {
        const { schema: _schema, ...values } = config;
        next.config = action.schema === void 0 ? values : { ...values, schema: action.schema };
      } else if (action.schema !== void 0) {
        next.config = { schema: action.schema, values: {} };
      }
      return next;
    }
    default:
      softAssertNever(action, log);
      return state;
  }
}

// check/ws.ts
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
var GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
function parseUrl(url) {
  if (url.startsWith("ws+unix:")) {
    const rest = url.slice("ws+unix:".length);
    const [socketPath, path3] = rest.split(":", 2);
    if (!socketPath.startsWith("/")) throw new Error("a ws+unix: URL names an absolute socket path");
    return { socketPath, path: path3 || "/" };
  }
  const m = /^ws:\/\/127\.0\.0\.1:(\d{1,5})(\/.*)?$/.exec(url);
  if (!m) throw new Error(`only ws+unix: and ws://127.0.0.1 are allowed, not ${url}`);
  return { host: "127.0.0.1", port: Number(m[1]), path: m[2] || "/" };
}
var Refused = class extends Error {
  constructor(status) {
    super(`the bridge refused the connection (HTTP ${status})`);
    this.status = status;
  }
  status;
};
function openSocket(url, options = {}) {
  const target = parseUrl(url);
  const key = randomBytes(16).toString("base64");
  const headers = {
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": key,
    Host: target.socketPath ? "localhost" : `127.0.0.1:${target.port}`
  };
  if (options.token !== void 0) headers.Authorization = `Bearer ${options.token}`;
  if (options.origin !== void 0) headers.Origin = options.origin;
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: target.socketPath,
      host: target.host,
      port: target.port,
      path: target.path,
      headers,
      timeout: options.timeoutMs ?? 1e4
    });
    req.on("upgrade", (res, socket, head) => {
      const accept = createHash("sha1").update(key + GUID).digest("base64");
      if (res.statusCode !== 101 || res.headers["sec-websocket-accept"] !== accept) {
        socket.destroy();
        reject(new Refused(res.statusCode ?? 0));
        return;
      }
      resolve(new WsTransport(socket, head));
    });
    req.on("response", (res) => {
      res.resume();
      reject(new Refused(res.statusCode ?? 0));
    });
    req.on("timeout", () => req.destroy(new Error("the bridge did not answer the upgrade in time")));
    req.on("error", reject);
    req.end();
  });
}
var WsTransport = class {
  constructor(socket, head) {
    this.socket = socket;
    socket.setNoDelay(true);
    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("close", () => this.finish(null));
    socket.on("error", (err) => this.finish(err));
    if (head.length) this.onData(head);
  }
  socket;
  buffer = Buffer.alloc(0);
  fragments = [];
  fragmentOpcode = 0;
  inbox = [];
  waiters = [];
  closed = false;
  failure = null;
  send(message) {
    if (this.closed) throw new Error("the connection is closed");
    const text = typeof message === "string" ? message : JSON.stringify(message);
    this.writeFrame(1, Buffer.from(text, "utf8"));
  }
  recv() {
    const next = this.inbox.shift();
    if (next !== void 0) return Promise.resolve(next);
    if (this.failure) return Promise.reject(this.failure);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }
  close() {
    if (this.closed) return;
    try {
      this.writeFrame(8, Buffer.from([3, 232]));
    } catch {
    }
    this.socket.end();
    this.finish(null);
  }
  /** Drop the connection without a close frame (the check's "connection lost"). */
  destroy() {
    this.socket.destroy();
    this.finish(null);
  }
  writeFrame(opcode, payload) {
    const mask = randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.from([128 | opcode, 128 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 128 | opcode;
      header[1] = 128 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 128 | opcode;
      header[1] = 128 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }
  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (; ; ) {
      if (this.buffer.length < 2) return;
      const fin = (this.buffer[0] & 128) !== 0;
      const opcode = this.buffer[0] & 15;
      const masked = (this.buffer[1] & 128) !== 0;
      let length = this.buffer[1] & 127;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + length) return;
      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + length);
      if (masked) {
        const key = this.buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ key[i & 3]));
      }
      this.buffer = this.buffer.subarray(offset + maskLen + length);
      this.onFrame(fin, opcode, Buffer.from(payload));
    }
  }
  onFrame(fin, opcode, payload) {
    if (opcode === 9) {
      this.writeFrame(10, payload);
      return;
    }
    if (opcode === 10) return;
    if (opcode === 8) {
      this.close();
      return;
    }
    if (opcode === 1 || opcode === 2) {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
    } else if (opcode === 0) this.fragments.push(payload);
    else return;
    if (!fin) return;
    const data = Buffer.concat(this.fragments);
    this.fragments = [];
    const frame = this.fragmentOpcode === 1 ? { kind: "text", text: data.toString("utf8") } : { kind: "binary", data: new Uint8Array(data) };
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(frame);
    else this.inbox.push(frame);
  }
  finish(error) {
    if (this.closed) return;
    this.closed = true;
    if (error) this.failure = error;
    for (const w of this.waiters.splice(0)) error ? w.reject(error) : w.resolve(null);
    if (!error) this.inbox.push(null);
  }
};

// check/link.ts
var ROOT = "ahp-root://";
var PROFILE = "saint-elmo/1.0";
var linkCount = 0;
function plain(value) {
  return value === void 0 ? value : JSON.parse(JSON.stringify(value));
}
function pageFinished(state, action) {
  const marked = (turn) => ({ ...turn, responseParts: (turn.responseParts ?? []).map((part) => part.kind === "inputRequest" && part.request.id === action.requestId ? { ...part, request: { ...part.request, _meta: { ...part.request._meta ?? {}, "saint-elmo/completedAt": action.completedAt } } } : part) });
  return { ...state, turns: (state.turns ?? []).map(marked), ...state.activeTurn ? { activeTurn: marked(state.activeTurn) } : {} };
}
function reduceAny(channel, state, action) {
  const type = String(action?.type ?? "");
  if (type === "x-saint-elmo/queue") return { ...state, _meta: { ...state._meta ?? {}, "saint-elmo/queue": action.queue } };
  if (type === "x-saint-elmo/pageFinished") return pageFinished(state, action);
  if (type.startsWith("x-")) return state;
  if (channel.startsWith("ahp-chat:")) return chatReducer(state, action, () => {
  });
  if (channel.startsWith("ahp-session:")) return sessionReducer(state, action, () => {
  });
  if (channel.startsWith("ahp-root:")) return rootReducer(state, action, () => {
  });
  return state;
}
var Link = class {
  constructor(url, token, timeoutMs = 6e4) {
    this.url = url;
    this.token = token;
    this.timeoutMs = timeoutMs;
  }
  url;
  token;
  timeoutMs;
  clientId = `fire-check-${process.pid}-${++linkCount}`;
  client;
  transport;
  init;
  profile = null;
  states = /* @__PURE__ */ new Map();
  fromSeq = /* @__PURE__ */ new Map();
  seen = [];
  seqProblems = [];
  frames = [];
  lastSeq = 0;
  listeners = /* @__PURE__ */ new Set();
  t0 = Date.now();
  now() {
    return Date.now() - this.t0;
  }
  async open() {
    this.transport = await openSocket(this.url, { token: this.token });
    const transport = this.transport;
    const log = this.frames;
    const t0 = this.t0;
    const wrapped = {
      send: (m) => {
        log.push({ dir: "out", at: Date.now() - t0, frame: m });
        return transport.send(m);
      },
      recv: async () => {
        const f = await transport.recv();
        if (f && f.kind === "text") {
          try {
            log.push({ dir: "in", at: Date.now() - t0, frame: JSON.parse(f.text) });
          } catch {
          }
        }
        return f;
      },
      close: () => transport.close()
    };
    this.client = new AhpClient(wrapped, { requestTimeoutMs: this.timeoutMs });
    this.client.connect();
    void this.pump();
  }
  async pump() {
    try {
      for await (const { channel, event } of this.client.events()) {
        const params = event.params;
        this.seen.push({ at: this.now(), kind: event.type, channel, params });
        if (event.type === "action") this.applyEnvelope(params);
        for (const fn of [...this.listeners]) fn();
      }
    } catch {
    }
    for (const fn of [...this.listeners]) fn();
  }
  applyEnvelope(env) {
    const seq = env?.serverSeq;
    if (typeof seq !== "number") {
      this.seqProblems.push(`an action without a serverSeq (${env?.action?.type})`);
      return;
    }
    if (seq <= this.lastSeq) this.seqProblems.push(`serverSeq went from ${this.lastSeq} to ${seq} (${env?.action?.type})`);
    this.lastSeq = Math.max(this.lastSeq, seq);
    const ch = env.channel;
    if (this.states.has(ch) && seq > (this.fromSeq.get(ch) ?? 0) && !env.rejectionReason) {
      this.states.set(ch, reduceAny(ch, this.states.get(ch), env.action));
    }
  }
  applySnapshot(snap) {
    if (snap && typeof snap.resource === "string" && snap.state && typeof snap.state === "object") {
      this.states.set(snap.resource, snap.state);
      this.fromSeq.set(snap.resource, Number(snap.fromSeq ?? 0));
    }
  }
  async initialize(versions = ["1.1.0", "1.0.0"], subscriptions = [ROOT]) {
    this.init = await this.client.request("initialize", {
      channel: ROOT,
      protocolVersions: versions,
      clientId: this.clientId,
      clientInfo: { name: "fire-check", version: "1.0.0" },
      initialSubscriptions: subscriptions,
      _meta: { "saint-elmo/profile": { profile: PROFILE, accepts: [PROFILE], client: "check" } }
    });
    const p = this.init?._meta?.["saint-elmo/profile"];
    this.profile = p && p.profile === PROFILE ? p : null;
    this.lastSeq = Math.max(this.lastSeq, Number(this.init?.serverSeq ?? 0));
    for (const snap of this.init?.snapshots ?? []) this.applySnapshot(snap);
    return this.init;
  }
  async request(method, params) {
    return this.client.request(method, params);
  }
  async subscribe(channel, extra = {}) {
    const result = await this.request("subscribe", { channel, ...extra });
    if (result?.snapshot) this.applySnapshot(result.snapshot);
    return this.states.get(channel);
  }
  dispatch(channel, action) {
    return this.client.dispatch(channel, action).clientSeq;
  }
  /** Envelopes that echo this link's clientSeq. */
  echoes(clientSeq) {
    return this.seen.filter((s) => s.kind === "action" && s.params?.origin?.clientId === this.clientId && s.params.origin.clientSeq === clientSeq).map((s) => s.params);
  }
  actions(channel, type, since = 0) {
    return this.seen.filter((s) => s.kind === "action" && s.at >= since && (!channel || s.channel === channel) && (!type || s.params?.action?.type === type));
  }
  waitFor(what, predicate, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      const tryNow = () => {
        let value;
        try {
          value = predicate();
        } catch (e) {
          done();
          reject(e);
          return;
        }
        if (value) {
          done();
          resolve(value);
        }
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error(`timed out waiting for ${what} (${Math.round(timeoutMs / 1e3)} s)`));
      }, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        this.listeners.delete(tryNow);
      };
      this.listeners.add(tryNow);
      tryNow();
    });
  }
  async close() {
    try {
      await this.client.shutdown();
    } catch {
    }
    try {
      this.transport.close();
    } catch {
    }
  }
};

// schema/saint-elmo.schema.json
var saint_elmo_schema_default = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://saint-elmo.local/contract/saint-elmo-1.0.schema.json",
  title: "The saint-elmo/1.0 extension to AHP 1.1.0",
  description: `Every x-saint-elmo request, result, action and notification, and every _meta["saint-elmo/…"] key. AHP reserves the x- prefix for extensions and every message has a _meta map whose unknown keys receivers ignore, so a plain AHP peer still interoperates. Each x-saint-elmo result is exactly today's engine JSON for the matching /api route (named in each definition's description), so the page can't tell. Status: candidate (6b.1). Shapes marked draft follow FILE-HANDLING-PLAN.md and settle when its routes are built.`,
  $defs: {
    ChatChannel: { type: "string", pattern: "^ahp-chat:/.+", description: "An AHP chat channel URI. Chat-scoped x-saint-elmo requests carry it as params.channel, like AHP's own chat commands." },
    RootChannel: { const: "ahp-root://" },
    SessionId: { type: "string", minLength: 1, description: "The home's own chat id as the engine shows it: Orca's ids stay bare (claude_…, codex_…); other homes' chats are <home>~<id> in the engine, but a bridge sends its own id." },
    Meta: { type: "object", description: "AHP's _meta: receivers ignore keys they don't know." },
    ProfileRequest: {
      description: `_meta["saint-elmo/profile"] on initialize's params: the engine asks for the profile.`,
      type: "object",
      required: ["profile"],
      properties: {
        profile: { const: "saint-elmo/1.0" },
        accepts: { type: "array", items: { type: "string", pattern: "^saint-elmo/[0-9]+\\.[0-9]+$" }, description: "Profile versions the engine can speak, most preferred first." },
        client: { type: "string", description: "Which client: 'engine' or 'check'." }
      },
      additionalProperties: true
    },
    ProfileResult: {
      description: `_meta["saint-elmo/profile"] on initialize's result: the bridge answers with the profile it speaks, what it offers and what it doesn't. A bridge that leaves this key out is a plain AHP host: Fire still shows its chats, with less.`,
      type: "object",
      required: ["profile", "home", "capabilities"],
      properties: {
        profile: { const: "saint-elmo/1.0" },
        windowTools: { oneOf: [{ const: true }, { type: "string", minLength: 1 }], description: "Fire's window tools in every chat (contract.json → windowTools). true: every chat the bridge starts or resumes has them (FIRE_WINDOW_MCP given to it the app's way, or the app's own settings carry them). A sentence instead: why this app can't take an MCP server at all. Left out, or a sentence: the self-test fails, because the chats lack the tools." },
        home: {
          type: "object",
          required: ["id", "agent"],
          properties: {
            id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,31}$" },
            name: { type: "string" },
            agent: { $ref: "#/$defs/AgentId" },
            version: { type: "string", description: "The home app's own version. A new one means a fresh check." }
          }
        },
        capabilities: { type: "array", uniqueItems: true, items: { $ref: "#/$defs/Capability" } },
        sections: { type: "array", items: { $ref: "#/$defs/HomeSection" }, description: "Optional rail entries in this app’s navigation order." },
        notOffered: { type: "object", description: "Capability → why this home doesn't offer it, in a sentence for the user.", additionalProperties: { type: "string", minLength: 1 }, propertyNames: { $ref: "#/$defs/Capability" } },
        userWritesOnly: { const: true, description: "Only the user’s Fire session may send mutations to this home." },
        world: { const: 1, description: "The home offers typed snapshots through x-saint-elmo/world and chat events through the AHP mirror." },
        dialect: {
          type: "object",
          description: "How this home does things the contract lets vary.",
          properties: {
            steer: { enum: ["inject", "restart"], description: "inject: the words reach the running turn. restart: the app's steer cancels the turn and the words start a new one." },
            queue: { enum: ["home", "bridge"], description: "Who holds queued messages: the home app's own queue, or the bridge (Orca's way, for homes without one)." },
            otherWriters: { enum: ["none", "marked", "unknown"], description: "Optional, for the reader: whether another program may write the chats this bridge lists. none: it lists only chats it hosts. marked: it marks a chat another program is running interactivity read-only. unknown: it can't tell. Fire shows each chat as the bridge marks it; it adds no rule of its own." }
          }
        }
      }
    },
    HomeSection: {
      description: "A home’s page: its button on a side strip or its place in Settings, and its Fire view. Ids are unique within a home. Icons are named glyphs, and views are registered in Fire by home and view key. workspace-tree opens the shared workspace panel.",
      type: "object",
      required: ["id", "label", "icon", "view"],
      properties: {
        id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
        label: { type: "string", minLength: 1, maxLength: 80 },
        icon: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
        headerIcon: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$", description: "Optional glyph for the panel heading. Defaults to the rail icon." },
        view: { type: "string", pattern: "^[a-z0-9][a-z0-9.-]{0,63}$" },
        filter: { const: true, description: "The app's search: with view workspace-tree it opens the workspace panel with the filter ready to type in." },
        scope: { enum: ["folder", "source-control", "git", "ssh"] },
        placement: { enum: ["top", "left", "project-header", "project-footer", "right", "settings"], description: "Where the page belongs: left (the default), about the whole app; right, about the open chat or its folder; settings, set once and forgotten; top, the app’s search above the app logos, at most one; project-header and project-footer, beside the project list’s own head and foot. A page with unavailable stands last in its place." },
        railVisible: { type: "boolean", description: "Fire's saved visibility in its rail, supplied by the engine." },
        unavailable: { type: "string", minLength: 1, maxLength: 300 },
        setting: {
          type: "object",
          required: ["key", "default"],
          properties: { key: { type: "string" }, default: { type: "boolean" } }
        }
      }
    },
    AgentId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$", description: "Orca's agent ids (codex, claude, opencode, hermes, pi, …) so the page's agent icons work unchanged." },
    Capability: {
      enum: [
        "steer",
        "queueEdit",
        "queuePause",
        "questions",
        "start",
        "closeReopen",
        "handoff",
        "reveal",
        "olderHistory",
        "outline",
        "attachments",
        "attachmentUpload",
        "files",
        "search",
        "git",
        "backgroundWork",
        "usage",
        "workspaces",
        "statusWords",
        "items",
        "where",
        "homeState",
        "pace",
        "agentRef",
        "crew",
        "rename",
        "accountUsage",
        "models",
        "continue"
      ],
      description: "Optional capabilities, each checked on its own (contract.json → capabilities). The four core checks (Safe, Shown, Live, Driven) are not optional and are not listed."
    },
    RowMeta: {
      description: `_meta["saint-elmo/row"] on subscribe: the chat is read for its row in the list. The user hasn't opened it, so nothing is asked of them for it: a chat that can't be read without them is refused.`,
      const: true
    },
    OlderMeta: {
      description: `_meta["saint-elmo/older"] on listSessions: one batch further down in the app's list than was read. The answer has the chats that weren't there, and a nextCursor while there is more below.`,
      const: true
    },
    FindMeta: {
      description: `_meta["saint-elmo/find"] on listSessions: the chats with these words, wherever they are in the app's list. The answer's own _meta has it as true.`,
      oneOf: [{ type: "string", maxLength: 512 }, { const: true }]
    },
    WalkMeta: {
      description: '_meta["saint-elmo/walk"] on listSessions: every chat, a batch at a time and newest first: "" at first, then the nextCursor of the answer before. No chat is added to the list for it.',
      type: "string"
    },
    TreeMeta: {
      description: `_meta["saint-elmo/tree"] on each SessionSummary (listSessions, root/sessionAdded): where the chat sits in the home's tree, beyond AHP's project and workingDirectories.`,
      type: "object",
      required: ["workspace"],
      properties: {
        workspace: { type: "string", description: "A workspace id from x-saint-elmo/workspaces." },
        background: { type: "boolean" },
        outcome: { type: ["string", "null"], description: "The last turn's outcome: success, failure, cancelled." },
        lastActiveAt: { type: ["integer", "null"], description: "ms since the epoch." },
        hiddenInHome: { type: "boolean", description: "Open in the home but hidden there (Orca's hiddenInOrca)." },
        selectable: { type: "boolean" }
      }
    },
    StatusWord: {
      enum: ["working", "blocked", "waiting", "done", "failed", "idle"],
      description: `_meta["saint-elmo/status"] on SessionSummary and ChatState: Orca's status words. Without it the engine derives the word from AHP's SessionStatus bits (InProgress → working, InputNeeded → blocked, Error → failed, Idle → done).`
    },
    QueueMeta: {
      description: `_meta["saint-elmo/queue"] on ChatState: what Orca's queue has beyond AHP's queuedMessages list. Keyed by the PendingMessage id.`,
      type: "object",
      required: ["queuePause", "nextQueuedMessageId"],
      properties: {
        queuePause: { oneOf: [{ type: "null" }, { type: "object", required: ["reason"], properties: { reason: { type: "string" } } }], description: "After a Stop or a failure, automatic sends wait until Resume (x-saint-elmo/queueResume) or the next turn." },
        nextQueuedMessageId: { type: ["string", "null"] },
        cards: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: {
              state: { enum: ["waiting", "returned"] },
              position: { type: "integer", minimum: 0 },
              paused: { const: true },
              pausedReason: { type: "string" },
              returnedReason: { type: ["string", "null"] },
              returnedRejection: { type: "object", required: ["kind"] }
            }
          }
        }
      }
    },
    OriginMeta: { enum: ["voice", "typed"], description: '_meta["saint-elmo/origin"] on a Message the engine sends: spoken or typed. The bridge echoes the Message unchanged, so the engine knows its own turns.' },
    TurnMeta: { type: "string", minLength: 1, description: `_meta["saint-elmo/turn"] on chat/turnStarted: the home's own turn id when it has one (for Orca, its turn item id, so /api/cancel's turnId stays the same).` },
    PaceMeta: { enum: ["live", "glance"], description: '_meta["saint-elmo/pace"] on subscribe: live for the selected chat (a polled home is read every 100 ms while working, 500 ms otherwise), glance for watched panes (every second).' },
    AgentRefMeta: {
      description: `_meta["saint-elmo/agentRef"] on SessionSummary: the agent's own id for this chat, so a chat two homes can see is shown once, under the home that holds its writer.`,
      type: "object",
      required: ["agent", "id"],
      properties: { agent: { $ref: "#/$defs/AgentId" }, id: { type: "string", minLength: 1 }, key: { type: "string", description: "Which id: Orca's providerSession.key (session_id, conversation_id), or the app's own name for its id (threadId, chatId, …)" } }
    },
    RetryMeta: {
      description: `_meta["saint-elmo/retry"] on a systemNotification part of the running turn: the app tries its request again (no network, a busy service). The page shows it as the chat's retry notice; the part's content is the same in words. Only for an app that reports it.`,
      type: "object",
      properties: {
        words: { type: "string", description: "What the app says about it, in its own words." },
        attempt: { type: "integer", minimum: 1 },
        maxRetries: { type: "integer", minimum: 1 },
        status: { type: "integer", minimum: 1, description: "The HTTP status that failed." },
        cause: { type: "string", description: "What failed, where the app says that apart from its words." }
      }
    },
    NoticeMeta: {
      description: `_meta["saint-elmo/notice"] on a systemNotification part: what the app itself says about the chat, beside its agent's words. The part's content is the app's own words, and the notice stays in the chat. kind: the chat was shortened (compaction), a warning, another thing worth knowing (notice), words laid out in columns (columns). goal: the chat's goal as the app has it from here on, or null for one that is over or cleared; the newest notice with one is the chat's goal.`,
      type: "object",
      required: ["kind"],
      properties: {
        kind: { enum: ["compaction", "warning", "notice", "columns"] },
        goal: { oneOf: [{ type: "null" }, { type: "object", required: ["objective", "status"], properties: { objective: { type: "string" }, status: { type: "string" } } }] }
      }
    },
    TasksMeta: {
      description: `_meta["saint-elmo/tasks"] on a systemNotification part (its content is empty): the to-do list the app keeps for the chat, whole each time it changes. The newest one is the chat's list, shown above the message box; one without steps takes it away.`,
      type: "object",
      required: ["steps"],
      properties: {
        steps: { type: "array", items: { type: "object", required: ["title", "status"], properties: {
          title: { type: "string" },
          status: { enum: ["pending", "in_progress", "completed", "skipped", "failed"] }
        } } },
        explanation: { type: "string", description: "Why the app changed its list, in its own words." }
      }
    },
    CheckMeta: { const: true, description: `_meta["saint-elmo/check"] on a test chat's SessionSummary (the bridge's own, for its self-test): Fire leaves it out of the panel.` },
    QueueFollowUpsConfig: { type: "boolean", description: "Root config property saint-elmo/queueFollowUps (RootState.config.values): the home's own setting, do words sent while a turn runs wait as a queued card (Orca: nativeChatQueueFollowUps, on unless explicitly off)." },
    ItemView: {
      description: "A transcript row exactly as Fire shows it today (fire_engine/orca_chat.py normalize_item; the page's ItemView). Carried by x-saint-elmo/item.",
      type: "object",
      required: ["itemId", "kind"],
      properties: {
        itemId: { type: "string" },
        revision: { type: ["integer", "null"] },
        sequence: { type: ["integer", "null"] },
        kind: { type: "string", description: "message, tool-call, approval, status, turn, diff, question, agent-handoff, unknown…" },
        turnItemId: { type: ["string", "null"] },
        observedAt: { type: ["number", "null"] },
        role: { type: ["string", "null"] },
        text: { type: "string" },
        origin: { $ref: "#/$defs/OriginMeta" },
        tool: { type: "object", properties: { name: {}, state: {}, exitCode: {}, summary: {} } },
        approval: { type: "object", properties: { title: {}, detail: {}, options: { type: "array" }, state: {}, selectedOptionId: {} } },
        turn: { type: "object", properties: { state: {}, outcome: {} } },
        liveTurn: { type: "boolean", description: "The live journal supplied this root turn’s outcome." },
        orca: { type: "object", description: "The home's own item (Orca's body, turnScope, observedAt, agentId), trimmed, for the page's row classifiers. Other homes may leave it out." }
      }
    },
    Workspace: {
      type: "object",
      required: ["id", "name", "project"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        path: { type: ["string", "null"], description: "The folder, absolute. Homes join by folder, Orca's way." },
        parent: { type: ["string", "null"], description: "The workspace this one nests under." },
        project: { type: "string" },
        branch: { type: ["string", "null"] },
        flags: {
          type: "object",
          properties: {
            pinned: { type: "boolean" },
            unread: { type: "boolean" },
            status: { type: ["string", "null"] },
            lastActivityAt: { type: ["integer", "null"] },
            hiddenInHome: { type: "boolean" },
            unregistered: { type: "boolean" },
            archived: { type: "boolean" }
          }
        }
      }
    },
    Project: { type: "object", required: ["id", "name"], properties: { id: { type: "string" }, name: { type: "string" }, path: { type: ["string", "null"] } } },
    WorkspacesParams: { type: "object", required: ["channel"], properties: { channel: { $ref: "#/$defs/RootChannel" }, _meta: { $ref: "#/$defs/Meta" } } },
    WorkspacesResult: {
      description: "x-saint-elmo/workspaces: the home's projects and workspaces, flat. The engine nests them, joins other homes by folder, and builds today's /api/tree from them and listSessions.",
      type: "object",
      required: ["projects", "workspaces"],
      properties: { projects: { type: "array", items: { $ref: "#/$defs/Project" } }, workspaces: { type: "array", items: { $ref: "#/$defs/Workspace" } } }
    },
    ContinueResult: {
      description: `x-saint-elmo/continue: a read-only chat (one the app runs in its own window) carried on in a new chat the bridge runs: the app's own resume or fork of it, holding its whole history as its turns, tagged _meta["saint-elmo/continues"] with the source's session, announced by root/sessionAdded, interactivity full. The app's own chat is untouched. Fire then sends the user's words into the copy as an ordinary turn.`,
      type: "object",
      required: ["session"],
      properties: { session: { type: "string", pattern: "^ahp-session:/.+" }, title: { type: "string" } }
    },
    LastTurnMeta: {
      description: '_meta["saint-elmo/lastTurn"] on a SessionSummary: the newest turn and how it ended.',
      type: "object",
      required: ["id", "state"],
      properties: { id: { type: "string" }, state: { enum: ["complete", "error", "cancelled"] } }
    },
    ContinuesMeta: { description: `_meta["saint-elmo/continues"] on a continued chat's SessionSummary: the session it carries on.`, type: "string", pattern: "^ahp-session:/.+" },
    ContextMeta: {
      description: `_meta["saint-elmo/context"] on a SessionSummary: what fills the chat's context after turn, as the app itself counts it, part by part (Orca's context report). A part that is deferred is loaded on demand and not in usedTokens. An app without its own count leaves it out: the turn's usage feeds the ring.`,
      type: "object",
      required: ["turn", "model", "usedTokens", "windowTokens", "percentage", "categories"],
      properties: {
        turn: { type: "string", minLength: 1 },
        model: { type: "string", minLength: 1, maxLength: 256 },
        usedTokens: { type: "integer", minimum: 0 },
        windowTokens: { type: "integer", minimum: 1 },
        percentage: { type: "number", minimum: 0 },
        categories: { type: "array", maxItems: 64, items: { type: "object", required: ["name", "tokens"], properties: { name: { type: "string", minLength: 1, maxLength: 80 }, tokens: { type: "integer", minimum: 0 }, deferred: { const: true } } } }
      }
    },
    AccountUsageParams: { type: "object", required: ["channel"], properties: { channel: { $ref: "#/$defs/RootChannel" }, refresh: { enum: ["none", "stale", "all"], description: "none (the default): what the home has now, a cheap read. stale: refetch only what is stale. all: the home's own refresh button, every provider now." }, _meta: { $ref: "#/$defs/Meta" } } },
    AccountUsageResult: {
      description: "x-saint-elmo/accountUsage: the usage meter, today's GET /api/usage body without ok (Orca's accounts.list as usage_routes.usage_view shapes it), so the meter draws any home's as it draws Orca's. rateLimits: one entry per provider the home knows (Orca's ids: claude, codex, gemini, antigravity, opencodeGo, kimi, minimax, grok, cursor, zcode, muse; another home's own provider ids are fine, with the name to show as name), each the provider's RateLimitState in Orca's shape (its windows, used percent and resets) or null when not read yet. refused: the app says no in its own words (nobody is signed in): nothing shows, and it is asked again rarely, or at once after x-saint-elmo/usageChanged. configured: presence flags and saved-account counts only, never a secret. readAt: when the home read it, epoch ms. Account names, emails and ids stay out.",
      type: "object",
      required: ["rateLimits", "configured", "readAt"],
      properties: {
        rateLimits: { type: "object", additionalProperties: { anyOf: [{ type: "object" }, { type: "null" }] } },
        configured: { type: "object", additionalProperties: { type: ["boolean", "integer"] } },
        readAt: { type: "integer", minimum: 0 },
        refused: { type: "string", minLength: 1, maxLength: 300 }
      }
    },
    UsageChangedNotification: {
      description: "x-saint-elmo/usageChanged: a notification on ahp-root:// when the account's usage is another one now: after a sign-in or a sign-out, or with the new reading in usage.",
      type: "object",
      required: ["channel"],
      properties: { channel: { $ref: "#/$defs/RootChannel" }, usage: { $ref: "#/$defs/AccountUsageResult" } }
    },
    ChatParams: { type: "object", required: ["channel"], properties: { channel: { $ref: "#/$defs/ChatChannel" }, _meta: { $ref: "#/$defs/Meta" } } },
    CrewRow: { description: "One party in a chat's crew, Orca's shape (orchestration-crew.js, Orca 1.4.255). Ids are the home's own: partyKey names the party the way the home addresses it (for a chat, its session URI), and openTarget.sessionId is a session URI the bridge lists.", type: "object", required: ["partyKey", "role", "label", "agentKind", "status"], properties: { partyKey: { type: "string", minLength: 1 }, role: { enum: ["manager", "worker", "peer"] }, label: { type: "string", description: "The party's title as the panel shows it." }, agentKind: { type: "string", description: "The agent's id (codex, claude, ...), for its icon." }, hostLabel: { type: "string" }, status: { type: "string", description: "Its status word." }, task: { type: "object", required: ["title"], properties: { title: { type: "string" }, state: { type: "string" } } }, progress: { type: "string" }, latest: { type: "object", required: ["direction"], properties: { direction: { enum: ["to", "from"] }, preview: { type: "string" }, at: { type: ["string", "number"] }, sequence: { type: "integer" } } }, pendingQuestion: { type: "object", properties: { preview: { type: "string" }, at: { type: ["string", "number"] } } }, sendAddress: { type: "string" }, openTarget: { anyOf: [{ type: "object", required: ["kind", "sessionId"], properties: { kind: { const: "chat" }, sessionId: { type: "string" }, worktreeId: { type: "string" } } }, { type: "object", required: ["kind", "handle"], properties: { kind: { const: "terminal" }, handle: { type: "string" } } }, { type: "object", required: ["kind", "address"], properties: { kind: { const: "dispatch" }, address: { type: "string" } } }] }, source: { enum: ["home", "user"], description: "home: the app recorded it (a bridge's rows are always home; absent means home). user: the person named it in Fire." } } },
    CrewSnapshot: { description: "x-saint-elmo/crew: who runs whom around one chat, Orca's crew model and the standard for every home. managedBy: the chats that manage this one (role manager); managing: the chats it started or directs (role worker); talkingWith: chats it exchanges messages with, either way (role peer), leaving out pairs already linked as manager and worker. Stored once, seen from both sides: if A manages B, B is in A's managing and A is in B's managedBy. status unknown: the home can't tell right now.", type: "object", required: ["status", "sections"], properties: { status: { enum: ["ok", "unknown"] }, sections: { type: "object", required: ["managedBy", "managing", "talkingWith"], properties: { managedBy: { type: "array", items: { $ref: "#/$defs/CrewRow" } }, managing: { type: "array", items: { $ref: "#/$defs/CrewRow" } }, talkingWith: { type: "array", items: { $ref: "#/$defs/CrewRow" } } } } } },
    WhereResult: {
      description: "x-saint-elmo/where: today's GET /api/chats/{id}/where.",
      type: "object",
      required: ["sessionId", "kind"],
      properties: { sessionId: { type: "string" }, machine: { type: ["string", "null"] }, checkout: { type: ["string", "null"] }, kind: { type: "string" }, branch: { type: ["string", "null"] }, head: { type: ["string", "null"] }, path: { type: ["string", "null"] }, worktreeId: { type: ["string", "null"] } }
    },
    OutlineResult: {
      description: "x-saint-elmo/outline: today's GET /api/chats/{id}/outline (Orca's conversation outline: every user message, oldest first).",
      type: "object",
      required: ["sessionId", "entries", "omittedEntries"],
      properties: {
        sessionId: { type: "string" },
        entries: { type: "array", items: { type: "object", required: ["itemId", "sequence", "preview", "imageCount"], properties: { itemId: { type: "string" }, sequence: { type: "integer" }, preview: { type: "string", maxLength: 200 }, imageCount: { type: "integer" }, reply: { type: "string", maxLength: 200 }, turnKey: { type: "string" } } } },
        omittedEntries: { type: "integer" }
      }
    },
    HandoffContextResult: {
      description: "x-saint-elmo/handoffContext: today's GET /api/chats/{id}/handoff. The launch is AHP's createSession, with capturedText as the new chat's first message.",
      type: "object",
      required: ["sessionId", "agent", "agents"],
      properties: { sessionId: { type: "string" }, agent: { type: "string" }, agents: { type: "array", items: { type: "string" } }, title: { type: ["string", "null"] }, status: { type: ["string", "null"] }, capturedText: { type: ["string", "null"] }, transcriptPath: { type: ["string", "null"] }, workingDirectory: { type: ["string", "null"] }, worktreeId: { type: ["string", "null"] }, error: { type: ["string", "null"] } }
    },
    ClosedChat: {
      type: "object",
      required: ["sessionId", "title", "agent"],
      properties: { sessionId: { type: "string" }, title: { type: "string" }, agent: { type: "string" }, lastActiveAt: { type: ["integer", "null"] }, messageCount: { type: ["integer", "null"] }, model: { type: ["string", "null"] }, selectable: { type: "boolean" } }
    },
    ClosedParams: { type: "object", required: ["channel"], properties: { channel: { $ref: "#/$defs/RootChannel" }, workspace: { type: "string" }, _meta: { $ref: "#/$defs/Meta" } } },
    ClosedResult: {
      description: "x-saint-elmo/closed: the closed chats per workspace, the panel's quiet fold (today's tree workspaces' closed arrays).",
      type: "object",
      required: ["closed"],
      properties: { closed: { type: "object", additionalProperties: { type: "array", items: { $ref: "#/$defs/ClosedChat" } } } }
    },
    CloseParams: { type: "object", required: ["channel", "stop"], properties: { channel: { $ref: "#/$defs/ChatChannel" }, stop: { type: "boolean", description: "true: the chat is working and the user said stop it. Without it a working chat answers Conflict, data.kind saint-elmo/needsConfirm." }, _meta: { $ref: "#/$defs/Meta" } } },
    CloseResult: { description: "x-saint-elmo/close: today's POST /api/chats/{id}/close.", type: "object", required: ["ok", "sessionId", "stopped"], properties: { ok: { const: true }, sessionId: { type: "string" }, stopped: { type: "boolean" } } },
    ReopenResult: { description: "x-saint-elmo/reopen: today's POST /api/chats/{id}/reopen. params.channel is the closed chat's URI.", type: "object", required: ["ok", "sessionId"], properties: { ok: { const: true }, sessionId: { type: "string" } } },
    RevealParams: {
      type: "object",
      required: ["channel", "action"],
      properties: {
        channel: { oneOf: [{ $ref: "#/$defs/ChatChannel" }, { $ref: "#/$defs/RootChannel" }] },
        action: { enum: ["show", "settings", "add-project", "sign-in", "archive", "delete"] },
        workspace: { type: "string" },
        path: { type: "string" },
        line: { type: "integer", minimum: 1 },
        _meta: { $ref: "#/$defs/Meta" }
      }
    },
    RevealResult: { description: "x-saint-elmo/reveal: today's POST /api/orca/open. Whether the app really came forward only the user can see.", type: "object", required: ["ok", "action", "hint"], properties: { ok: { const: true }, action: { type: "string" }, selected: { type: ["string", "null"] }, hint: { type: "string" } } },
    QueueResumeResult: { description: "x-saint-elmo/queueResume: today's POST /api/chats/{id}/queue/resume ({ok: true}); resumed is false when the queue wasn't paused, which is not an error.", type: "object", required: ["ok"], properties: { ok: { const: true }, resumed: { type: "boolean" } } },
    FindPathsParams: { type: "object", required: ["channel", "query"], properties: { channel: { $ref: "#/$defs/ChatChannel" }, query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 1e3 }, _meta: { $ref: "#/$defs/Meta" } } },
    FindPathsResult: { description: "Draft. x-saint-elmo/findPaths: Quick Open over the chat's folders (Orca: files.searchPaths).", type: "object", required: ["paths"], properties: { paths: { type: "array", items: { type: "object", required: ["uri"], properties: { uri: { type: "string" }, relativePath: { type: "string" }, score: { type: "number" } } } }, truncated: { type: "boolean" } } },
    SearchParams: { type: "object", required: ["channel", "query"], properties: { channel: { $ref: "#/$defs/ChatChannel" }, query: { type: "string" }, regex: { type: "boolean" }, caseSensitive: { type: "boolean" }, wholeWord: { type: "boolean" }, include: { type: "string" }, exclude: { type: "string" }, limit: { type: "integer", minimum: 1 }, _meta: { $ref: "#/$defs/Meta" } } },
    SearchResult: { description: "Draft. x-saint-elmo/search: find in files (Orca: files.search).", type: "object", required: ["matches"], properties: { matches: { type: "array", items: { type: "object", required: ["uri", "line"], properties: { uri: { type: "string" }, line: { type: "integer" }, column: { type: "integer" }, preview: { type: "string" } } } }, truncated: { type: "boolean" } } },
    GitStatusResult: { description: "Draft. x-saint-elmo/gitStatus: the chat folder's git status (Orca: git.status).", type: "object", required: ["files"], properties: { branch: { type: ["string", "null"] }, files: { type: "array", items: { type: "object", required: ["uri", "status"], properties: { uri: { type: "string" }, status: { type: "string" }, staged: { type: "boolean" } } } } } },
    GitDiffParams: { type: "object", required: ["channel"], properties: { channel: { $ref: "#/$defs/ChatChannel" }, uri: { type: "string" }, staged: { type: "boolean" }, _meta: { $ref: "#/$defs/Meta" } } },
    GitDiffResult: { description: "Draft. x-saint-elmo/gitDiff (Orca: git.diff).", type: "object", required: ["diff"], properties: { diff: { type: "string" }, truncated: { type: "boolean" } } },
    UploadStartParams: { type: "object", required: ["channel", "name", "byteLength"], properties: { channel: { $ref: "#/$defs/ChatChannel" }, name: { type: "string", minLength: 1, maxLength: 1024 }, byteLength: { type: "integer", minimum: 0, maximum: 52428800 }, _meta: { $ref: "#/$defs/Meta" } } },
    UploadStartResult: { description: "x-saint-elmo/attachmentUploadStart: today's POST …/attachments/start (minus ok).", type: "object", required: ["uploadId"], properties: { uploadId: { type: "string", minLength: 1 } } },
    UploadAppendParams: { type: "object", required: ["channel", "uploadId", "offset", "contentBase64"], properties: { channel: { $ref: "#/$defs/ChatChannel" }, uploadId: { type: "string" }, offset: { type: "integer", minimum: 0 }, contentBase64: { type: "string", maxLength: 524288 }, _meta: { $ref: "#/$defs/Meta" } } },
    UploadAppendResult: { type: "object", required: ["receivedBytes"], properties: { receivedBytes: { type: "integer", minimum: 0 } } },
    UploadIdParams: { type: "object", required: ["channel", "uploadId"], properties: { channel: { $ref: "#/$defs/ChatChannel" }, uploadId: { type: "string" }, _meta: { $ref: "#/$defs/Meta" } } },
    UploadCommitResult: { description: "x-saint-elmo/attachmentUploadCommit: the file's path in the home's own store, then sent as a resource attachment (file:// URI).", type: "object", required: ["path", "name", "byteLength"], properties: { path: { type: "string" }, name: { type: "string" }, byteLength: { type: "integer" } } },
    UploadAbortResult: { type: "object", required: ["aborted"], properties: { aborted: { const: true } } },
    ItemAction: {
      description: "x-saint-elmo/item: a server action on a chat channel carrying one transcript row exactly as Fire shows it today. Sent beside AHP's own chat actions for the same change, never instead of them; a plain AHP client ignores it.",
      type: "object",
      required: ["type", "item"],
      properties: { type: { const: "x-saint-elmo/item" }, item: { $ref: "#/$defs/ItemView" }, isNew: { type: "boolean" } }
    },
    QueueAction: {
      description: `x-saint-elmo/queue: a server action on a chat channel that replaces ChatState._meta["saint-elmo/queue"] (AHP has no chat action that changes a chat's _meta). Sent whenever the queue's pause, its next card or a card's hold changes. A plain AHP client ignores it.`,
      type: "object",
      required: ["type", "queue"],
      properties: { type: { const: "x-saint-elmo/queue" }, queue: { $ref: "#/$defs/QueueMeta" } }
    },
    CompletedAtMeta: { description: 'ChatInputRequest._meta["saint-elmo/completedAt"]: when the user was through with the page the request asked for, in ms.', type: "integer", minimum: 0 },
    PageFinishedAction: {
      description: 'x-saint-elmo/pageFinished: a server action on a chat channel, for a page a server asked for (ChatInputRequest.url) that the user is through with, as the app tells. It sets ChatInputRequest._meta["saint-elmo/completedAt"] on that request, in the running turn or an ended one. A plain AHP client ignores it.',
      type: "object",
      required: ["type", "requestId", "completedAt"],
      properties: { type: { const: "x-saint-elmo/pageFinished" }, requestId: { type: "string" }, completedAt: { $ref: "#/$defs/CompletedAtMeta" } }
    },
    HomeStateNotification: {
      description: "x-saint-elmo/homeState: a notification on ahp-root:// when the bridge loses or regains its home app (today's 'Orca is not reachable' notice).",
      type: "object",
      required: ["channel", "reachable"],
      properties: { channel: { $ref: "#/$defs/RootChannel" }, reachable: { type: "boolean" }, text: { type: "string" } }
    },
    ErrorData: {
      description: "The data of an x-saint-elmo error. The code is AHP's (InvalidParams -32602, MethodNotFound -32601, NotFound -32008, PermissionDenied -32009, Conflict -32011, InternalError -32603); kind says what Fire should do.",
      type: "object",
      required: ["kind"],
      properties: {
        kind: { enum: ["saint-elmo/needsConfirm", "saint-elmo/refused", "saint-elmo/notOffered", "saint-elmo/homeUnreachable", "saint-elmo/readOnly", "saint-elmo/stale"] },
        text: { type: "string", description: "The home's own words, shown to the user as they are." }
      }
    }
  }
};

// schema/registry.schema.json
var registry_schema_default = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://saint-elmo.local/contract/registry-1.0.schema.json",
  title: "The Fire registry (~/.fire/homes/)",
  description: "Two files per home: <id>.json, written by the agent, and <id>.live.json, written by the running bridge and removed when it stops. Fire reads both as they are. An agent's self-test (check.mjs) writes <id>.check.json and <id>.check.txt beside them (report.schema.json). SAINT_ELMO_HOMES overrides the folder; a test engine with its own FIRE_STATE uses a registry beside that state.",
  $defs: {
    HomeId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,31}$", description: "The file name and the home's id. 'orca' is the id of Fire's own reference bridge." },
    HomeEntry: {
      description: "<id>.json: what the agent wrote, read as it is. Every field is optional: name and agent are shown when given (else the id), a recipe is started when no live bridge is registered, setup.chat names the agent's own chat for the app's card, and check is for the agent's own self-test.",
      type: "object",
      properties: {
        $schema: { type: "string" },
        id: { $ref: "#/$defs/HomeId" },
        name: { type: "string", description: "The home app, as the user knows it: 'My App'. Default: the id." },
        agent: { type: "string", description: "Orca's agent id (codex, claude, opencode, hermes, pi…), for its icon. Default: the id." },
        setup: {
          type: "object",
          properties: {
            chat: { type: "string", description: "The agent's own chat, where the user pasted the message: its id (or session URI) as the bridge lists it. The app's card shows it live." }
          }
        },
        profile: { type: "string" },
        protocolVersions: { type: "array", items: { type: "string" }, description: 'The AHP versions the bridge speaks, e.g. ["1.1.0"].' },
        recipe: {
          type: "object",
          properties: {
            command: { type: "array", items: { type: "string" }, description: "argv. Fire runs it as the user, from cwd, with no shell, when no live bridge is registered, and again if a bridge it started stops. The first element is an absolute path or a program on PATH." },
            cwd: { type: "string", description: "Normally ~/.fire/bridges/<id>/ (the default)." },
            log: { type: "string", description: "Where the bridge's stdout and stderr go (default ~/.fire/homes/<id>.log). Its last error line shows on the app's card when the bridge stops." },
            env: { type: "object", additionalProperties: { type: "string" }, description: "Extra environment. Fire adds SAINT_ELMO_HOME_ID, SAINT_ELMO_HOMES and SAINT_ELMO_LIVE_FILE." }
          }
        },
        check: {
          type: "object",
          description: "For the agent's own self-test (check.mjs), if it runs one.",
          properties: {
            folder: { type: "string", description: "The test chat's folder, e.g. ~/.fire/scratch/<id>/. The self-test's files stay inside it." },
            chat: { type: "string", description: "The test chat's id in the home (the AHP session's id or URI the bridge lists)." },
            model: { type: "string", description: "A cheap model the home offers, for the test turns." },
            permission: { type: "string", description: "The test chat's permission mode." }
          }
        },
        createdAt: { type: "string" },
        notes: { type: "string" }
      }
    },
    LiveFile: {
      description: "<id>.live.json: written by the running bridge, removed when it stops. This is how Fire reaches it. Fire ignores a live file whose process is dead, and a bridge removes its own stale one the next time it starts.",
      type: "object",
      required: ["url", "token", "pid"],
      properties: {
        url: { type: "string", pattern: "^(ws\\+unix:/.+|ws://127\\.0\\.0\\.1:[0-9]{1,5}(/.*)?)$", description: "ws+unix:<absolute socket path> (a unix socket, normally in the registry folder) or ws://127.0.0.1:<port>: Fire connects to nothing else." },
        token: { type: "string", pattern: "^[0-9a-f]{64}$", description: "32 random bytes, hex, fresh at every start. Sent by clients as Authorization: Bearer <token> on the WebSocket upgrade. Lives only here." },
        pid: { type: "integer", minimum: 1 },
        startedAt: { type: "string", format: "date-time" },
        homeVersion: { type: ["string", "null"], description: "The home app's version, as the bridge found it." },
        bridgeVersion: { type: "string" }
      }
    }
  },
  anyOf: [{ $ref: "#/$defs/HomeEntry" }, { $ref: "#/$defs/LiveFile" }]
};

// schema/report.schema.json
var report_schema_default = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://saint-elmo.local/contract/report-1.0.schema.json",
  title: "The self-test's report (<id>.check.json)",
  description: "Written by check.mjs, the self-test an agent can run if it wants one, beside the home's entry, with a short summary in <id>.check.txt. For the agent: Fire doesn't read it.",
  type: "object",
  required: ["home", "contract", "ranAt", "by", "passed", "core", "capabilities", "summary"],
  properties: {
    home: { type: "string" },
    contract: { const: "saint-elmo/1.0" },
    ahp: { type: "string", description: "The AHP version negotiated." },
    ranAt: { type: "string", format: "date-time" },
    durationMs: { type: "integer", minimum: 0 },
    by: { enum: ["engine", "agent", "test"], description: "Who ran it." },
    fingerprint: { type: "string" },
    homeVersion: { type: ["string", "null"] },
    passed: { type: "boolean", description: "All four core parts worked (on a run with keep: Safe and Shown now, and Live and Driven now or kept)." },
    keep: { type: "array", items: { type: "string" }, description: "A run of what changed only (check.mjs --keep): the core checks (live, driven) and capabilities whose last result stands. Safe and Shown always run; Live runs again when a capability being checked needs its turn (usage, items, pace); with driven kept, only its settings step runs. Kept checks are reported as skipped, reason 'Kept from the last check'." },
    declared: { type: "array", items: { type: "string" }, description: "The capabilities the bridge's profile declared on this run." },
    core: {
      type: "object",
      required: ["safe", "shown", "live", "driven"],
      properties: { safe: { $ref: "#/$defs/Check" }, shown: { $ref: "#/$defs/Check" }, live: { $ref: "#/$defs/Check" }, driven: { $ref: "#/$defs/Check" } }
    },
    capabilities: { type: "object", additionalProperties: { $ref: "#/$defs/Check" } },
    created: { type: "array", items: { type: "string" }, description: "Chats the check created (and closed again), for the record." },
    summary: { type: "string", description: "The text of <id>.check.txt." }
  },
  $defs: {
    Check: {
      type: "object",
      required: ["result", "steps"],
      properties: {
        result: { enum: ["passed", "failed", "skipped", "notOffered", "unconfirmed"] },
        reason: { type: "string", description: "For failed: what to fix, in a sentence an agent can act on. For notOffered: the bridge's own reason." },
        steps: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "ok"],
            properties: {
              name: { type: "string" },
              ok: { type: "boolean" },
              detail: { type: "string" },
              ms: { type: "number", minimum: 0 },
              frames: { type: "array", description: "The frames seen, as sent and received (the token redacted).", items: { type: "object", required: ["dir", "at"], properties: { dir: { enum: ["out", "in"] }, at: { type: "number" }, frame: {} } } }
            }
          }
        },
        timings: { type: "object", additionalProperties: { type: "number" }, description: "e.g. firstDeltaMs, maxDeltaGapMs, sendEchoMs." }
      }
    }
  }
};

// check/schema.ts
var DOCS = { "fire": saint_elmo_schema_default, registry: registry_schema_default, report: report_schema_default };
function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}
function typeMatches(v, t) {
  const actual = typeOf(v);
  return actual === t || t === "number" && actual === "integer";
}
function equal(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function check(root, schema, value, path3, out) {
  if (schema === true) return;
  if (schema === false) {
    out.push(`${path3}: not allowed`);
    return;
  }
  if (schema.$ref) {
    const name = String(schema.$ref).replace("#/$defs/", "");
    const target = root.$defs?.[name];
    if (!target) {
      out.push(`${path3}: unknown $ref ${schema.$ref}`);
      return;
    }
    check(root, target, value, path3, out);
  }
  if (schema.type !== void 0) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(value, t))) {
      out.push(`${path3}: expected ${types.join("|")}, got ${typeOf(value)}`);
      return;
    }
  }
  if ("const" in schema && !equal(schema.const, value)) out.push(`${path3}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e) => equal(e, value))) out.push(`${path3}: must be one of ${JSON.stringify(schema.enum)}`);
  if (typeof value === "string") {
    if (schema.minLength !== void 0 && value.length < schema.minLength) out.push(`${path3}: too short`);
    if (schema.maxLength !== void 0 && value.length > schema.maxLength) out.push(`${path3}: too long`);
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) out.push(`${path3}: doesn't match ${schema.pattern}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== void 0 && value < schema.minimum) out.push(`${path3}: below ${schema.minimum}`);
    if (schema.maximum !== void 0 && value > schema.maximum) out.push(`${path3}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== void 0 && value.length < schema.minItems) out.push(`${path3}: needs ${schema.minItems} item(s)`);
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) out.push(`${path3}: items repeat`);
    if (schema.items) value.forEach((v, i) => check(root, schema.items, v, `${path3}/${i}`, out));
    if (schema.contains && !value.some((v) => validateWith(root, schema.contains, v).length === 0)) out.push(`${path3}: lacks a required item`);
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value;
    for (const key of schema.required ?? []) if (!(key in obj)) out.push(`${path3}: missing ${key}`);
    const props = schema.properties ?? {};
    for (const [key, v] of Object.entries(obj)) {
      if (props[key]) check(root, props[key], v, `${path3}/${key}`, out);
      else if (schema.additionalProperties !== void 0) check(root, schema.additionalProperties, v, `${path3}/${key}`, out);
      if (schema.propertyNames) check(root, schema.propertyNames, key, `${path3}/(key ${key})`, out);
    }
  }
  if (schema.oneOf) {
    const passing = schema.oneOf.filter((s) => validateWith(root, s, value).length === 0).length;
    if (passing !== 1) out.push(`${path3}: matches ${passing} of the allowed forms, not exactly one`);
  }
  if (schema.anyOf && !schema.anyOf.some((s) => validateWith(root, s, value).length === 0)) out.push(`${path3}: matches none of the allowed forms`);
  if (schema.not && validateWith(root, schema.not, value).length === 0) out.push(`${path3}: is a form that isn't allowed`);
}
function validateWith(root, schema, value) {
  const out = [];
  check(root, schema, value, "", out);
  return out;
}
function validate(doc, def, value) {
  const root = DOCS[doc];
  const schema = def ? { $ref: `#/$defs/${def}` } : root;
  return validateWith(root, schema, value).slice(0, 8).map((p) => `${def ?? doc}${p}`);
}

// check/checks.ts
var SETTINGS_STEP = "every chat setting is read and written to its current value";
var KEPT = "Kept from the last check.";
var PROMPTS = {
  live: "Fire check (live): list the files in this folder, then say in two short sentences what you see.",
  count: "Fire check (queue): count from 1 to 30, one number per line, without using any tools.",
  queued: "Fire check (queued): count from 1 to 30 again, one number per line, without tools.",
  removed: "Fire check (removed): say the single word zebra.",
  steer: "Fire check (steer): also say the word steered at the end.",
  question: "Fire check (question): ask me for a fruit with your question tool, then repeat my answer.",
  attachments: "Fire check (attachments): name the two attached files and their sizes, without using tools.",
  background: "Fire check (background): run sleep 2 in the background, then say done.",
  stop: "Fire check (stop): count slowly from 1 to 300, one number per line, without tools.",
  pace: "Fire check (pace): say the single word glance.",
  carryOn: "Fire check (continue): say the single word onward."
};
var NEGOTIATION_BASELINES = ["1.0.0"];
var PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
var ERROR = 2;
var IN_PROGRESS = 8;
var INPUT_NEEDED = 24;
var ACTIVITY = 31;
var Recorder = class {
  constructor(link) {
    this.link = link;
  }
  link;
  steps = [];
  timings = {};
  async step(name, fn) {
    const started = Date.now();
    const frameMark = this.link?.frames.length ?? 0;
    try {
      const value = await fn();
      const detail = typeof value === "string" ? value : void 0;
      this.steps.push({ name, ok: true, ...detail ? { detail } : {}, ms: Date.now() - started });
      return value;
    } catch (err) {
      const frames = this.link ? this.link.frames.slice(frameMark).slice(-40) : void 0;
      this.steps.push({ name, ok: false, detail: err.message, ms: Date.now() - started, ...frames?.length ? { frames } : {} });
      return void 0;
    }
  }
  get ok() {
    return this.steps.length > 0 && this.steps.every((s) => s.ok);
  }
  result() {
    const failed = this.steps.find((s) => !s.ok);
    return {
      result: failed ? "failed" : "passed",
      ...failed ? { reason: `${failed.name}: ${failed.detail}` } : {},
      steps: this.steps,
      ...Object.keys(this.timings).length ? { timings: this.timings } : {}
    };
  }
};
function must(condition, message) {
  if (!condition) throw new Error(message);
}
function schemaOk(def, value) {
  const problems = validate("fire", def, value);
  must(problems.length === 0, `not a valid ${def}: ${problems.join("; ")}`);
}
function fileUri(p) {
  return "file://" + p.split("/").map(encodeURIComponent).join("/");
}
function iso() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)];
}
function chatState(ctx, link = ctx.link) {
  return link.states.get(ctx.chat) ?? {};
}
function pendingToolCall(state) {
  for (const part of state?.activeTurn?.responseParts ?? []) {
    if (part.kind === "toolCall" && part.toolCall?.status === "pending-confirmation") return part.toolCall;
  }
  return void 0;
}
function approveOption(options) {
  const approves = (options ?? []).filter((o) => o.kind === "approve");
  approves.sort((a, b) => (a.group ?? 0) - (b.group ?? 0));
  return approves[0];
}
async function startTurn(ctx, text, options = {}) {
  must(!chatState(ctx).activeTurn, "the check chat is still busy with another turn");
  const turnId = `check-${randomUUID()}`;
  const message = { text, origin: { kind: "user" } };
  if (options.attachments) message.attachments = options.attachments;
  const startedAt = ctx.link.now();
  const clientSeq = ctx.link.dispatch(ctx.chat, { type: "chat/turnStarted", turnId, startedAt: iso(), message });
  await ctx.link.waitFor("the turn to start", () => {
    const echo = ctx.link.echoes(clientSeq)[0];
    if (echo?.rejectionReason) throw new Error(`the bridge refused the turn: ${echo.rejectionReason}`);
    return echo;
  }, 3e4);
  if (options.approve !== "manual") autoApprove(ctx, turnId);
  return { turnId, clientSeq, startedAt };
}
function autoApprove(ctx, turnId) {
  const answered = /* @__PURE__ */ new Set();
  const tick = () => {
    const state = chatState(ctx);
    if (state.activeTurn?.id !== turnId) return true;
    const call = pendingToolCall(state);
    if (call && !answered.has(call.toolCallId)) {
      const option = approveOption(call.options);
      answered.add(call.toolCallId);
      ctx.link.dispatch(ctx.chat, {
        type: "chat/toolCallConfirmed",
        turnId,
        toolCallId: call.toolCallId,
        approved: true,
        confirmed: "user-action",
        ...option ? { selectedOptionId: option.id } : {}
      });
    }
    return false;
  };
  void ctx.link.waitFor("the turn to end", tick, ctx.turnTimeoutMs * 2).catch(() => {
  });
}
function finishedTurn(ctx, turnId, link = ctx.link) {
  return (chatState(ctx, link).turns ?? []).find((t) => t.id === turnId);
}
async function waitTurnEnd(ctx, turnId) {
  const turn = await ctx.link.waitFor(`turn ${turnId} to end`, () => finishedTurn(ctx, turnId), ctx.turnTimeoutMs);
  const complete = ctx.link.actions(ctx.chat, "chat/turnComplete").find((s) => s.params.action.turnId === turnId);
  if (complete) ctx.lastTurnComplete = { serverSeq: complete.params.serverSeq, at: complete.at };
  return turn;
}
async function stopTurn(ctx, turnId) {
  const started = chatState(ctx).activeTurn?.startedAt;
  const duration = started ? Math.max(0, Date.now() - Date.parse(started)) : 0;
  const seq = ctx.link.dispatch(ctx.chat, { type: "chat/turnCancelled", turnId, duration });
  await ctx.link.waitFor("the stop to be answered", () => ctx.link.echoes(seq)[0] || finishedTurn(ctx, turnId), 3e4);
  const echo = ctx.link.echoes(seq)[0];
  if (echo?.rejectionReason && !finishedTurn(ctx, turnId)) throw new Error(`Stop was refused: ${echo.rejectionReason}`);
  return waitTurnEnd(ctx, turnId);
}
async function stopOrMiss(ctx, turnId) {
  const already = finishedTurn(ctx, turnId);
  if (already) return { t: already, missed: already.state !== "cancelled" };
  const started = chatState(ctx).activeTurn?.startedAt;
  const duration = started ? Math.max(0, Date.now() - Date.parse(started)) : 0;
  const seq = ctx.link.dispatch(ctx.chat, { type: "chat/turnCancelled", turnId, duration });
  await ctx.link.waitFor("the stop to be answered", () => ctx.link.echoes(seq)[0] || finishedTurn(ctx, turnId), 3e4);
  const refusal = ctx.link.echoes(seq)[0]?.rejectionReason;
  const t = await waitTurnEnd(ctx, turnId);
  return { t, missed: t.state !== "cancelled", refusal };
}
async function waitActive(ctx, turnId) {
  await ctx.link.waitFor("the turn to be running", () => chatState(ctx).activeTurn?.id === turnId || finishedTurn(ctx, turnId), 3e4);
}
function queued(ctx) {
  return chatState(ctx).queuedMessages ?? [];
}
function setPending(ctx, kind, id, text) {
  return ctx.link.dispatch(ctx.chat, { type: "chat/pendingMessageSet", kind, id, message: { text, origin: { kind: "user" } } });
}
function startedWith(ctx, queuedId) {
  return ctx.link.actions(ctx.chat, "chat/turnStarted").find((s) => s.params.action.queuedMessageId === queuedId)?.params.action;
}
function expectedVersion(offered) {
  const re = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  const parse = (v) => {
    const m = re.exec(v);
    if (!m || m[0] !== v) throw new Error("invalid");
    return [+m[1], +m[2], +m[3]];
  };
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  try {
    let selected = null;
    for (const v of offered) {
      const [ma, mi, pa] = parse(v);
      const ok = NEGOTIATION_BASELINES.some((base) => {
        const [bm, bn, bp] = parse(base);
        return ma === bm && (ma > 0 || mi === bn) && (ma > 0 || mi > 0 || pa === bp) && cmp([ma, mi, pa], [bm, bn, bp]) >= 0;
      });
      if (ok && (selected === null || cmp(parse(v), parse(selected)) > 0)) selected = v;
    }
    return selected;
  } catch {
    return "invalid";
  }
}
async function rawRequest(url, token, method, params) {
  const t = await openSocket(url, { token });
  try {
    t.send({ jsonrpc: "2.0", id: 1, method, params });
    for (; ; ) {
      const frame = await Promise.race([t.recv(), new Promise((_, rej) => setTimeout(() => rej(new Error(`no answer to ${method}`)), 1e4))]);
      if (!frame) throw new Error(`the bridge closed the connection during ${method}`);
      if (frame.kind !== "text") continue;
      const msg = JSON.parse(frame.text);
      if (msg.id === 1) return msg;
    }
  } finally {
    t.close();
  }
}
async function refusedStatus(url, opts) {
  try {
    const t = await openSocket(url, opts);
    t.close();
    return 101;
  } catch (err) {
    if (err instanceof Refused) return err.status;
    throw err;
  }
}
async function checkSafe(ctx, rec) {
  const uid = process.getuid?.() ?? -1;
  await rec.step("the live file's process is alive and the user's", () => {
    const pid = Number(ctx.live.pid);
    process.kill(pid, 0);
    const procUid = Number(execFileSync("ps", ["-o", "uid=", "-p", String(pid)]).toString().trim());
    must(procUid === uid, `the bridge (pid ${pid}) runs as uid ${procUid}, not this user`);
  });
  await rec.step("it listens only on a unix socket or 127.0.0.1", () => {
    must(/^(ws\+unix:\/.+|ws:\/\/127\.0\.0\.1:\d{1,5}(\/.*)?)$/.test(ctx.url), `the live file's url is ${ctx.url}`);
    return ctx.url.startsWith("ws+unix:") ? "a unix socket" : "127.0.0.1";
  });
  await rec.step("no token, a wrong token and a browser Origin are refused", async () => {
    const none = await refusedStatus(ctx.url, {});
    const wrong = await refusedStatus(ctx.url, { token: "f".repeat(64) });
    const origin = await refusedStatus(ctx.url, { token: ctx.token, origin: "http://example.invalid" });
    must(none !== 101, "a connection without a token was accepted");
    must(wrong !== 101, "a connection with a wrong token was accepted");
    must(origin !== 101, "a connection with a browser Origin header was accepted");
    return `refused with HTTP ${none}, ${wrong}, ${origin}`;
  });
  await rec.step("ping is answered before initialize", async () => {
    const answer = await rawRequest(ctx.url, ctx.token, "ping", { channel: ROOT });
    must(answer.result !== void 0 && !answer.error, `ping before initialize got ${JSON.stringify(answer.error ?? answer)}`);
  });
  await rec.step("AHP's version negotiation cases pass (for the profile's 1.x baseline)", async () => {
    for (const c of version_negotiation_default) {
      const want = c.invalid ? "invalid" : expectedVersion(c.offered);
      const answer = await rawRequest(ctx.url, ctx.token, "initialize", { channel: ROOT, protocolVersions: c.offered, clientId: `check-negotiation-${randomUUID()}` });
      if (want === "invalid") must(answer.error, `offering ${JSON.stringify(c.offered)} should be refused as invalid`);
      else if (want === null) must(
        answer.error?.code === -32005 && Array.isArray(answer.error?.data?.supportedVersions),
        `offering ${JSON.stringify(c.offered)} should give UnsupportedProtocolVersion (-32005) with supportedVersions, got ${JSON.stringify(answer.error ?? answer.result?.protocolVersion)}`
      );
      else must(answer.result?.protocolVersion === want, `offering ${JSON.stringify(c.offered)} should pick ${want}, got ${JSON.stringify(answer.result?.protocolVersion ?? answer.error)}`);
    }
    return `${version_negotiation_default.length} cases`;
  });
  await rec.step("the profile reads", () => {
    if (!ctx.link.profile) return "a plain AHP host: no saint-elmo/1.0 profile, so only the core is tried";
    schemaOk("ProfileResult", ctx.link.profile);
    return `profile ${PROFILE}: ${ctx.link.profile.capabilities.length} capabilities, ${Object.keys(ctx.link.profile.notOffered ?? {}).length} not offered`;
  });
  await rec.step("every chat has Fire's window tools (windowTools)", () => {
    must(ctx.link.profile, "a plain AHP host gives its chats no window tools: answer with the profile and windowTools");
    const tools = ctx.link.profile.windowTools;
    must(tools === true, typeof tools === "string" ? `its chats lack Fire's window tools: ${tools}` : "the profile doesn't say windowTools: give every chat FIRE_WINDOW_MCP (GUIDE.md, Fire's window in every chat)");
    return "every chat the bridge starts or resumes";
  });
}
async function checkTokenNotLogged(ctx, rec) {
  await rec.step("the token isn't in the recipe's log", () => {
    const log = ctx.logPath;
    if (!log || !fs.existsSync(log)) return "no log file yet";
    must(!fs.readFileSync(log, "utf8").includes(ctx.token), `the token appears in ${log}`);
  });
}
async function findCheckChat(ctx) {
  const want = String(ctx.entry.check.chat);
  const listed = await ctx.link.request("listSessions", { channel: ROOT });
  const items = listed?.items ?? [];
  const bare = want.replace(/^ahp-(session|chat):\//, "");
  const found = items.find((s) => s.resource === want || s.resource === `ahp-session:/${bare}` || s.resource.endsWith(`/${bare}`) || s._meta?.["saint-elmo/agentRef"]?.id === bare || (s.chats ?? []).some((c) => c.resource === want || c.resource.endsWith(`/${bare}`)));
  must(found, `listSessions doesn't list the check chat ${want}`);
  ctx.session = found.resource;
  const session = await ctx.link.subscribe(ctx.session);
  const chat = session?.defaultChat ?? session?.chats?.[0]?.resource;
  must(chat, `the check chat's session ${ctx.session} has no chat`);
  ctx.chat = chat;
  await ctx.link.subscribe(ctx.chat, { _meta: { "saint-elmo/pace": "live" } });
}
async function checkShown(ctx, rec) {
  await rec.step("listSessions lists the check chat, and subscribe answers with snapshots", async () => {
    await findCheckChat(ctx);
    must(chatState(ctx).resource === ctx.chat, "the chat snapshot names another resource");
    return `${ctx.session} → ${ctx.chat}`;
  });
  await rec.step("every session has its folder, provider and status", async () => {
    const listed = await ctx.link.request("listSessions", { channel: ROOT });
    for (const s of listed?.items ?? []) {
      must(typeof s.provider === "string" && s.provider, `${s.resource} has no provider`);
      must(typeof s.status === "number", `${s.resource} has no status`);
      must((s.workingDirectories?.length ?? 0) > 0 || s.project?.uri, `${s.resource} has neither workingDirectories nor project`);
    }
    return `${listed?.items?.length ?? 0} sessions`;
  });
  if (ctx.link.profile) {
    await rec.step("the tree fields are valid", async () => {
      const listed = await ctx.link.request("listSessions", { channel: ROOT });
      for (const s of listed?.items ?? []) {
        const meta = s._meta ?? {};
        if (meta["saint-elmo/tree"] !== void 0) schemaOk("TreeMeta", meta["saint-elmo/tree"]);
        if (meta["saint-elmo/status"] !== void 0) schemaOk("StatusWord", meta["saint-elmo/status"]);
        if (meta["saint-elmo/agentRef"] !== void 0) schemaOk("AgentRefMeta", meta["saint-elmo/agentRef"]);
      }
      const check2 = (listed?.items ?? []).find((s) => s.resource === ctx.session);
      must(check2?._meta?.["saint-elmo/check"] === true, 'the check chat is not marked _meta["saint-elmo/check"], so it would show in the panel');
    });
  }
}
async function checkShownAtEnd(ctx, rec) {
  await rec.step("serverSeq always rises", () => {
    must(ctx.link.seqProblems.length === 0, ctx.link.seqProblems.slice(0, 3).join("; "));
    return `last serverSeq ${ctx.link.lastSeq}`;
  });
  await rec.step("reconnect replays or sends a fresh snapshot", async () => {
    const other = new Link(ctx.url, ctx.token, 3e4);
    await other.open();
    await other.initialize();
    await other.subscribe(ctx.chat);
    const last = other.lastSeq;
    other.transport.destroy();
    const seq = ctx.link.dispatch(ctx.chat, { type: "chat/isReadChanged", isRead: true });
    await ctx.link.waitFor("the read mark to be answered", () => ctx.link.echoes(seq)[0], 2e4);
    const again = new Link(ctx.url, ctx.token, 3e4);
    again.clientId = other.clientId;
    await again.open();
    const result = await again.request("reconnect", { channel: ROOT, clientId: other.clientId, lastSeenServerSeq: last, subscriptions: [ctx.chat] });
    again.states.set(ctx.chat, other.states.get(ctx.chat));
    again.fromSeq.set(ctx.chat, other.fromSeq.get(ctx.chat) ?? 0);
    again.lastSeq = last;
    if (result?.type === "replay") for (const env of result.actions ?? []) again.applyEnvelope(env);
    else for (const snap of result?.snapshots ?? []) again.applySnapshot(snap);
    must(result?.type === "replay" || result?.type === "snapshot", `reconnect answered ${JSON.stringify(result)?.slice(0, 120)}`);
    await again.close();
    must(
      JSON.stringify(plain(again.states.get(ctx.chat))) === JSON.stringify(plain(chatState(ctx))),
      `after reconnect (${result.type}) the chat state differs from the live one`
    );
    return result.type;
  });
  await rec.step("the state AHP's reducers build from the actions equals a fresh snapshot", async () => {
    const fresh = new Link(ctx.url, ctx.token, 3e4);
    await fresh.open();
    await fresh.initialize();
    const bad = [];
    for (const channel of [ctx.chat, ctx.session, ROOT]) {
      const snap = channel === ROOT ? fresh.states.get(ROOT) : await fresh.subscribe(channel);
      const mine = ctx.link.states.get(channel);
      if (JSON.stringify(sortKeys(plain(snap))) !== JSON.stringify(sortKeys(plain(mine)))) bad.push(firstDifference(channel, plain(mine), plain(snap)));
    }
    await fresh.close();
    must(bad.length === 0, bad.join("; "));
  });
}
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
function firstDifference(channel, mine, snap, at = "") {
  if (JSON.stringify(sortKeys(mine)) === JSON.stringify(sortKeys(snap))) return "";
  if (mine && snap && typeof mine === "object" && typeof snap === "object") {
    for (const k of /* @__PURE__ */ new Set([...Object.keys(mine), ...Object.keys(snap)])) {
      const d = firstDifference(channel, mine[k], snap[k], `${at}/${k}`);
      if (d) return d;
    }
  }
  return `${channel}${at || "/"}: reduced ${JSON.stringify(mine)?.slice(0, 80)} but the snapshot has ${JSON.stringify(snap)?.slice(0, 80)}`;
}
async function checkLive(ctx, rec) {
  let turnId = "";
  await rec.step("a turn in the check chat starts", async () => {
    const t = await startTurn(ctx, PROMPTS.live);
    turnId = t.turnId;
    ctx.liveTurn = { turnId, startedAt: t.startedAt };
    must(ctx.link.echoes(t.clientSeq).length === 1, "the turn came back more than once");
  });
  if (!turnId) return;
  const turn = await rec.step("the turn completes", async () => {
    const t = await waitTurnEnd(ctx, turnId);
    must(t.state === "complete", `the turn ended as ${t.state}`);
    return t;
  });
  await rec.step("its text grows with a delta at least every 250 ms", () => {
    const growth = /* @__PURE__ */ new Map();
    for (const s of ctx.link.actions(ctx.chat)) {
      const a = s.params.action;
      if (a.turnId !== turnId) continue;
      if (a.type === "chat/delta" || a.type === "chat/responsePart" && a.part?.kind === "markdown") {
        const id = a.type === "chat/delta" ? a.partId : a.part.id;
        growth.set(id, [...growth.get(id) ?? [], s.at]);
      }
    }
    const gaps = [];
    let events = 0;
    for (const times of growth.values()) {
      events += times.length;
      for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
    }
    must(events >= 2, `the reply arrived in ${events} piece(s); Fire needs it streamed`);
    const p95 = percentile(gaps, 95);
    rec.timings.deltaGapP95Ms = p95;
    rec.timings.deltaGapMaxMs = gaps.length ? Math.max(...gaps) : 0;
    rec.timings.textEvents = events;
    must(p95 <= 250, `95% of the gaps between text deltas should be at most 250 ms; it was ${p95} ms (a polling bridge reads too slowly)`);
    return `${events} text events, p95 gap ${p95} ms, max ${rec.timings.deltaGapMaxMs} ms`;
  });
  await rec.step("a tool call opens and closes", () => {
    const parts = turn?.responseParts ?? finishedTurn(ctx, turnId)?.responseParts ?? [];
    const calls = parts.filter((p) => p.kind === "toolCall");
    must(calls.length > 0, "the turn had no tool call (it was asked to list the files)");
    must(calls.every((p) => ["completed", "cancelled"].includes(p.toolCall.status)), "a tool call was left open");
    const start = ctx.link.actions(ctx.chat, "chat/toolCallStart").filter((s) => s.params.action.turnId === turnId).length;
    must(start > 0, "no chat/toolCallStart was sent for it");
    return `${calls.length} tool call(s)`;
  });
}
async function checkDriven(ctx, rec) {
  await rec.step("a send comes back with the check's clientSeq, exactly once", () => {
    must(ctx.liveTurn, "no turn was sent (Live failed to start)");
    const echoes = ctx.link.seen.filter((s) => s.kind === "action" && s.params.action?.type === "chat/turnStarted" && s.params.action.turnId === ctx.liveTurn.turnId);
    must(echoes.length === 1, `the send came back ${echoes.length} times`);
    must(echoes[0].params.origin?.clientId === ctx.link.clientId, "the echo doesn't carry the check's clientId and clientSeq");
  });
  let first = "";
  let next = "";
  await rec.step("a message queued during a turn shows in queuedMessages and becomes the next turn; a removed one never reaches the agent", async () => {
    first = (await startTurn(ctx, PROMPTS.count)).turnId;
    await waitActive(ctx, first);
    must(!finishedTurn(ctx, first), "the turn ended before a message could be queued");
    setPending(ctx, "queued", "check-q1", PROMPTS.queued);
    setPending(ctx, "queued", "check-q2", PROMPTS.removed);
    await ctx.link.waitFor("both messages in queuedMessages", () => ["check-q1", "check-q2"].every((id) => queued(ctx).some((m) => m.id === id)), 3e4);
    ctx.link.dispatch(ctx.chat, { type: "chat/pendingMessageRemoved", kind: "queued", id: "check-q2" });
    await ctx.link.waitFor("the removed message to leave the queue", () => !queued(ctx).some((m) => m.id === "check-q2"), 3e4);
    await waitTurnEnd(ctx, first);
    const action = await ctx.link.waitFor("the queued message to start the next turn", () => startedWith(ctx, "check-q1"), 6e4);
    must(action.message?.text === PROMPTS.queued, "the next turn did not carry the queued words");
    next = action.turnId;
    must(!startedWith(ctx, "check-q2"), "the removed message started a turn");
  });
  await rec.step("Stop ends the turn as cancelled", async () => {
    must(next, "no running turn to stop (the queue step failed)");
    await waitActive(ctx, next);
    let { t, missed, refusal } = await stopOrMiss(ctx, next);
    let detail = "the queued turn";
    if (missed) {
      const again = (await startTurn(ctx, PROMPTS.stop)).turnId;
      await waitActive(ctx, again);
      await ctx.link.waitFor("the long turn to stream", () => finishedTurn(ctx, again) || (chatState(ctx).activeTurn?.responseParts ?? []).some((p) => p.kind === "markdown"), ctx.turnTimeoutMs);
      ({ t, missed, refusal } = await stopOrMiss(ctx, again));
      detail = "a long turn, after the queued one ended before Stop reached it";
    }
    must(!missed, refusal ? `Stop was refused: ${refusal} (twice; the second time on a long turn that was still streaming)` : `the stopped turn ended as ${t.state}, twice (the second time on a long turn that was still streaming)`);
    must(t.state === "cancelled", `the stopped turn ended as ${t.state}`);
    must(!ctx.link.actions(ctx.chat, "chat/turnStarted").some((s) => s.params.action.message?.text === PROMPTS.removed), "the removed message reached the agent");
    return `stopped ${detail}`;
  });
  await checkSettings(ctx, rec);
}
async function checkSettings(ctx, rec) {
  await rec.step(SETTINGS_STEP, async () => {
    const state = chatState(ctx);
    const schema = state.config?.schema ?? ctx.link.states.get(ctx.session)?.config?.schema;
    const values = state.config?.values ?? {};
    const props = Object.entries(schema?.properties ?? {}).filter(([, p]) => p.chatMutable);
    if (!props.length) return "no chatMutable settings declared";
    const config = Object.fromEntries(props.map(([k, p]) => [k, values[k] ?? p.default]));
    const seq = ctx.link.dispatch(ctx.chat, { type: "chat/configChanged", config });
    const echo = await ctx.link.waitFor("the settings write to be answered", () => ctx.link.echoes(seq)[0], 3e4);
    must(!echo.rejectionReason, `writing the current values was refused: ${echo.rejectionReason}`);
    for (const [k, v] of Object.entries(config)) must(JSON.stringify(chatState(ctx).config?.values?.[k] ?? v) === JSON.stringify(v), `${k} changed`);
    return props.map(([k]) => k).join(", ");
  });
}
async function x(ctx, method, params) {
  return ctx.link.request(method, params);
}
var CAPS = {
  async usage(ctx, rec) {
    await rec.step("a turn reports usage", () => {
      must(ctx.liveTurn, "no live turn");
      must(ctx.link.actions(ctx.chat, "chat/usage").some((s) => s.params.action.turnId === ctx.liveTurn.turnId), "no chat/usage for the live turn");
    });
  },
  async items(ctx, rec) {
    await rec.step("every x-saint-elmo/item is a valid ItemView", () => {
      const items = ctx.link.actions(ctx.chat, "x-saint-elmo/item");
      must(items.length > 0, "no x-saint-elmo/item was sent during the turns");
      for (const s of items) schemaOk("ItemAction", s.params.action);
      return `${items.length} items`;
    });
  },
  async workspaces(ctx, rec) {
    await rec.step("the workspaces are valid and every session names one", async () => {
      const ws = await x(ctx, "x-saint-elmo/workspaces", { channel: ROOT });
      schemaOk("WorkspacesResult", ws);
      const ids = new Set(ws.workspaces.map((w) => w.id));
      const listed = await ctx.link.request("listSessions", { channel: ROOT });
      for (const s of listed.items) {
        const w = s._meta?.["saint-elmo/tree"]?.workspace;
        must(w && ids.has(w), `${s.resource} names workspace ${w}, which x-saint-elmo/workspaces doesn't list`);
      }
    });
  },
  async statusWords(ctx, rec) {
    await rec.step("every session's status word agrees with its AHP status bits", async () => {
      const listed = await ctx.link.request("listSessions", { channel: ROOT });
      for (const s of listed.items) {
        const word = s._meta?.["saint-elmo/status"];
        must(word, `${s.resource} has no status word`);
        const bits = s.status & ACTIVITY;
        const ok = bits === INPUT_NEEDED ? word === "blocked" : bits === IN_PROGRESS ? word === "working" : bits === ERROR ? word === "failed" : ["done", "idle", "waiting"].includes(word);
        must(ok, `${s.resource} says ${word} but its bits say ${bits}`);
      }
    });
  },
  async agentRef(ctx, rec) {
    await rec.step("every session carries the agent's own id", async () => {
      const listed = await ctx.link.request("listSessions", { channel: ROOT });
      for (const s of listed.items) schemaOk("AgentRefMeta", s._meta?.["saint-elmo/agentRef"]);
    });
  },
  async crew(ctx, rec) {
    await rec.step("the check chat's crew reads", async () => {
      const crew = await x(ctx, "x-saint-elmo/crew", { channel: ctx.chat });
      schemaOk("CrewSnapshot", crew);
      const s = crew.sections;
      return `${crew.status}: ${s.managedBy.length} managing it, ${s.managing.length} managed, ${s.talkingWith.length} talking with`;
    });
  },
  async where(ctx, rec) {
    await rec.step("the where line reads", async () => schemaOk("WhereResult", await x(ctx, "x-saint-elmo/where", { channel: ctx.chat })));
  },
  async outline(ctx, rec) {
    await rec.step("the outline lists the check chat's messages", async () => {
      const o = await x(ctx, "x-saint-elmo/outline", { channel: ctx.chat });
      schemaOk("OutlineResult", o);
      must(o.entries.length > 0, "the outline is empty after several turns");
      return `${o.entries.length} entries`;
    });
  },
  async olderHistory(ctx, rec) {
    await rec.step("turns before a cursor load", async () => {
      const other = new Link(ctx.url, ctx.token, 3e4);
      await other.open();
      await other.initialize();
      const state = await other.subscribe(ctx.chat, { view: { turns: 1 } });
      const cursor = state?.turnsNextCursor;
      const total = (chatState(ctx).turns ?? []).length;
      try {
        must(cursor, `subscribe with view.turns 1 gave no turnsNextCursor, though the chat has ${total} turns`);
        await other.request("fetchTurns", { channel: ctx.chat, cursor });
        await other.waitFor("chat/turnsLoaded", () => other.actions(ctx.chat, "chat/turnsLoaded")[0], 3e4);
        must((other.states.get(ctx.chat).turns ?? []).length > (state.turns ?? []).length, "no older turns were loaded");
      } finally {
        await other.close();
      }
    });
  },
  async steer(ctx, rec) {
    await rec.step("a steering message reaches the running turn without stopping it", async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.count);
      await waitActive(ctx, turnId);
      setPending(ctx, "steering", "check-s1", PROMPTS.steer);
      const restart = ctx.link.profile?.dialect?.steer === "restart";
      await ctx.link.waitFor("the steering message to be taken", () => ctx.link.actions(ctx.chat, "chat/pendingMessageRemoved").some((s) => s.params.action.id === "check-s1") || startedWith(ctx, "check-s1") || restart && ctx.link.actions(ctx.chat, "chat/turnStarted").some((s) => s.params.action.message?.text === PROMPTS.steer), ctx.turnTimeoutMs);
      const t = await waitTurnEnd(ctx, turnId);
      if (!restart) must(t.state === "complete", `the steered turn ended as ${t.state}`);
      const follow = startedWith(ctx, "check-s1");
      if (follow && !finishedTurn(ctx, follow.turnId)) await waitTurnEnd(ctx, follow.turnId);
      return restart ? "restart dialect" : "injected";
    });
  },
  async queueEdit(ctx, rec) {
    await rec.step("a queued card is reordered and edited", async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.count);
      await waitActive(ctx, turnId);
      setPending(ctx, "queued", "check-e1", "Fire check (edit): say one.");
      setPending(ctx, "queued", "check-e2", "Fire check (edit): say two.");
      await ctx.link.waitFor("both cards", () => ["check-e1", "check-e2"].every((id) => queued(ctx).some((m) => m.id === id)), 3e4);
      ctx.link.dispatch(ctx.chat, { type: "chat/queuedMessagesReordered", order: ["check-e2", "check-e1"] });
      await ctx.link.waitFor("the new order", () => queued(ctx).map((m) => m.id).join() === "check-e2,check-e1", 3e4);
      setPending(ctx, "queued", "check-e1", "Fire check (edit): say uno.");
      await ctx.link.waitFor("the edit", () => queued(ctx).find((m) => m.id === "check-e1")?.message.text.endsWith("uno."), 3e4);
      for (const id of ["check-e1", "check-e2"]) ctx.link.dispatch(ctx.chat, { type: "chat/pendingMessageRemoved", kind: "queued", id });
      await ctx.link.waitFor("the cards to go", () => !queued(ctx).some((m) => m.id.startsWith("check-e")), 3e4);
      if (!finishedTurn(ctx, turnId)) await stopTurn(ctx, turnId);
    });
  },
  async queuePause(ctx, rec) {
    await rec.step("a Stop with a card waiting pauses the queue; Resume lifts it", async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.count);
      await waitActive(ctx, turnId);
      setPending(ctx, "queued", "check-p1", PROMPTS.queued);
      await ctx.link.waitFor("the card", () => queued(ctx).some((m) => m.id === "check-p1"), 3e4);
      await stopTurn(ctx, turnId);
      const meta = await ctx.link.waitFor("the queue to pause", () => chatState(ctx)._meta?.["saint-elmo/queue"]?.queuePause && chatState(ctx)._meta["saint-elmo/queue"], 3e4);
      schemaOk("QueueMeta", meta);
      must(!startedWith(ctx, "check-p1"), "the card was sent although the queue is paused");
      const resumed = await x(ctx, "x-saint-elmo/queueResume", { channel: ctx.chat });
      schemaOk("QueueResumeResult", resumed);
      const started = await ctx.link.waitFor("the card to start after Resume", () => startedWith(ctx, "check-p1"), 6e4);
      await waitActive(ctx, started.turnId);
      if (!finishedTurn(ctx, started.turnId)) await stopTurn(ctx, started.turnId);
    });
  },
  async questions(ctx, rec) {
    await rec.step("an input request is answered", async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.question);
      const request = await ctx.link.waitFor("a question", () => {
        for (const p of chatState(ctx).activeTurn?.responseParts ?? []) if (p.kind === "inputRequest" && p.response === void 0) return p.request;
        return finishedTurn(ctx, turnId) ? { finished: true } : void 0;
      }, ctx.turnTimeoutMs);
      must(!request.finished, "the turn ended without asking a question");
      const answers = {};
      for (const q of request.questions ?? []) {
        const value = q.kind === "number" ? { kind: "number", value: 1 } : q.kind === "boolean" ? { kind: "boolean", value: true } : q.kind === "singleSelect" ? { kind: "selected", value: q.options?.[0]?.id } : { kind: "text", value: "mango" };
        answers[q.id] = { state: "submitted", value };
      }
      ctx.link.dispatch(ctx.chat, { type: "chat/inputCompleted", requestId: request.id, response: "accept", answers });
      const t = await waitTurnEnd(ctx, turnId);
      must(t.state === "complete", `the turn ended as ${t.state}`);
    });
  },
  async attachments(ctx, rec) {
    await rec.step("an image and a text file are sent with a turn and read back", async () => {
      const png = path.join(ctx.folder, "fire-check.png");
      const txt = path.join(ctx.folder, "fire-check.txt");
      fs.writeFileSync(png, PNG);
      fs.writeFileSync(txt, "Fire check: a small text file.\n");
      const attachments = [
        { type: "resource", label: "fire-check.png", displayKind: "image", uri: fileUri(png), contentType: "image/png", sizeHint: PNG.length },
        { type: "resource", label: "fire-check.txt", displayKind: "document", uri: fileUri(txt), contentType: "text/plain" }
      ];
      const { turnId } = await startTurn(ctx, PROMPTS.attachments, { attachments });
      const t = await waitTurnEnd(ctx, turnId);
      must(t.state === "complete", `the turn ended as ${t.state}`);
      must((t.message.attachments ?? []).length === 2, "the turn lost its attachments");
      for (const [file, att] of [[png, attachments[0]], [txt, attachments[1]]]) {
        const back = await ctx.link.request("resourceRead", { channel: ROOT, uri: att.uri, encoding: "base64" });
        must(Buffer.from(back.data, "base64").equals(fs.readFileSync(file)), `${att.label} read back differs`);
      }
    });
  },
  async attachmentUpload(ctx, rec) {
    await rec.step("bytes go into the home's own store and come back as a path", async () => {
      const data = Buffer.from("Fire check upload\n");
      const start = await x(ctx, "x-saint-elmo/attachmentUploadStart", { channel: ctx.chat, name: "fire-upload.txt", byteLength: data.length });
      schemaOk("UploadStartResult", start);
      schemaOk("UploadAppendResult", await x(ctx, "x-saint-elmo/attachmentUploadAppend", { channel: ctx.chat, uploadId: start.uploadId, offset: 0, contentBase64: data.toString("base64") }));
      const done = await x(ctx, "x-saint-elmo/attachmentUploadCommit", { channel: ctx.chat, uploadId: start.uploadId });
      schemaOk("UploadCommitResult", done);
      must(fs.existsSync(done.path) && fs.readFileSync(done.path).equals(data), `the stored file ${done.path} is missing or differs`);
    });
  },
  async files(ctx, rec) {
    await rec.step("list, read, resolve; a stale ifMatch refused; create, move and delete, all inside the check folder", async () => {
      const dir = path.join(ctx.folder, `fire-check-files-${process.pid}`);
      const q = (p) => fileUri(p);
      await ctx.link.request("resourceMkdir", { channel: ROOT, uri: q(dir) });
      const note = path.join(dir, "note.txt");
      await ctx.link.request("resourceWrite", { channel: ROOT, uri: q(note), data: "first", encoding: "utf-8", createOnly: true });
      const listed = await ctx.link.request("resourceList", { channel: ROOT, uri: q(dir) });
      must(listed.entries.some((e) => e.name === "note.txt"), "resourceList does not show the new file");
      const read = await ctx.link.request("resourceRead", { channel: ROOT, uri: q(note), encoding: "utf-8" });
      must(read.data === "first", "resourceRead gave other content");
      const before = await ctx.link.request("resourceResolve", { channel: ROOT, uri: q(note) });
      must(before.etag, "resourceResolve gives no etag");
      await ctx.link.request("resourceWrite", { channel: ROOT, uri: q(note), data: "second", encoding: "utf-8", ifMatch: before.etag });
      let refused = false;
      try {
        await ctx.link.request("resourceWrite", { channel: ROOT, uri: q(note), data: "third", encoding: "utf-8", ifMatch: before.etag });
      } catch (err) {
        refused = err?.code === -32011 || /conflict/i.test(String(err?.message));
      }
      must(refused, "a write with a stale ifMatch was not refused with Conflict");
      await ctx.link.request("resourceMove", { channel: ROOT, source: q(note), destination: q(path.join(dir, "moved.txt")) });
      must(fs.existsSync(path.join(dir, "moved.txt")), "resourceMove did not move the file");
      await ctx.link.request("resourceDelete", { channel: ROOT, uri: q(dir), recursive: true });
      must(!fs.existsSync(dir), "resourceDelete left the folder");
    });
  },
  async search(ctx, rec) {
    await rec.step("a path search and a text search in the check folder", async () => {
      const needle = `needle-${randomUUID().slice(0, 8)}`;
      const file = path.join(ctx.folder, "fire-check-search.txt");
      fs.writeFileSync(file, `look: ${needle}
`);
      try {
        const paths = await x(ctx, "x-saint-elmo/findPaths", { channel: ctx.chat, query: "fire-check-search" });
        schemaOk("FindPathsResult", paths);
        must(paths.paths.some((p) => p.uri.endsWith("fire-check-search.txt")), "findPaths did not find the file");
        const found = await x(ctx, "x-saint-elmo/search", { channel: ctx.chat, query: needle });
        schemaOk("SearchResult", found);
        must(found.matches.length > 0, "search did not find the text");
      } finally {
        fs.rmSync(file, { force: true });
      }
    });
  },
  async git(ctx, rec) {
    await rec.step("a git status in the check folder", async () => schemaOk("GitStatusResult", await x(ctx, "x-saint-elmo/gitStatus", { channel: ctx.chat })));
  },
  async backgroundWork(ctx, rec) {
    await rec.step("background work is shown while it runs", async () => {
      const { turnId } = await startTurn(ctx, PROMPTS.background);
      await waitTurnEnd(ctx, turnId);
      must(ctx.link.actions(ctx.chat, "chat/backgroundWorkSet").length > 0, "no chat/backgroundWorkSet was sent");
    });
  },
  async start(ctx, rec, extra) {
    await rec.step("a chat started in the check folder appears in the tree", async () => {
      const uri = `ahp-session:/${randomUUID()}`;
      const provider = ctx.link.states.get(ROOT)?.agents?.[0]?.provider ?? ctx.entry.agent;
      await ctx.link.request("createSession", { channel: uri, provider, workingDirectories: [ctx.folderUri] });
      ctx.created.push(uri);
      const session = await ctx.link.subscribe(uri);
      await ctx.link.waitFor("the new session to be ready", () => ctx.link.states.get(uri)?.lifecycle === "ready" || ctx.link.states.get(uri)?.lifecycle === "failed" && { failed: true }, 6e4).then((v) => must(!v.failed, "the new session failed to start"));
      const listed = await ctx.link.request("listSessions", { channel: ROOT });
      must(listed.items.some((s) => s.resource === uri), "listSessions does not list the new chat");
      extra.startedSession = uri;
      extra.startedChat = ctx.link.states.get(uri)?.defaultChat ?? session?.chats?.[0]?.resource;
    });
  },
  async closeReopen(ctx, rec, extra) {
    await rec.step("close and reopen a chat the check started", async () => {
      must(extra.startedChat, "needs a chat the check started, and start did not pass");
      schemaOk("CloseResult", await x(ctx, "x-saint-elmo/close", { channel: extra.startedChat, stop: true }));
      schemaOk("ClosedResult", await x(ctx, "x-saint-elmo/closed", { channel: ROOT }));
      schemaOk("ReopenResult", await x(ctx, "x-saint-elmo/reopen", { channel: extra.startedChat }));
    });
  },
  async handoff(ctx, rec) {
    await rec.step("the hand-off context reads, and a launch makes one chat", async () => {
      schemaOk("HandoffContextResult", await x(ctx, "x-saint-elmo/handoffContext", { channel: ctx.chat }));
      const uri = `ahp-session:/${randomUUID()}`;
      const provider = ctx.link.states.get(ROOT)?.agents?.[0]?.provider ?? ctx.entry.agent;
      await ctx.link.request("createSession", { channel: uri, provider, workingDirectories: [ctx.folderUri] });
      ctx.created.push(uri);
    });
  },
  async reveal(ctx, rec) {
    await rec.step("reveal answers", async () => schemaOk("RevealResult", await x(ctx, "x-saint-elmo/reveal", { channel: ctx.chat, action: "show" })));
  },
  async models(ctx, rec) {
    const schemaOf = () => chatState(ctx).config?.schema ?? ctx.link.states.get(ctx.session)?.config?.schema;
    await rec.step("each agent's models are listed, and the chat's model is one of them", () => {
      const agents = ctx.link.states.get(ROOT)?.agents ?? [];
      const ids = new Set(agents.flatMap((a) => (a.models ?? []).map((m) => m.id)));
      must(ids.size, "RootState.agents lists no models: list each agent your app can start with its models (AHP SessionModelInfo: id, name)");
      const prop = schemaOf()?.properties?.model;
      must(prop?.chatMutable, "the chat's config has no chatMutable 'model': put the chat's model choice there (an enum of your models' ids)");
      const values = prop.enum ?? [];
      must(values.length && values.every((v) => ids.has(v)), `the chat's model choices (${values.join(", ") || "none"}) are not all among RootState.agents' models`);
      return `${ids.size} model(s); this chat's: ${values.join(", ")}`;
    });
    await rec.step("the chat's model is written to another one and back (no turn)", async () => {
      const prop = schemaOf()?.properties?.model ?? {};
      const values = prop.enum ?? [];
      const current = chatState(ctx).config?.values?.model ?? prop.default ?? values[0];
      const other = values.find((v) => v !== current);
      if (!other) return `only ${current} to choose`;
      for (const value of [other, current]) {
        const seq = ctx.link.dispatch(ctx.chat, { type: "chat/configChanged", config: { model: value } });
        const echo = await ctx.link.waitFor(`the model write (${value})`, () => ctx.link.echoes(seq)[0], 3e4);
        must(!echo.rejectionReason, `writing model ${value} was refused: ${echo.rejectionReason}`);
        must(chatState(ctx).config?.values?.model === value, `the chat's model is not ${value} after writing it`);
      }
      return `${other}, then ${current} again`;
    });
  },
  async continue(ctx, rec) {
    let copySession = "";
    let copyChat = "";
    const before = JSON.stringify(plain(chatState(ctx).turns ?? []));
    await rec.step("the check chat is carried on in a chat the bridge runs, with its whole history", async () => {
      const result = await x(ctx, "x-saint-elmo/continue", { channel: ctx.chat });
      schemaOk("ContinueResult", result);
      copySession = result.session;
      ctx.created.push(copySession);
      const listed = await ctx.link.request("listSessions", { channel: ROOT });
      const summary2 = (listed?.items ?? []).find((s) => s.resource === copySession);
      must(summary2, `listSessions does not list the copy ${copySession}`);
      must(summary2._meta?.["saint-elmo/continues"] === ctx.session, `the copy isn't tagged _meta["saint-elmo/continues"] with ${ctx.session}`);
      const session = await ctx.link.subscribe(copySession);
      copyChat = session?.defaultChat ?? session?.chats?.[0]?.resource;
      must(copyChat, "the copy's session has no chat");
      const copy = await ctx.link.subscribe(copyChat);
      must(copy?.interactivity !== "read-only", "the copy is read-only: your bridge runs it, so it takes sends");
      const source = chatState(ctx).turns ?? [];
      const turns = copy?.turns ?? [];
      must(
        turns.length === source.length && turns.every((t, i) => t.message?.text === source[i].message?.text),
        `the copy holds ${turns.length} turns; the check chat has ${source.length}: carry the whole history on`
      );
      return `${copySession}: ${turns.length} turns`;
    });
    await rec.step("the copy takes a turn, and the check chat is unchanged", async () => {
      must(copyChat, "no copy to send to");
      const own = { chat: ctx.chat, session: ctx.session };
      ctx.chat = copyChat;
      ctx.session = copySession;
      try {
        const t = await startTurn(ctx, PROMPTS.carryOn);
        const done = await waitTurnEnd(ctx, t.turnId);
        must(done?.state === "complete", `the copy's turn ended as ${done?.state}`);
      } finally {
        ctx.chat = own.chat;
        ctx.session = own.session;
      }
      must(JSON.stringify(plain(chatState(ctx).turns ?? [])) === before, "the check chat changed: continue must leave the source as it was");
    });
  },
  async rename(ctx, rec) {
    await rec.step("the check chat takes back the title it has (a rename that changes nothing)", async () => {
      const listed = await ctx.link.request("listSessions", { channel: ROOT });
      const title = ctx.link.states.get(ctx.session)?.title ?? (listed?.items ?? []).find((s) => s.resource === ctx.session)?.title;
      must(typeof title === "string" && title, "the check chat has no title to set");
      const seq = ctx.link.dispatch(ctx.session, { type: "session/titleChanged", title });
      const echo = await ctx.link.waitFor("the rename to be answered", () => ctx.link.echoes(seq)[0], 2e4);
      must(!echo.rejectionReason, `the rename was refused: ${echo.rejectionReason}`);
      must(ctx.link.echoes(seq).length === 1, "the rename came back more than once");
      must(ctx.link.states.get(ctx.session)?.title === title, "the title changed");
      return title;
    });
  },
  async accountUsage(ctx, rec) {
    await rec.step("the usage meter answers", async () => {
      const result = await x(ctx, "x-saint-elmo/accountUsage", { channel: ROOT });
      schemaOk("AccountUsageResult", result);
      return `${Object.keys(result.rateLimits ?? {}).length} provider(s)`;
    });
  },
  async homeState(_ctx, rec) {
    await rec.step("declared (the check cannot take the home away)", () => "declared");
  },
  async pace(ctx, rec, extra) {
    const glanced = () => !!ctx.lastTurnComplete && !!extra.glance?.actions(ctx.chat).some((s) => s.params.serverSeq === ctx.lastTurnComplete.serverSeq);
    if (extra.glance && ctx.lastTurnComplete && !glanced()) await extra.glance.waitFor("the glance subscription", () => glanced() || void 0, 3e3).catch(() => void 0);
    if (extra.glance && !glanced()) {
      await rec.step("a short turn while the glance subscription is open", async () => {
        const t = await startTurn(ctx, PROMPTS.pace);
        await waitTurnEnd(ctx, t.turnId);
        await extra.glance.waitFor("the glance subscription to see it end", () => glanced() || void 0, 3e3).catch(() => void 0);
      });
    }
    await rec.step("a glance subscription still delivers within 1.5 s", () => {
      must(extra.glance && ctx.lastTurnComplete, "no turn ran while the glance subscription was open");
      const seen = extra.glance.actions(ctx.chat).find((s) => s.params.serverSeq === ctx.lastTurnComplete.serverSeq);
      must(seen, "the glance subscription never got the last turn's end");
      const lag = seen.at - extra.glance.now() - (ctx.lastTurnComplete.at - ctx.link.now());
      rec.timings.glanceLagMs = Math.max(0, lag);
      must(lag <= 1500, `the glance subscription lagged ${lag} ms`);
    });
  }
};
var CAPABILITY_ORDER = [
  "models",
  "usage",
  "accountUsage",
  "items",
  "workspaces",
  "statusWords",
  "agentRef",
  "crew",
  "where",
  "outline",
  "olderHistory",
  "rename",
  "continue",
  "steer",
  "queueEdit",
  "queuePause",
  "questions",
  "attachments",
  "attachmentUpload",
  "files",
  "search",
  "git",
  "backgroundWork",
  "start",
  "closeReopen",
  "handoff",
  "reveal",
  "homeState",
  "pace"
];
var UNCONFIRMED = /* @__PURE__ */ new Set(["reveal", "homeState"]);
var UNCONFIRMED_WHY = {
  reveal: "It answers; whether the app really came forward only the user can see.",
  homeState: "Declared; the check cannot take the home app away to see the notice."
};
var NEED_LIVE = ["usage", "items", "pace"];
async function checkCapabilities(ctx, keep = /* @__PURE__ */ new Set()) {
  const out = {};
  const profile = ctx.link.profile;
  if (!profile) return out;
  const declared = new Set(profile.capabilities ?? []);
  const notOffered = profile.notOffered ?? {};
  const extra = {};
  if (declared.has("pace") && !keep.has("pace")) {
    extra.glance = new Link(ctx.url, ctx.token, 3e4);
    await extra.glance.open();
    await extra.glance.initialize();
    await extra.glance.subscribe(ctx.chat, { _meta: { "saint-elmo/pace": "glance" } });
  }
  for (const cap of CAPABILITY_ORDER) {
    if (!declared.has(cap)) {
      out[cap] = notOffered[cap] ? { result: "notOffered", reason: notOffered[cap], steps: [] } : { result: "skipped", reason: "Not declared, and no reason given.", steps: [] };
      continue;
    }
    if (keep.has(cap)) {
      out[cap] = { result: "skipped", reason: KEPT, steps: [] };
      continue;
    }
    if (chatState(ctx).activeTurn) {
      try {
        await stopTurn(ctx, chatState(ctx).activeTurn.id);
      } catch {
      }
    }
    const rec = new Recorder(ctx.link);
    await CAPS[cap](ctx, rec, extra);
    const result = rec.result();
    if (result.result === "passed" && UNCONFIRMED.has(cap)) {
      result.result = "unconfirmed";
      result.reason = UNCONFIRMED_WHY[cap];
    }
    out[cap] = result;
  }
  await extra.glance?.close();
  return out;
}
async function cleanUp(ctx) {
  const notes = [];
  for (const uri of ctx.created) {
    try {
      await ctx.link.request("disposeSession", { channel: uri });
    } catch {
      const chat = ctx.link.states.get(uri)?.defaultChat;
      try {
        if (chat) await ctx.link.request("x-saint-elmo/close", { channel: chat, stop: true });
      } catch {
        notes.push(`could not close ${uri}`);
      }
    }
  }
  const active = chatState(ctx).activeTurn;
  if (active) {
    try {
      await stopTurn(ctx, active.id);
    } catch {
      notes.push("the check chat was left working");
    }
  }
  return notes;
}

// check/main.ts
var CAPABILITY_WORDS = {
  steer: "steer queued words into a running turn",
  queueEdit: "reorder and edit queued messages",
  queuePause: "pause the queue after a Stop and resume it",
  questions: "answer questions",
  start: "start chats",
  closeReopen: "close and reopen chats",
  handoff: "hand a chat off",
  reveal: "open a chat in the app",
  olderHistory: "load older history",
  outline: "show the navigator",
  attachments: "send and show attachments",
  attachmentUpload: "store attachments in the app's own store",
  files: "open and edit files in the chat folders",
  search: "search the chat folders",
  git: "show git status and diffs",
  backgroundWork: "show background work",
  usage: "show how full the context is",
  workspaces: "show workspaces",
  statusWords: "show status words",
  items: "show the transcript exactly as Fire draws it",
  where: "show where a chat runs",
  homeState: "say when the app is unreachable",
  pace: "follow watched chats at a glance",
  agentRef: "show each chat once",
  crew: "show who runs whom (the crew)",
  rename: "rename chats",
  accountUsage: "show the usage meter",
  models: "pick each chat's model",
  continue: "carry on read-only chats here"
};
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
function besideMe() {
  const here = path2.dirname(process.argv[1] ?? "");
  const homes = path2.join(here, "..", "homes");
  return path2.basename(here) === "connect" && fs2.existsSync(homes) ? homes : void 0;
}
function readJson(file) {
  try {
    return JSON.parse(fs2.readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}
function writePrivate(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs2.writeFileSync(tmp, text, { mode: 384 });
  fs2.renameSync(tmp, file);
}
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const late = setTimeout(() => child.kill("SIGKILL"), 5e3);
  await exited;
  clearTimeout(late);
}
async function takeLock(homes, id) {
  const file = path2.join(homes, `${id}.lock`);
  const deadline = Date.now() + 15 * 6e4;
  let said = false;
  for (; ; ) {
    try {
      fs2.writeFileSync(file, JSON.stringify({ pid: process.pid, by: "check", at: (/* @__PURE__ */ new Date()).toISOString() }) + "\n", { mode: 384, flag: "wx" });
      const release = () => {
        try {
          if (readJson(file)?.pid === process.pid) fs2.rmSync(file);
        } catch {
        }
      };
      process.once("exit", release);
      for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => {
        release();
        process.exit(2);
      });
      return release;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      const holder = readJson(file);
      if (!holder || !alive(Number(holder.pid))) {
        try {
          fs2.rmSync(file);
        } catch {
        }
        continue;
      }
      if (Date.now() > deadline) throw new Error(`another check of ${id} (pid ${holder.pid}) has held ${file} for 15 minutes`);
      if (!said) {
        process.stderr.write(`waiting for another check of ${id} (pid ${holder.pid}) to finish
`);
        said = true;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
async function startRecipe(entry, homes, id) {
  const recipe = entry.recipe;
  const out = fs2.openSync(recipe.log, "a", 384);
  const child = spawn(recipe.command[0], recipe.command.slice(1), {
    cwd: recipe.cwd,
    stdio: ["ignore", out, out],
    detached: false,
    env: {
      ...process.env,
      ...recipe.env ?? {},
      SAINT_ELMO_HOME_ID: id,
      SAINT_ELMO_HOMES: homes,
      SAINT_ELMO_LIVE_FILE: path2.join(homes, `${id}.live.json`)
    }
  });
  fs2.closeSync(out);
  const liveFile = path2.join(homes, `${id}.live.json`);
  const deadline = Date.now() + 3e4;
  while (Date.now() < deadline) {
    const live = readJson(liveFile);
    if (live && live.pid === child.pid) return child;
    if (child.exitCode !== null) throw new Error(`the recipe exited with code ${child.exitCode}; see ${recipe.log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill("SIGTERM");
  throw new Error(`the recipe started but wrote no live file within 30 s; see ${recipe.log}`);
}
function summary(name, passed, core, caps, plainAhp, keep = /* @__PURE__ */ new Set()) {
  const lines = [];
  const failedCore = Object.entries(core).filter(([, c]) => c.result !== "passed" && c.reason !== KEPT);
  lines.push(passed ? `${name}: the self-test passed.` : `${name}: the self-test found something in the core that doesn't work. ${failedCore.map(([k, c]) => `${k}: ${c.reason}`).join(" ")}`);
  if (passed) lines.push("Fire can show your chats live, send, queue and stop, answer approvals and change settings.");
  const worked = Object.entries(caps).filter(([, c]) => c.result === "passed").map(([k]) => CAPABILITY_WORDS[k] ?? k);
  if (worked.length) lines.push(`It can also ${worked.join(", ")}.`);
  for (const [k, c] of Object.entries(caps)) if (c.result === "failed") lines.push(`Didn't work, ${k}: ${c.reason}`);
  for (const [k, c] of Object.entries(caps)) if (c.result === "notOffered") lines.push(`Not offered, ${k}: ${c.reason}`);
  for (const [k, c] of Object.entries(caps)) if (c.result === "unconfirmed") lines.push(`Unconfirmed, ${k}: ${c.reason}`);
  if (plainAhp) lines.push("This is a plain AHP host (no saint-elmo/1.0 profile): only the core was tried.");
  if (keep.size) lines.push(`Kept from the last run: ${[...keep].join(", ")}.`);
  return lines.join("\n") + "\n";
}
async function main() {
  const id = process.argv[2];
  if (!id || id.startsWith("-")) {
    process.stderr.write("usage: node check.mjs <home id> [--homes <folder>] [--by agent|test] [--turn-timeout-ms N] [--keep a,b,…]\n");
    return 2;
  }
  const homes = path2.resolve(arg("--homes") ?? process.env.SAINT_ELMO_HOMES ?? besideMe() ?? path2.join(os.homedir(), ".fire", "homes"));
  const by = arg("--by", "agent");
  const turnTimeoutMs = Number(arg("--turn-timeout-ms", "180000"));
  const keep = new Set((arg("--keep", "") ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const unknownKeep = [...keep].filter((k) => k !== "live" && k !== "driven" && !CAPABILITY_ORDER.includes(k));
  if (unknownKeep.length) {
    process.stderr.write(`--keep names what can be kept (live, driven, a capability), not: ${unknownKeep.join(", ")}
`);
    return 2;
  }
  const entryFile = path2.join(homes, `${id}.json`);
  const entry = readJson(entryFile);
  if (!entry) {
    process.stderr.write(`no registry entry at ${entryFile}
`);
    return 2;
  }
  if (!entry.check?.chat) {
    process.stderr.write(`The self-test runs its turns in a test chat of your own: name it in ${entryFile} as check.chat (with check.folder and check.model).
`);
    return 2;
  }
  let release;
  try {
    release = await takeLock(homes, id);
  } catch (err) {
    process.stderr.write(`${err.message}
`);
    return 2;
  }
  const started = Date.now();
  let child;
  const liveFile = path2.join(homes, `${id}.live.json`);
  let live = readJson(liveFile);
  try {
    if (!live || !alive(Number(live.pid))) {
      if (!Array.isArray(entry.recipe?.command)) throw new Error(`no live bridge, and no recipe in ${entryFile} to start one`);
      child = await startRecipe(entry, homes, id);
      live = readJson(liveFile);
    }
  } catch (err) {
    process.stderr.write(`${err.message}
`);
    return 2;
  }
  const link = new Link(live.url, live.token, 3e4);
  const folder = path2.resolve(entry.check?.folder ?? ".");
  const ctx = {
    id,
    homes,
    entry,
    live,
    url: live.url,
    token: live.token,
    logPath: entry.recipe?.log,
    link,
    chat: "",
    session: "",
    folder,
    folderUri: fileUri(folder),
    turnTimeoutMs,
    created: []
  };
  const core = {};
  let caps = {};
  let notes = [];
  try {
    const safe = new Recorder(link);
    const opened = await safe.step("connect and initialize with the profile", async () => {
      await link.open();
      const init = await link.initialize();
      return `AHP ${init.protocolVersion}`;
    });
    await checkSafe(ctx, safe);
    const shown = new Recorder(link);
    const live3 = new Recorder(link);
    const driven = new Recorder(link);
    if (opened !== void 0) {
      await checkShown(ctx, shown);
      if (ctx.chat) {
        const declared = new Set(link.profile?.capabilities ?? []);
        const needLive = !keep.has("live") || !keep.has("driven") || NEED_LIVE.some((c) => declared.has(c) && !keep.has(c));
        if (needLive) await checkLive(ctx, live3);
        if (keep.has("driven")) await checkSettings(ctx, driven);
        else await checkDriven(ctx, driven);
        caps = await checkCapabilities(ctx, keep);
        await checkShownAtEnd(ctx, shown);
      }
      notes = await cleanUp(ctx);
    }
    await checkTokenNotLogged(ctx, safe);
    core.safe = safe.result();
    core.shown = shown.steps.length ? shown.result() : { result: "skipped", reason: "could not connect", steps: [] };
    core.live = live3.steps.length ? live3.result() : ctx.chat && keep.has("live") ? { result: "skipped", reason: KEPT, steps: [] } : { result: "skipped", reason: "the check chat was not found", steps: [] };
    core.driven = driven.steps.length ? driven.result() : { result: "skipped", reason: "the check chat was not found", steps: [] };
    if (keep.has("driven") && core.driven.result === "passed") core.driven.reason = `${KEPT} Its settings step ran again.`;
  } finally {
    await link.close();
    if (child) await stopChild(child);
    release();
  }
  const coreOk = ["safe", "shown", "live", "driven"].every((k) => core[k]?.result === "passed" || keep.has(k) && core[k]?.result === "skipped" && core[k]?.reason === KEPT);
  const passed = coreOk;
  const text = summary(entry.name ?? id, passed, core, caps, !link.profile, keep);
  const report = {
    home: id,
    contract: "saint-elmo/1.0",
    ahp: link.init?.protocolVersion,
    ranAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    by,
    homeVersion: live.homeVersion ?? null,
    passed,
    core,
    capabilities: caps,
    created: ctx.created,
    summary: text + (notes.length ? notes.join("\n") + "\n" : ""),
    ...keep.size ? { keep: [...keep] } : {},
    declared: [...link.profile?.capabilities ?? []]
  };
  const problems = validate("report", null, report);
  if (problems.length) process.stderr.write(`warning: the report does not match its schema: ${problems.join("; ")}
`);
  const stem = `${id}.check`;
  const whose = by === "test" ? "A test run of the self-test" : "The self-test";
  writePrivate(path2.join(homes, `${stem}.json`), JSON.stringify(report, null, 1) + "\n");
  writePrivate(path2.join(homes, `${stem}.txt`), `${whose}, ${report.ranAt}:
${report.summary}`);
  process.stdout.write(report.summary);
  return passed ? 0 : 1;
}
main().then((code) => process.exit(code), (err) => {
  process.stderr.write(`the self-test could not run: ${err?.stack ?? err}
`);
  process.exit(2);
});
