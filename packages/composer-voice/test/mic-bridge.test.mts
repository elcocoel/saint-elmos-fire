// A switch from one chat's voice session to the next keeps capture (mic-bus bridgeMic).
// The old session lets go of the mic, the new one's socket takes 0.3-8 s to open; meanwhile the mic stays up and
// every frame is kept, then handed to the new session first, in order. A fake microphone graph: no device, no sound.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { acquireMic, bridgeMic, claimMicTarget, isMicRunning, releaseMic, releaseMicTarget, setMicMuted } =
  await import('../lift/src/shared/voice-web/mic-bus.ts');

let processor: { onaudioprocess: ((event: unknown) => void) | null } | null = null;
let microphones = 0;
class Context extends EventTarget {
  state = 'running';
  sampleRate = 16_000;
  destination = {};
  audioWorklet = { addModule: async () => { throw new Error('no worklet here'); } };
  createMediaStreamSource() { return { connect() {} }; }
  createScriptProcessor() { processor = { onaudioprocess: null, connect() {}, disconnect() {} } as never; return processor; }
  async resume() {}
  async close() { this.state = 'closed'; }
}
const track = { readyState: 'live', muted: false, stop() { this.readyState = 'ended'; }, addEventListener() {}, removeEventListener() {} };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
  mediaDevices: { getUserMedia: async () => { microphones += 1; return { getTracks: () => [track] }; }, addEventListener() {}, removeEventListener() {} },
} });
Object.defineProperty(globalThis, 'window', { configurable: true, value: { AudioContext: Context } });
(globalThis as Record<string, unknown>).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

let sample = 0;
function speak(frames: number) {
  for (let i = 0; i < frames; i += 1) {
    sample += 1;
    const data = new Float32Array([sample]);
    processor!.onaudioprocess!({ inputBuffer: { getChannelData: () => data } });
  }
}

test('the frames said between one session letting go and the next taking the mic reach the next, in order', async () => {
  await acquireMic({ speechPipeline: 'x' });           // the old chat's session
  const old: number[] = [];
  claimMicTarget('old', (frame) => { old.push(frame[0]!); });
  speak(2);
  const bridge = bridgeMic()!;
  assert.ok(bridge, 'a running mic can be bridged');
  speak(3);                                           // said after the switch began
  releaseMic();                                       // the old session lets go
  assert.equal(isMicRunning(), true, 'the mic stays up: no gap, no second permission prompt');
  await acquireMic({ speechPipeline: 'x' });           // the new chat's session opens (the same graph)
  assert.equal(microphones, 1);
  speak(1);                                           // still before the new session's mic attaches: kept
  const fresh: number[] = [];
  const lease = claimMicTarget('new', (frame) => { fresh.push(frame[0]!); });
  assert.equal(bridge.replay(), 4);
  speak(1);
  bridge.release();
  assert.deepEqual(old, [1, 2]);
  assert.deepEqual(fresh, [3, 4, 5, 6, 7], 'what was said meanwhile first, then the live mic, nothing lost or repeated');
  assert.equal(bridge.replay(), 0, 'released: nothing more');
  releaseMicTarget(lease);
  releaseMic();
  assert.equal(isMicRunning(), false, 'the last claim tears the mic down');
});

test('a muted mic keeps nothing, and a bridge dropped unreplayed sends nothing', async () => {
  await acquireMic({ speechPipeline: 'x' });
  const bridge = bridgeMic()!;
  setMicMuted(true);
  speak(3);
  setMicMuted(false);
  speak(2);
  bridge.release();                                    // voice off before the next session: dropped
  const later: number[] = [];
  const lease = claimMicTarget('later', (frame) => { later.push(frame[0]!); });
  assert.equal(bridge.replay(), 0);
  assert.deepEqual(later, []);
  releaseMicTarget(lease);
  releaseMic();
  assert.equal(bridgeMic(), null, 'no mic, nothing to bridge');
});
