// What Fire's live link needs from Orca once Orca no longer ships it as files of its own (orca_live_sidecar.cjs).
//
// Orca 1.4.291 bundles its stream client, its current-requests reader and its chat capability list into the app; its
// out/shared/ folder keeps the handshake, the sealed channel and the request framing. The sidecar takes Orca's own
// pieces wherever an Orca ships them, and these only where it doesn't. The sealed channel stays Orca's code: the
// stream transport is built on the pieces the sidecar hands it, found by the names Orca exports.
'use strict'
const { randomUUID } = require('node:crypto')

// Orca's desktop chat capabilities, in its order: the same list in 1.4.282 (its own file) and in 1.4.291 (inside its
// renderer). Capability names, not methods, though one reads like a method.
const CHAT_CAPABILITIES = Object.freeze(`
  agent-session.commands-on-request.v1 agent-session.structured.v1 agent-session.structured.claude.v1
  agent-session.structured.registered-agents.v1 agent-session.structured.pi-dialogs.v1
  agent-session.structured.client-launch-mode.v1 agentSession.create.message.v1
  agent-session.pending-send-result.v1 agent-session.accepted-send.v1 agent-session.options.optional-model.v1
  agent-session.coherent-model-catalog.v1 agent-session.model-catalog.progress.v1
  agent-session.current-requests.v1 agent-session.snapshot-catch-up.v1 agent-session.turn-item.v1
  agent-session.queued-image-cards.v1 agent-session.background-task-stop.v1
  agent-session.background-task-row-stop.v1 agent-session.background-task-child-views.v1
`.trim().split(/\s+/))

// Orca's waits: a failed read retries after 750 ms, doubling to 30 s; a stream pings every 10 s and is reset after
// 25 s without a word from Orca.
const RETRY_FIRST_MS = 750
const RETRY_MAX_MS = 30000
const PING_MS = 10000
const SILENT_MS = 25000

/** Orca's current-requests reader as 1.4.282 shipped it: reads a marker's pending approvals and questions page by
 *  page, follows a restart to a newer marker, and retries a failed read with a growing wait. `contract` is Orca's
 *  current-requests capability; `admissible` its journal item check. */
function currentRequestsReader({ contract, admissible }) {
  return function create(args) {
    let generation = 0
    let desired
    let running = false
    let attempted
    let failedVersion
    let wait = RETRY_FIRST_MS
    let timer = null
    function retry() {
      if (timer || !desired || desired.version !== failedVersion) return
      const delay = wait
      wait = Math.min(wait * 2, RETRY_MAX_MS)
      timer = setTimeout(() => {
        timer = null
        if (!desired || desired.version !== failedVersion) return
        attempted = undefined
        pump()
      }, delay)
    }
    async function pump() {
      if (running || !desired || attempted === desired.version) return
      running = true
      const owned = generation
      let marker = desired
      attempted = marker.version
      let cursor = 0
      let reading = false
      const chunks = []
      const current = () => generation === owned && desired?.version === marker.version
      try {
        while (current()) {
          reading = true
          const piece = await args.read({ sessionId: marker.sessionId, version: marker.version, cursor })
          reading = false
          if (!current()) return
          if (piece.restart) {
            if (piece.marker.sessionId !== marker.sessionId || piece.marker.version === marker.version ||
                piece.marker.contract !== contract) throw new Error('Invalid request owner')
            desired = marker = piece.marker
            attempted = marker.version
            args.replaceMarker(marker)
            chunks.length = 0
            cursor = 0
            continue
          }
          if (['version', 'owner', 'epoch', 'sessionId'].some(key => piece.marker[key] !== marker[key])) {
            throw new Error('Current-request version changed')
          }
          chunks.push(piece.json)
          if (piece.nextCursor === null) {
            const items = JSON.parse(chunks.join(''))
            if (!Array.isArray(items) || !items.every(item => admissible(item) &&
                (item.body.kind === 'approval' || item.body.kind === 'question') &&
                item.body.resolution.state === 'pending')) throw new Error('Invalid current requests')
            wait = RETRY_FIRST_MS
            args.complete(marker, items)
            return
          }
          if (!Number.isSafeInteger(piece.nextCursor) || piece.nextCursor <= cursor) {
            throw new Error('Invalid current-request cursor')
          }
          cursor = piece.nextCursor
        }
      } catch (error) {
        // A read that failed on its way retries; an answer that breaks the contract would fail the same way again.
        if (!current()) return
        if (reading) {
          failedVersion = marker.version
          retry()
        } else {
          args.error(error)
        }
      } finally {
        running = false
        pump()
      }
    }
    return {
      observe(marker) {
        if (marker && marker.contract !== contract) return
        if (desired?.version === marker?.version) return
        if (marker && desired?.publisher === marker.publisher && marker.revision <= desired.revision) return
        desired = marker
        pump()
      },
      invalidate() {
        generation += 1
        desired = undefined
        attempted = undefined
        clearTimeout(timer)
        timer = null
        wait = RETRY_FIRST_MS
      }
    }
  }
}

