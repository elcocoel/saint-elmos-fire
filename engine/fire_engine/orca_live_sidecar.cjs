// Fire's live connection to Orca's streams (fire_engine/orca_live.py starts and supervises it).
//
// Run by the engine as: ELECTRON_RUN_AS_NODE=1 <Orca.app>/Contents/MacOS/Orca orca_live_sidecar.cjs <shared-dir> <offer-file>
// <shared-dir> is the installed Orca's out/shared/ folder: the pairing and the sealed channel are Orca's own client code.
// Where an Orca no longer ships a piece as a file of its own (1.4.291 bundled its stream client, its current-requests
// reader and its chat capability list into the app), orca_live_streams.cjs stands in, built on that same sealed channel.
// <offer-file> holds Orca's pairing offer (orca://pair?code=…), alone or inside `orca serve` start output. The offer
// carries the device token; it is read here and never written anywhere, so it stays in that one file. FIRE_ORCA_ENDPOINT,
// when set, is the loopback websocket of the host now serving the offer's profile.
//
// Opens status, turn-completion and workspace tab and account streams for everything. The chats named by the engine
// on stdin ({"op":"chats","ids":[…]}) also get a journal and a worker-dock subscription. Each stream reopens when it
// closes. Writes one JSON line per event to stdout:
//   {t:"hello", version}                         started, Orca's client loaded
//   {t:"incompatible", missing:[…]}              Orca's client files lack what this needs (then exits 3)
//   {t:"no-offer"}                               the offer file is missing or has no offer (then exits 4)
//   {t:"open", stream, key}                      a stream opened (state streams send a replacement snapshot)
//   {t:"frame", stream, key, runtimeId, result}  one event
//   {t:"requestMarker", key, marker, previousVersion}  currentRequests read restarted with a newer marker
//   {t:"approvals", key, marker, items}          complete currentRequests read for this version
//   {t:"close", stream, key}                     a stream closed; it reopens by itself
//   {t:"down", stream, key, code}                Orca's server refused or is not there; retried
'use strict'
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const path = require('node:path')
const streams = require('./orca_live_streams.cjs')

const [sharedDir, offerFile] = process.argv.slice(2)
const REOPEN_MS = 1000
const RETRY_MS = 2000
// Right after Fire's keeper starts Orca's server, Orca refuses streams until its chats are up: for the time the engine
// gives (FIRE_ORCA_FIRST_DIAL_MS, its first dial) a refused stream is asked again in short steps, then every RETRY_MS.
const FIRST_DIAL_RETRY_MS = 250
const firstDialUntil = Date.now() + Math.min(Math.max(Number(process.env.FIRE_ORCA_FIRST_DIAL_MS) || 0, 0), 60000)
// A stream this Orca doesn't serve (method_not_found) is asked for again only now and then.
const ABSENT_RETRY_MS = 30000
const REQUEST_TIMEOUT_MS = 15000

function emit(event) {
  process.stdout.write(JSON.stringify(event) + '\n')
}

