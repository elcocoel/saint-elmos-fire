// HUD v1, against hud_engine.py: one step per promise, on the real engine and page.
//
//   1. Pick a chat: the list shows the chats the user uses (a coordinator's worker only when the user talked in it),
//      live first; "All active" shows every live chat; two letters and Enter switch the HUD.
//   2. The reply is heard in the HUD: with Fire's window behind it listening, and another app's window (a second door
//      on the same mic lease) clicked while the HUD is open, the HUD keeps the lease and plays the reply; nothing is
//      spoken twice, before or after the HUD closes.
//   3. The HUD stays while the reply is spoken, past the turn's end, and fades HOLD after the last word.
//
// Headless Chromium, muted, with a silent fake microphone; WebKit for the picker's screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const HOLD = 1100;
const HUD_SHELL = ['hud.bounds', 'hud.hitTest', 'hud.cursor', 'hud.ready', 'hud.context', 'hud.frost', 'hud.hide', 'hud.reset'];

async function silentWav(file, seconds = 30, rate = 16000) {
  const data = Buffer.alloc(seconds * rate * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  await fs.writeFile(file, Buffer.concat([head, data]));
}

const json = async (url, init) => (await fetch(url, init)).json();

async function hudPage(context, base) {
  const page = await context.newPage();
  await page.addInitScript(capabilities => {
    window.fireShell = { version: 1, capabilities, async send() { return { visible: true }; } };
  }, HUD_SHELL);
  await page.goto(base + '/hud');
  await page.locator('[data-hud-shell] textarea').waitFor();
  return page;
}

const rowNames = page => page.locator('#hud-chat-rows [role=option] .fm-overlay-item-name').allTextContents();

async function openPicker(page) {
  await page.locator('.hud-chat-trigger').click();
  await page.locator('#hud-chat-picker:popover-open #hud-chat-rows [role=option]').first().waitFor();
  // The crew and the record of the user's turns land after the first tree: wait for the coordinator's worker to go.
  await page.waitForFunction(() => ![...document.querySelectorAll('#hud-chat-rows .fm-overlay-item-name')]
    .some(n => n.textContent === 'Fix the flaky tests'));
}

export async function hudV1({ base, shots, chromium, webkit, launchBrowser }) {
  const other = base.replace(/:(\d+)$/, (_, port) => ':' + (Number(port) + 1));
  const mic = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'hud-v1-')), 'silence.wav');
  await silentWav(mic);
  const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--disable-gpu',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    `--use-file-for-fake-audio-capture=${mic}`] });
  const errors = [];
  const sockets = [];
  try {
    const context = await browser.newContext({ permissions: ['microphone'] });
    context.on('page', page => {
      page.on('pageerror', e => errors.push(e.message));
      page.on('websocket', ws => { if (ws.url().includes('/api/ws?')) sockets.push({ page, url: ws.url() }); });
    });
    const holder = async () => json(base + '/test-fixture/lease');

    // Fire's window, behind the HUD, has its voice on in the Coordinator.
    const main = await context.newPage();
    await main.setViewportSize({ width: 1280, height: 800 });
    await main.goto(base);
    await main.locator('[data-session-id="codex_hud_b"]').first().click();
    await waitUntil(async () => (await json(base + '/api/health')).selected === 'codex_hud_b', 'main selects the Coordinator');
    await main.getByRole('button', { name: 'Start conversation' }).click();
    await waitUntil(() => sockets.some(s => s.page === main && s.url.includes('conversation_id=codex_hud_b')), 'main voice socket');
    const mainTab = (await holder()).tab;

    // ── 1. pick a chat ─────────────────────────────────────────────────────
    const hud = await hudPage(context, base);
    await hud.setViewportSize({ width: 620, height: 320 });
    await hud.locator('[data-chat="codex_hud_b"]').waitFor();
    await waitUntil(async () => (await holder()).tab !== mainTab, 'the HUD claims the lease');
    const hudTab = (await holder()).tab;
    await openPicker(hud);
    const mine = await rowNames(hud);
    assert.equal(mine[0], 'Release notes', `live first: ${mine}`);
    assert.ok(mine.includes('Picker rows'), `the worker the user talked in stays: ${mine}`);
    assert.ok(!mine.includes('Fix the flaky tests'), `the coordinator's other worker is left out: ${mine}`);
    // Then by the user's last message: the Coordinator just now (the HUD's turn above), the worker 5 and Notebook 10
    // minutes ago (the fixture's state/user_turns.json).
    assert.deepEqual(mine.slice(1), ['Coordinator', 'Picker rows', 'Notebook'], `then by the user's last message: ${mine}`);
    assert.deepEqual(await hud.locator('#hud-chat-rows [role=option]').first().locator('.fm-overlay-item-secondary').textContent(), 'Docs');
    assert.equal(await hud.locator('#hud-chat-rows [role=option]').first().locator('.hud-chat-state').textContent(), 'Needs you');
    await hud.getByRole('button', { name: 'All active · 2' }).click();
    assert.deepEqual(await rowNames(hud), ['Release notes', 'Fix the flaky tests']);
    await hud.getByRole('button', { name: 'Your chats' }).click();
    await hud.keyboard.type('bo');
    assert.deepEqual(await rowNames(hud), ['Notebook']);
    await hud.keyboard.press('Enter');
    await hud.locator('[data-hud-shell][data-chat="codex_hud_a"]').waitFor();
    await hud.waitForFunction(() => !document.querySelector('#hud-chat-picker:popover-open')
      && document.activeElement?.matches('.hud-bar textarea'));
    assert.equal(await hud.locator('.hud-chat-trigger').textContent(), 'Notebook');
    assert.equal((await json(base + '/api/health')).selected, 'codex_hud_a');
    console.log('HUD v1 step 1: picked Notebook by typing "bo"; the list was', mine.join(', '));

    // ── 2. the reply is heard in the HUD ──────────────────────────────────
    await hud.getByRole('button', { name: 'Start voice conversation' }).click();
    await waitUntil(() => sockets.some(s => s.page === hud && s.url.includes('conversation_id=codex_hud_a')), 'HUD voice socket');
    // Another app's window: the user clicks it while the HUD is open. Its page claims the lease.
    const elsewhere = await context.newPage();
    await elsewhere.goto(other);
    await elsewhere.bringToFront();
    await elsewhere.evaluate(() => window.dispatchEvent(new Event('focus')));
    await elsewhere.mouse.click(5, 5);
    await main.evaluate(() => window.dispatchEvent(new Event('focus'))); // and Fire's window behind it
    await hud.waitForTimeout(500);
    assert.deepEqual(await holder(), { tab: hudTab, door: 'fire' }, 'the HUD keeps the lease while it is open');
    const spokenBefore = (await json(base + '/test-fixture/spoken')).length;
    await hud.locator('textarea').fill('Are the notes ready?');
    await hud.locator('textarea').press('Enter');
    await hud.locator('[data-hud-shell][data-busy]').waitFor({ state: 'attached' });
    await hud.locator('[data-hud-shell][data-hud-speaking]').waitFor({ state: 'attached', timeout: 8000 });
    await hud.screenshot({ path: path.join(shots, 'hud-v1-speaking.png') });
    console.log('HUD v1 step 2: the reply plays in the HUD with another door clicked');

    // ── 3. the HUD stays until the answer is over ─────────────────────────
    const timing = await hud.evaluate(async () => {
      const shell = document.querySelector('[data-hud-shell]');
      const at = { busyEnd: null, speakingEnd: null, recentEnd: null, heldAtBusyEnd: null };
      return new Promise(resolve => {
        const check = () => {
          const now = performance.now();
          if (at.busyEnd === null && !shell.hasAttribute('data-busy')) {
            at.busyEnd = now;
            at.heldAtBusyEnd = shell.hasAttribute('data-hud-held') && shell.hasAttribute('data-hud-speaking');
          }
          if (at.speakingEnd === null && !shell.hasAttribute('data-hud-speaking')) at.speakingEnd = now;
          if (at.speakingEnd !== null && at.busyEnd !== null && !shell.hasAttribute('data-hud-recent')) {
            at.recentEnd = now;
            observer.disconnect();
            resolve(at);
          }
        };
        const observer = new MutationObserver(check);
        observer.observe(shell, { attributes: true });
        // The user has moved on to another app: the HUD is not being typed in.
        document.activeElement?.blur();
        check();
      });
    });
    assert.ok(timing.heldAtBusyEnd, `the reply is still spoken when the turn ends, and the HUD is held: ${JSON.stringify(timing)}`);
    assert.ok(timing.speakingEnd >= timing.busyEnd, JSON.stringify(timing));
    const hold = timing.recentEnd - Math.max(timing.speakingEnd, timing.busyEnd);
    assert.ok(hold >= HOLD - 25 && hold < HOLD + 300, `fades HOLD after the last word: ${JSON.stringify(timing)}`);
    const spoken = (await json(base + '/test-fixture/spoken')).slice(spokenBefore);
    assert.ok(spoken.length >= 1, 'the engine spoke the reply');
    console.log('HUD v1 step 3: held', Math.round(timing.speakingEnd - timing.busyEnd), 'ms past the turn while speaking, faded',
      Math.round(hold), 'ms after the last word');

    // Picking a chat while the voice is on moves the voice with it.
    await openPicker(hud);
    await hud.keyboard.type('co');
    await hud.keyboard.press('Enter');
    await hud.locator('[data-hud-shell][data-chat="codex_hud_b"]').waitFor();
    await waitUntil(() => sockets.some(s => s.page === hud && s.url.includes('conversation_id=codex_hud_b')), 'the voice moves with the pick');
    console.log('HUD v1 step 1b: picking the Coordinator with the voice on moved the voice there');

    // Nothing spoken twice: not by Fire's window behind it, not when the HUD closes and that window takes the voice back.
    assert.deepEqual(await json(base + '/test-fixture/speech-reads'), [], 'no phrase was read again');
    await hud.close();
    await main.bringToFront();
    await main.evaluate(() => window.dispatchEvent(new Event('focus')));
    await main.mouse.click(640, 5);
    await waitUntil(async () => (await holder()).tab === mainTab, 'Fire\'s window takes the lease back');
    await main.waitForTimeout(4000);
    assert.deepEqual(await json(base + '/test-fixture/speech-reads'), [], 'Fire\'s window did not play the reply again');
    assert.deepEqual((await json(base + '/test-fixture/spoken')).slice(spokenBefore), spoken, 'nothing was spoken again');
    await elsewhere.close();
    await context.close();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
  await pickerShots({ base, shots, webkit, launchBrowser });
}

