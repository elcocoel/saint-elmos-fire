// The voice-carry e2e: a click on a pane must not turn the mic on.
// A chat change keeps the voice state the person is in: a muted mic stays muted (no frame reaches the new chat's
// socket), the model's voice stays muted, an open mic stays open.
//   node voice_carry_e2e.mjs <door base> <silent.wav>
// The fake mic plays silence, so nothing is ever said into a chat; mic frames are counted per voice socket.
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8853';
const silence = process.argv[3];
// The run's two chats, from e2e_chats.py (fresh per run, or the caller's): FIRE_E2E_CHAT (Codex) and
// FIRE_E2E_SECOND_CHAT (Claude).
const OC = process.env.FIRE_E2E_CHAT;
const CL = process.env.FIRE_E2E_SECOND_CHAT;
if (!OC || !CL) {
  console.log('FAIL needs FIRE_E2E_CHAT and FIRE_E2E_SECOND_CHAT (e2e_chats.py launches fresh ones per run)');
  process.exit(2);
}
const SETTLE_MS = 2500; // a new socket's mic attaching
const WINDOW_MS = 3000; // then count the mic frames it sends

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs, stepMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}
const api = async (path) => (await fetch(`${BASE}${path}`)).json();

const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${silence}`];
const browser = await launchTestBrowser(chromium, { headless: true, args });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
const page = await context.newPage();
const errors = [];
const mic = [];
const sockets = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('websocket', (ws) => {
  if (ws.url().includes('voice-id-setup')) return;
  sockets.push(ws.url());
  ws.on('framesent', (f) => {
    try {
      if (JSON.parse(f.payload).event === 'media') mic.push({ at: Date.now(), url: ws.url() });
    } catch {}
  });
});

async function select(chat) {
  await page.locator(`[data-session-id="${chat}"]`).first().click();
  const selected = await waitFor(async () => (await api('/api/health')).selected === chat, 8000);
  if (!selected) throw new Error(`the door did not select ${chat}`);
  await page.locator('.se-control-dock').first().waitFor({ timeout: 8000 });
}
async function framesTo(chat) {
  await sleep(SETTLE_MS);
  const from = Date.now();
  await sleep(WINDOW_MS);
  return mic.filter((f) => f.at >= from && f.url.includes(`conversation_id=${chat}`)).length;
}
const orb = (name) => page.getByRole('button', { name, exact: true });
const outputMuted = () => page.locator('.fm-voice-output-mute').first().getAttribute('aria-pressed');

try {
  await page.goto(`${BASE}/`);
  await page.locator(`[data-session-id="${OC}"]`).first().waitFor();
  await select(OC);
  await orb('Start conversation').click();
  check('open: the voice socket dials the first chat', await waitFor(() => sockets.find((u) => u.includes(`conversation_id=${OC}`)), 8000));
  check('open: the mic streams to it', (await framesTo(OC)) > 0);

  // Muted mic and muted model, then a click on the other chat.
  await orb('Listening — tap to mute').click();
  await page.locator('.fm-voice-output-mute').first().click();
  check('muted: the mic sends nothing', (await framesTo(OC)) === 0);
  check('muted: the model\'s voice is muted', (await outputMuted()) === 'true');
  await select(CL);
  check('switch: the voice socket dials the clicked chat', await waitFor(() => sockets.find((u) => u.includes(`conversation_id=${CL}`)), 10000));
  const leaked = await framesTo(CL);
  check('switch: the mic stays muted: no frame reaches the new chat', leaked === 0, `x${leaked}`);
  check('switch: the orb still says muted', await orb('Muted — tap to unmute').isVisible());
  check('switch: the model\'s voice stays muted', (await outputMuted()) === 'true');

  // Unmuted, then a click back: an open mic stays open.
  await orb('Muted — tap to unmute').click();
  check('unmute: the mic streams to the new chat', (await framesTo(CL)) > 0);
  await select(OC);
  const backTo = await framesTo(OC);
  check('switch back: an open mic stays open on the chat clicked', backTo > 0, `x${backTo}`);
  check('switch back: the orb says listening', await orb('Listening — tap to mute').isVisible());
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (error) {
  check('voice carry: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  // Leave the page first (it ends the mic and the sockets), then close, bounded.
  await page.goto('about:blank').catch(() => {});
  await browser.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
