// An iPad held upright with the chat list and a page both open beside the chat: the chat keeps a pane's minimum of
// 320 pixels and none of it lies under the page, its Send button least of all. Headless WebKit and Chromium at the
// iPads' widths, and one wide window, where the list and the page keep the sizes they had. Run by test_ipad_keyboard.py
// against the UI gate's fixture engine. Shots in <out> when given.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base, out] = process.argv.slice(2);
assert.ok(base, 'Provide the fixture engine URL.');
const SIZES = [['mini', 744, 1133], ['iPad', 820, 1180], ['iPad 11-inch', 834, 1194], ['on its side', 1180, 820]];

const look = () => {
  const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
  const main = box('.fm-main'), pane = box('[data-tab-group-id]'), page = box('.fm-context-frame'), send = box('.se-composer-send'), list = box('.fm-sidebar');
  return { room: Math.round(page.left - main.left), pane: Math.round(pane.width), under: Math.round(pane.right - page.left),
    send: Math.round(send.right - page.left), list: Math.round(list.width), page: Math.round(page.width), right: Math.round(page.right) };
};

for (const [kind, engine] of [['WebKit', webkit], ['Chromium', chromium]]) {
  const browser = await launchBrowser(engine);
  try {
    for (const [name, width, height] of SIZES) {
      const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 1,
        hasTouch: true, reducedMotion: 'reduce', colorScheme: 'light' });
      await context.addInitScript(() => localStorage.setItem('fire.last-chat', 'claude_coord'));
      const page = await context.newPage();
      page.setDefaultTimeout(30000);
      // The fixture engine has no apps of its own: Orca, with one page for the right strip.
      await page.route('**/api/homes', (route) => route.fulfill({ json: { homes: [{ id: 'orca', name: 'Orca', agent: 'orca', state: 'connected', grants: ['see'],
        sections: [{ id: 'usage', label: 'Usage', icon: 'usage', view: 'page', placement: 'right', unavailable: 'Nothing on this page yet.' }] }] } }));
      await page.goto(base);
      await page.locator('.se-composer-textarea').first().waitFor();
      if (!(await page.locator('.fm-sidebar').isVisible())) await page.getByRole('button', { name: 'Show panel' }).first().click();
      await page.locator('.fm-context-rail [data-home-section]').first().click();
      await page.locator('.fm-context-frame .fm-context-panel').first().waitFor();
      await page.waitForTimeout(900);
      const seen = await page.evaluate(look);
      if (out) await page.screenshot({ path: `${out}/${kind}-${width}.png` });
      console.log(kind, name, width, JSON.stringify(seen));
      assert.ok(seen.room >= 320 && seen.pane >= 320, `${kind}, ${name}: the chat has its minimum (${JSON.stringify(seen)})`);
      assert.ok(seen.under <= 0 && seen.send <= 0, `${kind}, ${name}: nothing of the chat is under the page (${JSON.stringify(seen)})`);
      assert.ok(seen.list >= 160 && seen.page >= 160, `${kind}, ${name}: the list and the page both stay (${JSON.stringify(seen)})`);
      if (width > 860) assert.deepEqual([seen.list >= 220, seen.page >= 220], [true, true], `${kind}, ${name}: both have Orca's minimum`);
      await context.close();
    }
    console.log(`ok ${kind}`);
  } finally {
    await browser.close();
  }
}
