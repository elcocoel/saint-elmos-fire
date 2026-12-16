// Settings shows its first page at once and the keyboard shortcuts list at the foot of Daily use a frame later
// (FireSettings.tsx, AfterFirstPaint). Everything that reaches that list still does: opening Settings, a deep link
// (?settings=Keyboard shortcuts), Settings' search, the Terminal landing (a heading found after navigation), the
// keyboard (Tab reaches the list's own search field), and the list's own search.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const base = process.argv[2];
const browser = await launchTestBrowser(chromium, { headless: true });
const checks = [];
const check = (name, ok, detail = '') => { checks.push(name); assert.ok(ok, `${name} ${detail}`); console.log(`PASS ${name}`); };
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  const shortcuts = panel.getByRole('heading', { name: 'Keyboard shortcuts', exact: true });

  // the rail's button: the page first, the list right after
  await page.goto(base);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await panel.getByRole('heading', { name: 'Daily use', level: 1, exact: true }).waitFor();
  await shortcuts.waitFor({ state: 'attached', timeout: 2000 });
  const rows = await panel.locator('.fm-settings-page-scroll button').count();
  check('opening Settings shows Daily use, then its keyboard shortcuts list', rows > 100, `(${rows} buttons)`);

  // the keyboard: Tab from the top of the page reaches the list (its Customize shortcuts disclosure), which opens
  // with Enter; the list's own search field takes the next Tab, and finds its rows
  await panel.locator('.fm-settings-page-scroll').first().evaluate((el) => el.querySelector('button, input, summary')?.focus());
  let reached = false; let tabs = 0;
  for (; tabs < 200 && !reached; tabs += 1) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement?.tagName === 'SUMMARY' && document.activeElement.textContent.trim().startsWith('Customize shortcuts'));
  }
  check('Tab reaches the shortcuts list', reached, `(after ${tabs} tabs)`);
  console.log(`  Tab reached Customize shortcuts after ${tabs} presses`);
  await page.keyboard.press('Enter');
  let field = false;
  for (let i = 0; i < 20 && !field; i += 1) {
    await page.keyboard.press('Tab');
    field = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Search keyboard shortcuts');
  }
  check('Tab then reaches the list\'s search field', field);
  await page.keyboard.type('open settings');
  await page.waitForTimeout(200);
  const found = await panel.locator('.fm-settings-page-scroll').getByText('Open Settings', { exact: true }).count();
  check('the shortcuts list\'s search finds Open Settings', found > 0);
  await page.keyboard.press('Escape');

  // a deep link straight into the page
  await page.goto(`${base}/?settings=${encodeURIComponent('Keyboard shortcuts')}`);
  await panel.getByRole('heading', { name: 'Daily use', level: 1, exact: true }).waitFor();
  await shortcuts.waitFor({ state: 'attached', timeout: 2000 });
  check('a deep link to Keyboard shortcuts opens Daily use with the list', true);

  // Settings' search: the list's words lead to Daily use, with the list on it
  await page.goto(`${base}/?settings=Interface`);
  await panel.getByRole('heading', { name: 'Appearance', level: 1, exact: true }).waitFor();
  await panel.getByRole('searchbox', { name: 'Search settings', exact: true }).fill('key bindings');
  await panel.getByRole('navigation', { name: 'Settings search results' }).getByRole('button', { name: /Daily use/ }).first().click();
  await panel.getByRole('heading', { name: 'Daily use', level: 1, exact: true }).waitFor();
  await shortcuts.waitFor({ state: 'attached', timeout: 2000 });
  check('searching key bindings lands on Daily use with the list', true);

  // Settings' search lands on the first row its words name; here a row of the shortcuts list, which arrives a frame
  // after the page
  await page.goto(`${base}/?settings=Interface`);
  await panel.getByRole('heading', { name: 'Appearance', level: 1, exact: true }).waitFor();
  await panel.getByRole('searchbox', { name: 'Search settings', exact: true }).fill('open settings');
  await panel.getByRole('navigation', { name: 'Settings search results' }).getByRole('button', { name: /Daily use/ }).first().click();
  await shortcuts.waitFor({ state: 'attached', timeout: 2000 });
  await page.waitForTimeout(600);
  const landed = await panel.locator('.fm-settings-page-scroll').evaluate((box) => {
    const r = box.getBoundingClientRect(); const mid = r.top + r.height / 2;
    const near = [...box.querySelectorAll('label, .fr-row > span:first-child, .fm-settings-name > :first-child, [aria-label], h2, h3')]
      .filter((el) => /open/i.test(el.getAttribute('aria-label') || el.textContent || '') && /settings/i.test(el.getAttribute('aria-label') || el.textContent || ''))
      .map((el) => ({ text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 60), d: Math.abs(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2 - mid), inList: !!el.closest('#fm-shortcut-search')?.length || !!el.closest('.fm-shortcut-groups, .fm-keyboard-shortcuts') }))
      .sort((a, b) => a.d - b.d);
    return { scrolled: box.scrollTop, first: near[0] ?? null };
  });
  console.log('search "open settings" landed on', JSON.stringify(landed));
  check('searching "open settings" scrolls to its row', landed.scrolled > 0 && landed.first && landed.first.d < 120, JSON.stringify(landed));

  // a landing that waits for its row: Terminal opens Appearance scrolled to its Terminal heading
  await page.goto(`${base}/?settings=Terminal`);
  const terminal = panel.getByRole('heading', { name: 'Terminal', exact: true }).first();
  await terminal.waitFor();
  await page.waitForTimeout(500);
  const inView = await terminal.evaluate((el) => { const r = el.getBoundingClientRect(); const box = el.closest('.fm-settings-page-scroll').getBoundingClientRect(); return r.top >= box.top && r.bottom <= box.bottom; });
  check('the Terminal landing scrolls to its heading', inView);

  assert.deepEqual(errors, []);
  console.log(`settings shortcuts: ${checks.length} checks passed`);
} finally {
  await browser.kill();
}
