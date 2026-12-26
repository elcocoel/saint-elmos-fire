import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Replay of a numbered-list reply after a live run that was cut short ("replay stops at the first number of a
// list"; test_speech_replay.py). The real page on the real engine:
//
//   node replay_list_e2e.mjs <base url> <chat id> <other chat id> <silent mic clip> [shots dir]
//
// The chat has an unheard reply with a numbered list. The page selects it and turns the voice on, so the reply is
// spoken on select; once its first phrase sounds the page goes to the other chat and back, which ends the live run.
// Replay under the reply must then fetch and play every phrase of it (it played only the phrases heard live: the
// page's list reader dropped each phrase's message), and the read-along must light each numbered item's first
// sentence inside its list item (it lit nothing: the item's number is the list's marker, not text). Chrome is headless
// and muted; the fake mic plays silence.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PW = process.env.PW ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../../node_modules/playwright-core');
const { chromium } = require(PW);

const [BASE, CHAT, OTHER, CLIP, SHOTS] = process.argv.slice(2);
const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (probe, ms, every = 100) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) return null;
    await sleep(every);
  }
};
const CONTROLS = '[aria-label="Message speech controls"]';
const enc = encodeURIComponent;
const api = async (p) => (await fetch(`${BASE}${p}`, { headers: { Origin: BASE } })).json();