/** One stream on a socket of its own, the way Orca's own stream client opened one before 1.4.291 bundled it. The
 *  handshake, the sealed channel, the request and the replies are Orca's code (`orca`, the pieces the sidecar found);
 *  only the socket's life is Fire's. Answers subscribe(connection, method, params, timeoutMs, callbacks, options) with
 *  a handle {requestId, close, sendBinary, sendRequest}, as Orca's did. */
function streamTransport(orca) {
  const problem = (code, message, details) => new orca.RemoteRuntimeClientError(code, message, details)

  function dial(connection, handshake, method, params, timeoutMs, callbacks, capabilities) {
    const requestId = randomUUID()
    const deviceToken = connection.credential.deviceToken
    const request = orca.serializeRemoteRuntimeRpcRequest({ requestId, deviceToken, method, params })
    return new Promise((resolve, reject) => {
      let stage = 'hello' // hello → auth → open → ended
      let settled = false
      let heard = Date.now()
      let ticked = Date.now()
      const replies = new Map()
      let ws
      const starting = setTimeout(() => end(problem('runtime_timeout', 'Orca did not start the stream in time.')), timeoutMs)
      const liveness = setInterval(() => {
        const now = Date.now()
        // A machine that slept gets a fresh chance to answer before the stream counts as dead.
        if (now - ticked > PING_MS * 1.5) heard = now
        ticked = now
        if (now - heard > SILENT_MS) {
          end(problem('remote_runtime_unavailable', 'Orca stopped answering; the stream was reset.'))
          return
        }
        try { if (ws?.readyState === orca.WebSocket.OPEN) ws.ping() } catch {}
      }, PING_MS)
      liveness.unref?.()

      function end(error) {
        if (stage === 'ended') return
        stage = 'ended'
        clearTimeout(starting)
        clearInterval(liveness)
        for (const reply of replies.values()) {
          clearTimeout(reply.timer)
          reply.reject(error || problem('remote_runtime_unavailable', 'The stream closed before Orca answered.'))
        }
        replies.clear()
        try { error ? ws?.terminate() : ws?.close() } catch {}
        if (!settled) {
          settled = true
          reject(error || problem('remote_runtime_unavailable', 'The stream closed before it started.'))
          return
        }
        if (error) callbacks.onError?.(error)
        callbacks.onClose?.()
      }
      function deliver(emit) {
        try { emit() } catch (error) { end(problem('runtime_error', error?.message || String(error))) }
      }
      function close() {
        if (stage === 'ended') return
        stage = 'ended'
        clearTimeout(starting)
        clearInterval(liveness)
        for (const reply of replies.values()) {
          clearTimeout(reply.timer)
          reply.reject(problem('remote_runtime_unavailable', 'The stream closed before Orca answered.'))
        }
        replies.clear()
        try { ws?.close() } catch {}
      }
      function sendBinary(bytes) {
        if (stage !== 'open' || ws?.readyState !== orca.WebSocket.OPEN) return false
        ws.send(Buffer.from(handshake.channel.sealBinary(bytes)))
        return true
      }
      function sendRequest(method, params, timeout) {
        if (stage !== 'open' || ws?.readyState !== orca.WebSocket.OPEN) {
          return Promise.reject(problem('remote_runtime_unavailable', 'The stream is not open.'))
        }
        const id = randomUUID()
        let sealed
        try {
          sealed = handshake.channel.sealText(orca.serializeRemoteRuntimeRpcRequest({ requestId: id, deviceToken, method, params }))
        } catch (error) {
          return Promise.reject(problem('invalid_argument', error?.message || String(error)))
        }
        return new Promise((resolveReply, rejectReply) => {
          const timer = setTimeout(() => {
            replies.delete(id)
            rejectReply(problem('runtime_timeout', 'Orca did not answer on the stream in time.'))
          }, timeout)
          replies.set(id, { resolve: resolveReply, reject: rejectReply, timer })
          ws.send(sealed)
        })
      }
      function onFrame(data, isBinary) {
        if (stage === 'ended') return
        heard = Date.now()
        const frame = orca.readSealedFrame(data, isBinary)
        if (stage === 'hello') {
          if (orca.acceptSealedReady(handshake, frame) !== 'accepted') {
            end(problem('invalid_runtime_response', 'Orca answered the handshake with an unexpected frame.'))
            return
          }
          stage = 'auth'
          Promise.resolve()
            .then(() => handshake.sealAuth(connection.credential,
              { clientCapabilities: orca.remoteRuntimeClientCapabilities(capabilities) }))
            .then(sealed => { if (stage === 'auth') ws.send(sealed) },
              error => end(problem('invalid_argument', error?.message || String(error))))
          return
        }
        const opened = orca.openSealedFrame(handshake, frame)
        if (opened.kind === 'failed') {
          end(problem('invalid_runtime_response', 'Orca sent a frame this link can’t open.'))
          return
        }
        if (stage === 'auth') {
          const reply = opened.kind === 'text' ? handshake.classifyAuthReply(opened.text) : { kind: 'invalid' }
          if (reply.kind !== 'authenticated') {
            const refused = reply.errorCode === 'unauthorized'
            end(problem(refused ? 'unauthorized' : 'invalid_runtime_response', 'Orca refused the pairing.',
              { pairingStage: refused ? 'access-grant' : 'host-identity' }))
            return
          }
          stage = 'open'
          clearTimeout(starting)
          ws.send(handshake.channel.sealText(request))
          settled = true
          resolve({ requestId, close, sendBinary, sendRequest })
          return
        }
        if (opened.kind === 'binary') {
          deliver(() => callbacks.onBinary?.(opened.bytes))
          return
        }
        let parsed
        try {
          parsed = orca.parseRuntimeRpcEnvelope(orca.parseRemoteRuntimeJsonText(opened.text))
        } catch {
          end(problem('invalid_runtime_response', 'Orca sent a reply this link can’t read.'))
          return
        }
        if (!parsed || '_keepalive' in parsed) return
        const response = parsed
        if (response.id === requestId) {
          deliver(() => callbacks.onResponse(response))
          return
        }
        const reply = replies.get(response.id)
        if (!reply) {
          end(problem('invalid_runtime_response', 'Orca answered a request this stream never sent.'))
          return
        }
        replies.delete(response.id)
        clearTimeout(reply.timer)
        reply.resolve(response)
      }

      try {
        ws = new orca.WebSocket(connection.endpoint,
          orca.remoteRuntimeConnectOptions({ maxPayload: orca.REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES }))
      } catch (error) {
        end(problem('invalid_argument', `Invalid Orca address: ${error?.message || String(error)}`))
        return
      }
      ws.once('open', () => { if (stage === 'hello') ws.send(handshake.helloText()) })
      ws.on('error', error => end(problem('remote_runtime_unavailable',
        orca.remoteRuntimeConnectFailureMessage(error, connection.endpoint))))
      // Orca's framing fallback reads the close code: a host that refuses v2 framing closes with 4001 before ready.
      ws.on('close', (code, reason) => end(settled ? null : problem('remote_runtime_unavailable',
        orca.formatRemoteRuntimeCloseMessage(code, reason), { closeCode: code })))
      ws.on('message', onFrame)
      ws.on('pong', () => { heard = Date.now() })
      ws.on('ping', () => { heard = Date.now() })
    })
  }

  return async function subscribe(connection, method, params, timeoutMs, callbacks, options) {
    const capabilities = options?.clientCapabilities ?? []
    // Orca's own choice of framing: v2 where the host speaks it, one legacy redial for a host that refuses it, and a
    // status read over legacy framing before a host this process saw speak v2 may be dialled without it.
    const readStatus = handshake => new Promise((resolve, reject) => {
      let handle
      dial(connection, handshake, 'status.get', undefined, timeoutMs, {
        onResponse: envelope => { handle?.close(); resolve(envelope) },
        onError: reject,
        onClose: () => reject(problem('remote_runtime_unavailable', 'Orca closed before it said its status.'))
      }, capabilities).then(opened => { handle = opened }, reject)
    })
    return orca.withRemoteRuntimeFramingFallback(connection.hostPublicKeyB64, {
      attempt: handshake => dial(connection, handshake, method, params, timeoutMs, callbacks, capabilities),
      readStatus
    })
  }
}

