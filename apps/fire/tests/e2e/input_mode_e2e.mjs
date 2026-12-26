// Real fixture-home turn, composer, voice controls and Web Audio playback. The voice socket
// supplies deterministic recognition results and lets the test hold a final across a click.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const base = process.argv[2];
const browser = await launchTestBrowser(chromium, { headless: true, args: [
  '--disable-gpu', '--disable-audio-output', '--js-flags=--max-old-space-size=512',
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
] });
const now = Date.now();
const viewport = { width: 1440, height: 900 };
let chat;
async function api(url, data) {
  const response = await fetch(base + url, data ? {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  } : {});
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

async function workingTurn(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const events = new EventSource('/api/events');
    const timer = setTimeout(() => { events.close(); reject(Error('No chat state')); }, 5000);
    events.onmessage = message => {
      const frame = JSON.parse(message.data);
      if (frame.event !== 'chat_state') return;
      clearTimeout(timer);
      events.close();
      resolve({ session: frame.sessionId, working: frame.working, turn: frame.turnItemId });
    };
  }));
}
async function openPage(dist, voiceSocket) {
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce', permissions: ['microphone'] });
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => {
    localStorage.setItem('fire.home', 'fx');
    localStorage.setItem('constellation.appearance.themeId', 'pitch');
    localStorage.setItem('constellation.appearance.mode', 'dark');
    window.speechPlayback = { starts: 0, stops: 0, ended: 0 };
    const originalStart = AudioBufferSourceNode.prototype.start;
    const originalStop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer?.duration === 16) {
        window.speechPlayback.starts++;
        this.addEventListener('ended', () => window.speechPlayback.ended++);
      }
      return originalStart.apply(this, args);
    };
    AudioBufferSourceNode.prototype.stop = function (...args) {
      if (this.buffer?.duration === 16) window.speechPlayback.stops++;
      return originalStop.apply(this, args);
    };
  });
  if (dist) await page.route(/\/(?:$|assets\/|fonts\/|brand\/)/, async route => {
    const relative = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    await route.fulfill({ path: path.join(dist, relative) });
  });
  if (voiceSocket) await page.routeWebSocket(/\/api\/ws(?:\?|$)/, voiceSocket);
  await page.goto(base);
  await page.locator('.fm-rail [data-home="fx"]').click();
  await page.locator(`[data-session-id="${chat}"]`).first().click();
  await page.getByRole('button', { name: 'Stop current turn', exact: true }).waitFor();
  const hide = page.getByRole('button', { name: 'Hide panel', exact: true });
  if (await hide.count()) await hide.click();
  return page;
}