async function pickerShots({ base, shots, webkit, launchBrowser }) {
  // The picker in WebKit, the Mac panel's engine: closed, open, two letters typed, and All active, dark and light.
  await fetch(base + '/api/chats/select', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'codex_hud_b' }) });
  const browser = await launchBrowser(webkit, { headless: true });
  try {
    for (const mode of ['dark', 'light']) {
      const context = await browser.newContext({ viewport: { width: 620, height: 320 }, deviceScaleFactor: 2 });
      await context.addInitScript(mode => {
        localStorage.setItem('constellation.appearance.themeId', 'pitch');
        localStorage.setItem('constellation.appearance.mode', mode);
      }, mode);
      const page = await hudPage(context, base);
      await page.locator('[data-chat="codex_hud_b"]').waitFor();
      const shot = name => page.screenshot({ path: path.join(shots, `picker-webkit-${mode}-${name}.png`) });
      await page.evaluate(() => document.activeElement?.blur());
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.hud-band')).opacity === '0');
      await shot('1-closed');
      await openPicker(page);
      await shot('2-open');
      await page.keyboard.type('bo');
      await page.waitForFunction(() => document.querySelectorAll('#hud-chat-rows [role=option]').length === 1);
      await shot('3-typed');
      await page.getByRole('button', { name: /^All active/ }).click();
      await shot('4-all-active');
      await context.close();
    }
  } finally {
    await browser.close();
  }
  await fetch(base + '/api/chats/select', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'codex_hud_b' }) });
}

async function waitUntil(test, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${what}`);
}
