import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { launchBrowser } from '../../../../tools/test-browser.mjs';
// A press on a workspace in the sidebar never replaces a group, and every group's workspace is marked (the user's
// rule). Driven by test_group_move.py on its scratch Orca world
// with three workspaces (main, voice-lab, docs-refresh).
//   node sidebar_press_e2e.mjs <base> <shots>
// Checks, in light and in dark:
//   - the first press fills the empty main group in place; a press on another workspace opens it in a new group beside,
//     and the group that was there keeps what it showed; a press on a workspace a group shows focuses that group;
//   - the focused group's workspace is the sidebar's current row (the row card); the workspaces the other groups show
//     carry a small mark ("Open in the other group") and no fill; the rest carry nothing;
//   - focusing another group by its name strip moves the marks with it;
//   - after a reload the groups, the focus and the marks are as they were;
//   - no console error.
const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');

const base = process.argv[2] ?? 'http://127.0.0.1:8848/';
const shots = process.argv[3] ?? '.gate/group-move-e2e/shots';
fs.mkdirSync(shots, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };

const browser = await launchBrowser(chromium);
try {
  for (const mode of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: mode });
    const page = await context.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    const shot = (name) => page.screenshot({ path: path.join(shots, `${mode}-press-${name}.png`) });
    await page.goto(base);
    const row = (name) => page.locator('.fm-sidebody .fm-row--workspace').filter({ hasText: name }).first();
    await row('main').waitFor({ timeout: 60000 });

    // The groups as "name" or "name*" for the focused one, left to right.
    const groups = () => page.evaluate(() => [...document.querySelectorAll('[data-window-group]')]
      .map((g) => [g.getBoundingClientRect().left, g.querySelector('.fm-window-group-name').textContent + (g.hasAttribute('data-focused') || document.querySelectorAll('[data-window-group]').length === 1 ? '*' : '')])
      .sort((a, b) => a[0] - b[0]).map((g) => g[1]).join(','));
    // Each workspace row's mark: current (the row card), shown (the small mark, no fill) or none.
    const marks = () => page.evaluate(() => {
      const out = {};
      for (const el of document.querySelectorAll('.fm-sidebody .fm-row--workspace')) {
        const name = el.textContent.match(/main|voice-lab|docs-refresh/)?.[0];
        if (!name) continue;
        const before = getComputedStyle(el, '::before');
        out[name] = el.getAttribute('aria-current') === 'true' ? 'current'
          : el.hasAttribute('data-group-shown') ? (before.opacity === '0' && el.querySelector('[role="img"][aria-label^="Open in "]') ? 'shown' : `shown-but-${before.opacity}`)
          : 'none';
      }
      return out;
    });
    const press = async (name, expect) => {
      await row(name).click();
      await page.waitForFunction((want) => [...document.querySelectorAll('[data-window-group]')].length === want, expect.split(',').length, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(600);
      await page.mouse.move(800, 600);
      return groups();
    };

    let now = await press('main', 'main*');
    check(`${mode}: the first press shows main in the empty main group`, now === 'main*', now);
    await shot('1-main');
    now = await press('voice-lab', 'main,voice-lab*');
    check(`${mode}: a press on voice-lab opens it beside; main stays`, now === 'main,voice-lab*', now);
    now = await press('main', 'main*,voice-lab');
    check(`${mode}: a press on main focuses its group; no new group, nothing replaced`, now === 'main*,voice-lab', now);
    now = await press('docs-refresh', 'main,voice-lab,docs-refresh*');
    check(`${mode}: a press on docs-refresh opens a third group beside`, now === 'main,voice-lab,docs-refresh*', now);
    let m = await marks();
    check(`${mode}: the focused group's workspace is current, the other groups' are quietly marked`,
      m['docs-refresh'] === 'current' && m.main === 'shown' && m['voice-lab'] === 'shown', JSON.stringify(m));
    await shot('2-three-groups');

    // Focus another group by its strip: the marks follow.
    await page.locator('[data-window-group]:has(> header .fm-window-group-name:text-is("voice-lab")) > header').click({ position: { x: 60, y: 8 } });
    await page.mouse.click(800, 600);
    await page.waitForTimeout(400);
    m = await marks();
    check(`${mode}: focusing voice-lab's group moves the marks`, m['voice-lab'] === 'current' && m.main === 'shown' && m['docs-refresh'] === 'shown', JSON.stringify(m));
    const kept = await groups();
    check(`${mode}: focusing a group changes no group`, kept === 'main,voice-lab*,docs-refresh', kept);
    await shot('3-focus-moved');

    await page.reload();
    await page.locator('[data-window-group]').nth(2).waitFor({ timeout: 60000 });
    await page.waitForTimeout(1200);
    const back = await groups();
    const backMarks = await marks();
    check(`${mode}: after a reload the groups and focus are as they were`, back === kept, back);
    check(`${mode}: after a reload the marks are as they were`, JSON.stringify(backMarks) === JSON.stringify(m), JSON.stringify(backMarks));
    now = await press('main', 'main*,voice-lab,docs-refresh');
    check(`${mode}: after a reload a press still only focuses`, now === 'main*,voice-lab,docs-refresh', now);
    await shot('4-after-reload');

    // A bot's group: a press on the bot opens
    // it beside, and no later press replaces it: not a workspace's row, not a chat's row of another workspace, with the
    // bot's group focused.
    const bot = page.locator('.fm-sidebody .fm-row--workspace[data-orca-bot-kind="bot"]').filter({ hasText: 'Scout' }).first();
    if (await bot.count()) {
      const hasBot = (now) => now.split(',').some((name) => name.replace('*', '') === 'Scout');
      const focusBot = async () => {
        await page.locator('[data-window-group]:has(> header .fm-window-group-name:text-is("Scout")) > header').click({ position: { x: 60, y: 8 } });
        await page.mouse.click(800, 600);
        await page.waitForTimeout(400);
      };
      now = await press('Scout', 'main*,voice-lab,docs-refresh,Scout');
      check(`${mode}: a press on the bot opens it beside; every workspace group stays`, now === 'main,voice-lab,docs-refresh,Scout*', now);
      await focusBot();
      now = await press('main', 'main*,voice-lab,docs-refresh,Scout');
      check(`${mode}: the bot's group focused, a press on main focuses main's group; the bot stays`, now === 'main*,voice-lab,docs-refresh,Scout', now);
      await focusBot();
      const before = await groups();
      const chat = page.locator('.fm-sidebody [data-session-id]').filter({ hasText: 'Say hi' }).first();
      await chat.click();
      await page.waitForTimeout(1200);
      await page.mouse.move(800, 600);
      now = await groups();
      check(`${mode}: the bot's group focused, a press on a workspace's chat keeps the bot's group`, hasBot(now) && now.split(',').length >= before.split(',').length, `${before} -> ${now}`);
      await shot('5-bot-kept');
    }

    check(`${mode}: no console error`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`sidebar press: ${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