// Orca's terminal stream frames, the wire format 1.4.282 shipped as a file and 1.4.291's host still speaks: kind 0x74,
// version 1, opcode, a zero byte, the stream id and a 64-bit sequence, little-endian, then the payload.
const TERMINAL_OPCODES = ['Output', 'SnapshotStart', 'SnapshotChunk', 'SnapshotEnd', 'Resized', 'Error', 'Input',
  'Resize', 'Subscribe', 'Unsubscribe', 'SnapshotRequest', 'Metadata', 'Ack', 'ClaimViewport', 'OutputSpan',
  'SetOutputPaused', 'WriteUnavailable', 'InputAck', 'PausedOutputDropped', 'SetOutputCadence']
const TERMINAL_KIND = 0x74
const TERMINAL_HEADER_BYTES = 16

/** Orca's terminal stream protocol, as far as the sidecar uses it: the opcode names both ways, a frame encoded and
 *  decoded, a JSON payload encoded. */
function terminalProtocol() {
  const TerminalStreamOpcode = {}
  TERMINAL_OPCODES.forEach((name, index) => {
    TerminalStreamOpcode[name] = index + 1
    TerminalStreamOpcode[index + 1] = name
  })
  return {
    TerminalStreamOpcode,
    encodeTerminalStreamFrame(frame) {
      const out = new Uint8Array(TERMINAL_HEADER_BYTES + frame.payload.length)
      const view = new DataView(out.buffer)
      view.setUint8(0, TERMINAL_KIND)
      view.setUint8(1, 1)
      view.setUint8(2, frame.opcode)
      view.setUint32(4, frame.streamId, true)
      const seq = Math.max(0, Math.floor(frame.seq))
      view.setUint32(8, Math.floor(seq / 0x100000000), true)
      view.setUint32(12, seq >>> 0, true)
      out.set(frame.payload, TERMINAL_HEADER_BYTES)
      return out
    },
    decodeTerminalStreamFrame(bytes) {
      if (bytes.length < TERMINAL_HEADER_BYTES) return null
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const opcode = view.getUint8(2)
      if (view.getUint8(0) !== TERMINAL_KIND || view.getUint8(1) !== 1 || !(opcode >= 1 && opcode <= TERMINAL_OPCODES.length)) {
        return null
      }
      return { opcode, streamId: view.getUint32(4, true),
        seq: view.getUint32(8, true) * 0x100000000 + view.getUint32(12, true),
        payload: bytes.subarray(TERMINAL_HEADER_BYTES) }
    },
    encodeTerminalStreamJson: value => new TextEncoder().encode(JSON.stringify(value))
  }
}

