// One settings standard, seen: every page of Fire's Settings, each app's and a bot's, wide and on a phone, in a made-up
// world. Rows, cards, titles and controls of one kind look the same on every page, and no page is wider than its place.
// First, in Chromium and in WebKit: a setting's own window (an SSH host, the development folders) opens as high as what it
// holds, on a phone, with its keyboard up, on a tablet and on a laptop. Pictures of those in .gate/settings-windows/.
//   node apps/fire/tests/e2e/settings_standard_e2e.mjs [chromium|webkit]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as playwright from 'playwright-core';
import { createServer } from 'vite';
import { launchTestBrowser } from './test_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const server = await createServer({ root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'error',
  cacheDir: path.resolve(root, '../../node_modules/.vite-settings-standard'), server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const html = await server.transformIndexHtml('/settings-standard', '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>'
  + '<script type="module" src="/tests/e2e/settings_standard_fixture.tsx"></script></body></html>');
const base = new URL('settings-standard', server.resolvedUrls.local[0]).href;
const browser = await launchTestBrowser(playwright[process.argv[2] ?? 'chromium'], { headless: true });
const BOT_PAGES = ['root', 'agent', 'permissions', 'soul', 'memory', 'tools', 'skills', 'sharing'];

/** How each kind of part on this page looks, and what is wider than its place. */
const look = () => {
  const seen = el => el.checkVisibility?.({ visibilityProperty: true }) !== false && el.getClientRects().length > 0;
  const css = (el, ...names) => { const style = getComputedStyle(el); return names.map(name => style.getPropertyValue(name)).join(' '); };
  const kinds = {
    'row name': ['.fm-settings-root .fr-row-name', el => css(el, 'font-size', 'font-weight', 'font-family')],
    'row help': ['.fm-settings-root .fr-row-detail', el => css(el, 'font-size', 'font-weight', 'color')],
    'group title': ['.fm-settings-page-group > .fm-settings-page-head > h2', el => css(el, 'font-size', 'font-weight', 'color')],
    'card': ['.fm-settings-page-card', el => css(el, 'border-top-left-radius', 'border-top-width', 'border-top-color')],
    'switch': ['.fm-settings-root [role=switch]:not([data-readonly])', el => { const box = el.getBoundingClientRect(); return `${Math.round(box.width)}x${Math.round(box.height)}`; }],
    'button': ['.fm-settings-button:not([data-tone], .fm-settings-icon-button)', el => css(el, 'font-size', 'border-top-left-radius', 'min-block-size')],
  };
  const looks = Object.fromEntries(Object.entries(kinds).map(([kind, [selector, read]]) =>
    [kind, [...new Set([...document.querySelectorAll(selector)].filter(seen).map(read))]]));
  const wide = [...document.querySelectorAll('.fm-settings-page-content')].filter(seen).filter(el => el.scrollWidth > el.clientWidth + 1)
    .map(el => `${el.scrollWidth} in ${el.clientWidth}`);
  return { looks, wide, rows: document.querySelectorAll('.fm-settings-root .fr-row').length };
};

/** A setting's own window: whole on the screen, and its title, its × and its first field whole in it. */
async function windows(engine) {
  const shots = path.resolve(root, '../../.gate/settings-windows'), wrong = [];
  fs.mkdirSync(shots, { recursive: true });
  const browser = await launchTestBrowser(engine, { headless: true });
  try {
    for (const mode of ['light', 'dark']) for (const [width, height] of [[390, 844], [1024, 1366], [1280, 800]]) {
      const phone = width === 390;
      const context = await browser.newContext({ colorScheme: mode, reducedMotion: 'reduce', viewport: { width, height }, hasTouch: phone });
      await context.addInitScript(([mode, phone]) => {
        localStorage.setItem('constellation.appearance.mode', mode);
        if (phone) document.addEventListener('DOMContentLoaded', () => document.documentElement.setAttribute('data-phone', ''));
      }, [mode, phone]);
      await context.route('**/settings-standard', route => route.fulfill({ contentType: 'text/html', body: html }));
      const page = await context.newPage();
      await page.goto(base + '#fire');
      const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
      await panel.waitFor({ timeout: 60000 });
      await panel.getByRole('button', { name: 'Settings for', exact: true }).click();
      await page.getByRole('menuitemradio', { name: /^Orca/ }).click();
      for (const [section, press, title] of [['SSH Hosts', 'Edit Build machine', 'Edit SSH host'], ['SSH Hosts', 'View Alias', 'SSH host'], ['Plugins', 'Manage folders', 'Development folders']]) {
        if (phone) {
          await panel.getByRole('button', { name: 'Page', exact: true }).click();
          await page.getByRole('menuitemradio', { name: section, exact: true }).click();
        } else await panel.getByRole('navigation', { name: 'Orca Settings', exact: true }).getByRole('button', { name: section, exact: true }).click();
        await panel.getByRole('button', { name: press, exact: true }).click();
        const dialog = page.getByRole('dialog', { name: title, exact: true });
        await dialog.waitFor({ state: 'attached' });
        for (const tall of phone ? [height, 500] : [height]) {
          await page.setViewportSize({ width, height: tall });
          const tag = `${title} in ${engine.name()}, ${mode}, ${width}x${tall}`;
          const frame = await dialog.boundingBox();
          const within = (box, x, y, wide, high) => box && box.height > 0 && box.x >= x - 1 && box.y >= y - 1 && box.x + box.width <= x + wide + 1 && box.y + box.height <= y + high + 1;
          if (!within(frame, 0, 0, width, tall)) wrong.push(`${tag}: not on the screen`);
          for (const part of [dialog.getByRole('heading', { name: title, exact: true }), dialog.getByRole('button', { name: 'Close', exact: true }).first(), dialog.locator('input').first()]) {
            if (!within(await part.boundingBox(), frame.x, frame.y, frame.width, frame.height)) wrong.push(`${tag}: ${part} is cut off, the window is ${Math.round(frame.width)}x${Math.round(frame.height)}`);
          }
          await page.screenshot({ path: path.join(shots, `${tag.replace(/\W+/g, '-')}.png`) });
        }
        await page.setViewportSize({ width, height });
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
      }
      await context.close();
    }
  } finally { await browser.kill(); }
  assert.deepEqual(wrong, []);
  console.log(`${engine.name()}: every window of a setting's own is whole`);
}

