// Alpha's setup on a fresh install, to its end, on the first-run test engine (Echo found, the downloads stubbed):
// Connect connects Echo and starts the voice, setup stays open, Done closes it. Then nothing has begun by itself: no chat
// exists, no message was sent, the microphone is off, also once the voice has downloaded. Leaves a picture of the
// window right after Done. Driven by test_plain_setup.py.
//   node plain_done_e2e.mjs <base> <shots folder>
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const [base, shots] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const shown = (locator, timeout, state = 'visible') => locator.waitFor({ state, timeout }).then(() => true, () => false);
const api = async (path) => (await fetch(`${base}${path}`)).json();
const browser = await launchTestBrowser(chromium, { headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  const asked = [];
  const sockets = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() !== 'GET' && pathname.startsWith('/api/')) asked.push(`${pathname} ${r.postData() ?? ''}`.trim());
  });
  page.on('websocket', (socket) => sockets.push(new URL(socket.url()).pathname));
  // Every microphone the page asks for, and whether it is still on.
  await page.addInitScript(() => {
    window.microphones = [];
    const media = navigator.mediaDevices;
    const ask = media.getUserMedia.bind(media);
    media.getUserMedia = async (wanted) => { const stream = await ask(wanted); window.microphones.push(stream); return stream; };
  });
  await page.goto(base);
  const panel = page.locator('.fr-panel[data-plain]');
  const echo = panel.locator('[data-app="echo"]');
  const connect = panel.getByRole('button', { name: 'Connect Echo', exact: true });
  check('setup opens by itself, with Echo to connect', await shown(connect, 45_000));
  await page.waitForTimeout(1500);
  const setupAsked = () => asked.filter((line) => /^\/api\/(homes|voice-boxes|first-run)\//.test(line));
  // The rail reports which apps are on screen, even during setup. A click on that route
  // carries an extra "clicked" field and must still fail this check.
  const beforePress = setupAsked().filter((line) => !/^\/api\/homes\/front \{"apps":\["[^"]+"(?:,"[^"]+")*\]\}$/.test(line));
  check('before the press: Echo is not connected and no connection or setup was requested',
    (await api('/api/homes')).homes.find((home) => home.id === 'echo').state === 'available' && beforePress.length === 0, beforePress.join(' '));
  await connect.click();
  check('Echo’s row says Connected, with no button', await shown(echo.locator('[data-state="connected"]'), 30_000) && await echo.locator('button').count() === 0,
    await echo.innerText());
  const start = asked.filter((line) => line.startsWith('/api/first-run/start'));
  check('one request connects Echo and starts the voice', start.length === 1 && /"home":"echo","boxes":\["/.test(start[0]), start.join(' '));
  const done = panel.getByRole('button', { name: 'Done', exact: true });
  await page.waitForTimeout(1500);
  check('setup stays open; its button says Done', await panel.isVisible() && await done.isVisible() && await panel.locator('[data-later]').count() === 0);
  await done.click();
  check('Done closes setup', await shown(panel, 5_000, 'hidden'));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${shots}/f-after-done.png` });

  const nothingBegan = async (when) => {
    const chats = (await api('/api/chats')).chats ?? [];
    check(`${when}: no chat exists`, chats.length === 0 && !(await api('/api/health')).selected, JSON.stringify(chats));
    check(`${when}: no chat was started and no message sent`, !asked.some((line) => /^\/api\/(workspaces|chats|homes\/[^/]+\/answer)/.test(line)),
      asked.filter((line) => !setupAsked().includes(line)).join(' ').slice(0, 300));
    check(`${when}: the microphone is off`, await page.evaluate(() => window.microphones.length) === 0 && !sockets.includes('/api/ws'), sockets.join(' '));
  };
  await nothingBegan('right after Done');
  const ready = async () => { const rows = await api('/api/voice-boxes/downloads'); return rows.length > 0 && rows.every((row) => row.state === 'ready'); };
  for (let i = 0; i < 80 && !(await ready()); i += 1) await page.waitForTimeout(500);
  check('the voice downloads', await ready());
  await page.waitForTimeout(4000);
  await nothingBegan('with the voice here');
  check('nothing in the window says something failed', await page.getByRole('alert').count() === 0, (await page.getByRole('alert').allInnerTexts()).join(' '));
  await page.reload();
  await page.waitForTimeout(4000);
  check('opened again: setup stays closed', await panel.count() === 0);
  await nothingBegan('opened again');
} finally {
  await browser.kill();
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
