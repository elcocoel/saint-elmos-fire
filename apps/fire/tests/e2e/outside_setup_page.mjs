// Fire's window for the setup command's end-to-end test (engine/tests/test_setup_command_engine.py): a headless page on
// that engine that only watches. One JSON line each time what it shows changes: whether setup's page is open, whether a
// microphone was asked for, the window's words. It presses nothing, except with `copy`: then it copies the line for the
// person's AI from setup's page, and says it. Ends on SIGTERM.
//   node outside_setup_page.mjs <base> <session secret> [copy]
import { createRequire } from 'node:module';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, secret, copying] = process.argv.slice(2);
const browser = await launchTestBrowser(chromium, { headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
await context.addCookies([{ name: 'fire_session', value: secret, url: base }]);
const page = await context.newPage();
await page.addInitScript(() => {
  window.micAsked = 0;
  const media = navigator.mediaDevices;
  const ask = media?.getUserMedia?.bind(media);
  if (ask) media.getUserMedia = (wanted) => { window.micAsked += 1; return ask(wanted); };
});
const say = (row) => process.stdout.write(`${JSON.stringify(row)}\n`);
page.on('pageerror', (error) => say({ error: error.message }));
await page.goto(`${base}/`);
let last = '';
const look = async () => {
  const row = await page.evaluate(() => ({ setup: !!document.querySelector('.fr-overlay'), mic: window.micAsked > 0,
    page: (document.querySelector('.fr-overlay')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 900),
    words: (document.querySelector('.fm-panes') ?? document.body).innerText.replace(/\s+/g, ' ').slice(0, 900) })).catch(() => null);
  const text = JSON.stringify(row);
  if (row && text !== last) { last = text; say(row); }
};
const timer = setInterval(look, 200);
if (copying) {
  await page.locator('[data-voice-choice]').nth(1).waitFor({ timeout: 45_000 });
  await page.locator('.fr-band button').click();
  await page.getByRole('button', { name: 'Copied' }).waitFor({ timeout: 5_000 });
  say({ copied: await page.evaluate(() => navigator.clipboard.readText()) });
}
process.on('SIGTERM', async () => {
  clearInterval(timer);
  await browser.kill();
  process.exit(0);
});
