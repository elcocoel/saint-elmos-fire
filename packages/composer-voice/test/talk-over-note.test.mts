// A possible talk-over the engine never confirmed leaves one note for the engine's log, and a confirmed one leaves none.
// The real voice session, mic bus and playback authority against a fake socket, microphone graph and speaker: no
// engine, no device, no sound.
import assert from 'node:assert/strict';
import { test } from 'node:test';

type Frame = Record<string, any>;
let sent: Frame[] = [];
let socket: FakeSocket | null = null;
class FakeSocket extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { super(); socket = this; setTimeout(() => this.onopen?.(), 0); }
  send(raw: string) {
    const frame = JSON.parse(raw);
    sent.push(frame);
    if (frame.event === 'dispatch') setTimeout(() => this.say({ event: 'dispatch_state', mode: frame.mode }), 0);
  }
  say(frame: Frame) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  close() { this.readyState = 3; }
}
let processor: { onaudioprocess: ((event: unknown) => void) | null } | null = null;
const param = () => ({ value: 1, cancelScheduledValues() {}, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {} });
class Context extends EventTarget {
  state = 'running';
  sampleRate = 16_000;
  currentTime = 0;
  destination = {};
  audioWorklet = { addModule: async () => { throw new Error('no worklet here'); } };
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createScriptProcessor() { processor = { onaudioprocess: null, connect() {}, disconnect() {} } as never; return processor; }
  createGain() { return { gain: param(), connect() {}, disconnect() {} }; }
  createBufferSource() { return { buffer: null, onended: null, connect() {}, disconnect() {}, start() {}, stop() {} }; }
  async decodeAudioData() { return { duration: 60 }; }
  async resume() {}
  async close() { this.state = 'closed'; }
}
const track = { readyState: 'live', muted: false, getSettings: () => ({}), stop() { this.readyState = 'ended'; }, addEventListener() {}, removeEventListener() {} };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: {
  getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }), enumerateDevices: async () => [],
  addEventListener() {}, removeEventListener() {},
} } });
Object.assign(globalThis, {
  window: { AudioContext: Context, addEventListener() {}, removeEventListener() {}, location: { protocol: 'http:', host: 'door' } },
  WebSocket: FakeSocket,
  fetch: async () => Response.json({}, { status: 404 }),
});

const { createAudioSession } = await import('../lift/src/shared/voice-web/conversation-session.ts');
const authority = await import('../lift/src/shared/voice-web/playback-authority.ts');

const KEY = 'door::chat';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** `count` frames of 32 ms at one level, as the microphone gives them. */
function sound(level: number, count: number) {
  for (let i = 0; i < count; i += 1) {
    const data = new Float32Array(512).fill(level);
    processor!.onaudioprocess!({ inputBuffer: { getChannelData: () => data } });
  }
}
const notes = (at: string) => sent.filter((frame) => frame.event === 'talk_over' && frame.at === at);

async function replying(voiceMode: 'conversation' | 'dictation' | 'push-to-talk' = 'conversation') {
  authority.__resetPlaybackAuthorityForTests();
  sent = [];
  const session = createAudioSession('ws://door/api/ws', KEY, () => KEY, { onClose() {}, onError() {}, isFocused: () => true } as never, {
    getToken: async () => 'token', credentialWake: { listen: () => () => {}, hidden: () => false },
  } as never);
  await session.start({ voiceMode } as never);
  if (voiceMode !== 'push-to-talk') await session.attachMic();
  authority.setFocusedConversation(KEY);
  await authority.admitSpeech({ conversationKey: KEY, identity: { sequence: 1, speechId: 't1#0', turnId: 't1', messageId: 'm1' }, audio: 'AAAA', source: 'live', terminal: true });
  await sleep(5);
  assert.equal(authority.isFloorHolder(KEY), true);
  assert.equal(notes('floor').length, 1, 'the engine is told once when the reply takes the floor');
  return session;
}

test('a sound the engine never calls speech leaves one note, once the reply is back', async () => {
  const session = await replying('dictation');
  sound(0.001, 5);
  sound(0.1, 20);
  assert.equal(notes('sound').length, 1);
  assert.ok(sent.findIndex((f) => f.at === 'sound') < sent.findLastIndex((f) => f.event === 'media'), 'the note went before the sound');
  await sleep(1700);
  const [note, ...more] = notes('unconfirmed');
  assert.ok(note, 'nothing was said about a talk-over that did nothing');
  assert.equal(more.length, 0);
  assert.equal(note.ended, 'no-answer');
  assert.equal(note.started, 'live');
  assert.ok(note.reply_s >= 0 && note.reply_s < 1);
  assert.ok(Math.abs(note.level_db - -20) < 0.1, `level ${note.level_db}`);
  assert.ok(Math.abs(note.length_s - 20 * 0.032) < 0.001, `length ${note.length_s}`);
  assert.deepEqual(Object.keys(note).sort(), ['at', 'ended', 'event', 'length_s', 'level_db', 'reply_s', 'started']);
  assert.equal(authority.isFloorHolder(KEY), true, 'the reply played on');
  session.stop();
});

