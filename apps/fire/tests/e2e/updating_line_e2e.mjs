// "Updating, back in a moment": the window while Fire restarts or reloads into an update. Fire's page on the no-Orca
// test engine, with a stand-in for the app's side (window.fireShell) that has a release staged. Driven by
// test_updating_line.py.
//   node updating_line_e2e.mjs <base>
// In Chromium and WebKit, light and dark: before the click no line; the rail's update link pressed, the app's apply
// never answers (the app is restarting): one line, in the window's centre, over everything, in Fire's tokens, with a
// screenshot each (.gate/updating-line/). What the Windows app keeps of it for the install (updating-screen.cjs), opened
// alone with no engine, is the same picture, pixel for pixel, also in a small window. Then an apply that fails: the line goes and the link says what went wrong.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium, webkit } = require('playwright-core');
const { copyScreen } = require('./apps/desktop/updating-screen.cjs');

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const shots = path.join(repo, '.gate/updating-line');
fs.mkdirSync(shots, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// The app's side: a payload release staged; `update.apply` hangs (the app quits and restarts) or fails.
function fakeShell(applyFails) {
  window.__sent = [];
  window.fireShell = {
    version: 1,
    capabilities: ['update.status', 'update.install', 'update.apply', 'voice.state'],
    send: async (message) => {
      window.__sent.push(message.type);
      if (message.type === 'update.status' || message.type === 'update.install') return { available: false, restart: true };
      if (message.type === 'update.apply') {
        if (applyFails) throw new Error('The staged release is missing.');
        return new Promise(() => {});
      }
      return true;
    },
  };
}

async function open(browser, mode, applyFails) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: mode, reducedMotion: 'reduce' });
  await context.addInitScript((mode) => localStorage.setItem('constellation.appearance.mode', mode), mode);
  await context.addInitScript(fakeShell, applyFails);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const handoffs = [];
  // The hand-off is the engine's; a stand-in answers it here so the test engine keeps running as it was.
  // The mode is a setting the engine shares between devices: answered here, so each run has its own and the engine none.
  await page.route('**/api/settings/shared**', (route) => route.fulfill({ json: { ok: true, revision: 1,
    values: { 'constellation.appearance.mode': mode } } }));
  await page.route('**/api/update/handoff', (route) => { handoffs.push(route.request().postData()); return route.fulfill({ json: { ok: true } }); });
  await page.goto(base);
  await page.locator('[data-update-link]').waitFor({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  return { context, page, errors, handoffs };
}

const engines = [['chromium', chromium], ['webkit', webkit]];
for (const [name, type] of engines) {
  const browser = await launchBrowser(type, { headless: true });
  try {
    for (const mode of ['light', 'dark']) {
      const tag = `${name} ${mode}`;
      const { context, page, errors, handoffs } = await open(browser, mode, false);
      check(`${tag}: the page is in ${mode}`, await page.evaluate(() => document.documentElement.dataset.constellationMode) === mode);
      check(`${tag}: no line before the click`, await page.locator('[data-updating]').count() === 0);
      await page.locator('[data-update-link]').click();
      const line = page.locator('[data-updating]');
      await line.waitFor({ timeout: 10_000 });
      await page.waitForFunction(() => window.__sent.includes('update.apply'), null, { timeout: 10_000 });
      const seen = await page.evaluate(() => {
        const layer = document.querySelector('[data-updating]');
        const text = layer.querySelector('p');
        const box = text.getBoundingClientRect();
        const style = getComputedStyle(layer);
        const probe = document.createElement('span');
        probe.style.color = 'var(--text-secondary)';
        probe.style.background = 'var(--background)';
        document.body.append(probe);
        const tokens = getComputedStyle(probe);
        const want = { color: tokens.color, background: tokens.backgroundColor };
        probe.remove();
        const middle = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        const corner = document.elementFromPoint(4, 4);
        return {
          words: layer.textContent, role: layer.getAttribute('role'), parent: layer.parentElement === document.body,
          centre: [box.left + box.width / 2 - innerWidth / 2, box.top + box.height / 2 - innerHeight / 2],
          covers: layer.contains(middle) && layer.contains(corner),
          color: getComputedStyle(text).color, background: style.backgroundColor, want,
          sent: [...window.__sent],
        };
      });
      check(`${tag}: one plain line`, seen.words === 'Updating, back in a moment' && seen.role === 'status', JSON.stringify(seen.words));
      check(`${tag}: in the window's centre`, Math.abs(seen.centre[0]) <= 1 && Math.abs(seen.centre[1]) <= 1, JSON.stringify(seen.centre));
      check(`${tag}: over the whole window`, seen.covers && seen.parent);
      check(`${tag}: Fire's tokens`, seen.color === seen.want.color && seen.background === seen.want.background,
        `${seen.color} on ${seen.background}`);
      check(`${tag}: the hand-off, then the app's apply`, handoffs.length === 1 && seen.sent.at(-1) === 'update.apply',
        `${handoffs} ${seen.sent}`);
      await page.screenshot({ path: path.join(shots, `${name}-${mode}.png`) });
      if (name === 'chromium') {  // what that app is made of
        const kept = await page.evaluate(`(${copyScreen})()`);
        const file = path.join(shots, `${name}-${mode}-kept.html`);
        fs.writeFileSync(file, kept ?? '');
        const alone = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: mode, offline: true });
        const window_ = await alone.newPage();
        await window_.goto(pathToFileURL(file).href);
        await window_.evaluate(() => document.fonts.ready);
        check(`${tag}: the window during a Windows install has its title and words`, await window_.title() === await page.title()
          && await window_.locator('p').textContent() === seen.words);
        for (const [size, viewport] of [['wide', { width: 1280, height: 800 }], ['small', { width: 480, height: 360 }]]) {
          await page.setViewportSize(viewport);
          await window_.setViewportSize(viewport);
          const [shown, same] = [await page.screenshot(), await window_.screenshot({ path: path.join(shots, `${name}-${mode}-kept-${size}.png`) })];
          check(`${tag}: and is the same picture, ${size}`, shown.equals(same));
        }
        await alone.close();
      }
      check(`${tag}: no page error`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
    const { context, page } = await open(browser, 'light', true);
    await page.locator('[data-update-link]').click();
    const failed = page.locator('[data-update-link][aria-label="The staged release is missing."]');
    await failed.waitFor({ timeout: 10_000 });
    check(`${name}: a failed apply gives way to the error`, await page.locator('[data-updating]').count() === 0);
    await context.close();
  } finally {
    await browser.close();
  }
}

const failures = results.filter((ok) => !ok).length;
console.log(`${results.length - failures}/${results.length} passed; screenshots in ${shots}`);
process.exit(failures ? 1 : 0);
