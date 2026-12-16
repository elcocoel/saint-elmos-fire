"""Fire's stand-ins for what Orca 1.4.291 bundled into the app (fire_engine/orca_live_streams.cjs), run under Node.

The stream transport runs against a stand-in host speaking the shape of Orca's sealed channel with the sealing left
out; the real channel against a real 1.4.291 server is the scratch proof in the change that brought these in."""
import json
from pathlib import Path
import shutil
import subprocess
import time

import pytest

STREAMS = Path(__file__).resolve().parents[1] / "fire_engine" / "orca_live_streams.cjs"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="needs Node to run Fire's Orca helpers")


def node(script: str) -> list:
    run = subprocess.run([NODE, "-e", f"const streams = require({json.dumps(str(STREAMS))});\n{script}"],
                         capture_output=True, text=True, timeout=30)
    assert run.returncode == 0, run.stderr
    return [json.loads(line) for line in run.stdout.splitlines()]


READER = """
const marker = (version, extra = {}) => ({ contract: 'agent-session.current-requests.v1', sessionId: 's', version,
  owner: 'o', epoch: 1, publisher: 'p', revision: version === 'v2' ? 2 : 1, ...extra })
const item = (id, kind = 'approval', state = 'pending') => ({ id, body: { kind, resolution: { state } } })
const log = []
const out = (event) => console.log(JSON.stringify(event))
function reader(pages) {
  return streams.currentRequestsReader({ contract: 'agent-session.current-requests.v1', admissible: i => !!i.id })({
    read: async (params) => { log.push(params); const page = pages.shift(); if (page instanceof Error) throw page; return page },
    replaceMarker: m => out({ replaced: m.version }),
    complete: (m, items) => out({ complete: m.version, items: items.map(i => i.id), reads: log.length }),
    error: e => out({ error: e.message })
  })
}
"""


def test_the_reader_reads_every_page_of_the_current_requests():
    got = node(READER + """
const json = JSON.stringify([item('a'), item('b', 'question')])
reader([{ marker: marker('v1'), json: json.slice(0, 9), nextCursor: 9 },
        { marker: marker('v1'), json: json.slice(9), nextCursor: null }]).observe(marker('v1'))
setTimeout(() => out({ cursors: log.map(p => p.cursor) }), 50)
""")
    assert got == [{"complete": "v1", "items": ["a", "b"], "reads": 2}, {"cursors": [0, 9]}]


def test_the_reader_follows_a_restart_to_the_newer_marker():
    got = node(READER + """
reader([{ restart: true, marker: marker('v2') }, { marker: marker('v2'), json: '[]', nextCursor: null }])
  .observe(marker('v1'))
""")
    assert got == [{"replaced": "v2"}, {"complete": "v2", "items": [], "reads": 2}]


def test_a_failed_read_retries_and_a_broken_answer_does_not():
    got = node(READER + """
reader([new Error('socket closed'), { marker: marker('v1'), json: '[]', nextCursor: null }]).observe(marker('v1'))
setTimeout(() => {
  reader([{ marker: marker('v1'), json: JSON.stringify([item('x', 'approval', 'approved')]), nextCursor: null }])
    .observe(marker('v1'))
}, 1000)
""")
    assert got == [{"complete": "v1", "items": [], "reads": 2}, {"error": "Invalid current requests"}]


def test_an_invalidated_reader_reads_nothing_more():
    got = node(READER + """
const r = reader([new Error('socket closed'), { marker: marker('v1'), json: '[]', nextCursor: null }])
r.observe(marker('v1'))
setTimeout(() => r.invalidate(), 10)
setTimeout(() => out({ reads: log.length }), 1200)
""")
    assert got == [{"reads": 1}]