// Reference controls are enabled in the second reference capture so the expected bitmap
// includes Chrome's exact shadows and antialiasing. All comparisons cover the full viewport.
async function capture(page) {
  await page.mouse.move(0, 0);
  await page.addStyleTag({ content: '*,*::before,*::after { animation: none !important; transition: none !important }' });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  return page.screenshot({ animations: 'disabled', caret: 'hide' });
}
async function pixelCount(page, first, second) {
  return page.evaluate(async images => {
    const [a, b] = await Promise.all(images.map(async base64 => {
      const data = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const image = await createImageBitmap(new Blob([data], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      image.close();
      return new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    }));
    let changed = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) changed++;
    return changed;
  }, [first, second].map(image => image.toString('base64')));
}
async function comparePixels(page, reference) {
  const baseline = await openPage(reference);
  try {
    assert.equal(await baseline.locator('.se-voice-mode-rail button:disabled').count(), 3);
    const before = await capture(baseline);
    await baseline.locator('.se-voice-mode-rail button').evaluateAll(buttons => {
      for (const button of buttons) button.disabled = false;
    });
    const expected = await capture(baseline);
    const after = await capture(page);
    const enabledPixels = await pixelCount(page, before, expected);
    const otherPixels = await pixelCount(page, expected, after);
    if (process.env.INPUT_MODE_PIXELS) {
      for (const [name, image] of Object.entries({ before, expected, after })) {
        await fs.writeFile(path.join(process.env.INPUT_MODE_PIXELS, name + '.png'), image);
      }
    }
    console.log(`${viewport.width}×${viewport.height}: ${enabledPixels} pixels from enabling the buttons, ${otherPixels} other pixels`);
    assert.ok(enabledPixels > 0);
    assert.equal(otherPixels, 0);
  } finally { await baseline.close(); }
}
async function wait(check, name) {
  const deadline = performance.now() + 8000;
  while (performance.now() < deadline) {
    if (await check()) return;
    await new Promise(done => setTimeout(done, 25));
  }
  assert.fail(name);
}
function pcm() {
  const rate = 8000;
  const wav = Buffer.alloc(44 + 16 * rate * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  for (let n = 0; n < rate * 16; n++) wav.writeInt16LE(Math.round(512 * Math.sin(2 * Math.PI * 220 * n / rate)), 44 + n * 2);
  return wav.toString('base64');
}

try {
  chat = (await api('/api/workspaces/start', { worktree: 'fx~fixture', agent: 'fixture', prompt: 'date +%s%N' })).sessionId;
  assert.match(chat, /^fx~/);
  const controls = [];
  const stops = []; // every stop frame the page sends, whole
  let socket, server, heldFlush, mode, opens = 0;
  const send = frame => socket.send(JSON.stringify(frame));
  function voiceSocket(ws) {
    socket = ws;
    server = ws.connectToServer();
    opens++;
    server.onMessage(message => {
      const frame = JSON.parse(message);
      if (frame.event === 'dispatch_state') mode = frame.mode;
      ws.send(message);
    });
    ws.onMessage(message => {
      const frame = JSON.parse(message);
      if (frame.event === 'media') return; // Deterministic transcripts take the place of fake-mic noise.
      controls.push(frame.event);
      if (frame.event === 'stop') stops.push(frame);
      if (frame.event === 'flush') heldFlush = message;
      else server.send(message);
    });
  }
  function finishFlush() {
    assert.ok(heldFlush);
    server.send(heldFlush);
    heldFlush = null;
  }
  const page = await openPage(undefined, voiceSocket);
  const rail = page.getByRole('group', { name: 'Voice mode', exact: true });
  assert.equal(await rail.locator('button:enabled').count(), 3, 'all modes are available during the working turn');
  if (process.env.INPUT_MODE_REFERENCE_DIST) await comparePixels(page, process.env.INPUT_MODE_REFERENCE_DIST);
  const running = await workingTurn(page);
  const turn = running.turn;
  assert.ok(turn);
  assert.deepEqual(running, { session: chat, working: true, turn });
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (req.method() === 'POST') requests.push(new URL(req.url()).pathname); });
  const choose = async name => {
    const button = rail.getByRole('button', { name, exact: true });
    await button.click();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
  };
  const editor = page.locator('textarea.se-composer-textarea');
  const settings = page.locator('.fm-desktop-window.se-voice-settings-surface');
  const openSettings = async () => {
    await page.locator('.se-voice-settings-trigger').click();
    await settings.waitFor();
  };
  const moveSettings = async () => {
    const handle = settings.locator('.se-interactive-surface__move');
    const { x, y } = await handle.boundingBox();
    await page.mouse.move(x + 24, y + 16);
    await page.mouse.down();
    await page.mouse.move(x + 64, y + 36, { steps: 4 });
    await page.mouse.up();
    await wait(async () => (await handle.boundingBox()).x > x + 20, 'voice settings moved');
  };
  const closeSettings = async () => {
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
  };
  const say = (text, complete, key) => send({ event: 'text', role: 'user', text, complete, correlationKey: key });
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await wait(() => mode === 'auto', 'conversation selected on the voice socket');
  send({ event: 'media', mime: 'audio/wav', audio: pcm(), speech_id: turn + '#0', turn_id: turn, speech_sequence: 0 });
  await page.waitForFunction(() => window.speechPlayback.starts === 1);
  await openSettings();
  await moveSettings();
  assert.deepEqual(await page.evaluate(() => window.speechPlayback), { starts: 1, stops: 0, ended: 0 });
  await closeSettings();
  await choose('Dictation');
  await wait(() => mode === 'manual', 'dictation dispatch');
  await openSettings();
  send({ event: 'state', state: 'stopping' });
  say('old partial', false, 'dictation-input');
  await wait(async () => (await editor.inputValue()) === 'old partial', 'dictation preview');
  await moveSettings();
  say('new partial', false, 'dictation-input');
  await wait(async () => (await editor.inputValue()) === 'new partial', 'dictation after moving settings');
  await closeSettings();
  await choose('Push to talk');
  assert.equal(mode, 'manual', 'dictation owns its final');
  say('finished dictation', true, 'dictation-input');
  await wait(() => mode === 'release', 'released dictation changes the wire');
  assert.equal(await editor.inputValue(), 'finished dictation');
  const orb = page.locator('button.se-voice-orb');
  async function hold() {
    const box = await orb.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.getByRole('button', { name: 'Release to send', exact: true }).waitFor();
  }
  // Three mode choices while the reply plays: none of them stops anything.
  assert.deepEqual(controls.filter(event => ['stop', 'interrupt', 'text_input'].includes(event)), [], 'a mode choice sent a stop');
  assert.deepEqual(await page.evaluate(() => window.speechPlayback), { starts: 1, stops: 0, ended: 0 });
  // A push-to-talk press over the playing reply stops the reply: its sound, never the turn.
  await hold();
  assert.deepEqual(stops, [{ event: 'stop', target: 'playback', source: 'barge' }], 'the press stops the reply once');
  await page.waitForFunction(() => window.speechPlayback.stops === 1);
  await page.waitForFunction(() => window.speechPlayback.ended === 1); // the stopped reply's source ends at once
  await page.mouse.up();
  await wait(() => Boolean(heldFlush), 'push-to-talk flushed');
  await choose('Dictation');
  assert.equal(mode, 'release', 'the released hold owns its in-flight final');
  say('released follow-up', true, 'ptt-input');
  finishFlush();
  await wait(() => mode === 'manual', 'delayed push-to-talk final settled the mode switch');
  assert.equal(await editor.inputValue(), 'finished dictation');
  await choose('Push to talk');
  await wait(() => mode === 'release', 'switch back to push-to-talk');
  await hold();  // The original race stranded this hold on “Sending”.
  await page.mouse.up();
  await wait(() => Boolean(heldFlush), 'next hold flushed');
  say('next held words', true, 'ptt-next');
  finishFlush();
  // A new reply is playing while the mode goes back to Conversation; it plays to its natural end.
  send({ event: 'media', mime: 'audio/wav', audio: pcm(), speech_id: turn + '#1', turn_id: turn, speech_sequence: 1 });
  await page.waitForFunction(() => window.speechPlayback.starts === 2);
  await choose('Conversation');
  await wait(() => mode === 'auto', 'switch back to conversation');
  await openSettings();
  await moveSettings();
  say('conversation follow-up', true, 'conversation-input');
  await page.getByText('conversation follow-up', { exact: true }).first().waitFor();
  await closeSettings();
  assert.equal(await editor.inputValue(), 'finished dictation');
  assert.equal(opens, 1);
  assert.equal(controls.filter(event => event === 'flush').length, 2);
  assert.deepEqual(controls.filter(event => ['interrupt', 'text_input'].includes(event)), []);
  assert.equal(stops.length, 1, 'only the press stopped a reply; no mode choice did');
  assert.deepEqual(requests.filter(url => ['/api/turn', '/api/cancel', '/api/steer'].includes(url)), []);
  assert.deepEqual(await workingTurn(page), running);
  await page.getByRole('button', { name: 'Stop current turn', exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.speechPlayback), { starts: 2, stops: 1, ended: 1 });
  await page.waitForFunction(() => window.speechPlayback.ended === 2, null, { timeout: 20000 });
  assert.deepEqual(await page.evaluate(() => window.speechPlayback), { starts: 2, stops: 1, ended: 2 });
  assert.deepEqual(errors, []);
  console.log(`Verified all three modes, delayed finals, the press stopping the reply, next hold and natural playback end on turn ${turn}.`);
} finally {
  try {
    if (chat) {
      assert.ok((await api(`/api/chats/${chat}/close`, { stop: true })).ok);
      console.log('Closed fixture chat ' + chat);
    }
  } finally { await browser.kill(); }
}
