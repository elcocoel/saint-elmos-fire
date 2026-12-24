// The message box keeps the cursor when a message goes: the next one is typed without a click. Run by test_no_orca.py on
// two connected apps that share nothing but the message box, in Chromium (Windows, Linux) and WebKit (the Mac).
//   node box_cursor_e2e.mjs <base>
// Enter, the send button, and a new chat's first message; a refused message; never away from a field the
// user went to meanwhile. On a phone the box goes off while a message is on its way,
// as it always has, and Fire never asks for the keyboard.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base] = process.argv.slice(2);
assert.ok(base, 'Provide the fixture engine URL.');
const APPS = [['echo', 'echo~hello'], ['fx', null]];
/** How long a sent message stays on its way here: longer than the page takes to draw it. */
const SLOW_MS = 700;
const BOX = 'textarea.se-composer-textarea';
let bad = 0;
const check = (name, ok, detail = '') => { if (!ok) bad += 1; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` (${detail})`}`); };

const open = async (browser, app, chat, options = {}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const turns = { refuse: false, sent: [] };
  await page.route('**/api/turn', async (route) => {
    turns.sent.push(route.request().postDataJSON().text);
    await new Promise((done) => setTimeout(done, SLOW_MS));
    if (turns.refuse) await route.fulfill({ status: 409, json: { ok: false, error: 'Not now.' } });
    else await route.continue();
  });
  await page.goto(base);
  // (A phone's panel is behind its button; the press is the same.)
  await page.locator(`.fm-rail [data-home="${app}"]`).evaluate((row) => row.click());
  if (chat) await page.locator(`[data-session-id="${chat}"]`).first().evaluate((row) => row.click());
  return { context, page, turns };
};
/** The box stands: the page draws it a second time as it finishes loading. */
const settled = (page) => page.waitForFunction((selector) => {
  const box = document.querySelector(selector), held = (window.__box ??= { box: null, since: 0 });
  if (held.box !== box) Object.assign(held, { box, since: performance.now() });
  return !!box && !box.disabled && performance.now() - held.since > 1000;
}, BOX);
const inBox = (page) => page.evaluate((selector) => !!document.activeElement?.matches(selector), BOX);
const value = (page) => page.locator(BOX).first().inputValue();

for (const type of [chromium, webkit]) {
  const browser = await launchBrowser(type);
  try {
    for (const [app, known] of APPS) {
      const name = `${type.name()}, ${app}`;
      const chat = known ?? (await (await fetch(`${base}/api/chats`)).json()).chats.map((row) => row.sessionId).find((id) => id.startsWith(`${app}~`));
      const { context, page, turns } = await open(browser, app, chat);
      const next = async (how, words) => {
        await page.waitForTimeout(SLOW_MS / 4);
        await page.keyboard.type(words);
        check(`${name}: ${how}: the next message can be typed while this one is on its way`, (await value(page)) === words, JSON.stringify(await value(page)));
        await page.waitForTimeout(SLOW_MS + 500);
        check(`${name}: ${how}: and stays, with the cursor, once it is there`, (await value(page)) === words && await inBox(page), JSON.stringify(await value(page)));
        await page.locator(BOX).first().fill(words); // each way of sending is tried, whatever the one before it did
      };
      await settled(page);
      await page.locator(BOX).first().click();
      await page.keyboard.type('one');
      await page.keyboard.press('Enter');
      await next('Enter', 'two');
      await page.locator('.se-composer-send').first().click();
      await next('the send button', 'three');
      turns.refuse = true;
      await page.keyboard.press('Enter');
      await page.waitForTimeout(SLOW_MS + 500);
      check(`${name}: a refused message is back in the box, with the cursor`, (await value(page)) === 'three' && await inBox(page), await value(page));
      turns.refuse = false;

      // Somewhere else meanwhile: the cursor is the user's.
      await page.evaluate(() => { const field = document.createElement('input'); field.id = 'elsewhere'; document.body.append(field); });
      for (const send of [() => page.keyboard.press('Enter'), () => page.locator('.se-composer-send').first().click()]) {
        await page.locator(BOX).first().fill('on its way');
        await page.locator(BOX).first().focus();
        await send();
        await page.locator('#elsewhere').focus();
        await page.waitForTimeout(SLOW_MS + 500);
        check(`${name}: a field the user went to meanwhile keeps the cursor`, await page.evaluate(() => document.activeElement?.id === 'elsewhere'));
      }
      await context.close();

      // The first message of a new chat: from the welcome, or its folder's + (the fixture takes no other folder).
      const fresh = await open(browser, app, null);
      if (known) {
        await fresh.page.locator('[data-welcome-new-chat]').click();
        await fresh.page.waitForFunction((selector) => document.activeElement?.matches(selector), BOX);
      } else {
        await fresh.page.locator('button[aria-label^="New chat in"]').first().evaluate((plus) => plus.click()); // drawn on hover
        const agent = fresh.page.locator('[role="menuitem"][data-agent], .fm-handoff-button--primary').first();
        await Promise.race([agent.click(), settled(fresh.page)]);
        await settled(fresh.page);
        await fresh.page.locator(BOX).first().click();
      }
      await fresh.page.keyboard.type('the first');
      await fresh.page.keyboard.press('Enter');
      await fresh.page.waitForTimeout(SLOW_MS + 1500);
      await fresh.page.keyboard.type('the second');
      check(`${name}: a new chat's first message: the next is typed without a click`, (await value(fresh.page)) === 'the second', JSON.stringify(await value(fresh.page)));
      await fresh.context.close();
    }

    // A phone: the box is off while a message is on its way, which puts its keyboard away, and nothing brings it back.
    const phone = await open(browser, 'echo', 'echo~hello', { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
    await settled(phone.page);
    await phone.page.locator(BOX).first().focus();
    await phone.page.keyboard.type('from a phone');
    await phone.page.evaluate(() => {
      const { focus } = HTMLElement.prototype;
      window.asked = 0;
      HTMLElement.prototype.focus = function asks(...how) { if (this.matches('textarea:enabled')) window.asked += 1; focus.apply(this, how); };
    });
    await phone.page.locator('.se-composer-send').first().evaluate((send) => send.click()); // as the iPhone app's own box presses it
    await phone.page.waitForTimeout(SLOW_MS / 2);
    check(`${type.name()}, a phone: the box is off while the message is on its way`,
      phone.turns.sent.length === 1 && await phone.page.locator(BOX).first().isDisabled());
    await phone.page.waitForTimeout(SLOW_MS + 500);
    check(`${type.name()}, a phone: Fire doesn't ask for the keyboard back`, await phone.page.evaluate(() => window.asked === 0));
    await phone.context.close();
  } finally { await browser.close(); }
}
console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
