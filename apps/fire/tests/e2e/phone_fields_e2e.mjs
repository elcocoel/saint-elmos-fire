// Fields on the phone: a tap on the side panel's "Filter chats" puts the cursor there, the words stay and the list
// follows them, and the panel is left as before. Orca's own pages stand around the projects, as with the real app.
// iOS zooms the window into a field whose words are under 16 points and stays there; headless WebKit doesn't zoom, so
// every field the phone shows is measured instead. Fire on a phone or an iPad is an app, not a web page: its page never
// zooms, by a pinch or two quick taps neither (the viewport says so; a zoomed layout broke the drags). The size of the
// words is the user's own setting in Fire.
// Run by test_phone_typing.py. Shots in <out> when given.
import assert from 'node:assert/strict';
import { webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base, out] = process.argv.slice(2);
assert.ok(base, 'Provide the fixture engine URL.');
const phone = { width: 390, height: 844 };
const LEAST = 16;
const HOMES = { homes: [{ id: 'orca', name: 'Orca', icon: null, state: 'connected', sections: [
  { id: 'workspaces', label: 'Workspaces', icon: 'folders', view: 'workspace-tree' },
  { id: 'search', placement: 'top', label: 'Search', icon: 'search', view: 'search' },
  { id: 'activity', placement: 'project-header', label: 'Activity', icon: 'activity', view: 'activity' },
  { id: 'workspace-board', placement: 'project-footer', label: 'Workspace board', icon: 'board', view: 'workspace-board' },
] }] };
const WORDS = 'input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=hidden]), textarea, [contenteditable=true]';

/** The fields on the page whose words iOS would zoom into. */
const small = (page) => page.evaluate(([fields, least]) => [...document.querySelectorAll(fields)]
  .map((field) => [field.getAttribute('aria-label') ?? field.className, parseFloat(getComputedStyle(field).fontSize)])
  .filter(([, size]) => size < least), [WORDS, LEAST]);

async function open(browser, facts) {
  const context = await browser.newContext({ viewport: phone, screen: phone, deviceScaleFactor: 2, colorScheme: 'dark', hasTouch: true, isMobile: true, ...facts });
  await context.addInitScript(() => localStorage.setItem('fire.last-chat', 'claude_coord'));
  await context.route('**/api/homes', (route) => route.fulfill({ json: HOMES }));
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(base);
  await page.locator('.se-composer-textarea').first().waitFor();
  await page.waitForTimeout(1500);
  return { context, page };
}

let seen = 0;
const browser = await launchBrowser(webkit);
try {
  const { context, page } = await open(browser);
  const showPanel = page.getByRole('button', { name: 'Show panel' }).filter({ visible: true }).first();
  const rows = page.locator('.fm-sidebar .fm-row[data-session-id]');
  const field = page.getByLabel('Filter chats');
  await showPanel.tap();
  await page.locator('.fm-shell[data-sheet=open]').waitFor();
  await page.waitForTimeout(600);
  const all = await rows.count();
  const at = await field.boundingBox();
  assert.equal(await page.locator('.fm-project-footer').count(), 1, "Orca's pages stand around the projects");
  if (out) await page.screenshot({ path: `${out}-panel.png` });

  await field.tap();
  await page.keyboard.type('lint', { delay: 40 });
  if (out) await page.screenshot({ path: `${out}-typed.png` });
  assert.equal(await field.inputValue(), 'lint', 'the field keeps the words');
  assert.equal(await field.evaluate((node) => node === document.activeElement), true, 'and the cursor');
  await page.waitForFunction(() => document.querySelectorAll('.fm-sidebar .fm-row[data-session-id]').length === 1);
  assert.match(await rows.first().innerText(), /Lint sweep/);
  assert.deepEqual(await field.boundingBox(), at, 'the field stands where it stood');
  assert.deepEqual(await small(page), [], 'no field in the panel or the chat for iOS to zoom into');

  // Emptied, the list is whole; a tap beside the panel puts it away.
  await field.fill('');
  await page.waitForFunction((n) => document.querySelectorAll('.fm-sidebar .fm-row[data-session-id]').length === n, all);
  await page.touchscreen.tap(phone.width - 12, phone.height / 2);
  await page.locator('.fm-shell[data-sheet=closed]').waitFor();
  await page.waitForTimeout(600);

  // A chat text size of the user's own: smaller never zooms, larger stays larger.
  for (const [size, drawn] of [[13, LEAST], [20, 20]]) {
    assert.equal(await page.evaluate((px) => {
      document.documentElement.toggleAttribute('data-fire-chat-size', true);
      document.documentElement.style.setProperty('--fm-chat-text-size', `${px}px`);
      return parseFloat(getComputedStyle(document.querySelector('.se-composer-textarea')).fontSize);
    }, size), drawn, `the message box at a chat size of ${size}`);
  }

  // Settings: its search, and the fields of every page it lists.
  await showPanel.tap();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().tap();
  await page.locator('.fm-window-settings-search input').waitFor();
  const picker = page.locator('.fm-settings-page-sidebar button[aria-haspopup]').last();
  const options = page.locator('[role=menuitemradio], [role=option]').filter({ visible: true });
  await picker.tap();
  await options.first().waitFor();
  const names = (await options.allInnerTexts()).map((name) => name.trim());
  for (const [i, name] of names.entries()) {
    if (i > 0) { await picker.tap(); await options.first().waitFor(); }
    await options.nth(i).tap();
    await page.waitForFunction((want) => document.querySelector('.fm-settings-page-content')?.innerText.includes(want), name);
    await page.waitForTimeout(250);
    seen += await page.locator(WORDS).count() - 2; // but the search and the message box
    assert.deepEqual(await small(page), [], `Settings, ${name}`);
    if (out) await page.screenshot({ path: `${out}-settings-${i}.png` });
  }
  assert.ok(names.length > 3 && seen > 0, 'Settings has pages with fields to measure');

  // The page never zooms on a phone or an iPad: text size is the user's own setting in Fire.
  assert.match(await page.locator('meta[name=viewport]').getAttribute('content'), /(^|,\s*)user-scalable=no(,|$)/);
  await context.close();

  // An iPad and a Mac keep the field as it was.
  for (const facts of [{ viewport: { width: 1024, height: 1366 }, screen: { width: 1024, height: 1366 } },
    { viewport: { width: 1280, height: 800 }, screen: { width: 1280, height: 800 }, hasTouch: false, isMobile: false }]) {
    const wide = await open(browser, facts);
    assert.equal(await wide.page.getByLabel('Filter chats').evaluate((node) => getComputedStyle(node).fontSize), '12px');
    if (out) await wide.page.screenshot({ path: `${out}-${facts.viewport.width}.png` });
    await wide.context.close();
  }
  console.log(`phone fields: ok (${seen} on the pages of Settings)`);
} finally {
  await browser.close();
}
