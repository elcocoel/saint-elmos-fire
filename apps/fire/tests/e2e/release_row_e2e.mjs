// Which Fire this is, and what waits: Settings' "Version …" row and the rail's update link, on the no-Orca test
// engine with a stand-in for the app's side (window.fireShell). Driven by test_release_row.py.
//   node release_row_e2e.mjs <base>
// In Chromium, light and dark, wide and 390: the row for each app (Mac, Windows and Linux, one too old to replace
// itself) up to date, with an update waiting and with the internet off; Check and Release notes pressed; the link that
// opens a newer app's download; the notice of an app update that didn't go through. A picture of each, close and whole (.gate/release-row/).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const shots = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..'), '.gate/release-row');
fs.mkdirSync(shots, { recursive: true });

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const RELEASE = '0.2.109', FILE = 'https://example.test/Fire.deb';
const MAC = ['openExternal', 'versions', 'update.status', 'update.install', 'update.apply'];
const DESKTOP = [...MAC, 'update.app'];

// The app's side: what it is, what it has ready, and what its own look finds.
function fakeShell({ shell, capabilities, status, finds }) {
  window.__sent = [];
  let now = { available: false, ...status };
  window.fireShell = { version: 1, capabilities, send: async (message) => {
    window.__sent.push(message);
    if (message.type === 'versions') return { shell, payload: 'b3d8cc66b0123456789012345678901234567890' };
    if (message.type === 'update.status' && message.seen) delete now.failed;
    if (message.type === 'update.install' && finds) now = { ...now, ...finds };
    return message.type === 'update.status' || message.type === 'update.install' ? now : true;
  } };
}

