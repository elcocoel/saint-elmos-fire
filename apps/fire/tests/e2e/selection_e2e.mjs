import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Selected text shows, in every theme. Driven by test_selection.py on the no-Orca fixture engine (no agent, no tokens).
//   node selection_e2e.mjs <base> [shots folder]
// In Chromium and WebKit (Fire's Mac window is a WKWebView), a mouse drag across a reply in the transcript:
//   - selects its words (window.getSelection) and the selection is seen: most of the pixels under the words change,
//     in every theme the page has (the roster's and the made ones), light and dark;
//   - a made theme whose compiled CSS is older than --text-selection (the shared copy every device boots from, written by
//     an older page) is compiled again at boot, also when the engine's shared settings answer after the themes do (the
//     order that left it stale: the window booted again on the old copy and never compiled it), and the fresh copy goes
//     up to the engine;
//   - with --text-selection unset, the selection is still seen (shell.css falls back to the system colour);
//   - the composer's own selection is seen.
// No console error.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const playwright = require('playwright-core');
const { PNG } = require(path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib/utilsBundle.js'));

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const shots = process.argv[3] ?? null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const HISTORY = 'fx~fixture-history';
const WORDS = 'Old answer 2';
const KEPT = 'fire:made-themes:v1';
const MADE = 'blood-guild'; // a made theme that ships (engine/fire_engine/themes)
const ROSTER = 5; // the built-in themes (packages/tokens/src/layer.ts THEMES); the engine's list holds the made ones

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shared = async (values) => (await fetch(`${base}/api/settings/shared`, values ? {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ values }),
} : undefined)).json();

const g = (id, active, tabs) => ({ id, activeTabId: active, tabOrder: tabs, recentTabIds: [...tabs].reverse() });
const layout = JSON.stringify({ groups: { g1: g('g1', HISTORY, [HISTORY]) }, layout: { type: 'leaf', groupId: 'g1' }, focusedGroupId: 'g1' });

/** Share of the pixels that differ between two PNGs of one clip (any channel by more than 6). */
function changed(a, b) {
  const x = PNG.sync.read(a), y = PNG.sync.read(b);
  if (x.width !== y.width || x.height !== y.height) return 1;
  let n = 0;
  for (let i = 0; i < x.data.length; i += 4) {
    if (Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2])) > 6) n++;
  }
  return n / (x.data.length / 4);
}