function load() {
  const got = {}
  const missing = []
  let files
  const identity = value => value
  // Orca's own export, from the places Fire knows or a file of the same name moved elsewhere; undefined when absent.
  function find(name, accepts, candidates) {
    function read(file, key) {
      try {
        const value = require(path.join(sharedDir, file))[key]
        return accepts(value) ? value : undefined
      } catch { return undefined }
    }
    for (const [file, key = name, adapt = identity] of candidates) {
      const value = read(file, key)
      if (value !== undefined) return adapt(value)
    }
    // Internal files can move between folders without changing the exported capability.
    try {
      files ??= fs.readdirSync(sharedDir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    } catch { files = [] }
    for (const [file, key = name, adapt = identity] of candidates) {
      const matches = files.filter(entry => entry.name === path.basename(file))
      if (matches.length !== 1) continue
      const moved = path.join(matches[0].parentPath ?? matches[0].path, matches[0].name)
      const value = read(path.relative(sharedDir, moved), key)
      if (value !== undefined) return adapt(value)
    }
    return undefined
  }
  // Orca's own capability first; Fire's stand-in (orca_live_streams.cjs) only for an Orca that no longer ships it.
  function capability(name, accepts, candidates, standIn) {
    const value = find(name, accepts, candidates) ?? standIn?.()
    if (value === undefined) missing.push(name)
    return value
  }
  // Every piece of Orca's code a stand-in is built on, or undefined when any one is gone.
  function pieces(table) {
    const out = {}
    for (const [file, names] of Object.entries(table)) {
      for (const name of names) {
        out[name] = find(name, value => value !== undefined, [[file]])
        if (out[name] === undefined) return undefined
      }
    }
    return out
  }
  function orcaModule(name) {
    try { return createRequire(path.join(sharedDir, 'remote-runtime', 'index.js'))(name) } catch { return undefined }
  }
  const fn = value => typeof value === 'function'
  const oldClient = 'remote-runtime/remote-runtime-client.js'
  got.subscribeRemoteRuntimeRequest = capability('subscribeRemoteRuntimeRequest', fn, [
    ['remote-runtime/requests/remote-runtime-subscription-transport.js', 'subscribeRemoteRuntimeTransport'],
    [oldClient]
  ], () => {
    // 1.4.291 bundles its stream client into the app; its handshake and sealed channel are still shipped.
    const orca = pieces(streams.STREAM_PIECES)
    const parseRuntimeRpcEnvelope = find('parseRuntimeRpcEnvelope', value => value !== undefined, streams.ENVELOPE_CHECK)
    const WebSocket = orca && parseRuntimeRpcEnvelope && orcaModule('ws')
    return WebSocket ? streams.streamTransport({ ...orca, parseRuntimeRpcEnvelope, WebSocket }) : undefined
  })
  got.sendRemoteRuntimeRequest = capability('sendRemoteRuntimeRequest', fn, [
    // The socket transport takes an extra status validator before the abort signal.
    ['remote-runtime/requests/remote-runtime-request-socket.js', 'sendRemoteRuntimeRequestOnSocket',
      send => (connection, method, params, timeout, envelope, signal, caps) =>
        send(connection, method, params, timeout, envelope, undefined, signal, caps)],
    [oldClient]
  ])
  got.decodePairingOffer = capability('decodePairingOffer', fn, [['remote-runtime/pairing/pairing.js']])
  got.pairedRuntimeConnectionFromOffer = capability('pairedRuntimeConnectionFromOffer', fn, [
    ['remote-runtime/pairing/paired-runtime-connection.js']
  ])
  got.createAgentSessionCurrentRequestsReader = capability('createAgentSessionCurrentRequestsReader', fn, [
    ['agent-session/requests/agent-session-current-requests-reader.js']
  ], () => {
    // 1.4.291 bundles the reader; the contract it checks and the journal item check are still shipped.
    const orca = pieces(streams.READER_PIECES)
    return orca && streams.currentRequestsReader({
      contract: orca.AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
      admissible: orca.isAdmissibleAgentJournalRenderItem
    })
  })
  got.STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES = capability(
    'STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES', Array.isArray, [
      ['agent-session/capabilities/structured-agent-session-renderer-client-capabilities.js'],
      ['agent-session/structured-agent-session-renderer-client-capabilities.js']
    ], () => streams.CHAT_CAPABILITIES) // 1.4.291 keeps this list only inside its renderer
  got.STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY = capability(
    'STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY', value => typeof value === 'string', [
      ['agent-session/capabilities/agent-session-runtime-capabilities.js'],
      ['agent-session/agent-session-runtime-capabilities.js']
    ])
  // A person's writes (below): Orca's own words for "a paired window, not the CLI" and its contract version. Optional:
  // an Orca without them still streams; the chip's Stop, Clear and answers then say Orca can't take them.
  const orchestrationTerms = 'orchestration/orchestration-runtime-capabilities.js'
  const personCapability = find('ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY', value => typeof value === 'string',
    [[orchestrationTerms]])
  const contractVersion = find('ORCHESTRATION_CONTRACT_VERSION', Number.isSafeInteger, [[orchestrationTerms]])
  got.person = personCapability && contractVersion ? { capability: personCapability, version: contractVersion } : undefined
  return { got, missing }
}

function readOffer() {
  let text
  try { text = fs.readFileSync(offerFile, 'utf8') } catch { return null }
  const match = text.match(/orca:\/\/pair\?code=[A-Za-z0-9_\-=%]+/)
  return match ? match[0] : null
}

const { got, missing } = load()
if (missing.length) {
  emit({ t: 'incompatible', missing })
  process.exit(3)
}
const offerUrl = readOffer()
if (!offerUrl) {
  emit({ t: 'no-offer' })
  process.exit(4)
}
let connection
try {
  connection = got.pairedRuntimeConnectionFromOffer(got.decodePairingOffer(offerUrl))
} catch {
  emit({ t: 'no-offer' })
  process.exit(4)
}
// The engine names the websocket the profile's current host serves (its app or its headless server): one pairing
// identity per profile, so the offer's device and key reach either; only the port can differ.
const current = process.env.FIRE_ORCA_ENDPOINT
if (current && /^ws:\/\/127\.0\.0\.1:\d{1,5}$/.test(current)) connection = { ...connection, endpoint: current }
const capabilities = Array.from(new Set([
  ...got.STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES,
  got.STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY
]))

// fire_engine/orca_bot_settings.py's OWNER_METHODS (engine/tests/test_orca_bot_settings.py keeps the two the same).
const ownerMethods = new Set([
  'bots.update', 'bots.delete', 'bots.avatar.upload', 'bots.lookAround.lookNow', 'bots.tidyUp.now', 'bots.tidyUp.undo',
  'bots.memory.edit', 'bots.memory.forget', 'bots.memory.undo', 'bots.access.decide', 'bots.tools.add',
  'bots.tools.update', 'bots.tools.remove', 'bots.tools.setHostMcpServers', 'bots.share.prepare', 'bots.share.publish',
  'bots.share.stop', 'bots.items.owner.comment', 'bots.items.owner.status', 'bots.items.owner.snooze',
  'bots.items.owner.mark', 'bots.items.owner.opened', 'bots.suggestions.start', 'bots.suggestions.dismiss',
  'bots.upNext.seen', 'automation.update', 'automation.runNow', 'automation.delete', 'ui.setWorkspaceNotificationMuted',
  'folderWorkspace.update', 'files.write', 'settings.update', 'bots.create', 'bots.chat.open',
  'bots.items.owner.reassign', 'bots.takeOver', 'agentSession.delete', 'bots.groups.create', 'bots.groups.update',
  'bots.groups.delete'
])
// fire_engine/orca_bot_settings.py's OWNER_READS: reads Orca answers its owner only, sent the same way, never a change.
const ownerReads = new Set(['bots.items.owner.list'])

// Orca takes a worker dock's Stop and Clear and a worker's approval answer only from a person
// (worker-approval-access.ts isPersonCaller): a paired window that advertises orchestration.person-approvals.v1, which
// Orca's own web and desktop clients send and its CLI never does. Fire advertises it on these requests alone, each one
// the user's own press (the engine's worker routes refuse an agent's call; the page takes only a trusted press), and
// with Orca's contract version, as Orca's web client sends every orchestration write (web-runtime-request-registry.ts).
const PERSON_WRITES = new Set([
  'orchestration.workerDockStop', 'orchestration.workerDockAcknowledge', 'orchestration.approvalAnswer'
])
// The same for a chat (structured-agent-session-prompt-response.ts): an answer to an approval or a question, and the
// permission mode, no other setting. Orca takes these from any paired window, so they go as they are, with nothing said
// about orchestration.
const PERSON_CHAT_WRITES = new Set(['agentSession.respondToApproval', 'agentSession.respondToQuestion'])
const personChatWrite = ({ method, params }) =>
  PERSON_CHAT_WRITES.has(method) || (method === 'agentSession.setOption' && params?.key === 'permissionMode')
const PERSON_WRITES_UNAVAILABLE = {
  ok: false, error: { code: 'person_writes_unavailable', message: 'This Orca does not take these from Fire.' }
}

const integrationStreams = new Set(['jira.getIssueStream', 'jira.issueCommentsStream', 'jira.attachmentImage'])
const open = new Map() // key -> {method, params, handle, closed, timer}

const terminalMethods = new Set([
  'terminal.subscribe', 'terminal.multiplex', 'terminal.subscribeClaudeAgentViews', 'nativeChat.subscribe'
])
// Orca's own frame codecs where it ships them; 1.4.291 keeps them only inside the app, so Fire's (same wire format).
let terminalProtocol
try { terminalProtocol = require(path.join(sharedDir, 'terminal/stream/terminal-stream-protocol.js')) } catch {
  terminalProtocol = streams.terminalProtocol()
}
let decodeJiraImageFrame
function jiraImageDecoder() {
  if (decodeJiraImageFrame) return decodeJiraImageFrame
  try {
    decodeJiraImageFrame = require(path.join(sharedDir, 'jira/jira-image-stream-frame.js')).decodeJiraImageFrame
  } catch {
    // Orca's own chunk limit, still shipped; without it the image stream says it can't read the frame.
    const { JIRA_IMAGE_CHUNK_BYTES } = require(path.join(sharedDir, 'jira/jira-attachment-image.js'))
    if (!Number.isSafeInteger(JIRA_IMAGE_CHUNK_BYTES)) throw new Error('This Orca has no Jira image chunk limit.')
    decodeJiraImageFrame = streams.jiraImageFrame(JIRA_IMAGE_CHUNK_BYTES)
  }
  return decodeJiraImageFrame
}

function sendTerminalPayload(handle, opcode, streamId, payload) {
  return handle?.sendBinary?.(terminalProtocol.encodeTerminalStreamFrame({
    opcode: terminalProtocol.TerminalStreamOpcode[opcode], streamId, seq: 0,
    payload
  }))
}

function sendTerminal(handle, opcode, streamId, data) {
  return sendTerminalPayload(handle, opcode, streamId, terminalProtocol.encodeTerminalStreamJson(data))
}

const worldStreams = new Set([
  'browser.screencast', 'notifications.subscribe', 'managedRuntime.subscribe',
  'accounts.subscribe', 'accounts.antigravityChatSignInSubscribe', 'runtime.clientEvents.subscribe'
])
const streamControls = new Map([
  ['browser.screencast.ack', 'browser.screencast'],
  ['browser.screencast.unsubscribe', 'browser.screencast'],
  ['notifications.unsubscribe', 'notifications.subscribe'],
  ['accounts.unsubscribe', 'accounts.subscribe'],
  ['runtime.clientEvents.unsubscribe', 'runtime.clientEvents.subscribe']
])

function subscribe(method, params, key, { handles = [], finite = false, scoped = false, surfaceClient } = {}) {
  if (open.has(key)) return
  const entry = { method, params, handle: null, closed: false, timer: null }
  open.set(key, entry)
  let currentMarker
  const requests = method === 'agentSession.subscribe' ? got.createAgentSessionCurrentRequestsReader({
    read: async (params) => {
      const response = await got.sendRemoteRuntimeRequest(connection, 'agentSession.currentRequests', params,
        REQUEST_TIMEOUT_MS, undefined, undefined, capabilities)
      if (!response?.ok) throw new Error('Current requests unavailable')
      return response.result
    },
    replaceMarker: (marker) => {
      emit({ t: 'requestMarker', key, marker, previousVersion: currentMarker?.version })
      currentMarker = marker
    },
    complete: (marker, items) => emit({ t: 'approvals', key, marker, items }),
    error: () => {}
  }) : null
  entry.stopRequests = () => {
    requests?.invalidate()
    currentMarker = undefined
  }
  const start = async () => {
    if (entry.closed) return
    let ended = false
    const attempt = randomUUID()
    entry.attempt = attempt
    let multiplexReady = false
    let attached = false
    function attachTerminals() {
      if (!multiplexReady || !entry.handle || attached || ended) return
      attached = true
      for (const [index, terminal] of handles.entries()) {
        sendTerminal(entry.handle, 'Subscribe', 0, {
          terminal, streamId: index + 1,
          ...(surfaceClient ? { client: { id: surfaceClient, type: 'desktop' } } : {}),
          capabilities: { ackOutput: 1, ...(surfaceClient ? { writeUnavailable: 1 } : {}) }
        })
      }
    }
    const finish = (kind, code, message) => {
      if (entry.closed || ended) return
      ended = true
      entry.stopRequests()
      emit({ t: kind, stream: method, key, code, ...(finite || key === 'status' ? { message } : {}) })  // status: why Orca refuses (its chat host is asleep)
      if (scoped) {
        unsubscribe(key)
      } else {
        try { entry.handle?.close?.() } catch {}
        entry.handle = null
        const wait = kind === 'close' ? REOPEN_MS : code === 'method_not_found' ? ABSENT_RETRY_MS
          : Date.now() < firstDialUntil ? FIRST_DIAL_RETRY_MS : RETRY_MS
        if (!finite) entry.timer = setTimeout(start, wait)
      }
    }
    try {
      const handle = await got.subscribeRemoteRuntimeRequest(connection, method, params, REQUEST_TIMEOUT_MS, {
        onResponse: (envelope) => {
          if (entry.closed || ended) return
          if (!envelope || envelope.ok !== true) {
            finish('down', envelope?.error?.code || 'error', envelope?.error?.message)
            return
          }
          const result = envelope.result
          if (requests && (result?.type === 'snapshot' || result?.type === 'reset' || result?.type === 'end')) {
            entry.stopRequests()
          }
          emit({ t: 'frame', stream: method, key, runtimeId: envelope._meta?.runtimeId || null, result })
          const marker = result?.currentRequests
          if (requests && marker?.sessionId === params.sessionId &&
              !(currentMarker?.publisher === marker.publisher && marker.revision <= currentMarker?.revision)) {
            currentMarker = marker
            requests.observe(marker)
          }
          if (method === 'terminal.multiplex' && result?.type === 'ready') {
            multiplexReady = true
            attachTerminals()
          }
          if (result?.type === 'end' && !(method === 'terminal.multiplex' && result.streamId)) finish('close')
        },
        onBinary: (bytes) => {
          if (entry.closed || ended) return
          if (method === 'jira.attachmentImage') {
            try {
              const frame = jiraImageDecoder()(bytes, params.transferId)
              if (!frame) throw new Error('The Jira image frame has a different transfer ID.')
              emit({ t: 'frame', stream: method, key, result: {
                type: 'imageChunk', transferId: params.transferId, sequence: frame.sequence,
                dataBase64: Buffer.from(frame.bytes).toString('base64')
              } })
            } catch (error) {
              finish('down', 'invalid_image_frame', error.message)
            }
            return
          }
          if (scoped && method === 'browser.screencast') {
            emit({ t: 'binary', stream: method, key, bytesBase64: Buffer.from(bytes).toString('base64') })
            return
          }
          if (!terminalMethods.has(method) || !terminalProtocol) return
          const frame = terminalProtocol.decodeTerminalStreamFrame(bytes)
          if (!frame) return
          emit({ t: 'binary', stream: method, key, attempt, binary: {
            opcode: terminalProtocol.TerminalStreamOpcode[frame.opcode], streamId: frame.streamId,
            seq: frame.seq, payloadBase64: Buffer.from(frame.payload).toString('base64')
          } })
        },
        onError: (error) => finish('down', error?.code || 'error'),
        onClose: () => finish('close')
      }, { clientCapabilities: capabilities })
      if (entry.closed || ended) { handle?.close?.(); return }
      entry.handle = handle
      emit({ t: 'open', stream: method, key })
      attachTerminals()
    } catch (error) {
      finish('down', error?.code || 'error')
    }
  }
  start()
}

function unsubscribe(key) {
  const entry = open.get(key)
  if (!entry) return
  entry.closed = true
  entry.stopRequests()
  clearTimeout(entry.timer)
  open.delete(key)
  const closeHandle = () => { try { entry.handle?.close?.() } catch {} }
  // The hints stream emits end before it acknowledges same-connection unsubscribe.
  if (entry.unsubscribeReply) entry.unsubscribeReply.then(closeHandle)
  else closeHandle()
}

function watchChats(ids) {
  const want = new Set(ids.filter((id) => typeof id === 'string' && id && !id.includes('~')))
  for (const key of [...open.keys()]) {
    if ((key.startsWith('chat:') || key.startsWith('dock:') || key.startsWith('asks:')) && !want.has(key.slice(5))) unsubscribe(key)
  }
  for (const sessionId of want) {
    subscribe('agentSession.subscribe', { sessionId, capabilities: { textAppend: 1, toolOutputAppend: 1 } }, 'chat:' + sessionId)
    // The chat's own workers, as Orca's worker chip reads them (1.4.309 worker-dock-feed.ts: rows, current only).
    subscribe('orchestration.workerDockSubscribe',
      { party: 'orca_session_id:' + sessionId, includeRows: true, currentOnly: true }, 'dock:' + sessionId)
    // Its workers' permission prompts, as Orca's chip and approval cards read them (1.4.309
    // native-chat-worker-approval-feed.ts: one stream per chat party, kept while the chat is watched).
    subscribe('orchestration.workerApprovalsSubscribe', { party: 'orca_session_id:' + sessionId }, 'asks:' + sessionId)
  }
}

function watchPlacement(worktrees, native) {
  const selected = new Map()
  for (const worktree of worktrees) selected.set('workspaceTabs:' + worktree, ['session.tabs.subscribe', { worktree }])
  for (const [agent, sessionId] of native) {
    selected.set('native:' + agent + ':' + sessionId, ['nativeChat.subscribe', { agent, sessionId }])
  }
  for (const key of open.keys()) {
    if ((key.startsWith('native:') || key.startsWith('workspaceTabs:')) && !selected.has(key)) unsubscribe(key)
  }
  for (const [key, [method, params]] of selected) subscribe(method, params, key)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let nl
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl)
    buffer = buffer.slice(nl + 1)
    if (!line.trim()) continue
    try {
      const msg = JSON.parse(line)
      if (msg.op === 'files' && Array.isArray(msg.workspaces)) {
        const wanted = new Set(msg.workspaces.map(id => 'files:' + id))
        for (const key of open.keys()) if (key.startsWith('files:') && !wanted.has(key)) unsubscribe(key)
        for (const key of wanted) subscribe('files.watch', { worktree: 'id:' + key.slice(6), batchCadence: 'interval' }, key)
      }
      if (msg.op === 'chats' && Array.isArray(msg.ids)) watchChats(msg.ids)
      if (msg.op === 'terminalWatch' && terminalMethods.has(msg.method)) {
        if (terminalProtocol || (msg.method !== 'terminal.multiplex' && msg.method !== 'terminal.subscribe')) {
          const { surfaceClient, ...params } = msg.params
          subscribe(msg.method, params, msg.key, { handles: msg.handles, surfaceClient })
        } else {
          emit({ t: 'down', stream: msg.method, key: msg.key, code: 'terminal_protocol_unavailable' })
        }
      }
      if (msg.op === 'terminalUnwatch') unsubscribe(msg.key)
      if (msg.op === 'terminalAck') {
        const entry = open.get(msg.key)
        if (entry?.method === 'terminal.multiplex' && entry.attempt === msg.attempt && msg.bytes > 0) {
          sendTerminal(entry.handle, 'Ack', msg.streamId, { bytes: msg.bytes })
        }
      }
      if (msg.op === 'terminalInput' || msg.op === 'terminalResize') {
        const entry = open.get(msg.key)
        if (entry?.method === 'terminal.multiplex' && entry.attempt === msg.attempt) {
          if (msg.op === 'terminalInput') {
            sendTerminalPayload(entry.handle, 'Input', 1, Buffer.from(msg.data, 'base64'))
          } else {
            sendTerminal(entry.handle, 'Resize', 1, { cols: msg.cols, rows: msg.rows })
          }
        }
      }
      if (msg.op === 'vaultSearch' && typeof msg.id === 'string') {
        got.sendRemoteRuntimeRequest(connection, 'aiVault.setSearchEnabled', msg.params,
          REQUEST_TIMEOUT_MS, undefined, undefined, capabilities).then(
          frame => emit({ t: 'vaultSearch', id: msg.id, frame }),
          () => emit({ t: 'vaultSearch', id: msg.id })
        )
      }
      // A bot's settings: the owner's own change, sent as the person (this pairing makes no agent claim), as Orca's
      // phone sends it. Only the methods fire_engine/orca_bot_settings.py lists, which the engine has scoped.
      if (msg.op === 'ownerCall' && typeof msg.id === 'string' && (ownerMethods.has(msg.method) || ownerReads.has(msg.method))) {
        got.sendRemoteRuntimeRequest(connection, msg.method, msg.params, REQUEST_TIMEOUT_MS * 2, undefined, undefined,
          capabilities).then(
          frame => emit({ t: 'ownerCall', id: msg.id, frame }),
          () => emit({ t: 'ownerCall', id: msg.id })
        )
      }
      if (msg.op === 'personWrite' && typeof msg.id === 'string') {
        const reply = frame => emit(frame ? { t: 'personWrite', id: msg.id, frame } : { t: 'personWrite', id: msg.id })
        if (personChatWrite(msg)) {
          got.sendRemoteRuntimeRequest(connection, msg.method, msg.params, REQUEST_TIMEOUT_MS, undefined, undefined,
            capabilities).then(reply, () => reply())
        } else if (!PERSON_WRITES.has(msg.method) || !got.person) {
          reply(PERSON_WRITES_UNAVAILABLE)
        } else {
          got.sendRemoteRuntimeRequest(connection, msg.method, msg.params, REQUEST_TIMEOUT_MS,
            { orchestrationContractVersion: got.person.version }, undefined,
            [...capabilities, got.person.capability]).then(reply, () => reply())
        }
      }
      if (typeof msg.key === 'string' && msg.key.startsWith('integration:')) {
        if (msg.op === 'integrationStream' && integrationStreams.has(msg.method)) {
          subscribe(msg.method, msg.params, msg.key, { finite: true })
        } else if (msg.op === 'closeIntegrationStream') {
          unsubscribe(msg.key)
        }
      }
      if (msg.op === 'placement') watchPlacement(msg.worktrees, msg.native)
      if (typeof msg.key !== 'string' || !msg.key.startsWith('world:')) continue
      if (msg.op === 'worldStream' && worldStreams.has(msg.method)) {
        subscribe(msg.method, msg.params, msg.key, { scoped: true })
      } else if (msg.op === 'worldUnsubscribe') {
        unsubscribe(msg.key)
      } else if (msg.op === 'worldControl' && streamControls.has(msg.method)) {
        const sendResult = (response) => emit({ t: 'control', key: msg.key, requestId: msg.requestId, response })
        const entry = open.get(msg.key)
        if (entry?.method !== streamControls.get(msg.method) || !entry.handle) {
          sendResult({ ok: false, error: { code: 'action_unavailable', message: 'The stream has closed.' } })
        } else {
          // Most unsubscribe calls can use a separate socket. Runtime hints verify
          // the connection ID encoded in their subscription ID.
          const sameConnection = msg.method === 'runtime.clientEvents.unsubscribe'
          const request = msg.method.endsWith('.unsubscribe') && !sameConnection
            ? got.sendRemoteRuntimeRequest(connection, msg.method, msg.params, REQUEST_TIMEOUT_MS,
              undefined, undefined, capabilities)
            : entry.handle.sendRequest(msg.method, msg.params, REQUEST_TIMEOUT_MS)
          const reply = request.then(sendResult, () => {
            sendResult({ ok: false, error: { code: 'outcome_unknown', message: 'Orca did not answer the command.' } })
          })
          if (sameConnection) entry.unsubscribeReply = reply
        }
      }
    } catch {}
  }
})
// The engine is gone: so is this.
function quit() {
  for (const key of [...open.keys()]) unsubscribe(key)
  process.exit(0)
}
process.stdin.on('end', quit)
process.on('SIGTERM', quit)

let version = null
try { version = require(path.join(sharedDir, '..', '..', 'package.json')).version || null } catch {}
emit({ t: 'hello', version })
subscribe('agentSession.subscribeStatus', undefined, 'status')
subscribe('session.tabs.subscribeAll', undefined, 'tabs')
subscribe('layout.subscribe', undefined, 'layout')
subscribe('agentSession.subscribeTurnCompletions', { includePrompts: true }, 'attention')
if (process.env.FIRE_NOTIFICATIONS !== 'off') {
  subscribe('notifications.subscribe', { includeDesktopSuppressed: true }, 'notification-bells')
}
subscribe('accounts.subscribe', undefined, 'accounts')
subscribe('agentSession.subscribeAvailability', undefined, 'availability')
subscribe('runtime.clientEvents.subscribe', undefined, 'workspaces')
