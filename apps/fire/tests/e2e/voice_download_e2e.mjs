// The page half of test_voice_download.py.
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const base = `http://127.0.0.1:${process.argv[2]}`;
const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
const browser = await launchTestBrowser(chromium, { headless: true, args: ['--disable-audio-output'] });
let failed = 0;
const check = (name, ok, saw = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` · ${saw}`}`); if (!ok) failed += 1; };
const until = async (test, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await test()) return true; await new Promise((done) => setTimeout(done, 100)); }
  return false;
};
const errors = [];

async function open(size = { width: 1280, height: 800 }, more = {}) {
  const context = await browser.newContext({ viewport: size, ...more });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`${base}/`);
  page.pill = page.locator('.fr-background-progress > summary');
  page.says = async () => (await page.pill.innerText({ timeout: 300 }).catch(() => '')).trim();
  page.shows = async (name, words) => check(name, await until(async () => words.test(await page.says())), await page.says());
  return page;
}
const begin = (run) => post('/api/replay', { speed: 20, ...run });
const go = (to, at, part) => post('/api/replay/go', { to, at, part });
const rows = (page) => page.locator('.fr-download').evaluateAll((all) => all.map((row) => [row.querySelector('.fr-download-name'), row.querySelector('.fr-download-state, .fr-download-retry')].map((n) => n.textContent).join(' ')));

await post('/api/settings/shared', { values: { 'switchboard:speech-pipeline': 'chatterbox_unified_pvad' } });
await begin({ voice: 'better' });
await go('chatterbox', 'downloading', 0.35);
const page = await open();
await page.shows('Light is here, Better is not: how far, never ready', /^Downloading · \d\d%$/);
check('the welcome card is only its question', /^Welcome to Mango in Fire\.\s+Want to start a chat\?\s+NEW CHAT$/i.test(await page.locator('.fm-welcome').innerText()), await page.locator('.fm-welcome').innerText());
await page.pill.click();
const listed = await rows(page);
check('opened: every part by itself', listed.length === 4 && /^Light Ready$/.test(listed[2]) && /^Better \d+%$/.test(listed[3]), listed.join(', '));
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/1-downloading.png` });
await page.keyboard.press('Escape');

await page.getByText('An older chat').first().click();
await page.locator('textarea, [contenteditable=true]').first().click();
await page.keyboard.type('hello');
const under = await page.evaluate(() => {
  const top = document.querySelector('.fr-background-progress > summary').getBoundingClientRect().top;
  return ['Hand Off to Another Agent', 'Chat settings'].map((name) => document.querySelector(`button[aria-label="${name}"]`)).map((b) => !!b && b.getBoundingClientRect().bottom <= top);
});
check('a chat open: it is under the row of buttons', under.length === 2 && under.every(Boolean), String(under));
await go('chatterbox', 'checking');
await page.shows('every file is here, its check still runs: Checking', /^Checking$/);
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/2-checking.png` });
await go();
await page.shows('its check passed: ready', /^Voice ready$/);
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/3-ready.png` });
await page.keyboard.type(' there');
check('typing keeps the keyboard all the way', await page.evaluate(() => (document.activeElement.value ?? document.activeElement.innerText).trim()) === 'hello there');
await page.pill.click();
await page.waitForTimeout(200);
await page.keyboard.press('Escape');
check('seen: it goes', await until(async () => await page.pill.count() === 0), await page.says());
await page.reload();
await page.waitForTimeout(2500);
check('and does not come back', await page.pill.count() === 0);
await page.context().close();