TRANSPORT = """
const { EventEmitter } = require('node:events')
const out = (event) => console.log(JSON.stringify(event))
class OrcaError extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.closeCode = details?.closeCode }
}
// A stand-in Orca host: the sealed channel's shape with the sealing left out.
let host
class Socket extends EventEmitter {
  static OPEN = 1
  constructor(endpoint) { super(); this.readyState = 0; this.sent = []; host = this; setImmediate(() => this.opened()) }
  opened() { this.readyState = 1; this.emit('open') }
  send(frame) { this.sent.push(frame); this.script?.(frame) }
  reply(value) { this.emit('message', Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)), false) }
  binary(bytes) { this.emit('message', Buffer.from(bytes), true) }
  close() { this.shut(1000) }
  terminate() { this.shut(1006) }
  shut(code) { if (this.readyState === 3) return; this.readyState = 3; setImmediate(() => this.emit('close', code, '')) }
  ping() {}
}
const handshake = {
  helloText: () => 'hello',
  sealAuth: async (credential, { clientCapabilities }) => JSON.stringify({ auth: credential.deviceToken, clientCapabilities }),
  classifyAuthReply: text => text === 'ok' ? { kind: 'authenticated' } : { kind: 'rejected', errorCode: 'unauthorized' },
  channel: { sealText: text => text, sealBinary: bytes => bytes }
}
let dials = 0
const orca = {
  WebSocket: Socket,
  withRemoteRuntimeFramingFallback: async (key, { attempt }) => {
    dials += 1
    try { return await attempt(handshake) } catch (error) {
      if (error.closeCode !== 4001) throw error
      dials += 1
      return attempt(handshake)  // Orca's one legacy redial for a host that refused v2 framing
    }
  },
  readSealedFrame: (data, isBinary) => isBinary ? data : data.toString(),
  acceptSealedReady: (h, frame) => frame === 'ready' ? 'accepted' : 'invalid',
  openSealedFrame: (h, frame) => typeof frame === 'string' ? { kind: 'text', text: frame } : { kind: 'binary', bytes: frame },
  serializeRemoteRuntimeRpcRequest: ({ requestId, method, params }) => JSON.stringify({ id: requestId, method, params }),
  REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES: 1,
  RuntimeRpcEnvelopeSchema: { safeParse: value => value && typeof value.id === 'string' || value?._keepalive
    ? { success: true, data: value } : { success: false } },
  parseRemoteRuntimeJsonText: JSON.parse,
  remoteRuntimeClientCapabilities: caps => ['base', ...caps],
  remoteRuntimeConnectOptions: options => options,
  remoteRuntimeConnectFailureMessage: () => 'Orca is not there',
  formatRemoteRuntimeCloseMessage: code => 'closed ' + code,
  RemoteRuntimeClientError: OrcaError
}
const subscribe = streams.streamTransport(orca)
const connection = { endpoint: 'ws://127.0.0.1:1', hostPublicKeyB64: 'k', credential: { kind: 'token', deviceToken: 't' } }
const callbacks = {
  onResponse: r => out({ response: r.result ?? r.error }),
  onBinary: b => out({ binary: [...b] }),
  onError: e => out({ error: e.code }),
  onClose: () => out({ closed: true })
}
// The host answers the handshake, the auth, then the stream's own request.
function speaks({ auth = 'ok', closeBeforeReady } = {}) {
  return frame => {
    if (typeof frame !== 'string') return
    if (frame === 'hello') return closeBeforeReady ? host.shut(closeBeforeReady) : host.reply('ready')
    const message = JSON.parse(frame)
    if (message.auth) return host.reply(auth)
    host.request = message
  }
}
"""


