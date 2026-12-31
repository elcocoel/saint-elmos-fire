import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { launchBrowser } from '../../../../tools/test-browser.mjs';
// The divider between two groups, one of them a bot's with its page open. Driven by test_group_move.py on its scratch
// Orca world (the workspace main with a chat, the bot Scout with its Home chat).
//   node group_dividers_e2e.mjs <base> <shots>
// Half of a 1280 or 1440 window is less than the bot's group needs (a chat's minimum and its page's), so that group
// stands at its minimum, wider than its share. Checks, whichever of the two stands first, and on the page's own edge:
//   - the divider follows the hand from its first pixel, held and let go, as far as the other side has room;
//   - toward the group at its minimum it stays where it is;
//   - pulled back, it follows again.
const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');

const base = process.argv[2];
const shots = process.argv[3] ?? '.gate/group-move-e2e/shots';
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };

const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output'] });
try {
  for (const [width, order] of [[1280, ['main', 'Scout']], [1440, ['main', 'Scout']], [1440, ['Scout', 'main']]]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(base);
    for (const name of order) {
      await page.locator('.fm-sidebody').getByText(name, { exact: true }).first().click();
      await page.locator(`[data-window-group] .fm-window-group-name:text-is("${name}")`).waitFor({ timeout: 30000 });
    }
    await page.locator('.fm-bot-group-surface').waitFor();
    await page.waitForTimeout(500);
    const where = `${order.join(' | ')} at ${width}`;
    const divider = page.locator('.fm-window-groups > .fm-split > .tab-group-split-resize-handle');
    /** Pull an edge: how far it went while held, and once let go. */
    const pull = async (edge, dx) => {
      const from = await edge.boundingBox();
      const x = from.x + from.width / 2, y = from.y + from.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y, { steps: 4 });
      await page.mouse.move(x + dx, y, { steps: 4 });
      const held = (await edge.boundingBox()).x - from.x;
      await page.mouse.up();
      await page.waitForTimeout(150);
      return [held, (await edge.boundingBox()).x - from.x].map(Math.round);
    };
    const moved = (name, got, want) => check(`${where}: ${name}`, got.every((far) => Math.abs(far - want) <= 1), `${got} of ${want}`);
    const away = order[0] === 'Scout' ? 1 : -1; // away from the bot's group: that group grows
    moved('toward the group at its minimum it stays', await pull(divider, -40 * away), 0);
    moved('it follows the hand', await pull(divider, 40 * away), 40 * away);
    await page.screenshot({ path: path.join(shots, `dividers-${width}-${order[0]}-first.png`) });
    moved("the page's edge follows too", await pull(page.locator('[data-bot-page-sash]'), 30), 30);
    moved('and back again', await pull(divider, -40 * away), -40 * away);
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(`group dividers: ${results.filter(Boolean).length}/${results.length} ok`);
process.exit(results.every(Boolean) ? 0 : 1);
