import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playTone, playAudio } from '@elmo/fire-floor/notifications/audio.ts';
import { __resetPlaybackAuthorityForTests, ensureAudioContext } from '../../../packages/composer-voice/lift/src/shared/voice-web/playback-authority.ts';

test('notification tones and files share the voice output and never close it', async () => {
  let contexts = 0, closes = 0, starts = 0;
  const ended: (() => void)[] = [];
  class Context extends EventTarget {
    state = 'running'; currentTime = 0; destination = {};
    constructor() { super(); contexts++; }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() { return this; }, disconnect() {} }; }
    createOscillator() { return { frequency: { value: 0 }, connect(target: unknown) { return target; }, disconnect() {},
      set onended(fn: () => void) { ended.push(fn); }, start() { starts++; }, stop() {} }; }
    createBufferSource() { return { buffer: null, connect() {}, disconnect() {},
      set onended(fn: () => void) { ended.push(fn); }, start() { starts++; } }; }
    async decodeAudioData() { return { duration: .2 }; }
    async resume() {}
    async close() { closes++; }
  }
  __resetPlaybackAuthorityForTests();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { AudioContext: Context, setTimeout() {} } });
  Object.assign(globalThis, { AudioContext: Context, Audio: class { volume = 1; async play() { starts++; } } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array([0]));
  try {
    const voice = ensureAudioContext();
    playTone('two-tone', 30);
    assert.equal(await playAudio('/notice.wav', 30), true);
    ended.forEach(fn => fn());
    assert.equal(contexts, 1);
    assert.equal(starts, 3);
    assert.equal(closes, 0);
    assert.equal(ensureAudioContext(), voice);
  } finally { globalThis.fetch = originalFetch; __resetPlaybackAuthorityForTests(); }
});