try {
  for (const engine of [playwright.chromium, playwright.webkit]) await windows(engine);
  for (const phone of [false, true]) {
    const context = await browser.newContext({ colorScheme: 'light', locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce',
      viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, ...(phone ? { hasTouch: true } : {}) });
    if (phone) await context.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.documentElement.setAttribute('data-phone', '')));
    await context.route('**/settings-standard', route => route.fulfill({ contentType: 'text/html', body: html }));
    const errors = [], first = {}, rows = {};
    const visit = async hash => {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(`${hash}: ${error.message}`));
      await page.goto(base + hash);
      return page;
    };
    const check = async (page, name) => {
      await page.waitForTimeout(150);
      await page.evaluate(() => document.querySelectorAll('.fm-settings-root details:not([open])').forEach(fold => { fold.open = true; }));
      await page.waitForTimeout(100);
      const found = await page.evaluate(look);
      rows[name] = found.rows;
      assert.deepEqual(found.wide, [], `${name}${phone ? ' on a phone' : ''}: nothing is wider than the page`);
      for (const [kind, all] of Object.entries(found.looks)) for (const one of all) {
        first[kind] ??= { one, name };
        assert.equal(one, first[kind].one, `${name}${phone ? ' on a phone' : ''}: a ${kind} looks as on ${first[kind].name}`);
      }
    };

    const page = await visit('#fire');
    const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
    const choose = async (picker, name) => {
      await panel.getByRole('button', { name: picker, exact: true }).click();
      await page.getByRole('menuitemradio', { name, exact: true }).click();
    };
    const choices = async picker => {
      await panel.getByRole('button', { name: picker, exact: true }).click();
      const names = await page.getByRole('menuitemradio').allTextContents();
      await page.keyboard.press('Escape');
      return names;
    };
    await panel.waitFor({ timeout: 60000 });
    const owners = await choices('Settings for');
    assert.ok(owners.length > 7, `Fire and every app: ${owners.join(', ')}`);
    for (const owner of owners) {
      await choose('Settings for', owner);
      const list = panel.getByRole('navigation', { name: owner === 'Fire Settings' ? 'Fire sections' : owner, exact: true });
      const pages = phone ? await choices('Page') : await list.getByRole('button').allTextContents();
      assert.ok(pages.length, `${owner} has pages`);
      for (const name of pages) {
        if (phone) await choose('Page', name); else await list.getByRole('button', { name, exact: true }).click();
        await check(page, `${owner}, ${name}`);
      }
    }
    await page.close();

    for (const name of BOT_PAGES) {
      const bot = await visit('#bot/' + name);
      await bot.locator('[data-bot-settings]').waitFor({ timeout: 60000 });
      // the bot's panel is as narrow as a phone's page: its controls are measured with the phone's
      if (phone) await check(bot, `Bot, ${name}`);
      await bot.close();
    }
    assert.deepEqual([...new Set(errors)], []);
    assert.deepEqual(Object.keys(first).sort(), ['button', 'card', 'group title', 'row help', 'row name', 'switch'], 'every kind was on some page');
    const total = Object.values(rows).reduce((sum, count) => sum + count, 0);
    console.log(`${phone ? 'Phone' : 'Wide'}: ${Object.keys(rows).length} pages, ${total} rows, one look for each kind`);
    await context.close();
  }
} finally {
  await browser.kill();
  await server.close();
}