await begin({ voice: 'better', fail: 'chatterbox' });
await go('chatterbox', 'ready');
const broken = await open();
await broken.shows('a part that stops: said', /^Download failed$/);
await broken.pill.click();
if (process.env.SHOTS) await broken.screenshot({ path: `${process.env.SHOTS}/4-failed.png` });
await broken.locator('.fr-download-retry').click();
await broken.shows('its Retry goes on to ready', /^Voice ready$/);
await broken.context().close();
// Voice settings with listeners still to download: in any width no button lies over a name, and each reads by a fill.
for (const have of [['core', 'unified', 'kitten'], ['core', 'kitten']]) {
  await begin({ press: false, have });
  const at = await open({ width: 1440, height: 900 });
  await at.getByText('An older chat').first().click();
  await at.locator('.se-voice-settings-trigger').first().click();
  await at.locator('[data-voice-box="parakeet"] .fm-overlay-control').first().waitFor({ timeout: 20000 });
  for (const width of [1440, 720, 640, 480, 390, 340]) {
    await at.setViewportSize({ width, height: 900 }); await at.waitForTimeout(250);
    const wrong = await at.locator('.fm-alpha-voice .fm-voice-box-row, .fm-alpha-voice-layout .fr-tile--holds').evaluateAll((all) => all.flatMap((row) => {
      const button = row.querySelector('.fm-overlay-control');
      if (!button) return [];
      const name = row.querySelector('.fm-voice-box-name, .fr-option-name strong'); const [n, b, r] = [name, button, row].map((el) => el.getBoundingClientRect());
      return [n.right > b.left && `${name.textContent}: under its button`, b.right > r.right + 1 && `${name.textContent}: its button leaves the row`,
        /, 0\)$|transparent/.test(getComputedStyle(button).backgroundColor) && `${name.textContent}: its button has no fill`].filter(Boolean);
    }));
    check(`Voice settings at ${width} px, ${4 - have.length} to download: each button beside its name`, wrong.length === 0, wrong.join(', '));
  }
  await at.context().close();
}
// The label steps off what is pressed under it, whatever puts it there, and back when that goes; the chat it stays over.
{
  await begin({ voice: 'better' });
  await go('chatterbox', 'downloading', 0.35);
  const at = await open({ width: 1440, height: 825 });
  await at.shows('the label is there', /^Downloading/);
  await at.getByText('An older chat').first().click();
  await at.waitForTimeout(600);
  const box = async () => { await at.waitForTimeout(600); return at.pill.boundingBox(); };
  const whole = () => at.evaluate(() => {
    const list = document.querySelector('.fr-background-detail'), r = list.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && [0.1, 0.5, 0.9].every((part) => list.contains(document.elementFromPoint(r.left + r.width * part, r.bottom - 8)));
  });
  const home = await box();
  const put = (into, style) => at.evaluate(([into, style]) => { const b = document.createElement('button'); b.id = 'in-the-way'; b.style.cssText = `position:fixed;${style}`; document.querySelector(into).append(b); }, [into, style]);
  const away = () => at.evaluate(() => document.getElementById('in-the-way').remove());
  await put('.fm-transcript-viewport', 'position:absolute;right:20px;top:20px;width:60px;height:60px');
  check('a button of the chat: it stays in front', JSON.stringify(await box()) === JSON.stringify(home));
  await away();
  await put('body', 'right:8px;top:44px;width:32px;height:32px');
  const beside = await box();
  check('a strip’s icon: just left of it', beside.y === home.y && Math.abs(beside.x + beside.width - (1440 - 40 - 4)) < 1, JSON.stringify(beside));
  await away();
  check('gone: back at the top right', JSON.stringify(await box()) === JSON.stringify(home));
  await put('body', 'right:0;top:40px;width:1000px;height:48px');
  await at.setViewportSize({ width: 560, height: 825 });
  const narrow = await box();
  check('a narrow window: under a field as wide as it', narrow.y >= 88, JSON.stringify(narrow));
  await at.pill.click(); await at.waitForTimeout(400);
  check('its list opens whole and in front', await whole());
  await at.keyboard.press('Escape');
  await away();
  await at.setViewportSize({ width: 1440, height: 825 });
  await at.locator('button[aria-label="Run setup"]').first().click();
  await at.locator('.fr-surface-frame').waitFor();
  for (const width of [1440, 760]) {
    await at.setViewportSize({ width, height: 825 });
    const label = await box();
    const [head, close] = await Promise.all(['.fr-surface-frame .fm-window-head', '.fr-surface-frame .fm-window-head button[aria-label="Close"]'].map((s) => at.locator(s).last().boundingBox()));
    check(`setup at ${width} px: in its title bar, before the ×`, label.x > head.x && label.y >= head.y && label.y + label.height <= head.y + head.height && label.x + label.width <= close.x && head.height <= 37, JSON.stringify({ label, head, close }));
  }
  await at.pill.click(); await at.waitForTimeout(400);
  check('setup: its list opens whole and in front', await whole());
  if (process.env.SHOTS) await at.screenshot({ path: `${process.env.SHOTS}/5-setup-list.png` });
  await at.keyboard.press('Escape'); await at.waitForTimeout(400);
  check('Escape closes the list and leaves setup', await at.locator('.fr-background-progress[open]').count() === 0 && await at.locator('.fr-surface-frame').count() === 1);
  await at.context().close();
}
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.kill();
process.exit(failed ? 1 : 0);
