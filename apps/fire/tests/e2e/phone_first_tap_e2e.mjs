// On a phone the voice controls and the voice bar step aside while the message box has the cursor, and come back as it
// lets go, so the box moves. The first tap on Send, Stop, Attach, the model or the voice must still be that button's
// (packages/composer-voice/src/first-tap.ts), and a list it opens stands where it stands without the cursor. The ring is
// one of the controls that step aside: one tap on it, wherever it shows, opens the microphone once.
// Headless WebKit and Chromium at 390 pixels, a real tap each time. The message box itself stands where it stood. The
// microphone, the voice's line and the spoken reply are made up here, and silent.
// Run by test_phone_typing.py. Shots in <out> when given.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base, out] = process.argv.slice(2);
assert.ok(base, 'Provide the fixture engine URL.');
const phone = { width: 390, height: 844 };

const look = () => Object.fromEntries(['.se-text-composer-widget', '.se-composer-send', '.se-composer-turn-stop', '.se-control-dock', '[data-widget="voice-controls"]']
  .map((part) => { const { x, y, width, height } = document.querySelector(part)?.getBoundingClientRect() ?? {}; return [part, [x, y, width, height]]; }));

/** Seconds of silence, as the engine sends a spoken phrase. */
const silence = (seconds) => {
  const bytes = Buffer.alloc(44 + 32_000 * seconds);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16_000, 24); bytes.writeUInt32LE(32_000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
};
const REPLY = { speechId: 'a1#0', turnId: 'a1', messageId: 'a1', sequence: 1, mime: 'audio/wav', bytes: silence(30).length };

/** The chat on a phone, its message box standing still. `app`: as in Fire for iPhone, where the voice controls stay while
 * the box has the cursor and no keyboard is up. */
