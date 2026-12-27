// One of a few, each with a comment, is setup's card in every place: Voice settings' English listener and voice engines and
// the hand-off's context compute to Light and Better's look (fonts, sizes, gaps, colours), the words and the button stand in the
// middle of the card, nothing prints over anything, light and dark, wide and 390, and a press lands. Headless, made-up world.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PLACES = { listener: 4, 'listener/missing': 4, 'listener/going': 4, engines: 8, handoff: 2, 'handoff/short': 2 };
const cards = () => {
  const look = ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color', 'padding-inline', 'border-radius', 'gap', 'min-height'];
  const of = (node) => node && Object.fromEntries(look.map((property) => [property, getComputedStyle(node).getPropertyValue(property)]));
  const middle = (node) => { const box = node.getBoundingClientRect(); return (box.top + box.bottom) / 2; };
  return [...document.querySelectorAll('.fr-tiles')].filter((tiles) => tiles.getClientRects().length).flatMap((tiles) => [...tiles.children].map((card) => {
    const words = card.querySelector('.fr-option-copy'), button = card.querySelector(':scope > .fm-overlay-control');
    const name = card.querySelector('strong'), range = document.createRange();
    range.selectNodeContents(name);
    const figure = card.querySelector('.fr-option-ram')?.getBoundingClientRect();
    return { name: name.textContent, group: tiles.getAttribute('aria-label') ?? 'Context', gap: getComputedStyle(tiles).gap,
      chosen: (card.getAttribute('aria-checked') ?? card.querySelector('.fr-tile-pick').getAttribute('aria-checked')) === 'true',
      parts: { card: of(card), name: of(name), figure: of(card.querySelector('.fr-option-ram')), comment: of(card.querySelector('.fr-option-name + span')), button: of(button) },
      off: [words, button].filter(Boolean).map((node) => Math.abs(middle(node) - middle(card))),
      over: card.scrollWidth > card.clientWidth + 1 || !!figure && range.getBoundingClientRect().right > figure.left || !!button && words.getBoundingClientRect().right > button.getBoundingClientRect().left };
  }));
};

const server = await createServer({ root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const html = await server.transformIndexHtml('/cards', '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/e2e/choice_cards_fixture.tsx"></script></body></html>');
const address = new URL('cards', server.resolvedUrls.local[0]).href;
const browser = await launchBrowser(chromium, { headless: true });
try {
  for (const colorScheme of ['light', 'dark']) for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce', locale: 'en-US' });
    await context.route('**/cards', (route) => route.fulfill({ contentType: 'text/html', body: html }));
    const standard = {};
    for (const [place, count] of Object.entries(PLACES)) {
      const at = `${place}, ${colorScheme}, ${width}`, page = await context.newPage(), errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${address}#${place}`);
      await page.locator('.fr-tiles').first().waitFor({ timeout: 40_000 });
      await page.locator('.fr-option-ram').first().waitFor({ timeout: place.startsWith('handoff') ? 1 : 10_000 }).catch(() => {});
      const seen = await page.evaluate(cards);
      assert.equal(seen.length, count, `${at}: the cards`);
      // Light and Better come first: they are the standard. The chosen name is heavier.
      for (const card of [...seen].sort((a, b) => Number(b.group === 'Quality') - Number(a.group === 'Quality'))) {
        for (const [part, look] of Object.entries(card.parts)) {
          if (!look) continue;
          const key = `${part}${part === 'name' && card.chosen ? ', chosen' : ''}`;
          standard[key] ??= look;
          assert.deepEqual(look, standard[key], `${at}: ${card.name}: the ${key} is not Light and Better's`);
        }
        standard.gap ??= card.gap;
        assert.equal(card.gap, standard.gap, `${at}: the gap between the cards`);
        for (const off of card.off) assert.ok(off <= 1, `${at}: ${card.name}: ${off} px off the middle`);
        assert.equal(card.over, false, `${at}: ${card.name}: something prints over something`);
      }
      const press = async (name, button) => {
        const card = page.locator('.fr-tile', { has: page.locator('strong', { hasText: name }) });
        await (button ? card.getByRole('button', { name: button }) : card.getByRole('radio').or(card.and(page.getByRole('radio')))).first().click();
      };
      if (place === 'listener') { await press('Parakeet'); assert.deepEqual(await page.evaluate(() => window.asked), ['pick parakeet'], at); }
      if (place === 'listener/missing') { await press('Parakeet', /^Download/); assert.deepEqual(await page.evaluate(() => window.asked), ['/api/voice-boxes/parakeet/download'], at); }
      if (place === 'engines') { await press('Whisper'); assert.deepEqual(await page.evaluate(() => window.asked), ['pick whisper'], at); }
      if (place === 'handoff') { await press('Full session transcript'); assert.equal((await page.evaluate(cards))[1].chosen, true, at); }
      if (place === 'handoff/short') assert.equal(await page.getByRole('radio', { name: /^Full session/ }).isDisabled(), true, at);
      assert.deepEqual(errors, [], at);
      await page.close();
    }
    await context.close();
    console.log(`ok ${colorScheme} ${width}`);
  }
} finally { await browser.close(); await server.close(); }
