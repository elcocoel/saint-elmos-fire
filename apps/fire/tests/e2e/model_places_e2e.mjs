// The model picker is one component: in every place that chooses a model it computes to the message box's look (font, sizes,
// gaps, colours), light and dark, wide and 390, and what is chosen there lands. Headless, in a made-up world.
// The new automation's window, first, in Chromium and WebKit: whole on a phone, with its keyboard up, a tablet and a laptop.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { createServer } from 'vite';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TRIGGER = '.fm-model-trigger';
const PLACES = {
  message: TRIGGER, newchat: TRIGGER, handoff: TRIGGER, newbot: '[data-new-bot-agent]', recipe: '.fm-agent-default > button', bot: TRIGGER, automation: TRIGGER,
  'app/claude-code/settings': TRIGGER, 'app/copilot/settings': TRIGGER, 'app/codex/settings': TRIGGER, 'app/opencode/settings': TRIGGER, 'app/pi/models': TRIGGER, custom: TRIGGER,
};
const PARTS = { trigger: TRIGGER, search: '.fm-model-search', list: '.fm-model-list', row: '.fm-model-row:not([data-current])', chosen: '.fm-model-row[data-current]',
  name: '.fm-model-row:not([data-current]) .fm-model-item', chosenName: '.fm-model-row[data-current] .fm-model-item', fact: '.fm-model-option', level: '.fm-model-option select' };
const LOOK = ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-transform', 'color', 'background-color', 'padding', 'border-radius', 'gap'];
const looks = ([parts, look]) => Object.fromEntries(Object.entries(parts).map(([part, selector]) => {
  const node = [...document.querySelectorAll(selector)].find(found => found.getClientRects().length);
  return [part, node && Object.fromEntries(look.map(property => [property, getComputedStyle(node).getPropertyValue(property)]))];
}));

const server = await createServer({ root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const html = await server.transformIndexHtml('/places', '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/e2e/model_places_fixture.tsx"></script></body></html>');
const address = new URL('places', server.resolvedUrls.local[0]).href;
for (const engine of [chromium, webkit]) {
  const drawn = await launchBrowser(engine, { headless: true });
  try {
    for (const [width, height] of [[390, 844], [390, 500], [1024, 1366], [1280, 800]]) {
      const page = await drawn.newPage({ viewport: { width, height }, reducedMotion: 'reduce', locale: 'en-US' });
      await page.route('**/places', route => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(`${address}#automation`);
      const dialog = page.getByRole('dialog', { name: 'New automation', exact: true });
      await dialog.waitFor({ state: 'attached', timeout: 60_000 });
      const [frame, head, foot] = await Promise.all([dialog, dialog.getByRole('heading', { name: 'New automation', exact: true }), dialog.locator('.fm-list-form-actions')].map(part => part.boundingBox()));
      const at = `New automation in ${engine.name()}, ${width}x${height}: the window is ${Math.round(frame.width)}x${Math.round(frame.height)}`;
      assert.ok(frame.y >= 0 && frame.y + frame.height <= height, `${at}, not on the screen`);
      assert.ok(head.y >= frame.y && foot.height > 0 && foot.y > head.y && foot.y + foot.height <= frame.y + frame.height + 1, `${at}, and its title or buttons are out of it`);
      await page.close();
    }
  } finally { await drawn.close(); }
}
const browser = await launchBrowser(chromium, { headless: true });
try {
  for (const colorScheme of ['light', 'dark']) for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce', locale: 'en-US' });
    await context.route('**/places', route => route.fulfill({ contentType: 'text/html', body: html }));
    let standard;
    for (const [place, opener] of Object.entries(PLACES)) {
      const at = `${place}, ${colorScheme}, ${width}`, page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${address}#${place}`);
      await page.locator(opener).first().click({ timeout: 30_000 });
      await page.locator('.fm-model-row[data-current]').first().waitFor();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      const seen = await page.evaluate(looks, [PARTS, LOOK]);
      standard ??= seen;
      for (const part of Object.keys(PARTS)) {
        if (!seen[part]) { assert.ok(['trigger', 'fact', 'level'].includes(part), `${at}: no ${part}`); continue; }
        assert.deepEqual(seen[part], standard[part], `${at}: the ${part} is not the message box's`);
      }
      if (seen.trigger && place !== 'message') {
        await page.locator('.fm-model-item:has-text("Birch 4")').first().click();
        await page.locator('.fm-model-row[data-current] .fm-model-item:has-text("Birch 4")').first().waitFor({ timeout: 5_000 }).catch(() => { throw new Error(`${at}: Birch 4 was not chosen`); });
      }
      if (place === 'custom') { // Orca also takes a name it doesn't list
        const search = page.locator('.fm-model-search input');
        await search.fill('birch');
        assert.equal(await page.locator('.fm-model-item').count(), 2, `${at}: a match, and the name as typed`);
        await search.press('Enter');
        assert.equal(await search.inputValue(), 'birch', `${at}: Enter takes no half name while a model matches`);
        await search.fill('my-model-7');
        await page.locator('.fm-model-item:has-text("Use my-model-7")').waitFor();
        await search.press('Enter');
        await page.locator('.fm-model-row[data-current] .fm-model-item[title="my-model-7"]').waitFor({ timeout: 5_000 });
        assert.match(await page.locator(TRIGGER).textContent(), /my-model-7/, at);
      }
      if (place === 'newbot') {
        const inside = selector => page.locator(selector).evaluate(node => { const { left, right } = node.getBoundingClientRect(); return left >= 0 && right <= innerWidth; });
        assert.ok(await inside('.fm-new-bot'), `${at}: the window stands in the screen`);
        assert.ok(await inside('[data-new-bot-agent-menu]'), `${at}: its agent menu too`);
        await page.locator('[data-new-bot-agent]').click();
        await page.locator('[data-new-bot-picture]').click();
        assert.ok(await inside('[data-new-bot-picker]'), `${at}: its picture menu too`);
        await page.locator('[data-new-bot-picture]').click();
        // A tablet on its side with its keyboard up leaves 390 px: the window's body scrolls to Create, and a menu is whole over it.
        await page.setViewportSize({ width, height: 390 });
        const create = page.locator('[data-new-bot-create]');
        await create.evaluate(node => { const body = node.closest('.fm-window-body'); body.scrollTop = body.scrollHeight; });
        assert.ok(await create.evaluate(node => node.getBoundingClientRect().bottom <= node.closest('.fm-window').getBoundingClientRect().bottom), `${at}: the window scrolls to Create`);
        for (const menu of ['host', 'agent', 'project']) {
          await page.locator(`[data-new-bot-${menu}]`).click();
          const box = await page.locator('.fm-new-bot .fm-popover').evaluate(node => { const { top, bottom } = node.getBoundingClientRect(); return { top, bottom, screen: innerHeight }; });
          assert.ok(box.top >= 0 && box.bottom <= box.screen, `${at}: the ${menu} menu stands in a short screen (${JSON.stringify(box)})`);
          await page.locator(`[data-new-bot-${menu}]`).click();
        }
      }
      assert.deepEqual(errors, [], at);
      await page.close();
    }
    await context.close();
    console.log(`ok ${colorScheme} ${width}`);
  }
} finally { await browser.close(); await server.close(); }