/** Orca's Jira image chunk frame, the format 1.4.282 shipped as a file and 1.4.291's host still sends: kind 0x6a,
 *  version 1, a 32-bit sequence, the 36-character transfer id, then at most `chunkBytes` (Orca's own limit). */
function jiraImageFrame(chunkBytes) {
  return function decodeJiraImageFrame(bytes, transferId) {
    if (bytes.byteLength < 42 || bytes[0] !== 0x6a || bytes[1] !== 1 ||
        new TextDecoder().decode(bytes.subarray(6, 42)) !== transferId) return null
    const payload = bytes.subarray(42)
    if (payload.byteLength === 0 || payload.byteLength > chunkBytes) throw new Error('Invalid Jira image chunk size.')
    return { sequence: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(2, true), bytes: payload }
  }
}

// The pieces of Orca's own code the stream transport is built on, by the file Orca 1.4.291 keeps each in.
const STREAM_PIECES = {
  'remote-runtime/remote-runtime-client-framing.js': ['withRemoteRuntimeFramingFallback'],
  'remote-runtime/remote-runtime-sealed-frame.js': ['readSealedFrame', 'acceptSealedReady', 'openSealedFrame'],
  'remote-runtime/remote-runtime-memory-limits.js': ['serializeRemoteRuntimeRpcRequest', 'REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES'],
  'remote-runtime/requests/remote-runtime-request-frames.js': ['parseRemoteRuntimeJsonText'],
  'remote-runtime/remote-runtime-client-capabilities.js': ['remoteRuntimeClientCapabilities'],
  'remote-runtime/remote-runtime-connect-bound.js': ['remoteRuntimeConnectOptions', 'remoteRuntimeConnectFailureMessage'],
  'remote-runtime/remote-runtime-client-handshake.js': ['formatRemoteRuntimeCloseMessage'],
  'remote-runtime/remote-runtime-client-error.js': ['RemoteRuntimeClientError']
}

// Orca's check of a reply: the reply's known fields, or null. A function since 1.4.327, a schema before.
const ENVELOPE_CHECK = [
  ['remote-runtime/rpc/runtime-rpc-envelope-parse.js'],
  ['remote-runtime/rpc/runtime-rpc-envelope.js', 'RuntimeRpcEnvelopeSchema', schema => message => {
    const checked = schema.safeParse(message)
    return checked.success ? checked.data : null
  }]
]

// And the ones the current-requests reader reads with.
const READER_PIECES = {
  'agent-session/requests/agent-session-current-requests-capability.js': ['AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY'],
  'agent-session/journal/agent-session-journal-schemas.js': ['isAdmissibleAgentJournalRenderItem']
}

module.exports = { CHAT_CAPABILITIES, STREAM_PIECES, ENVELOPE_CHECK, READER_PIECES, currentRequestsReader, streamTransport,
  terminalProtocol, jiraImageFrame }
