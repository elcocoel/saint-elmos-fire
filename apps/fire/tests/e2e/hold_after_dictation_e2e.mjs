// A hold for push to talk right after a dictation is finished, on a slow line: Fire for iPhone's own message box over the
// real page and engine, every answer of the engine held back. The hold goes on until it is let go; cancelled, the
// voice goes off, as a finished dictation's does. Run by test_first_words.py, under tsx.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';
import { App } from './app_box_app.mjs';

const base = process.argv[2];
const SLOW_MS = 700;
const SIZE = { width: 428, height: 926 };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function wait(check, name, ms = 8000) {
  const end = performance.now() + ms;
  while (performance.now() < end) { if (await check()) return; await sleep(20); }
  assert.fail(name);
}
const browser = await launchTestBrowser(chromium, { headless: true, args: ['--disable-gpu', '--disable-audio-output',
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
try {
  const start = await fetch(`${base}/api/workspaces/start`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ worktree: 'fx~fixture', agent: 'fixture', prompt: 'date hold' }) });
  assert.equal(start.status, 200);
  const { sessionId: chat } = await start.json();
  for (const end of ['let go', 'cancelled']) {
    const context = await browser.newContext({ viewport: SIZE, screen: SIZE, hasTouch: true, isMobile: true, reducedMotion: 'reduce', permissions: ['microphone'] });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const line = { slow: 0, mode: '', sent: [] };
    await page.routeWebSocket(/\/api\/ws(?:\?|$)/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((message) => setTimeout(() => {
        const frame = JSON.parse(message);
        if (frame.event === 'dispatch_state') line.mode = frame.mode;
        if (frame.event === 'flush_complete') line.sent.push('answered');
        ws.send(message);
      }, line.slow));
      ws.onMessage((message) => {
        const { event } = JSON.parse(message);
        if (event !== 'media' || line.sent.at(-1) !== 'media') line.sent.push(event);
        server.send(message);
      });
    });
    await page.addInitScript(([chat]) => {
      localStorage.setItem('fire.home', 'fx');
      localStorage.setItem('fire.last-chat', chat);
      localStorage.setItem('fire.message-box.v1', 'iphone');
    }, [chat]);
    const app = new App(page, {});
    await app.install();
    await page.goto(base);
    await page.locator('.fm-phone-sheet-button').click();
    await page.locator(`[data-session-id="${chat}"]`).first().click();
    await wait(() => app.shown && app.state?.orb && !app.covered, 'the box is there');
    const ring = () => app.state.orb.state;
    await app.press({ word: 'mode', mode: 'dictation' });
    await wait(() => app.state.orb.mode === 'dictation', 'dictation is chosen');
    await app.press({ word: 'orb' });
    await wait(() => ring() === 'listening' && line.mode === 'manual', 'dictating');
    await sleep(300);

    line.slow = SLOW_MS;
    line.sent = [];
    await app.press({ word: 'orb' }); // finished: the engine is asked for the last words
    await app.press({ word: 'mode', mode: 'push-to-talk' });
    await wait(() => app.state.orb.mode === 'push-to-talk', 'push to talk is chosen');
    assert.ok(!line.sent.includes('answered'), 'the line is still slow');
    await app.press({ word: 'hold', now: 'down' });
    await wait(() => line.sent.includes('answered'), 'the dictation is answered, late');
    await wait(() => line.mode === 'release', 'and push to talk too');
    await sleep(500);
    assert.equal(ring(), 'transmitting', `the hold is still held (${line.sent.join(' ')})`);
    assert.ok(line.sent.at(-1) === 'media', `and heard (${line.sent.join(' ')})`);
    line.sent = [];
    if (end === 'let go') {
      await app.press({ word: 'hold', now: 'up' });
      await wait(() => ring() === 'ready', 'let go: sent, and ready for the next hold');
      assert.ok(line.sent.includes('flush') && !line.sent.includes('discard'), line.sent.join(' '));
    } else {
      await app.press({ word: 'hold', now: 'cancel' });
      await wait(() => ring() !== 'transmitting', 'cancelled');
      await sleep(SLOW_MS);
      assert.ok(line.sent.includes('discard') && !line.sent.includes('flush'), line.sent.join(' '));
    }
    console.log(`ok a hold right after a dictation, on a slow line, ${end}: ${line.sent.join(' ')}, ring ${ring()}`);
    await context.close();
  }
} finally { await browser.kill(); }
process.exit(0);