def test_a_stream_opens_on_orcas_handshake_and_carries_frames_both_ways():
    got = node(TRANSPORT + """
const origin = Socket.prototype.opened
Socket.prototype.opened = function () { this.script = speaks(); origin.call(this) }
subscribe(connection, 'agentSession.subscribeStatus', { a: 1 }, 1000, callbacks, { clientCapabilities: ['cap'] })
  .then(async handle => {
    out({ auth: JSON.parse(host.sent[1]), request: [host.sent.length, typeof handle.requestId] })
    await new Promise(r => setImmediate(r))
    out({ asked: [host.request.method, host.request.params] })
    host.reply({ id: host.request.id, ok: true, result: { type: 'snapshot' } })
    host.reply({ _keepalive: true })
    host.binary([7, 8])
    out({ sentBinary: handle.sendBinary(Uint8Array.of(1, 2)), last: [...host.sent.at(-1)] })
    const reply = handle.sendRequest('runtime.clientEvents.unsubscribe', {}, 1000)
    const asked = JSON.parse(host.sent.at(-1))
    host.reply({ id: asked.id, ok: true, result: { unsubscribed: true } })
    out({ reply: (await reply).result })
    host.shut(1000)
  })
""")
    assert got == [
        {"auth": {"auth": "t", "clientCapabilities": ["base", "cap"]}, "request": [3, "string"]},
        {"asked": ["agentSession.subscribeStatus", {"a": 1}]},
        {"response": {"type": "snapshot"}},
        {"binary": [7, 8]},
        {"sentBinary": True, "last": [1, 2]},
        {"reply": {"unsubscribed": True}},
        {"closed": True},
    ]


def test_a_refused_pairing_rejects_the_stream():
    got = node(TRANSPORT + """
const origin = Socket.prototype.opened
Socket.prototype.opened = function () { this.script = speaks({ auth: 'no' }); origin.call(this) }
subscribe(connection, 'agentSession.subscribeStatus', undefined, 1000, callbacks).catch(e => out({ rejected: e.code }))
""")
    assert got == [{"rejected": "unauthorized"}]


def test_a_host_that_refuses_the_newer_framing_gets_orcas_redial():
    """The close code before ready reaches Orca's framing fallback, which dials once more."""
    got = node(TRANSPORT + """
let first = true
const origin = Socket.prototype.opened
Socket.prototype.opened = function () {
  this.script = speaks(first ? { closeBeforeReady: 4001 } : {}); first = false; origin.call(this)
}
subscribe(connection, 'agentSession.subscribeStatus', undefined, 1000, callbacks)
  .then(handle => { out({ opened: dials }); handle.close() })
""")
    assert got == [{"opened": 2}]


def test_a_reply_to_nothing_this_stream_sent_ends_it():
    got = node(TRANSPORT + """
const origin = Socket.prototype.opened
Socket.prototype.opened = function () { this.script = speaks(); origin.call(this) }
subscribe(connection, 'agentSession.subscribeStatus', undefined, 1000, callbacks)
  .then(() => host.reply({ id: 'someone-else', ok: true, result: {} }))
""")
    assert got == [{"error": "invalid_runtime_response"}, {"closed": True}]


def test_a_stream_orca_never_starts_times_out():
    got = node(TRANSPORT + """
subscribe(connection, 'agentSession.subscribeStatus', undefined, 50, callbacks).catch(e => out({ rejected: e.code }))
""")
    assert got == [{"rejected": "runtime_timeout"}]


def test_terminal_frames_keep_orcas_wire_format():
    """Kind 0x74, version 1, opcode, a zero byte, the stream id and a 64-bit sequence, little-endian; then the payload."""
    got = node("""
const p = streams.terminalProtocol()
const bytes = p.encodeTerminalStreamFrame({ opcode: p.TerminalStreamOpcode.Subscribe, streamId: 3, seq: 2 ** 32 + 5,
  payload: p.encodeTerminalStreamJson({ a: 1 }) })
const back = p.decodeTerminalStreamFrame(bytes)
console.log(JSON.stringify({ header: [...bytes.subarray(0, 16)], opcode: p.TerminalStreamOpcode[back.opcode],
  streamId: back.streamId, seq: back.seq, payload: Buffer.from(back.payload).toString(),
  names: [p.TerminalStreamOpcode.Output, p.TerminalStreamOpcode.Ack, p.TerminalStreamOpcode.SetOutputCadence],
  foreign: p.decodeTerminalStreamFrame(Uint8Array.of(0x75, 1, 1, ...new Array(13).fill(0))) }))
""")
    assert got == [{"header": [0x74, 1, 9, 0, 3, 0, 0, 0, 1, 0, 0, 0, 5, 0, 0, 0], "opcode": "Subscribe", "streamId": 3,
                    "seq": 2 ** 32 + 5, "payload": '{"a":1}', "names": [1, 13, 20], "foreign": None}]