let browser;
try {
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-audio-output',
    '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${CLIP}`];
  browser = await launchBrowser(chromium, { headless: true, args });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
  // Every sound the page starts (the playback authority's AudioBufferSourceNode.start), with its length.
  await context.addInitScript(() => {
    window.__starts = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) {
      window.__starts.push({ at: Date.now(), seconds: this.buffer?.duration ?? 0 });
      return start.apply(this, a);
    };
  });
  const page = await context.newPage();
  const errors = [];
  const fetched = []; // { id, status, at }
  const failures = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('requestfinished', async (request) => {
    const url = request.url();
    if (url.includes(`/api/sessions/${enc(CHAT)}/speech-failure`)) failures.push(request.postData());
    const audio = new RegExp(`/api/sessions/${enc(CHAT)}/speech/([^?]+)`).exec(url);
    if (!audio) return;
    const response = await request.response();
    fetched.push({ id: decodeURIComponent(audio[1]), status: response?.status(), at: Date.now() });
  });

  // The voice is on (in the other chat, the one in view) before the chat with the unheard reply is selected: the
  // engine speaks an unheard reply on select only with a voice session open, as in the app.
  await page.goto(`${BASE}/`);
  await page.locator(`[data-session-id="${OTHER}"]`).first().click();
  await waitFor(async () => (await api('/api/health')).selected === OTHER, 10000);
  await page.locator('.se-control-dock').first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await sleep(1500);
  await page.locator(`[data-session-id="${CHAT}"]`).first().click();
  check('load: with the voice on, the door selects the chat with the unheard list reply',
    await waitFor(async () => (await api('/api/health')).selected === CHAT, 10000));

  // The reply's phrases, as the engine lists them (one message, so its phrases in order are the line's).
  const listed = await waitFor(async () => {
    const speech = (await api(`/api/sessions/${enc(CHAT)}/speech?after_sequence=0`)).speech ?? [];
    return speech.length ? speech : null;
  }, 15000);
  const turn = listed?.reduce((a, b) => (b.sequence > a.sequence ? b : a)).turnId;
  const words = turn ? (await api(`/api/sessions/${enc(CHAT)}/speech-text?turn=${enc(turn)}`)).phrases ?? [] : [];
  const ids = words.map((p) => p.speechId);
  const numbered = words.map((p, i) => (/^\s*\d+[.)]\s/.test(p.text) ? i : -1)).filter((i) => i >= 0);
  check('the reply is a numbered list (the engine lists its phrases)', ids.length >= 6 && numbered.length >= 2,
    `${ids.length} phrases, numbered items at ${JSON.stringify(numbered)}`);

  // Live: speak on select. Cut the live run once the first phrase sounds, as a chat change did.
  const firstSound = await waitFor(() => page.evaluate(() => window.__starts.find((s) => s.seconds > 0.3)), 30000);
  check('live: the reply is spoken on select', firstSound, firstSound && `first sound at ${ts()}`);
  await page.locator(`[data-session-id="${OTHER}"]`).first().click();
  await waitFor(async () => (await api('/api/health')).selected === OTHER, 10000);
  await sleep(1500);
  await page.locator(`[data-session-id="${CHAT}"]`).first().click();
  check('cut: the page went to the other chat and back',
    await waitFor(async () => (await api('/api/health')).selected === CHAT, 10000));
  const heardLive = await page.evaluate(() => window.__starts.filter((s) => s.seconds > 0.3).length);
  console.log(`OBSERVE live: ${heardLive} phrase(s) sounded before the cut, of ${ids.length}`);

  // Replay under the reply (whatever its control says at rest: Replay, Play or Queued).
  const row = page.locator(CONTROLS).last();
  await row.waitFor({ timeout: 15000 });
  const control = row.locator('button[aria-label="Replay"], button[aria-label="Play"], button[aria-label="Queued"]').first();
  await control.waitFor({ timeout: 15000 });
  const label = await control.getAttribute('aria-label');
  await page.waitForTimeout(500);
  fetched.length = 0;
  const pressed = Date.now();
  await control.click();

  // While it plays: which sentence sounds (the line's slider), and whether a band lights it, and where.
  const seen = new Map(); // sentence index -> { lit, inItem }
  let max = 0;
  let shot = false;
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const now = await page.evaluate((sel) => {
      const rows = [...document.querySelectorAll(sel)];
      const controls = rows.at(-1);
      const root = controls?.parentElement;
      const line = controls?.querySelector('[role="slider"][aria-label="Sentence"]');
      const bands = root ? [...root.querySelectorAll('.fm-speech-band')].map((b) => b.getBoundingClientRect()) : [];
      const items = root ? [...root.querySelectorAll('ol > li')].map((li) => li.getBoundingClientRect()) : [];
      const inItem = bands.length > 0 && items.some((li) => bands.every((b) => b.top >= li.top - 4 && b.bottom <= li.bottom + 4));
      return {
        current: line?.getAttribute('aria-valuenow') ? Number(line.getAttribute('aria-valuenow')) - 1 : -1,
        max: line ? Number(line.getAttribute('aria-valuemax')) : 0,
        lit: bands.length > 0,
        inItem,
        replay: !!controls?.querySelector('button[aria-label="Replay"]'),
        retry: !!controls?.querySelector('button[aria-label="Retry"]'),
      };
    }, CONTROLS);
    max = Math.max(max, now.max);
    if (now.current >= 0) {
      const was = seen.get(now.current) ?? { lit: false, inItem: false };
      seen.set(now.current, { lit: was.lit || now.lit, inItem: was.inItem || now.inItem });
      if (SHOTS && !shot && numbered.includes(now.current) && now.lit) {
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, 'replay-list-numbered-item-lit.png') });
        shot = true;
      }
    }
    if ((now.replay || now.retry) && Date.now() - pressed > 2000) break;
    await sleep(40);
  }
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'replay-list-after.png') });

  const got = new Set(fetched.filter((f) => f.at >= pressed && f.status === 200).map((f) => f.id));
  const missing = ids.filter((id) => !got.has(id));
  check(`replay: pressing ${label} fetches every phrase of the reply`, missing.length === 0,
    `${got.size} of ${ids.length}${missing.length ? `; never asked: ${missing.map((id) => id.split('#').pop()).join(', ')}` : ''}`);
  check('replay: the line draws every phrase of the reply', max === ids.length, `${max} of ${ids.length}`);
  const sounded = [...seen.keys()].sort((a, b) => a - b);
  check('replay: every phrase sounds, to the end', ids.every((_, i) => seen.has(i)), `sounded ${JSON.stringify(sounded)}`);
  const unlit = sounded.filter((i) => !seen.get(i).lit);
  check('read-along: every sounding sentence is lit', unlit.length === 0, unlit.length ? `unlit ${JSON.stringify(unlit)}` : '');
  const outside = numbered.filter((i) => !seen.get(i)?.inItem);
  check("read-along: each numbered item's first sentence is lit inside its list item", outside.length === 0,
    outside.length ? `not inside its item: ${JSON.stringify(outside)}` : `${numbered.length} item(s)`);
  check('replay: no phrase failed (nothing reported to the engine)', failures.length === 0, failures.slice(0, 2).join(' | '));
  const unexpected = errors.filter((e) => !/favicon/.test(e));
  check('page: no console errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
  await page.goto('about:blank');
} catch (error) {
  check('replay of a list: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  await browser?.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
