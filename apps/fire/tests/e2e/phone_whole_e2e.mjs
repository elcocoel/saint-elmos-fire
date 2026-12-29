// What a finger opens on an iPhone or iPad stands whole on the screen, and nothing lies over it. Headless WebKit with a
// touch screen.
// Run by test_phone_typing.py against the UI gate's fixture engine. Shots in <out> when given.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';
import { App } from './app_box_app.mjs';

const [base, out] = process.argv.slice(2);
assert.ok(base, 'Provide the fixture engine URL.');
const UPRIGHT = { width: 402, height: 874 };
const SIDEWAYS = { width: 874, height: 402 };
const { claude, codex } = JSON.parse(fs.readFileSync(new URL('../../../../engine/tests/fixtures/accounts-list.json', import.meta.url), 'utf8')).result.rateLimits;

const browser = await launchBrowser(webkit);
async function open(size, { touch = true, moves = false, before } = {}) {
  const context = await browser.newContext({ viewport: size, screen: size, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch, reducedMotion: moves ? 'no-preference' : 'reduce', colorScheme: 'light' });
  await context.addInitScript(() => localStorage.setItem('fire.last-chat', 'claude_coord'));
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  await page.route(/\/api\/usage(\/refresh)?$/, (route) => route.fulfill({ json: { ok: true, rateLimits: { claude, codex }, configured: { claudeManagedAccounts: 1 }, readAt: claude.updatedAt } }));
  await before?.(page);
  await page.goto(base);
  await page.locator('.se-composer-textarea').first().waitFor({ state: 'attached' }); // the app's own box may have taken its place
  return page;
}
const shot = async (page, name) => { if (out) await page.screenshot({ path: `${out}/${name}.png` }); };
const box = (page, selector) => page.locator(selector).first().evaluate((node) => {
  const { left, top, right, bottom } = node.getBoundingClientRect();
  return { left, top, right, bottom };
});

try {
  // An app's card in Usage: beside the panel where the window has the room, over it where it has not.
  for (const [name, size] of Object.entries({ upright: UPRIGHT, sideways: SIDEWAYS })) {
    const page = await open(size);
    await page.locator('.fm-usage-trigger').tap();
    await page.locator('[data-usage-row="codex"]').tap();
    const card = await box(page, '.fm-usage-flyout');
    await shot(page, `usage-${name}`);
    assert.ok(card.left >= 0 && card.top >= 0 && card.right <= size.width && card.bottom <= size.height, `${name}: the app's card is whole on the screen (${JSON.stringify(card)})`);
    await page.locator('.fm-usage-flyout .fm-close').tap();
    await page.locator('.fm-usage-flyout').waitFor({ state: 'detached' });
    await page.context().close();
  }
  const mac = await open({ width: 1440, height: 900 }, { touch: false });
  await mac.locator('.fm-usage-trigger').click();
  await mac.locator('[data-usage-row="codex"]').hover();
  assert.ok((await box(mac, '.fm-usage-flyout')).left > (await box(mac, '.fm-usage-panel')).right, 'a computer: beside the panel, as it was');
  await mac.context().close();
  console.log('ok usage');

  // A chat low in the list gets its name typed in place: the keyboard comes over the row, and the row stands above it.
  const list = await open(UPRIGHT);
  await list.getByRole('button', { name: 'Show panel' }).first().tap();
  const low = list.locator('.fm-row[data-session-id]').filter({ hasText: 'Second app e2e' }).last();
  await low.evaluate((row) => {
    const { left, top } = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + 9, clientY: top + 9, button: 2 })); // ui-gate-ok: a point inside the row
  });
  await list.getByRole('menuitem', { name: 'Change title' }).tap();
  const name = '.fm-row:has([data-row-rename-input])';
  const KEYBOARD = 334; // ui-gate-ok: an iPhone's keyboard, in points
  assert.ok((await box(list, name)).bottom > UPRIGHT.height - KEYBOARD, 'the row is where the keyboard comes');
  await list.setViewportSize({ ...UPRIGHT, height: UPRIGHT.height - KEYBOARD });
  await list.waitForTimeout(400);
  await shot(list, 'rename');
  const row = await box(list, name), key = await box(list, '.fm-key');
  assert.ok(row.top > 0 && row.bottom <= key.top, `the name being typed shows above the keyboard and the key (${JSON.stringify({ row, key })})`);
  assert.equal(await list.evaluate(() => document.activeElement?.hasAttribute('data-row-rename-input')), true, 'and still has the cursor');
  await list.context().close();
  console.log('ok rename');

  // A finger that rests on an empty part of the side panel selects nothing, there nor in the chat behind it; on words, in
  // the panel and in the chat, it selects as anywhere. iOS asks as the hold is half a second old; Playwright's WebKit has
  // no such gesture, so this reads what the page lets it select then.
  const held = await open(UPRIGHT);
  await held.getByRole('button', { name: 'Show panel' }).first().tap();
  const rests = async (where) => {
    const at = await held.evaluate((where) => {
      let point;
      if (where === 'empty') {
        const list = document.querySelector('.fm-sidebar .fm-key').getBoundingClientRect();
        point = { x: list.left + list.width / 2, y: list.top - 12 }; // ui-gate-ok: a point under the last row
      } else {
        const range = document.createRange();
        const texts = document.createTreeWalker(document.querySelector(where), NodeFilter.SHOW_TEXT);
        while (texts.nextNode() && !/\w/.test(texts.currentNode.data));
        range.selectNodeContents(texts.currentNode);
        const words = range.getClientRects()[0];
        point = { x: words.left + words.width / 2, y: words.top + words.height / 2 };
      }
      const target = where === 'empty' ? document.elementFromPoint(point.x, point.y) : document.querySelector(where);
      window.__finger = (type) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: point.x, clientY: point.y }));
      window.__finger('pointerdown');
      return target.className;
    }, where);
    await held.waitForTimeout(650);
    const selects = () => held.evaluate(() => getComputedStyle(document.body).webkitUserSelect !== 'none');
    const during = await selects();
    await held.evaluate(() => window.__finger('pointerup'));
    assert.equal(await selects(), true, `${where} (${at}): once the finger is gone, everything can be selected`);
    return during;
  };
  assert.equal(await rests('empty'), false, 'an empty part of the panel: nothing is selected');
  await held.locator('.fm-key summary').tap();
  assert.equal(await rests('.fm-key li:nth-of-type(2)'), true, 'words in the panel: they are');
  await held.locator('.fm-rail').getByRole('button', { name: 'Hide panel' }).first().tap();
  assert.equal(await rests('.fm-transcript-viewport p'), true, 'words in the chat: they are');
  await held.context().close();
  console.log('ok hold');

  // The iPad app's own message box, over its pane: with both panels open on an upright iPad the chat keeps its width and
  // only moves, and the app is told so.
  let app;
  const pad = await open({ width: 834, height: 1194 }, { moves: true, before: async (page) => {
    await page.addInitScript(() => localStorage.setItem('fire.panel-open', 'closed'));
    await page.route('**/api/homes', (route) => route.fulfill({ json: { homes: [{ id: 'orca', name: 'Orca', agent: 'orca', state: 'connected', grants: ['see'],
      sections: [{ id: 'usage', label: 'Usage', icon: 'usage', view: 'page', placement: 'right', unavailable: 'Nothing on this page yet.' }] }] } }));
    app = new App(page, { pad: true });
    await app.install();
  } });
  await pad.locator('.fm-app-box:not([hidden])').waitFor({ state: 'attached' });
  const follows = async (what) => {
    await pad.waitForTimeout(1200);
    await app.quiet();
    const { left, right } = await box(pad, '.fm-app-box');
    assert.deepEqual([app.pane?.left, app.pane?.width], [left, right - left], `${what}: the app's box stands on its pane`);
  };
  await follows('no panel');
  await pad.locator('.fm-context-rail [data-home-section]').first().tap();
  await follows('the right panel');
  await pad.getByRole('button', { name: 'Show panel' }).first().tap();
  await follows('the left panel too');
  await shot(pad, 'app-box-both-panels');
  await pad.context().close();
  console.log('ok app box');
} finally {
  await browser.close();
}

