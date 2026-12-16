import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Native WebKit AudioContext and scheduler, silent PCM only; no mic, app, profile or visible window.
// Run from the repository root: node apps/fire/tests/e2e/playback_route_webkit.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import { webkit } from 'playwright-core';

const server = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, entries: [] }, root: process.cwd(),
  resolve: { alias: { '@': path.resolve('packages/composer-voice/lift/src') } },
  server: { host: '127.0.0.1', port: 0 } });
server.middlewares.use('/route-test', (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<button>Start silent playback</button>'); });
let browser;
try {
  await server.listen();
  browser = await launchBrowser(webkit, { headless: true });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/route-test`);
  await page.evaluate(async () => {
    window.authority = await import('/packages/composer-voice/lift/src/shared/voice-web/playback-authority.ts');
    window.notifications = await import('/packages/fire-floor/src/notifications/audio.ts');
    window.contexts = [];
    window.starts = [];
    const Native = window.AudioContext;
    window.AudioContext = class extends Native {
      constructor(...args) { super(...args); window.contexts.push(this); }
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.starts.push({ context: this.context, buffer: this.buffer, node: this });
      return start.apply(this, args);
    };
    const stop = AudioBufferSourceNode.prototype.stop;
    window.stops = 0;
    AudioBufferSourceNode.prototype.stop = function (...args) { window.stops++; return stop.apply(this, args); };
    // A valid WAV of digital silence. Native decode, scheduling and onended run normally.
    const bytes = new Uint8Array(44 + 16000 * 2);
    const view = new DataView(bytes.buffer);
    const text = (offset, value) => [...value].forEach((c, i) => { bytes[offset + i] = c.charCodeAt(0); });
    text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, bytes.length - 44, true);
    window.silence = btoa(String.fromCharCode(...bytes));
    window.noticeUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    document.querySelector('button').onclick = () => { window.authority.ensureAudioContext(); };
  });
  await page.getByRole('button').click();
  const result = await page.evaluate(async () => {
    const a = window.authority;
    const wait = async (predicate) => {
      const deadline = performance.now() + 8000;
      while (!predicate()) {
        if (performance.now() > deadline) throw new Error('native playback did not progress');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    };
    a.setFocusResolver(key => key === 'route');
    a.renewAudioContext(); // mic acquisition on session start
    const old = a.ensureAudioContext();
    await wait(() => old.state === 'running');
    for (const sequence of [1, 2]) await a.admitSpeech({ conversationKey: 'route',
      identity: { sequence, speechId: `turn#${sequence}`, turnId: 'turn' }, audio: window.silence, source: 'live', terminal: true });
    await wait(() => window.starts.length === 1);
    navigator.mediaDevices.dispatchEvent(new Event('devicechange')); // AirPods arrive during the running session
    const keptCurrentPhrase = window.contexts.at(-1) === old && old.state === 'running';
    await wait(() => window.starts.length === 2);
    const fresh = window.starts[1].context;
    await wait(() => a.itemsForConversation('route').every(item => item.state === 'completed'));
    const states = a.itemsForConversation('route').map(item => item.state);
    const phraseStarts = window.starts.length;
    // Test the state listener with a native suspended context. A synthetic event
    // cannot cause a real WebKit platform interruption, so do not claim it does.
    const current = a.ensureAudioContext();
    await current.suspend();
    await wait(() => a.ensureAudioContext() !== current);
    await wait(() => a.ensureAudioContext().state === 'running');
    const count = window.contexts.length;
    window.notifications.playTone('two-tone', 0);
    const noticePlayed = await window.notifications.playAudio(window.noticeUrl, 0);
    const notificationUsesVoiceContext = count === window.contexts.length;
    URL.revokeObjectURL(window.noticeUrl);
    return { keptCurrentPhrase, swapped: fresh !== old, oldClosed: old.state === 'closed',
      states, phraseStarts, stops: window.stops, noticePlayed, notificationUsesVoiceContext,
      nativeSuspensionRenewed: a.ensureAudioContext() !== current };
  });
  assert.deepEqual(result, { keptCurrentPhrase: true, swapped: true, oldClosed: true,
    states: ['completed', 'completed'], phraseStarts: 2, stops: 0, noticePlayed: true,
    notificationUsesVoiceContext: true, nativeSuspensionRenewed: true });
  console.log('PASS WebKit: synthetic devicechange preserves current phrase; next uses fresh native context; native suspension renews; notifications share output (all silent).');
  console.log('NOT PROVEN: real Bluetooth routing, a platform interrupted state, microphone takeover, or audible hardware output.');
} finally {
  await browser?.close();
  await server.close();
}