test('a talk-over the engine confirms stops the reply and leaves no note', async () => {
  const session = await replying();
  sound(0.1, 14);
  socket!.say({ event: 'speech_start' });
  await sleep(1700);
  assert.equal(authority.isFloorHolder(KEY), false);
  assert.equal(notes('unconfirmed').length, 0);
  session.stop();
});

test('Stop during a possible talk-over, or a Push-to-Talk press, leaves no note', async () => {
  let session = await replying();
  sound(0.1, 14);
  session.interrupt();
  await sleep(1700);
  assert.equal(notes('sound').length, 1);
  assert.equal(notes('unconfirmed').length, 0);
  session.stop();
  session = await replying('push-to-talk');
  await session.attachMic();
  sound(0.1, 14);
  assert.equal(authority.isFloorHolder(KEY), false, 'a press takes the floor at once');
  assert.equal(notes('sound').length + notes('unconfirmed').length, 0);
  session.stop();
});

test('quiet, and a short knock, send nothing', async () => {
  const session = await replying();
  const before = sent.length;
  sound(0.001, 60);
  sound(0.3, 4);
  sound(0.001, 60);
  assert.equal(sent.length, before);
  session.stop();
});

test('how a reply started: live, Play, Resume; its next phrase is the same start; Pause and Resume are noted once', async () => {
  const session = await replying();
  const noted: string[] = [];
  authority.setPlaybackNoter((item, event) => { noted.push(`${event} ${item.identity.speechId}`); });
  assert.equal(authority.replyStart(KEY)?.how, 'live');
  authority.resumePlayback(KEY);
  assert.deepEqual(noted, [], 'nothing was paused');
  authority.pausePlayback(KEY);
  authority.pausePlayback(KEY);
  authority.resumePlayback(KEY);
  await sleep(5);
  assert.deepEqual(noted, ['paused t1#0', 'resumed t1#0']);
  assert.equal(authority.replyStart(KEY)?.how, 'resume');
  authority.setSpeechFetcher(async () => new Uint8Array([1]).buffer);
  authority.stopPlayback(KEY);
  authority.replayMessage(KEY, 'm1');
  await sleep(5);
  const start = authority.replyStart(KEY);
  assert.equal(start?.how, 'play');
  await authority.admitSpeech({ conversationKey: KEY, identity: { sequence: 2, speechId: 't1#1', turnId: 't1', messageId: 'm1' }, audio: 'AAAA', source: 'live', terminal: true });
  authority.skipCurrent(KEY);
  await sleep(5);
  assert.deepEqual(authority.replyStart(KEY), start);
  authority.setPlaybackNoter(() => { throw new Error('the log is gone'); });
  authority.pausePlayback(KEY);
  authority.resumePlayback(KEY);
  assert.equal(authority.isFloorHolder(KEY), true, 'a note that fails changed the playback');
  session.stop();
});

test('speech the engine hears while a reply this session does not hold sounds leaves one note with the two keys', async () => {
  const session = await replying();
  const OTHER = 'door::other';
  // The reply now sounding is held under another key: this page will not stop it.
  authority.setFocusedConversation(OTHER);
  await authority.admitSpeech({ conversationKey: OTHER, identity: { sequence: 1, speechId: 'o1#0', turnId: 'o1', messageId: 'o1' }, audio: 'AAAA', source: 'live', terminal: true });
  await sleep(5);
  assert.equal(authority.isFloorHolder(OTHER), true);
  socket!.say({ event: 'speech_start' });
  const [note, ...more] = notes('unheld');
  assert.ok(note, 'nothing was said about speech over a reply the page could not stop');
  assert.equal(more.length, 0);
  assert.deepEqual({ holder: note.holder, key: note.key, own: note.own, started: note.started }, { holder: OTHER, key: KEY, own: false, started: 'live' });
  assert.ok(note.reply_s >= 0 && note.reply_s < 1);
  assert.equal(authority.isFloorHolder(OTHER), true, 'the note stopped nothing');
  // Nothing sounding: an ordinary onset, no note.
  authority.stopPlayback(OTHER);
  await sleep(5);
  socket!.say({ event: 'speech_start' });
  assert.equal(notes('unheld').length, 1);
  session.stop();
});