async function open(browser, { mode = 'light', width = 1280, online = true, newer = null, ...app }) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: mode, reducedMotion: 'reduce', deviceScaleFactor: 2 });
  await context.addInitScript((mode) => localStorage.setItem('constellation.appearance.mode', mode), mode);
  await context.addInitScript(fakeShell, { shell: '0.2.11', capabilities: DESKTOP, ...app });
  const page = await context.newPage();
  const errors = [];
  const world = { online };
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/settings/shared**', (route) => route.fulfill({ json: { ok: true, revision: 1, values: { 'constellation.appearance.mode': mode } } }));
  await page.route('**/release.json', (route) => route.fulfill({ json: { release: RELEASE } }));
  await page.route('**/api/update/reach', (route) => route.fulfill({ json: { reached: world.online } }));
  await page.route('**/api/update/app', (route) => route.fulfill({ json: { version: newer && '0.2.11', url: newer } }));
  await page.goto(base);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().waitFor({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  return { context, page, errors, world };
}

async function settings(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  await panel.waitFor();
  const wide = panel.getByRole('button', { name: 'Updates & help', exact: true });
  if (await wide.isVisible().catch(() => false)) await wide.click();
  else {
    await panel.getByRole('button', { name: 'Fire sections', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Updates & help', exact: true }).click();
  }
  const row = panel.locator('.fr-row', { hasText: `Version ${RELEASE}` });
  await row.waitFor();
  await page.waitForFunction((row) => !row.textContent.includes('Reading…'), await row.elementHandle());
  return { panel, row };
}

const press = async (page, row, name) => {
  await row.getByRole('button', { name, exact: true }).click();
  const ask = page.getByRole('alertdialog');
  await ask.waitFor();
  await ask.getByRole('button', { name, exact: true }).click();
  await ask.waitFor({ state: 'hidden' });
};

const around = async (page, target, file, margin = 24) => {
  const box = await target.boundingBox(), { width, height } = page.viewportSize();
  const x = Math.max(0, box.x - margin), y = Math.max(0, box.y - margin);
  await page.screenshot({ path: path.join(shots, `${file}.png`), clip: { x, y,
    width: Math.min(width, box.x + box.width + margin) - x, height: Math.min(height, box.y + box.height + margin) - y } });
  await page.screenshot({ path: path.join(shots, `${file}-window.png`) });
};

const STATES = [
  ['mac', { shell: '0.2.7', capabilities: MAC }, 'Up to date'],
  ['up-to-date', {}, 'Up to date'],
  ['waiting', { status: { frame: true } }, 'Ready to restart'],
  ['older-app', { shell: '0.2.9', capabilities: MAC, newer: FILE }, 'Update available'],
  ['offline', { online: false }, ''],
];

const browser = await launchBrowser(chromium, { headless: true });
try {
  for (const mode of ['light', 'dark']) for (const width of [1280, 390]) {
    for (const [state, app, help] of STATES) {
      const tag = `${state}-${mode}-${width}`;
      const { context, page, errors } = await open(browser, { mode, width, ...app });
      const link = page.locator('[data-update-link]');
      const waits = state === 'waiting' || state === 'older-app';
      if (waits) await link.waitFor();
      check(`${tag}: the rail's link ${waits ? 'shows, in the words it always had' : 'is not there'}`,
        waits ? await link.getAttribute('aria-label') === 'Update available' : await link.count() === 0);
      if (waits) await around(page, link, `link-${tag}`, 60);
      const { row } = await settings(page);
      const said = (await row.innerText()).replace(/\s+/g, ' ');
      check(`${tag}: the row`, said === `Version ${RELEASE} ${help && help + ' '}Check Release notes`, said);
      const box = await row.boundingBox();
      check(`${tag}: inside the window`, box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
      await around(page, row, `row-${tag}`);
      check(`${tag}: no page error`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  }

  // The old app is back after an update that didn't go through: the window says so until the user closes it.
  const failure = { error: 'The update didn’t go through', errorDetails: 'App update: Putting the old app back\nFire 0.2.11 with release 0.2.109' };
  for (const mode of ['light', 'dark']) for (const width of [1280, 390]) {
    const tag = `failed-${mode}-${width}`;
    const { context, page, errors } = await open(browser, { mode, width, status: { frame: true, failed: failure } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const notice = page.locator('.fm-lifecycle-toast', { hasText: failure.error });
    await notice.waitFor();
    const box = await notice.boundingBox();
    check(`${tag}: inside the window`, box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 800, JSON.stringify(box));
    if (width > 390) {
      await page.getByText('Say hello to Echo').first().click();
      const dock = page.locator('.se-control-dock-resize-handle').first();
      await dock.waitFor({ state: 'attached' });
      const above = async () => { const [a, b] = [await notice.boundingBox(), await dock.boundingBox()]; return a.y + a.height <= b.y; };
      for (let i = 0; i < 50 && !await above(); i++) await page.waitForTimeout(200);
      check(`${tag}: above the composer of a chat opened after it`, await above());
    }
    await around(page, notice, tag);
    await page.waitForTimeout(4500);
    check(`${tag}: it stays`, await notice.isVisible());
    await notice.getByRole('button', { name: /copy/i }).click();
    await page.locator('.fm-lifecycle-toast', { hasText: 'Error copied' }).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    check(`${tag}: Copy takes the machine's text along`, copied === `${failure.error}\n\n${failure.errorDetails}`, copied);
    await notice.waitFor();
    await notice.getByRole('button', { name: /close|dismiss/i }).click();
    await notice.waitFor({ state: 'detached' });
    check(`${tag}: closed, the app forgets it`, await page.evaluate(() => window.__sent.some(({ type, seen }) => type === 'update.status' && seen)));
    check(`${tag}: no page error`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // The chat's own line at the same foot (its app isn't connected): the notice stands above it while it is there, as above
  // the composer, and neither covers the other. At a start and in an open window.
  {
    const tag = 'failed-beside-a-line';
    const { context, page, errors } = await open(browser, { status: { frame: true, failed: failure } });
    const notice = page.locator('.fm-lifecycle-toast', { hasText: failure.error }), line = page.locator('.fm-attention-line');
    await notice.waitFor();
    await page.route('**/api/chats/select', (route) => route.fulfill({ status: 503, json: { error: 'Echo isn’t connected. Press its icon' } }));
    const apart = async () => { const [a, b] = [await notice.boundingBox(), await line.boundingBox()]; return !!a && !!b && a.y + a.height <= b.y; };
    const soon = async (test) => { for (let i = 0; i < 20 && !await test(); i++) await page.waitForTimeout(100); return test(); };
    await page.getByText('Say hello to Echo').first().click();
    await line.waitFor();
    check(`${tag}: above it as it comes`, await soon(apart));
    await page.reload();
    await Promise.all([notice.waitFor(), line.waitFor()]);
    check(`${tag}: above it at a start`, await soon(apart), JSON.stringify([await notice.boundingBox(), await line.boundingBox()]));
    await around(page, notice, tag, 60);
    const high = (await notice.boundingBox()).y;
    await line.getByRole('button', { name: /close|dismiss/i }).click();
    await line.waitFor({ state: 'detached' });
    check(`${tag}: and back down when it goes`, await soon(async () => (await notice.boundingBox()).y > high));
    check(`${tag}: no page error`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // Check has the app look, and the rail's link hears what it found without a new page.
  {
    const { context, page } = await open(browser, { finds: { restart: true } });
    const { row } = await settings(page);
    await press(page, row, 'Check for updates');
    await row.getByText('Ready to restart').waitFor();
    check('Check: the row says what was found', true);
    check('Check: the link shows it too', await page.locator('[data-update-link="payload"]').count() === 1);
    await press(page, row, 'Release notes');
    await page.waitForFunction(() => window.__sent.some(({ type }) => type === 'openExternal'));
    const last = await page.evaluate(() => window.__sent.find(({ type }) => type === 'openExternal'));
    check('Release notes: this release\'s own page', last.url.endsWith(`/fire-releases/releases/tag/v${RELEASE}`), last.url);
    await context.close();
  }

  // The internet off: Check says so, asks the app nothing, and claims nothing. Back on, it looks.
  {
    const { context, page, world } = await open(browser, { online: false, finds: { restart: true } });
    const { panel, row } = await settings(page);
    const before = await page.evaluate(() => window.__sent.filter(({ type }) => type === 'update.install').length);
    await press(page, row, 'Check for updates');
    await panel.getByText('Update didn’t work').waitFor();
    check('offline: Check asks the app for nothing', await page.evaluate(() => window.__sent.filter(({ type }) => type === 'update.install').length) === before);
    check('offline: the row does not say it is the newest', !(await row.innerText()).includes('Up to date'));
    world.online = true;
    await press(page, row, 'Check for updates');
    await row.getByText('Ready to restart').waitFor();
    check('back online: Check finds it', await panel.getByText('Update didn’t work').count() === 0);
    await context.close();
  }

  // An app too old to replace itself: the same link opens the download, and nothing restarts.
  {
    const { context, page } = await open(browser, { shell: '0.2.9', capabilities: MAC, newer: FILE });
    await page.locator('[data-update-link="download"]').click();
    await page.waitForFunction(() => window.__sent.some(({ type }) => type === 'openExternal'));
    const sent = await page.evaluate(() => window.__sent);
    check('an older app: the link opens the newer one\'s file', sent.find(({ type }) => type === 'openExternal').url === FILE);
    check('an older app: nothing is applied', !sent.some(({ type }) => type === 'update.apply') && await page.locator('[data-updating]').count() === 0);
    await context.close();
  }
} finally {
  await browser.close();
}
if (failed) process.exitCode = 1;
