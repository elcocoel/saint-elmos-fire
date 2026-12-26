// Live words in the message box, in the real page: the phrase being dictated grows in the box with its end in the
// chat's lighter tone, drawn exactly where the field's own words stand, and the pause leaves the plain field.
// Run by test_composer_block.py, in Chromium and in WebKit (the Mac and the iPhone and iPad draw with it). The voice's
// answers are written here; the microphone is a silent stream.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const base = process.argv[2];
const engineName = process.argv[3] ?? 'chromium';
const pictures = process.env.DICTATION_PICTURES;
const browser = await launchTestBrowser(engineName === 'webkit' ? webkit : chromium, { headless: true,
  args: engineName === 'webkit' ? [] : ['--disable-gpu', '--disable-audio-output', '--autoplay-policy=no-user-gesture-required'] });
const started = await fetch(`${base}/api/workspaces/start`.replace(/([^:])\/\//, '$1/'), { method: 'POST',
  headers: { Origin: base.replace(/\/$/, ''), 'Content-Type': 'application/json' },
  body: JSON.stringify({ worktree: 'fx~fixture', agent: 'fixture', prompt: 'date live words' }) });
assert.equal(started.status, 200);
const { sessionId: chat } = await started.json();

async function wait(check, name, ms = 8000) {
  const end = performance.now() + ms;
  while (performance.now() < end) { if (await check()) return; await new Promise((done) => setTimeout(done, 25)); }
  assert.fail(name);
}
/** Pixels of two pictures that differ by more than a rounding. */
const differ = (page, a, b) => page.evaluate(async (images) => {
  const [x, y] = await Promise.all(images.map(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  }));
  if (x.length !== y.length) return -1;
  let count = 0;
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > 24) count++;
  return count;
}, [a, b].map((image) => image.toString('base64')));

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, reducedMotion: 'reduce',
    ...(engineName === 'webkit' ? {} : { permissions: ['microphone'] }) });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => { if (!/WebSocket is already in CLOSING/.test(error.message)) errors.push(error.message); });
  await page.addInitScript((theme) => {
    localStorage.setItem('fire.home', 'fx');
    localStorage.setItem('constellation.appearance.themeId', theme);
    localStorage.setItem('constellation.appearance.mode', 'dark');
    const silent = async () => { const ctx = new AudioContext(); return ctx.createMediaStreamDestination().stream; };
    // A stand-in of its own: WebKit can forget a function set on its own mediaDevices.
    Object.defineProperty(navigator, 'mediaDevices', { value: Object.assign(new EventTarget(),
      { getUserMedia: silent, enumerateDevices: async () => [] }) });
  }, process.env.DICTATION_THEME ?? 'pitch');
  let socket, mode = '';
  const sent = [];
  await page.routeWebSocket(/\/api\/ws(?:\?|$)/, (ws) => {
    socket = ws;
    const server = ws.connectToServer();
    server.onMessage((message) => { const frame = JSON.parse(message); if (frame.event === 'dispatch_state') mode = frame.mode; ws.send(message); });
    ws.onMessage((message) => {
      const frame = JSON.parse(message);
      if (frame.event === 'media') return;
      if (frame.event === 'text_input') { sent.push(frame.text); return; }
      server.send(message);
    });
  });
  await page.goto(base);
  await page.locator('.fm-rail [data-home="fx"]').click();
  await page.locator(`[data-session-id="${chat}"]`).first().click();
  const field = page.locator('textarea.se-composer-textarea');
  await field.waitFor();
  await page.getByRole('group', { name: 'Voice mode', exact: true }).getByRole('button', { name: 'Dictation', exact: true }).click();
  await page.locator('.se-voice-orb').click();
  await wait(() => mode === 'manual', 'dictation is on');
  const say = (settled, tail, key = 'a') => socket.send(JSON.stringify({ event: 'text', role: 'user', partial: true,
    text: [settled, tail].filter(Boolean).join(' '), correlationKey: key, ...(tail ? { tentative: tail } : {}) }));
  const final = (text, key = 'a') => socket.send(JSON.stringify({ event: 'text', role: 'user', text, complete: true, correlationKey: key }));
  const holds = (text) => wait(async () => (await field.inputValue()) === text, `the box holds "${text}"`);
  const light = () => page.evaluate(() => {
    const sheet = document.querySelector('.fm-composer-tail:not([hidden])');
    return sheet ? sheet.querySelector('.fm-composer-tentative').textContent : '';
  });
  const shot = () => page.locator('.se-composer-editor').screenshot({ animations: 'disabled', caret: 'hide' });

  // One line, lines that wrap, lines of their own, and more than the box shows at once.
  const settled = 'Move the parser into its own package, and keep the old entry point until the next release.';
  const long = Array.from({ length: 40 }, (_, n) => `${settled} ${n}`).join(' ');
  for (const [words, tail] of [['Short.', 'and a few more'], [`${settled} ${settled} ${settled}`, 'then run the tests again and tell me which of them fail'], [long, 'and the last of it all']]) {
    const key = `${words.length}`;
    say(words, '', key);
    await holds(words);
    say(words, tail, key);
    await holds(`${words} ${tail}`);
    assert.equal(await light(), tail);
    const tone = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      const colour = (name) => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
      const now = [getComputedStyle(document.querySelector('.fm-composer-tentative')).color, colour('--text-tertiary'), colour('--text-primary')];
      probe.remove();
      return now;
    });
    assert.equal(tone[0], tone[1]);
    assert.notEqual(tone[0], tone[2]);
    await wait(() => field.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight < 2), 'the growing words are in sight');
    // Drawn in one tone, the words over the field and the field's own are the same picture.
    await new Promise((done) => setTimeout(done, 250));
    const lighter = await shot();
    const one = await page.addStyleTag({ content: '.fm-composer-tentative { color: var(--text-primary) !important }' });
    const over = await shot();
    const moved = await page.addStyleTag({ content: '.fm-composer-tail { transform: translateX(1px) }' });
    const aside = await shot();
    await moved.evaluate((node) => node.remove());
    const own = await page.addStyleTag({ content: '.fm-composer-tail { display: none !important } .se-composer-textarea[data-tentative] { color: var(--text-primary) !important }' });
    const plain = await shot();
    // (A letter's edge may round to the next fraction of a pixel; a whole pixel aside is the measure.)
    const [off, onePixel] = [await differ(page, over, plain), await differ(page, aside, plain)];
    assert.ok(off >= 0 && off < onePixel / 10, `${engineName}: the words stand on the field's (${words.length} letters: ${off}, a pixel aside ${onePixel})`);
    assert.ok(await differ(page, lighter, plain) > 50, 'and their end is lighter');
    for (const style of [one, own]) await style.evaluate((node) => node.remove());
    // Scrolled, the words go with the field.
    const scrolled = await page.evaluate(async () => {
      const box = document.querySelector('textarea.se-composer-textarea'), sheet = document.querySelector('.fm-composer-tail');
      box.scrollTop = box.scrollHeight > box.clientHeight ? Math.floor((box.scrollHeight - box.clientHeight) / 2) : 0;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      return [box.scrollTop, sheet.scrollTop];
    });
    assert.equal(scrolled[0], scrolled[1]);
    if (words === long) {
      assert.ok(scrolled[0] > 0, 'the long one does scroll');
      say(words, `${tail} now`, key); // scrolled away from the words, the box stays there
      await holds(`${words} ${tail} now`);
      assert.equal(await field.evaluate((node) => node.scrollTop), scrolled[0]);
    }
    final(`${words} ${tail}.`, key);
    await holds(`${words} ${tail}.`);
    assert.equal(await light(), '');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('textarea.se-composer-textarea')).color === 'rgba(0, 0, 0, 0)'), false);
    await field.press('Enter');
    await holds('');
    assert.equal(sent.pop(), `${words} ${tail}.`);
  }

  // A caret put elsewhere stays there while the words grow; Send takes what is shown, and nothing of it comes back.
  say('One two.', 'there', 'c');
  await holds('One two. there');
  await field.evaluate((node) => { node.focus(); node.setSelectionRange(3, 3); });
  say('One two.', 'there for', 'c');
  await holds('One two. there for');
  assert.deepEqual(await field.evaluate((node) => [node.selectionStart, node.selectionEnd]), [3, 3]);
  await field.press('Enter');
  await holds('');
  assert.equal(sent.pop(), 'One two. there for');
  say('One two.', 'therefore we', 'c');
  say('One two. Therefore we go.', '', 'c');
  await holds('we go.');
  final('One two. Therefore we go.', 'c');
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(await field.inputValue(), 'we go.');
  await field.press('Enter');
  await holds('');

  if (pictures) {
    say('Move the parser into its own package, and keep the old entry point.', '', 'p');
    say('Move the parser into its own package, and keep the old entry point.', 'Then run the tests and tell me', 'p');
    await holds('Move the parser into its own package, and keep the old entry point. Then run the tests and tell me');
    await page.mouse.move(700, 300);
    await new Promise((done) => setTimeout(done, 400));
    await page.screenshot({ path: path.join(pictures, `dictation-live-words-mac-v2-${engineName}.png`) });
    final('Move the parser into its own package, and keep the old entry point. Then run the tests and tell me.', 'p');
    await holds('Move the parser into its own package, and keep the old entry point. Then run the tests and tell me.');
  }
  // The mode is the engine's: the next browser's page starts from another one.
  await page.getByRole('group', { name: 'Voice mode', exact: true }).getByRole('button', { name: 'Push to talk', exact: true }).click();
  await wait(() => mode === 'release', 'the mode is given back');
  assert.deepEqual(errors, []);
  console.log(`ok live words in the message box (${engineName})`);
} finally {
  await browser.kill();
}
process.exit(0); // a killed WebKit leaves its connection open