async function open(browser, app = false) {
  const context = await browser.newContext({ viewport: phone, screen: phone, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: 'light' });
  await context.addInitScript((withApp) => {
    localStorage.setItem('fire.last-chat', 'claude_coord');
    if (withApp) window.webkit = { messageHandlers: { fireTyping: { postMessage() {} } } };
    window.__microphones = 0;
    const silent = async () => { window.__microphones += 1; return new AudioContext().createMediaStreamDestination().stream; };
    // A stand-in of its own: WebKit can forget a function set on its own mediaDevices.
    Object.defineProperty(navigator, 'mediaDevices', { value: Object.assign(new EventTarget(),
      { getUserMedia: silent, enumerateDevices: async () => [] }) });
    window.__lists = 0;
    new MutationObserver((changes) => changes.forEach(({ addedNodes }) => addedNodes.forEach((node) => {
      if (node instanceof Element && node.matches('.fm-popover')) window.__lists += 1;
    }))).observe(document, { childList: true, subtree: true });
  }, app);
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const line = { starts: 0, socket: null };
  await page.routeWebSocket(/\/api\/ws(?:\?|$)/, (socket) => {
    line.socket = socket;
    socket.onMessage((message) => {
      const frame = JSON.parse(message);
      if (frame.event === 'dispatch') socket.send(JSON.stringify({ event: 'dispatch_state', mode: frame.mode }));
      if (frame.event === 'start') { line.starts += 1; socket.send(JSON.stringify({ event: 'state', state: 'quiet' })); }
    });
  });
  await page.route(/\/api\/sessions\/claude_coord\/speech/, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/speech')) return route.fulfill({ json: { sessionId: 'claude_coord', afterSequence: 0, speech: [REPLY] } });
    if (pathname.includes('/speech/')) return route.fulfill({ contentType: 'audio/wav', body: silence(30) });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(base);
  const field = page.locator('.se-composer-textarea').first();
  await field.waitFor();
  // The page draws its message box a second time as it finishes loading: it must have stood for a second first.
  await page.waitForFunction(() => {
    const box = document.querySelector('.se-composer-textarea');
    const held = (window.__box ??= { box: null, since: 0 });
    if (held.box !== box) Object.assign(held, { box, since: performance.now() });
    return !!box && performance.now() - held.since > 1000;
  });
  const tap = async (selector) => {
    const { x, y, width, height } = await page.locator(selector).first().boundingBox();
    await page.touchscreen.tap(x + width / 2, y + height / 2);
  };
  const typing = () => page.evaluate(() => document.activeElement?.matches('.se-composer-textarea') ?? false);
  return { context, page, field, line, tap, typing };
}

for (const [name, kind] of [['WebKit', webkit], ['Chromium', chromium]]) {
  const browser = await launchBrowser(kind);
  try {
    const { context, page, field, tap, typing } = await open(browser);
    const asked = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && /^\/api\/(turn|cancel)$/.test(path)) asked.push([path, request.postDataJSON()?.text ?? null]);
    });
    /** The page once the box has stopped moving. */
    const still = async () => {
      await page.waitForTimeout(500);
      return page.evaluate(look);
    };
    const rest = await still();
    if (out) await page.screenshot({ path: `${out}/${name}-rest.png` });

    for (const [button, words] of [['.se-composer-turn-stop', ''], ['.se-composer-send', 'A word from the phone.']]) {
      asked.length = 0;
      await field.tap();
      if (words) await field.fill(words);
      const moved = await still();
      assert.equal(await typing(), true, `${name}: the box has the cursor`);
      assert.notDeepEqual(moved['.se-text-composer-widget'], rest['.se-text-composer-widget'], `${name}: the box moved for the cursor`);
      if (out) await page.screenshot({ path: `${out}/${name}${button}-typing.png` });
      await tap(button);
      const after = await still();
      if (out) await page.screenshot({ path: `${out}/${name}${button}-tapped.png` });
      console.log(name, button, JSON.stringify(asked), await typing(), await field.inputValue());
      assert.equal(asked.length, 1, `${name}: the first tap on ${button} is asked once (${JSON.stringify(asked)})`);
      if (words) assert.equal(asked[0][1], words, `${name}: the words are sent`);
      assert.equal(await typing(), false, `${name}: the box lets the cursor go, as it did`);
      assert.deepEqual(after['[data-widget="voice-controls"]'], rest['[data-widget="voice-controls"]'], `${name}: the voice controls are back in their place`);
    }

    // Attach, the model and the voice: one tap does with the cursor in the box what it does without.
    let choosers = 0;
    page.on('filechooser', () => { choosers += 1; });
    for (const button of ['.se-composer-attach button', '.fm-model-trigger', '.fm-voice-chip']) {
      const seen = [];
      for (const words of [null, '', 'Words that stay.']) {
        if (words !== null) {
          await field.tap();
          await field.fill(words);
        }
        await still();
        assert.equal(await typing(), words !== null);
        choosers = 0;
        await page.evaluate(() => { window.__lists = 0; });
        await tap(button);
        await still();
        const did = await page.evaluate(() => {
          const list = document.querySelector('.fm-popover');
          const { x, y, width, height } = list?.getBoundingClientRect() ?? {};
          return { opened: window.__lists, list: list && [list.getAttribute('aria-label'), x, y, width, height] };
        });
        seen.push({ choosers, ...did });
        if (out) await page.screenshot({ path: `${out}/${name}${button.split(' ')[0]}-${words === null ? 'rest' : words ? 'words' : 'cursor'}.png` });
        console.log(name, button, words, JSON.stringify(seen.at(-1)));
        assert.equal(choosers + did.opened, 1, `${name}: the first tap on ${button} opens it once`);
        assert.deepEqual(seen.at(-1), seen[0], `${name}: ${button} opens as it does without the cursor`);
        assert.equal(await typing(), false, `${name}: the box lets the cursor go`);
        assert.equal(await field.inputValue(), words ?? '', `${name}: the words stay`);
        if (did.list) await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.fm-popover'));
      }
      await field.fill('');
      await field.blur();
    }
    await context.close();

    // The ring: the microphone opens once, from one tap, whatever stands in the box.
    const RING = '.se-voice-orb';
    const ring = (page) => page.locator(RING).first().getAttribute('data-state');
    for (const [app, words] of [[false, ''], [false, 'Words that stay.'], [true, ''], [true, 'Words that stay.']]) {
      const where = `${name}, ${app ? 'the app' : 'a browser'}, ${words ? 'words' : 'nothing'} in the box`;
      const { context, page, field, line, tap, typing } = await open(browser, app);
      await field.tap();
      await field.fill(words);
      await page.waitForTimeout(500);
      assert.equal(await typing(), true);
      // In a browser the ring is away while the box has the cursor: a tap on the chat's words brings it back.
      assert.equal(await page.locator(RING).first().isVisible(), app, `${where}: the ring`);
      if (!app) {
        await tap('.fm-transcript-viewport p');
        await page.waitForTimeout(500);
      }
      assert.equal(await page.evaluate(() => window.__microphones), 0, `${where}: no microphone before the tap on the ring`);
      await tap(RING);
      await page.waitForTimeout(1000);
      const did = [await page.evaluate(() => window.__microphones), line.starts, await ring(page)];
      console.log(where, JSON.stringify(did));
      assert.deepEqual(did, [1, 1, 'listening'], `${where}: one tap listens, once`);
      assert.equal(await field.inputValue(), words, `${where}: the words stay`);
      if (out) await page.screenshot({ path: `${out}/${name}-ring-${app ? 'app' : 'browser'}-${words ? 'words' : 'nothing'}.png` });
      await context.close();
    }

    // While a reply is read aloud: the first tap listens, the next one mutes, as on a page without a spoken reply.
    {
      const { context, page, line, tap } = await open(browser);
      await tap('[aria-label="Message speech controls"] button[aria-label="Play"]');
      await page.locator('[aria-label="Message speech controls"] button[aria-label="Pause"]').waitFor();
      const did = [];
      for (let taps = 0; taps < 2; taps += 1) {
        await tap(RING);
        await page.waitForTimeout(1000);
        did.push([await page.evaluate(() => window.__microphones), line.starts, await page.locator(RING).first().getAttribute('aria-label')]);
        if (out) await page.screenshot({ path: `${out}/${name}-ring-spoken-${taps + 1}.png` });
      }
      console.log(name, 'a reply read aloud', JSON.stringify(did));
      assert.deepEqual(did.map(([microphones, starts]) => [microphones, starts]), [[1, 1], [1, 1]], `${name}: one microphone, one start`);
      assert.match(did[0][2], /^Listening/, `${name}: the first tap listens`);
      assert.match(did[1][2], /muted/i, `${name}: the second mutes`);
      await context.close();
    }
    console.log(`ok ${name}`);
  } finally {
    await browser.close();
  }
}
