import { launchBrowser } from '../../../../tools/test-browser.mjs';
// The chosen theme is kept, however many made themes there are. Driven by test_theme_choice.py on the no-Orca fixture
// engine (no agent, no tokens).
//   node theme_choice_e2e.mjs <base> <the Fire folder's themes/> <the engine's fire_settings.json>
// The launch screen, in Chromium and WebKit: every theme in Settings' list is clicked, in dark and light, with one of
// the person's own among them. From the moment the settings file has the choice, fire-splash/launch.js gives it the
// colours the page shows; a choice saved without its copy has it again after one start of the page.
// With 40 and then 100 made themes' files in the folder, in Chromium and WebKit:
//   - a made theme chosen in the window is there after a reload, from the first frame, while the engine's themes are
//     still on their way, and no other theme shows in between;
//   - the engine's shared settings hold the choice, and a compiled copy of that one theme only;
//   - another window and a phone follow the choice, whichever of them makes it;
//   - a theme chosen before this (the whole list in the shared settings, or the list refused and only the id there)
//     stays chosen;
//   - a chosen theme whose file goes falls back to the default.
// No console error and no refused request.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileMadeTheme } from '../../../../packages/tokens/src/made-themes.ts';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const playwright = require('playwright-core');

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const folder = process.argv[3];
const settingsFile = process.argv[4];
const THEME = 'constellation.appearance.themeId';
const MODE = 'constellation.appearance.mode';
const KEPT = 'fire:made-themes:v1';
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(predicate, timeoutMs = 10_000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(100)) {
    const value = await predicate();
    if (value) return value;
  }
  return null;
}
const post = async (route, body) => (await fetch(`${base}${route}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body),
})).json();
const shared = async () => (await (await fetch(`${base}/api/settings/shared`)).json()).values;
const keptIds = (values) => JSON.parse(values[KEPT] ?? '[]').map((kept) => kept.entry.id);

// ── made-up themes: each with its own background, so what is painted says which theme it is ──
const id = (n) => `made-up-${n}`;
const ground = (n) => `#${[16 + (n % 10) * 2, 8 + Math.floor(n / 10) * 2, 24].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
const file = (n) => ({ id: id(n), name: `Made up ${n}`, base: 'pitch', modes: { dark: { core: { background: ground(n) } } } });
const write = (n) => fs.writeFileSync(path.join(folder, `${id(n)}.json`), JSON.stringify(file(n)));
const compiled = (count) => Array.from({ length: count }, (_, n) => {
  const { entry, css } = compileMadeTheme(file(n));
  return { entry, css };
});

// ── the launch screen, from the engine's settings file as the shells read it ──
const splash = (name) => fs.readFileSync(new URL(`../../../mac/Resources/fire-splash/${name}`, import.meta.url), 'utf8');
const fireLaunch = new Function(`${splash('launch.js')}; return fireLaunch;`)();
const saved = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8')).values;
/** With the system in the other mode, so a saved mode that isn't read shows. */
const launch = (mode) => JSON.stringify(fireLaunch(fs.readFileSync(settingsFile, 'utf8'), splash('themes.json'), '[]', mode !== 'dark').colours);
const pageColours = (page) => page.evaluate(() => {
  const style = getComputedStyle(document.documentElement);
  const colour = (token) => style.getPropertyValue(`--${token}`).trim();
  return JSON.stringify({ background: colour('background'), text: colour('text-primary'), status: colour('text-secondary'), accent: colour('accent') });
});

const problems = [];
/** A window or a phone with its own browser storage, opened with `stored` in it. */
async function device(browser, viewport = DESKTOP, stored = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  await context.addInitScript((stored) => {
    if (!location.protocol.startsWith('http')) return;
    if (!sessionStorage.getItem('theme-choice-e2e')) {
      sessionStorage.setItem('theme-choice-e2e', '1');
      for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
    }
    // Every theme a frame was drawn in, with the background it had, from the window's boot on (index.html says
    // "system" until then; every device here is in dark).
    window.__drawn = [];
    const frame = () => {
      const root = document.documentElement;
      const theme = root?.getAttribute('data-constellation-theme');
      const booted = theme && root.getAttribute('data-constellation-mode') !== 'system';
      const seen = booted && `${theme} ${getComputedStyle(root).getPropertyValue('--background').trim()}`;
      if (seen && window.__drawn.at(-1) !== seen) window.__drawn.push(seen);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, stored);
  const page = await context.newPage();
  // WebKit reports a fetch that a reload cuts short as "… due to access control checks"; that is no refusal.
  const webkit = browser.browserType().name() === 'webkit';
  const cutShort = (text) => webkit && /due to access control checks/.test(text);
  page.on('pageerror', (e) => { if (!cutShort(e.message)) problems.push(e.message); });
  // WebKit doesn't know the viewport's interactive-widget key; a context closed while the page's socket dials cuts it.
  const benign = /Viewport argument key "interactive-widget"|WebSocket is closed before the connection is established/;
  page.on('console', (m) => { if (m.type() === 'error' && !benign.test(m.text()) && !cutShort(m.text())) problems.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
  return { context, page };
}
const drawn = (page) => page.evaluate(() => window.__drawn);
const shows = (page, n) => until(async () => (await drawn(page)).at(-1) === `${id(n)} ${ground(n)}`);
const listed = (page, n) => page.waitForFunction((theme) =>
  document.getElementById('me-made-themes')?.textContent.includes(`'${theme}'`), id(n), { timeout: 30_000 });
/** The newest window of the door makes the choice, as an agent's call or the theme menu does. */
const choose = (n) => until(async () => (await post('/api/surface', {
  operation: 'invoke', action: 'appearance.setTheme', arguments: { theme: id(n) } })).ok);

/** The page loads again with the engine's themes held back: what it drew before they came, and after. */
async function reload(page) {
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route('**/api/themes', async (route) => { await held; await route.continue(); });
  await page.reload({ waitUntil: 'load' });
  await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 30_000 });
  await sleep(500);
  const early = await drawn(page);
  release();
  await listed(page, 0);
  await sleep(500);
  await page.unroute('**/api/themes');
  return { early, late: await drawn(page) };
}

async function everyThemeAtLaunch(browser, name) {
  write(0); // the person's own
  await post('/api/settings/shared', { values: { [THEME]: id(0), [MODE]: 'light' } }); // so every click below is a change
  const { themes, roster } = await (await fetch(`${base}/api/themes`)).json();
  const { context, page } = await device(browser);
  await page.goto(base);
  await listed(page, 0);
  await page.locator('[data-command="app.settings"]').click();
  await page.getByRole('navigation', { name: 'Fire sections', exact: true }).getByRole('button', { name: 'Appearance', exact: true }).click();
  const tiles = page.locator('.fm-settings-root [data-theme-choice]');
  await until(async () => await tiles.count() === themes.length + roster.length);
  const ids = await tiles.evaluateAll((all) => all.map((tile) => tile.dataset.themeChoice));
  check(`${name}: the list has every theme, the person's own too`, ids.length === themes.length + roster.length && ids.includes(id(0)), `${ids.length}`);
  const wrong = [];
  let slowest = 0;
  for (const mode of ['dark', 'light']) {
    await page.getByRole('radiogroup', { name: 'Light or dark', exact: true }).getByRole('radio', { name: mode === 'dark' ? 'Dark' : 'Light', exact: true }).click();
    for (const theme of [...ids.filter((theme) => theme !== id(0)), id(0)]) {
      await page.locator(`.fm-settings-root [data-theme-choice="${theme}"]`).click();
      const clicked = Date.now();
      let values;
      while ((values = saved())[THEME] !== theme && Date.now() < clicked + 10_000) await sleep(5);
      slowest = Math.max(slowest, Date.now() - clicked);
      const [atLaunch, shown] = [launch(mode), await pageColours(page)]; // at once: the copy comes with the choice
      if (values[THEME] !== theme || values[MODE] !== mode || atLaunch !== shown) wrong.push(`${theme} ${mode}: ${atLaunch}, the page ${shown}`);
    }
  }
  check(`${name}: the launch screen has the page's colours, ${ids.length} themes in dark and light`, ids.length > 1 && !wrong.length,
    wrong.slice(0, 3).join(' | ') || `saved within ${slowest} ms of the click`);
  await context.close();

  await post('/api/settings/shared', { values: { [THEME]: id(0), [MODE]: 'dark', [KEPT]: null } });
  const before = launch('dark');
  const next = await device(browser);
  await next.page.goto(base);
  const back = await until(() => keptIds(saved()).join() === id(0));
  check(`${name}: a choice saved without its copy has it after one start of the page`,
    back && before !== launch('dark') && launch('dark') === await pageColours(next.page), launch('dark'));
  await next.context.close();
}

try {
  fs.mkdirSync(folder, { recursive: true });
  for (const type of [playwright.chromium, playwright.webkit]) {
    const browser = await launchBrowser(type, { headless: true });
    await everyThemeAtLaunch(browser, type.name());
    for (const count of [40, 100]) {
      const at = `${type.name()}, ${count} themes`;
      for (const name of fs.readdirSync(folder)) if (name.startsWith('made-up-')) fs.unlinkSync(path.join(folder, name));
      for (let n = 0; n < count; n += 1) write(n);
      await post('/api/settings/shared', { values: { [THEME]: 'pitch', [MODE]: 'dark', [KEPT]: null } });
      const last = count - 1;
      const only = (n) => [`${id(n)} ${ground(n)}`];
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

      // ── chosen, then a reload ──
      const window1 = await device(browser);
      await window1.page.goto(base);
      await listed(window1.page, last);
      check(`${at}: the window is in the theme chosen`, await choose(last) && await shows(window1.page, last));
      for (const time of ['a reload', 'a second reload']) {
        const { early, late } = await reload(window1.page);
        check(`${at}: after ${time} it is drawn before the engine's themes come`, same(early, only(last)), early.join(' → '));
        check(`${at}: and no other theme shows`, same(late, only(last)), late.join(' → '));
      }
      const values = await until(async () => { const v = await shared(); return keptIds(v).join() === id(last) && v; }) ?? await shared();
      check(`${at}: the engine keeps the choice and that theme's copy only`, values[THEME] === id(last) && keptIds(values).join() === id(last),
        `${values[THEME]}; copies: ${keptIds(values).length}`);

      // ── a phone, and the window, each following the other ──
      const phone = await device(browser, PHONE);
      await phone.page.goto(base);
      check(`${at}: a new phone opens in it`, await shows(phone.page, last), (await drawn(phone.page)).join(' → '));
      await listed(phone.page, 0);
      check(`${at}: the window follows a choice made on the phone`, await choose(1) && await shows(phone.page, 1) && await shows(window1.page, 1));
      await window1.page.reload(); // the newest window again
      await listed(window1.page, 0);
      check(`${at}: the phone follows a choice made in the window`, await choose(2) && await shows(window1.page, 2) && await shows(phone.page, 2));
      const both = await reload(phone.page);
      check(`${at}: and the phone keeps it on a reload`, same(both.late, only(2)), both.late.join(' → '));
      await phone.context.close();

      // ── the file goes ──
      fs.unlinkSync(path.join(folder, `${id(2)}.json`));
      const fellBack = await until(async () => (await drawn(window1.page)).at(-1)?.startsWith('pitch '));
      await window1.page.reload();
      await listed(window1.page, 0);
      await sleep(500);
      const after = await drawn(window1.page);
      check(`${at}: a chosen theme whose file is gone gives way to the default`, fellBack && after.length === 1 && after[0].startsWith('pitch '), after.join(' → '));
      await window1.context.close();
      write(2);

      // The file goes while no window is open: the copy draws first, then the default takes its place.
      const [copy] = compiled(3).slice(2);
      await post('/api/settings/shared', { values: { [THEME]: id(2), [KEPT]: JSON.stringify([copy]) } });
      fs.unlinkSync(path.join(folder, `${id(2)}.json`));
      const gone = await device(browser, DESKTOP, { [THEME]: id(2), [MODE]: 'dark', [KEPT]: JSON.stringify([copy]) });
      await gone.page.goto(base);
      check(`${at}: also when it went while Fire was closed`,
        await until(async () => (await drawn(gone.page)).at(-1)?.startsWith('pitch ') && (await shared())[THEME] === 'pitch'), (await drawn(gone.page)).join(' → '));
      await gone.context.close();
      write(2);

      // ── chosen before this: the whole list in the settings (as many as went in), or none of it and only the id ──
      const whole = compiled(count);
      const fits = JSON.stringify(whole.slice(0, 5)); // a compiled theme is some 33 KB, a setting 256 at most
      for (const [was, theme, engine] of [['the whole list kept', 3, fits], ['the list refused', last, null], ['an older list kept', last, fits]]) {
        const before = await post('/api/settings/shared', { values: { [THEME]: id(theme), [KEPT]: engine } });
        if (!before.ok) throw new Error(`the settings refused the start: ${before.message}`);
        const old = await device(browser, DESKTOP, { [THEME]: id(theme), [MODE]: 'dark', [KEPT]: JSON.stringify(whole) });
        await old.page.goto(base);
        await listed(old.page, last);
        await sleep(700);
        const seen = await drawn(old.page);
        const now = await until(async () => { const v = await shared(); return keptIds(v).join() === id(theme) && v; }) ?? await shared();
        check(`${at}: chosen before the update, ${was}: it stays, and only its copy is kept`,
          same(seen, only(theme)) && now[THEME] === id(theme) && keptIds(now).join() === id(theme), `${seen.join(' → ')}; copies: ${keptIds(now).length}`);
        await old.context.close();
      }
    }
    await browser.close();
  }
} catch (error) {
  check('the run finished', false, error.stack ?? String(error));
}
check('no console error, no refused request', problems.length === 0, [...new Set(problems)].slice(0, 5).join(' | '));
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
