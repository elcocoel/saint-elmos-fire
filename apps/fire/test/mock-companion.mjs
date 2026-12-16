// Test-only mock of the companion server (new file). Serves apps/fire/dist and the /api/*
// routes the lifted UI calls, in the engine's shapes. No Orca, no models.
//
//   node apps/fire/test/mock-companion.mjs [--port 8850]
//
// Binds 127.0.0.1 only. FIRE_ALLOWED_CHATS (comma list) refuses other chats with
// 403, like the real server. A tiny RFC 6455 server answers the voice socket with
// Fire's posture receipts and, on each flush, a user transcript, so push-to-talk and
// dictation can be driven without a microphone model.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(here, '..', 'dist');
const portArg = process.argv.indexOf('--port');
const PORT = portArg > 0 ? Number(process.argv[portArg + 1]) : 8850;
const allowed = (process.env.FIRE_ALLOWED_CHATS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const CHATS = [
  { sessionId: 'opencode_e8b19957_606b_4cdb_9b15_d72fc6ae1fad', title: 'Throwaway test chat', agent: 'opencode', worktree: 'Fire', state: 'idle' },
  { sessionId: 'claude_00000000_0000_0000_0000_000000000000', title: 'Some other chat', agent: 'claude', worktree: 'elsewhere', state: 'idle' },
];
const PIPELINES = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'speech-pipelines.json'), 'utf8'));
const CAPTURE = { sample_rate: 16000, channels: 1, echo_cancellation: true, noise_suppression: true, auto_gain: true, echo_gate: { corr_min: 0.3, ref_rms_min: 0.01, mic_rms_max: 0.05 } };

const state = {
  selected: null,
  items: [],
  working: false,
  actionable: [],
  seq: 100,
  voiceId: { enrolled: false, enabled: true, active: false, threshold: 0.40, encoder: true, enrolling: false },
  log: [],
};
const sse = new Set();
const voiceSockets = new Set();

function emit(frame) {
  const line = `data: ${JSON.stringify(frame)}\n\n`;
  for (const res of sse) res.write(line);
}
function item(kind, extra) {
  state.seq += 1;
  return { itemId: `mock:${state.seq}`, revision: 0, sequence: state.seq, kind, turnItemId: null, observedAt: Date.now(), ...extra };
}
function pushItem(view) {
  const index = state.items.findIndex((i) => i.itemId === view.itemId);
  if (index >= 0) state.items[index] = view; else state.items.push(view);
  emit({ event: 'chat_item', sessionId: state.selected.sessionId, item: view });
}
function chatState() {
  emit({ event: 'chat_state', sessionId: state.selected?.sessionId ?? null, working: state.working, actionablePromptIds: state.actionable });
}
function baseline() {
  const turn = item('turn', { turn: { state: 'completed', outcome: 'success' } });
  return [
    item('message', { role: 'user', text: 'What is a mutex?', origin: null }),
    turn,
    item('message', { role: 'reasoning', text: 'The user wants a short explanation.', turnItemId: turn.itemId }),
    item('tool-call', { tool: { name: 'read', state: 'completed', exitCode: 0, summary: 'README.md' }, turnItemId: turn.itemId }),
    item('message', { role: 'assistant', text: 'A **mutex** guards a shared resource so only one thread uses it at a time.', turnItemId: turn.itemId }),
  ];
}

/** A 3 s quiet tone as WAV: the "spoken reply" a voice socket receives. */
function toneWav(seconds = 3, rate = 16000) {
  const samples = seconds * rate;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + samples * 2, 4); buffer.write('WAVE', 8);
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 1500), 44 + i * 2);
  return buffer.toString('base64');
}
const TONE = toneWav();