def test_jira_image_chunks_keep_orcas_wire_format():
    got = node("""
const decode = streams.jiraImageFrame(4)
const id = '0123456789abcdef0123456789abcdef0123'
const frame = (bytes, transfer = id) => Uint8Array.of(0x6a, 1, 7, 0, 0, 0, ...Buffer.from(transfer), ...bytes)
const chunk = decode(frame([1, 2, 3]), id)
let tooBig
try { decode(frame([1, 2, 3, 4, 5]), id) } catch (error) { tooBig = error.message }
console.log(JSON.stringify({ sequence: chunk.sequence, bytes: [...chunk.bytes], other: decode(frame([1]), id.replace('0', 'x')),
  tooBig }))
""")
    assert got == [{"sequence": 7, "bytes": [1, 2, 3], "other": None, "tooBig": "Invalid Jira image chunk size."}]


def test_a_stream_this_orca_does_not_serve_is_asked_for_again_only_now_and_then(tmp_path):
    """A stream Orca answers method_not_found for is asked for again after 30 s, any other refusal after 2 s. A watched
    chat asks for its journal and its worker dock (Orca 1.4.301), never the crew stream Orca 1.4.287 removed."""
    from fire_engine import orca_live

    shared = tmp_path / "shared"
    for name, text in {
        "remote-runtime/pairing/pairing.js": "exports.decodePairingOffer = offer => offer",
        "remote-runtime/pairing/paired-runtime-connection.js": "exports.pairedRuntimeConnectionFromOffer = () => ({})",
        "remote-runtime/requests/remote-runtime-request-socket.js": "exports.sendRemoteRuntimeRequestOnSocket = () => {}",
        "remote-runtime/requests/remote-runtime-subscription-transport.js": """
exports.subscribeRemoteRuntimeTransport = async (connection, method, params, timeout, callbacks) => {
  process.stderr.write(method + '\\n')
  const refuse = method === 'files.watch' || method === 'agentSession.subscribe'
  if (refuse) setImmediate(() => callbacks.onResponse({ ok: false, error: { code:
    method === 'files.watch' ? 'method_not_found' : 'agent_session_identity_required' } }))
  return { close() {} }
}""",
        "agent-session/requests/agent-session-current-requests-reader.js":
            "exports.createAgentSessionCurrentRequestsReader = () => ({ observe() {}, invalidate() {} })",
        "agent-session/capabilities/structured-agent-session-renderer-client-capabilities.js":
            "exports.STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES = []",
        "agent-session/capabilities/agent-session-runtime-capabilities.js":
            "exports.STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY = 'x'",
    }.items():
        (shared / name).parent.mkdir(parents=True, exist_ok=True)
        (shared / name).write_text(text)
    offer = tmp_path / "offer"
    offer.write_text("orca://pair?code=abc")
    sidecar = subprocess.Popen([NODE, orca_live.SIDECAR, shared, offer], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, text=True)
    sidecar.stdin.write(json.dumps({"op": "chats", "ids": ["c1"]}) + "\n")
    sidecar.stdin.write(json.dumps({"op": "files", "workspaces": ["w1"]}) + "\n")
    sidecar.stdin.flush()
    time.sleep(3)  # long enough for the 2 s retry, well short of the 30 s one; closing stdin then stops the sidecar
    out, asked = sidecar.communicate(timeout=10)
    downs = [event["key"] for event in map(json.loads, out.splitlines()) if event["t"] == "down"]
    assert downs.count("files:w1") == 1  # asked again after 30 s
    assert downs.count("chat:c1") == 2  # any other refusal: again after 2 s
    assert "agentSession.subscribe" in asked.split() and "orchestration.crewSubscribe" not in asked
    assert "orchestration.workerDockSubscribe" in asked.split()