// The voice list of the iPhone's own message box, on a phone on its side: it is too short for all of it and scrolls, and
// every part stands under the one before it. In Chromium with a made-up microphone: WebKit has none, and nothing near the
// voice is pressed there.
const quiet = await launchBrowser(chromium, { args: ['--use-fake-device-for-media-stream'] });
try {
  for (const size of [SIDEWAYS, UPRIGHT]) {
    const context = await quiet.newContext({ viewport: size, screen: size, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    await context.addInitScript(() => localStorage.setItem('fire.last-chat', 'claude_coord'));
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    await page.route(/\/api\/chats\/[^/]+\/speech/, async (route) => {
      const voices = ['af_heart', 'bf_emma', 'am_adam', 'af_rosie'].map((id) => ({ id, name: id.slice(3), description: '', lang: 'en', locale: 'en-US', language: 'English', engine: 'kokoro', gender: 'female' }));
      await route.fulfill({ json: { ...await (await route.fetch()).json(), waiting: null, voices } });
    });
    const app = new App(page);
    await app.install();
    await page.goto(base);
    await page.locator('.fm-app-box:not([hidden])').waitFor({ state: 'attached' });
    await app.quiet();
    await app.press({ word: 'press', what: 'voice' });
    await page.locator('.fm-popover--voice .fm-voice-list .fm-voice-row').first().waitFor();
    const parts = await page.evaluate(() => {
      const card = document.querySelector('.fm-popover--voice');
      const last = [...card.querySelectorAll('button')].find((button) => button.textContent === 'Voice settings');
      const spot = (node) => { const { top, bottom } = node.getBoundingClientRect(); return { top: Math.round(top), bottom: Math.round(bottom) }; };
      const seen = [card.querySelector('.fm-voice-language-trigger'), card.querySelector('.fm-voice-list'), card.querySelector('.fm-voice-scope .fm-option-row'), last].map(spot);
      last.scrollIntoView({ block: 'nearest' });
      return { seen, scrolls: card.scrollHeight > card.clientHeight, last: spot(last), card: spot(card) };
    });
    const words = `${size.width} wide: ${JSON.stringify(parts)}`;
    assert.equal(parts.scrolls, size === SIDEWAYS, `the card is too short only on its side, ${words}`);
    parts.seen.slice(1).forEach((part, i) => assert.ok(part.top >= parts.seen[i].bottom, `each part under the one before it, ${words}`));
    assert.ok(parts.last.top >= parts.card.top && parts.last.bottom <= parts.card.bottom, `Voice settings can be scrolled to, ${words}`);
    await shot(page, `voice-list-${size.width}`);
    await context.close();
  }
  console.log('ok voice list');
} finally {
  await quiet.close();
}
