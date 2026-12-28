// What the side strip opens beside itself on a phone: the whole card is on the screen, its close button with it, at 390 and
// 320 wide, and nothing in it runs out of it sideways.
//
//   node rail_cards_e2e.mjs <base> [<shots folder>]     (test_rail_cards.py runs it on the no-Orca engine)
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base, shots] = process.argv.slice(2);
// Made-up apps in the list the engine answers with: two for the "+" card, the longest button among them, and one on its way.
const APPS = [
  { id: 'copilot', name: 'GitHub Copilot', agent: 'copilot', state: 'available', builtIn: true, action: 'install', reason: 'Install GitHub Copilot to connect it here.' },
  { id: 'opencode', name: 'OpenCode', agent: 'opencode', state: 'available', builtIn: true, action: 'sign-in', reason: 'Choose a provider in OpenCode.' },
  { id: 'gemini', name: 'Gemini CLI', agent: 'gemini', state: 'unreachable', action: 'retry', reason: 'Gemini CLI didn’t start.', switchedOn: [], notOffered: { rename: 'The app has no word for it.' } },
];
const APP = '.fm-rail-homes [data-home="fx"]', STUCK = '.fm-rail-homes [data-home="gemini"]';
/** Each card: its name, how it is opened, and its box. */
const CARDS = [
  ['the + card', (page) => page.locator('[data-connect-trigger]').tap(), '.fm-connect'],
  ['an app on its way', (page) => page.locator(STUCK).tap(), '.fm-home-progress'],
  ["an app's menu", (page) => page.locator(APP).dispatchEvent('contextmenu'), '.fm-home-menu'],
  ['Appearance', (page) => page.locator('[data-appearance-trigger]').tap(), '.fm-appearance'],
];

const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output'] });
const wrong = [];
try {
  for (const width of [390, 320]) for (const colorScheme of shots ? ['light', 'dark'] : ['light']) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, screen: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce', colorScheme });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.route('**/api/homes', async (route) => {
      const response = await route.fetch(), body = await response.json();
      await route.fulfill({ response, json: { ...body, homes: [...body.homes, ...APPS] } });
    });
    for (const [name, open, box] of CARDS) {
      await page.goto(base);
      await page.getByRole('button', { name: 'Show panel' }).filter({ visible: true }).first().tap();
      await page.locator('[data-connect-trigger]').waitFor();
      await open(page);
      const card = page.locator(box);
      await card.waitFor();
      await page.waitForTimeout(300); // the sheet is at rest
      if (shots) await page.screenshot({ path: `${shots}/${name.replace(/\W+/g, '-')}-${width}-${colorScheme}.png` });
      const seen = await card.evaluate((el) => {
        const at = (node) => { const { left, right, top, bottom } = node.getBoundingClientRect(); return { left, right, top, bottom }; };
        const close = el.querySelector('[aria-label^="Close"]'), on = close && at(close);
        const hit = on && document.elementFromPoint((on.left + on.right) / 2, (on.top + on.bottom) / 2);
        return { card: at(el), close: on, pressable: !!hit && close.contains(hit), wide: getComputedStyle(el).overflowX === 'visible' ? 0 : el.scrollWidth - el.clientWidth };
      });
      const inside = (at) => at && at.left >= 0 && at.right <= width && at.top >= 0 && at.bottom <= 844;
      const ok = inside(seen.card) && inside(seen.close) && seen.pressable && seen.wide <= 0;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}, ${width} wide ${JSON.stringify(seen)}`);
      if (!ok) wrong.push(`${name}, ${width}`);
    }
    await context.close();
  }
} finally {
  await browser.close();
}
assert.deepEqual(wrong, []);