const errors = [];
async function open(browser, { holdSettings = 0 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await context.addInitScript((layout) => {
    if (sessionStorage.getItem('selection-e2e')) return;
    sessionStorage.setItem('selection-e2e', '1');
    localStorage.setItem('fire.home', 'fx');
    localStorage.setItem('fire.split-layout.fx', layout);
  }, layout);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // WebKit doesn't know the viewport's interactive-widget key; a context closed while the page's socket dials cuts it.
  const benign = /Viewport argument key "interactive-widget"|WebSocket is closed before the connection is established/;
  page.on('console', (m) => { if (m.type() === 'error' && !benign.test(m.text())) errors.push(m.text()); });
  if (holdSettings) {
    // The engine's shared settings answer after the made themes are compiled (the boot's first read only).
    let held = false;
    await page.route('**/api/settings/shared', async (route) => {
      if (!held && route.request().method() === 'GET') { held = true; await sleep(holdSettings); }
      await route.continue();
    });
  }
  await page.goto(base);
  await page.waitForFunction((words) => {
    const el = [...document.querySelectorAll('.compact-transcript-content p')].find((p) => p.textContent.trim() === words);
    el?.setAttribute('data-selection-probe', '');
    return !!el;
  }, WORDS, { timeout: 30000 });
  await page.waitForTimeout(800);
  return { context, page };
}

/** Drags across the reply's words; what was selected and how much of the words' box the selection changed. */
async function drag(page, shot) {
  const box = await page.evaluate(() => {
    getSelection().removeAllRanges();
    const el = document.querySelector('[data-selection-probe]');
    el.scrollIntoView({ block: 'center' });
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  await page.waitForTimeout(150);
  const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width), height: Math.ceil(box.height) };
  const before = await page.screenshot({ clip });
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, y, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const text = await page.evaluate(() => getSelection().toString().trim());
  const after = await page.screenshot({ clip });
  if (shots && shot) await page.screenshot({ path: path.join(shots, `${shot}.png`) });
  await page.evaluate(() => getSelection().removeAllRanges());
  return { text, seen: changed(before, after) };
}
const shown = (r) => r.text === WORDS && r.seen >= 0.4;
const said = (r) => `selected ${JSON.stringify(r.text)}, ${Math.round(r.seen * 100)}% of the words' box changed`;

try {
  for (const type of [playwright.webkit, playwright.chromium]) {
    const name = type.name();
    const browser = await launchBrowser(type, { headless: true });

    // ── every theme, light and dark ──
    {
      const { context, page } = await open(browser);
      // The page compiles the made themes one at a time after it draws, and puts them all in at once when the last is
      // done: about a second after opening, later than the reply's words. So this waits for every one the engine lists.
      const made = (await (await fetch(`${base}/api/themes`)).json()).themes.map((theme) => theme.id);
      await page.waitForFunction((ids) => {
        const css = document.getElementById('me-made-themes')?.textContent ?? '';
        return ids.every((id) => css.includes(`data-constellation-theme='${id}'`));
      }, made, { timeout: 30000 }).catch(() => {}); // the check below names the ones missing
      const themes = await page.evaluate(() => {
        const ids = new Set();
        const walk = (rules) => { for (const rule of rules) {
          for (const m of (rule.selectorText ?? '').matchAll(/data-constellation-theme=["']([^"']+)["']/g)) ids.add(m[1]);
          if (rule.cssRules) walk(rule.cssRules);
        } };
        for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { /* another origin's */ } }
        return [...ids];
      });
      const missing = made.filter((id) => !themes.includes(id));
      check(`${name}: the page has the roster's themes and every made one`, made.includes(MADE) && !missing.length && themes.length >= made.length + ROSTER,
        missing.length ? `missing ${missing.join(', ')}` : themes.join(', '));
      for (const theme of themes) for (const mode of ['light', 'dark']) {
        await page.evaluate(([theme, mode]) => {
          document.documentElement.setAttribute('data-constellation-theme', theme);
          document.documentElement.setAttribute('data-constellation-mode', mode);
        }, [theme, mode]);
        await page.waitForTimeout(100);
        const token = await page.evaluate(() => getComputedStyle(document.querySelector('[data-selection-probe]')).getPropertyValue('--text-selection').trim());
        const r = await drag(page, `${name}-${theme}-${mode}`);
        check(`${name} ${theme} ${mode}: a drag selects the reply's words and the selection is seen`, shown(r) && token, `${said(r)}; --text-selection ${token || 'unset'}`);
      }

      // ── the token unset: the system colour ──
      await page.evaluate(() => {
        document.documentElement.setAttribute('data-constellation-theme', 'pitch');
        document.documentElement.setAttribute('data-constellation-mode', 'dark');
        document.querySelector('.compact-transcript-content').style.setProperty('--text-selection', 'initial');
      });
      const r = await drag(page, `${name}-no-token`);
      check(`${name}: with --text-selection unset, the selection is still seen`, shown(r), said(r));

      // ── the composer ──
      const composer = page.locator('textarea.se-composer-textarea').first();
      await composer.click();
      await page.keyboard.type('select these words', { delay: 5 });
      const field = await composer.boundingBox();
      const clip = { x: Math.floor(field.x), y: Math.floor(field.y), width: Math.ceil(field.width), height: Math.ceil(field.height) };
      const before = await page.screenshot({ clip });
      await composer.evaluate((el) => el.setSelectionRange(0, el.value.length));
      await page.waitForTimeout(150);
      const after = await page.screenshot({ clip });
      const picked = await composer.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
      check(`${name}: the composer's selection is seen`, picked === 'select these words' && changed(before, after) > 0.005,
        `${JSON.stringify(picked)}, ${(changed(before, after) * 100).toFixed(1)}% of the field changed`);
      await composer.fill('');
      await context.close();
    }

    // ── a made theme's shared copy compiled before --text-selection, the settings answering late ──
    {
      // This page's own copy of the chosen made theme, as an older page wrote it: no --text-selection.
      await shared({ 'constellation.appearance.themeId': MADE });
      const { context: fresh, page: first } = await open(browser);
      await first.waitForFunction(([key, id]) => localStorage.getItem(key)?.includes(id), [KEPT, MADE]);
      const current = await first.evaluate((key) => localStorage.getItem(key), KEPT);
      await fresh.close();
      const old = JSON.stringify(JSON.parse(current).map((kept) => ({ ...kept, css: kept.css.replace(/\s*--text-selection(-rgb)?:[^;]*;/g, '') })));
      check(`${name}: an old copy of the made themes, without the token`, current.includes('--text-selection') && !old.includes('--text-selection'));
      const put = await shared({ [KEPT]: old, 'constellation.appearance.themeId': MADE, 'constellation.appearance.mode': 'dark' });
      check(`${name}: the engine shares the old copy`, put.ok, JSON.stringify(put).slice(0, 200));

      const { context, page } = await open(browser, { holdSettings: 700 });
      await page.waitForTimeout(1500);
      const state = await page.evaluate((key) => ({
        theme: document.documentElement.getAttribute('data-constellation-theme'),
        token: getComputedStyle(document.querySelector('[data-selection-probe]')).getPropertyValue('--text-selection').trim(),
        kept: (localStorage.getItem(key) ?? '').includes('--text-selection'),
      }), KEPT);
      check(`${name}: booted on the old copy, the page compiles the made theme again: it has --text-selection`,
        state.theme === MADE && state.token && state.kept, JSON.stringify(state));
      const r = await drag(page, `${name}-old-copy`);
      check(`${name}: and its selection is seen`, shown(r), said(r));
      let healed = false;
      for (let i = 0; i < 30 && !healed; i++) {
        healed = ((await shared()).values?.[KEPT] ?? '').includes('--text-selection');
        if (!healed) await sleep(200);
      }
      check(`${name}: the fresh copy goes up to the engine, for every device`, healed);
      await context.close();
    }
    await browser.close();
  }
} catch (error) {
  check('the run finished', false, error.stack ?? String(error));
}
check('no console error', errors.length === 0, errors.slice(0, 5).join(' | '));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
