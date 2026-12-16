// Headphone switch: a live track moved off the default input is rebuilt on the default. The track did not
// end and was not muted; it kept listening on the built-in mic while new headphones were the default, until a reload.
// A fake microphone graph and fake device list: no device, no sound.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { acquireMic, releaseMic, subscribeMicRecovery } = await import('../lift/src/shared/voice-web/mic-bus.ts');

class Context extends EventTarget {
  state = 'running';
  sampleRate = 16_000;
  destination = {};
  audioWorklet = { addModule: async () => { throw new Error('no worklet here'); } };
  createMediaStreamSource() { return { connect() {} }; }
  createScriptProcessor() { return { onaudioprocess: null, connect() {}, disconnect() {} }; }
  async resume() {}
  async close() { this.state = 'closed'; }
}

let defaultGroup = 'headset-a';           // what the system calls the default input now
let opened: string[] = [];                // the group each getUserMedia opened
const deviceWatchers = new Set<() => void>();
function openTrack() {
  const group = defaultGroup;
  opened.push(group);
  const track = {
    readyState: 'live', muted: false, settingsGroup: group,
    getSettings() { return { groupId: this.settingsGroup }; },
    stop() { this.readyState = 'ended'; }, addEventListener() {}, removeEventListener() {},
  };
  return { getTracks: () => [track], track };
}
let current: ReturnType<typeof openTrack> | null = null;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
  mediaDevices: {
    getUserMedia: async () => { current = openTrack(); return current; },
    enumerateDevices: async () => [
      { kind: 'audiooutput', deviceId: 'out', groupId: 'speakers' },
      { kind: 'audioinput', deviceId: 'default', groupId: defaultGroup },
      { kind: 'audioinput', deviceId: 'builtin', groupId: 'builtin' },
    ],
    addEventListener(_: string, fn: () => void) { deviceWatchers.add(fn); },
    removeEventListener(_: string, fn: () => void) { deviceWatchers.delete(fn); },
  },
} });
Object.defineProperty(globalThis, 'window', { configurable: true, value: { AudioContext: Context } });
(globalThis as Record<string, unknown>).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

const deviceChange = () => { for (const fn of [...deviceWatchers]) fn(); };
const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

test('a new default input rebuilds capture on it once; a device change with the same default does not', async () => {
  opened = [];
  let recoveries = 0;
  const off = subscribeMicRecovery(() => { recoveries += 1; });
  await acquireMic({ speechPipeline: 'x' });
  assert.deepEqual(opened, ['headset-a']);

  deviceChange();                          // something changed, the default did not
  await settle();
  assert.deepEqual(opened, ['headset-a'], 'same default: the live track stays');

  // The old headset leaves the ear: the platform moves the live track to the built-in mic and new headphones
  // become the default, in a burst of device changes.
  current!.track.settingsGroup = 'builtin';
  defaultGroup = 'headset-b';
  deviceChange(); deviceChange(); deviceChange();
  await settle();
  assert.deepEqual(opened, ['headset-a', 'headset-b'], 'rebuilt on the new default, once for the whole burst');
  assert.equal(recoveries, 1, 'playback hears about the new input, as after any rebuild');

  deviceChange();                          // the burst's tail, after the rebuild
  await settle();
  assert.equal(opened.length, 2, 'now on the default: nothing more');

  releaseMic();
  off();
});

test('a host that keeps reporting another group is rebuilt once per default, not on every change', async () => {
  opened = [];
  defaultGroup = 'headset-a';
  await acquireMic({ speechPipeline: 'x' });
  defaultGroup = 'headset-b';
  current!.track.settingsGroup = 'stale';
  deviceChange();
  await settle();
  assert.equal(opened.length, 2);
  current!.track.settingsGroup = 'stale';  // the rebuilt track still reports something else
  deviceChange();
  await settle();
  assert.equal(opened.length, 2, 'same default already followed: no loop');
  releaseMic();
});

test('no session holding the mic: a default change opens nothing', async () => {
  opened = [];
  defaultGroup = 'headset-c';
  deviceChange();
  await settle();
  assert.deepEqual(opened, []);
});