/** A scripted Orca turn: a reply that streams, an approval in the middle, then done. */
function runTurn(text, origin) {
  if (!state.selected) return;
  for (const voice of voiceSockets) voice.speak();
  pushItem(item('message', { role: 'user', text, origin }));
  const turn = item('turn', { turn: { state: 'running', outcome: null } });
  pushItem(turn);
  state.working = true;
  chatState();
  const reply = item('message', { role: 'assistant', text: '', turnItemId: turn.itemId });
  const words = `You said: ${text}. Here is a short answer.`.split(' ');
  let i = 0;
  const timer = setInterval(() => {
    if (!state.working) { clearInterval(timer); return; }
    i += 1;
    pushItem({ ...reply, revision: i, text: words.slice(0, i).join(' ') });
    if (i === 2 && /approve/i.test(text)) {
      const approval = item('approval', { turnItemId: turn.itemId, approval: { title: 'rm -rf build/', detail: 'Delete the build directory', options: [{ id: 'once', label: 'Allow once' }, { id: 'always', label: 'Always allow' }, { id: 'reject', label: 'Reject' }], state: 'pending' } });
      pushItem(approval);
      state.actionable = [approval.itemId];
      chatState();
      emit({ event: 'hermes', data: { type: 'consent', requestId: approval.itemId, command: 'rm -rf build/', description: 'Delete the build directory', options: [{ value: 'once', label: 'Allow once' }, { value: 'always', label: 'Always allow' }, { value: 'reject', label: 'Reject' }] } });
    }
    if (state.actionable.length) return; // parked on the approval
    if (i >= words.length) {
      clearInterval(timer);
      pushItem({ ...turn, revision: 1, turn: { state: 'completed', outcome: 'success' } });
      state.working = false;
      chatState();
      for (const voice of voiceSockets) voice.done();
    }
  }, /slow/i.test(text) ? 600 : 120);
  state.turn = { turn, timer };
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
  });
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  state.log.push(`${req.method} ${url.pathname}`);
  if (url.pathname === '/__log') return json(res, 200, { log: state.log, lastCancel: state.lastCancel ?? null, lastConsent: state.lastConsent ?? null });
  // Test hook: the engine "heard" these words on the open voice socket.
  if (url.pathname === '/__say') {
    for (const voice of voiceSockets) voice.say(url.searchParams.get('text') ?? 'hello there');
    return json(res, 200, { sockets: voiceSockets.size });
  }
  if (url.pathname === '/api/chats' && req.method === 'GET') return json(res, 200, { chats: CHATS, selected: state.selected?.sessionId ?? null });
  if (url.pathname === '/api/chats/select' && req.method === 'POST') {
    const { sessionId } = await readBody(req);
    if (allowed.length && !allowed.includes(sessionId)) return json(res, 403, { ok: false, error: 'That chat is outside FIRE_ALLOWED_CHATS.' });
    const chat = CHATS.find((c) => c.sessionId === sessionId);
    if (!chat) return json(res, 404, { ok: false, error: `no Orca chat ${sessionId}` });
    if (state.selected?.sessionId !== chat.sessionId) {
      state.selected = chat;
      state.items = baseline();
      state.working = false;
      state.actionable = [];
      emit({ event: 'chat_selected', chat, items: state.items });
      chatState();
    }
    return json(res, 200, { ok: true, chat });
  }
  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write(`data: ${JSON.stringify({ event: 'chat_selected', chat: state.selected, items: state.items })}\n\n`);
    res.write(`data: ${JSON.stringify({ event: 'chat_state', sessionId: state.selected?.sessionId ?? null, working: state.working, actionablePromptIds: state.actionable })}\n\n`);
    sse.add(res);
    req.on('close', () => sse.delete(res));
    return;
  }
  if (url.pathname === '/api/turn' && req.method === 'POST') {
    const { text } = await readBody(req);
    if (!state.selected) return json(res, 409, { ok: false, error: 'No Orca chat is selected.' });
    if (state.working) {
      pushItem(item('message', { role: 'user', text, origin: 'typed' }));
      emit({ event: 'hermes', data: { type: 'notice', level: 'info', code: 'steer', text: `Sent to the running turn: ${text}` } });
      return json(res, 200, { ok: true });
    }
    runTurn(text, 'typed');
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/api/cancel' && req.method === 'POST') {
    const body = await readBody(req);
    state.lastCancel = body;
    if (!state.selected || body.conversationId !== state.selected.sessionId) return json(res, 409, { code: 'stale_turn_address', error: 'That chat is not the selected chat.' });
    if (!state.working) return json(res, 404, { error: 'no live turn' });
    state.working = false;
    clearInterval(state.turn?.timer);
    pushItem({ ...state.turn.turn, revision: 2, turn: { state: 'interrupted', outcome: 'cancellation' } });
    chatState();
    return json(res, 200, { cancelled: true });
  }
  if (url.pathname === '/api/consent' && req.method === 'POST') {
    const body = await readBody(req);
    state.lastConsent = body;
    if (!state.actionable.includes(body.requestId)) return json(res, 409, { ok: false, error: 'That request is no longer waiting.' });
    state.actionable = [];
    chatState();
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/api/voice-id') {
    if (req.method === 'PUT') Object.assign(state.voiceId, await readBody(req));
    return json(res, 200, state.voiceId);
  }
  if (url.pathname === '/api/speech-pipelines') return json(res, 200, { default: 'nemotron_pvad_candidate', pipelines: PIPELINES });
  if (url.pathname === '/api/intake-config') return json(res, 200, { profile: url.searchParams.get('profile') ?? 'base', speech_pipeline: url.searchParams.get('speech_pipeline'), capture: CAPTURE });
  if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not served' });
  const file = path.join(DIST, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end();
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

// ── voice socket: just enough RFC 6455 for text frames ──────────────────────
function wsSend(socket, payload) {
  const data = Buffer.from(JSON.stringify(payload));
  const header = data.length < 126 ? Buffer.from([0x81, data.length])
    : data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255])
      : (() => { const h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(data.length), 2); return h; })();
  socket.write(Buffer.concat([header, data]));
}
function wsFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const op = buffer[offset] & 0x0f;
    let len = buffer[offset + 1] & 0x7f;
    let pos = offset + 2;
    if (len === 126) { if (buffer.length < pos + 2) break; len = buffer.readUInt16BE(pos); pos += 2; }
    else if (len === 127) { if (buffer.length < pos + 8) break; len = Number(buffer.readBigUInt64BE(pos)); pos += 8; }
    if (buffer.length < pos + 4 + len) break;
    const mask = buffer.subarray(pos, pos + 4); pos += 4;
    const body = Buffer.from(buffer.subarray(pos, pos + len));
    for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i % 4];
    frames.push({ op, body });
    offset = pos + len;
  }
  return { frames, rest: buffer.subarray(offset) };
}
server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname !== '/api/ws') { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  // Like the companion: accept the `bearer` subprotocol when offered, never validate the token.
  const offered = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
  const protocol = offered.includes('bearer') ? 'Sec-WebSocket-Protocol: bearer\r\n' : '';
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${protocol}\r\n`);
  const conversation = url.searchParams.get('conversation_id');
  state.log.push(`WS ${conversation} ${url.searchParams.get('speech_pipeline')}`);
  let pending = Buffer.alloc(0);
  let mode = 'auto';
  let utterance = 0;
  // Fire's committed-utterance order, reduced: partial, complete, then (not dictation) the send.
  function say(words) {
    utterance += 1;
    const key = `voice-input:mock-${utterance}`;
    wsSend(socket, { event: 'text', role: 'user', text: words.split(' ').slice(0, 2).join(' '), partial: true, correlationKey: key });
    wsSend(socket, { event: 'text', role: 'user', text: words, complete: true, correlationKey: key });
    if (mode !== 'manual') setTimeout(() => runTurn(words, 'voice'), 50);
  }
  const voice = {
    say,
    speak: () => wsSend(socket, { event: 'media', mime: 'audio/wav', audio: TONE, index: 0 }),
    done: () => wsSend(socket, { event: 'output_end' }),
  };
  voiceSockets.add(voice);
  socket.on('close', () => voiceSockets.delete(voice));
  if (!state.selected || conversation !== state.selected.sessionId) {
    wsSend(socket, { event: 'pipeline_fault', stage: 'speech_provider', detail: 'That chat is not the selected Orca chat.', recoverable: false });
  }
  wsSend(socket, { event: 'voice_id', enrolled: state.voiceId.enrolled, active: state.voiceId.active, encoder: true, enrolling: false });
  socket.on('data', (chunk) => {
    const parsed = wsFrames(Buffer.concat([pending, chunk]));
    pending = parsed.rest;
    for (const { op, body } of parsed.frames) {
      if (op === 0x8) { socket.end(Buffer.from([0x88, 0])); return; }
      if (op !== 0x1) continue;
      let frame;
      try { frame = JSON.parse(body.toString('utf8')); } catch { continue; }
      if (frame.event !== 'media') state.log.push(`WS> ${frame.event}${frame.mode ? ` ${frame.mode}` : ''}${frame.text ? ` ${frame.text}` : ''}`);
      if (frame.event === 'dispatch') { mode = frame.mode; wsSend(socket, { event: 'dispatch_state', mode }); }
      if (frame.event === 'start') wsSend(socket, { event: 'state', state: 'listening', listening: true, responding: false });
      if (frame.event === 'flush') {
        say(mode === 'manual' ? 'dictated words from the mock' : 'spoken words from the mock');
        if (frame.id) wsSend(socket, { event: 'flush_complete', id: frame.id });
      }
      if (frame.event === 'text_input') {
        if (state.working) {
          pushItem(item('message', { role: 'user', text: frame.text, origin: 'typed' }));
          const notice = { type: 'notice', level: 'info', code: 'steer', text: `Sent to the running turn: ${frame.text}` };
          wsSend(socket, { event: 'hermes', data: notice });
          emit({ event: 'hermes', data: notice });
        } else runTurn(frame.text, 'typed');
      }
    }
  });
  socket.on('error', () => {});
});

server.listen(PORT, '127.0.0.1', () => console.log(`mock companion on http://127.0.0.1:${PORT}/`));
