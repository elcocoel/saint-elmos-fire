// The first press after opening the page: every sound from the moment the microphone is open reaches the engine, whole
// and in order. The microphone is a file of noise, so each of its 32 ms frames can be told apart: what the page captured is
// compared with what it sent.
//   node first_words_e2e.mjs <door base> <noise.wav> <presses> [conversation|dictation]
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const [base, noise, presses = '3', mode = 'conversation'] = process.argv.slice(2);
const FRAME_MS = 32;
const browser = await launchTestBrowser(chromium, { headless: true, args: [
  '--disable-gpu', '--disable-audio-output', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  `--use-file-for-fake-audio-capture=${noise}`, '--autoplay-policy=no-user-gesture-required',
] });

/** In the page, before its own code: when the ring is pressed, what it says and when, each frame captured and sent. */
function watch() {
  const seen = window.firstWords = { pressed: 0, says: 0, captured: [], sent: [] };
  const name = (samples) => Array.from(samples.slice(0, 6)).join();
  const processor = Object.getOwnPropertyDescriptor(ScriptProcessorNode.prototype, 'onaudioprocess');
  Object.defineProperty(ScriptProcessorNode.prototype, 'onaudioprocess', { ...processor, set(handler) {
    processor.set.call(this, handler && ((event) => {
      seen.captured.push([performance.now(), name(event.inputBuffer.getChannelData(0))]);
      handler(event);
    }));
  } });
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (typeof data === 'string' && data.startsWith('{"event":"media"')) {
      const bytes = Uint8Array.from(atob(JSON.parse(data).audio), (c) => c.charCodeAt(0));
      seen.sent.push([performance.now(), name(new Float32Array(bytes.buffer))]);
    }
    return send.call(this, data);
  };
  addEventListener('click', (event) => {
    const ring = event.target.closest?.('.se-voice-orb');
    if (!ring || seen.pressed) return;
    seen.pressed = performance.now();
    const look = () => { if (!seen.says && document.querySelector('.se-voice-orb')?.dataset.state === 'listening') seen.says = performance.now(); };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
  }, true);
}

let failed = 0;
try {
  const start = await fetch(`${base}/api/workspaces/start`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ worktree: 'fx~fixture', agent: 'fixture', prompt: 'date first' }) });
  assert.equal(start.status, 200);
  const { sessionId: chat } = await start.json();
  for (let n = 1; n <= Number(presses); n += 1) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', permissions: ['microphone'] });
    await context.addInitScript(([chat]) => { localStorage.setItem('fire.home', 'fx'); localStorage.setItem('fire.last-chat', chat); }, [chat]);
    await context.addInitScript(watch);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(base);
    await page.locator(`[data-session-id="${chat}"]`).first().click();
    const ring = page.locator('.se-voice-orb');
    await ring.waitFor();
    if (mode === 'dictation') await page.getByRole('button', { name: 'Dictation', exact: true }).click();
    await page.waitForTimeout(300);
    await ring.click();
    await page.waitForFunction(() => window.firstWords.sent.length > 20);
    const { pressed, says, captured, sent } = await page.evaluate(() => window.firstWords);
    const heard = captured.slice(0, captured.findIndex(([, frame]) => frame === sent.at(-1)[1]) + 1).map(([, frame]) => frame);
    const reached = new Set(sent.map(([, frame]) => frame));
    const lost = heard.filter((frame) => !reached.has(frame)).length;
    const inOrder = sent.every(([, frame], i) => frame === heard.filter((one) => reached.has(one))[i]);
    if (lost || !inOrder) failed += 1;
    console.log(`first press ${n} ${mode}: says listening ${Math.round(says - pressed)} ms, microphone open ${Math.round(captured[0][0] - pressed)} ms,`,
      `first sound sent ${Math.round(sent[0][0] - pressed)} ms, LOST ${lost * FRAME_MS} ms, ${inOrder ? 'in order' : 'OUT OF ORDER'}`);
    await context.close();
  }
} finally { await browser.kill(); }
assert.equal(failed, 0, `${failed} first presses lost sound`);
process.exit(0);
