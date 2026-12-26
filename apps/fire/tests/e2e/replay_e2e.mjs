import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Audio replay: the real page on the real engine, after a reply was spoken (test_speech_replay.py).
//
//   node replay_e2e.mjs <base url> <chat id> <spoken turn id> <shots dir>
//
// A fresh page (a reload) on the chat: Fire's recovery lists the chat's speech and the spoken reply
// shows Play; each Orca turn has at most one control row; pressing Play fetches the reply's phrases
// again and plays them (Pause while sounding, Replay after). Measures the first list and first sound.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PW = process.env.PW ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../../node_modules/playwright-core');
const { chromium } = require(PW);

const [BASE, CHAT, TURN, SHOTS] = process.argv.slice(2);
const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTROLS = '[aria-label="Message speech controls"]';
const enc = encodeURIComponent;

let browser;
try {
  browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  const audio = [];
  let list = null;
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('requestfinished', async (request) => {
    const url = request.url();
    if (!url.includes(`/api/sessions/${enc(CHAT)}/speech`)) return;
    const response = await request.response();
    const timing = request.timing();
    if (url.includes('/speech?')) {
      const body = await response.body().catch(() => Buffer.alloc(0));
      list ??= { status: response.status(), bytes: body.length, entries: JSON.parse(body.toString() || '{}').speech?.length ?? 0,
                 ms: Math.round(timing.responseEnd), at: Date.now() };
    } else {
      audio.push({ url, status: response.status(), at: Date.now() });
    }
  });

  await page.goto(`${BASE}/`);
  await page.locator(`[data-session-id="${CHAT}"]`).first().click();
  await page.locator('.floor-conversation').waitFor({ timeout: 15000 });
  const opened = Date.now();

  // The spoken reply: the row whose controls name it. Recovery admits the chat's whole speech list.
  // The controls are round icon buttons, each named by its word.
  const ready = await page.waitForFunction((sel) => [...document.querySelectorAll(sel)].some((r) => r.querySelector('button[aria-label="Play"]')),
    CONTROLS, { timeout: 30000 }).then(() => Date.now(), () => null);
  // `list` is set by the requestfinished handler only after it has read the response body, and the list spans the
  // chat's whole history (hundreds of KB on the shared test chat, growing with every run). Play can show before that
  // read ends, so wait for it (up to 10 s) instead of racing it; a page that never lists its speech still fails here.
  for (let i = 0; i < 100 && !list; i += 1) await sleep(100);
  check('recovery: the reloaded page lists the chat\'s speech (Fire\'s list route)', list?.status === 200,
    list && `${list.entries} phrases, ${(list.bytes / 1024).toFixed(0)} KB, ${list.ms} ms`);
  check('recovery: Play shows under recovered replies', ready, ready && `${ready - opened} ms after the chat opened`);

  // One row per Orca turn is proven by orca-transcript.test.mts (speechTurnIdByReplyRow); here it is reported.
  const rows = await page.locator(CONTROLS).evaluateAll((els) => els.map((el) => [...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).join(' ')));
  console.log(`OBSERVE rows: ${rows.length} speech control row(s) in view ${JSON.stringify(rows)}`);

  // The spoken turn's row: the last control row (the newest reply), which must say Play.
  const last = page.locator(CONTROLS).last();
  check('rows: the newest reply offers Play', await last.locator('button[aria-label="Play"]').count() === 1);
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await last.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'live-play.png') });
  }

  const pressed = Date.now();
  await last.getByRole('button', { name: 'Play' }).click();
  const fetched = await (async () => { for (let i = 0; i < 100 && !audio.length; i += 1) await sleep(100); return audio[0]; })();
  check('play: pressing Play fetches the reply\'s phrases again', fetched?.status === 200 && fetched.url.includes(enc(`${TURN}#0`)),
    fetched && `first phrase back ${fetched.at - pressed} ms after the press`);
  const lastOffers = ([sel, name]) => !![...document.querySelectorAll(sel)].at(-1)?.querySelector(`button[aria-label="${name}"]`);
  const sounding = await page.waitForFunction(lastOffers, [CONTROLS, 'Pause'], { timeout: 15000 }).then(() => Date.now(), () => null);
  check('play: the reply sounds (Pause and Stop while it plays)', sounding, sounding && `first sound ${sounding - pressed} ms after the press`);
  if (SHOTS && sounding) await page.screenshot({ path: path.join(SHOTS, 'live-playing.png') });
  const replayed = await page.waitForFunction(lastOffers, [CONTROLS, 'Replay'], { timeout: 60000 }).then(() => true, () => false);
  check('play: Replay once it has played', replayed, `${audio.length} phrase fetch(es), all 200: ${audio.every((a) => a.status === 200)}`);
  const unexpected = errors.filter((e) => !/favicon/.test(e));
  check('page: no console errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
  await page.goto('about:blank');
} catch (error) {
  check('replay: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  await browser?.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
