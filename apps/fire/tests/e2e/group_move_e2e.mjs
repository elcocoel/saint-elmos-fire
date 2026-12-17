import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { launchBrowser } from '../../../../tools/test-browser.mjs';
// A workspace group moved by its name strip. Driven by test_group_move.py on a scratch Orca world
// with three workspaces (main, voice-lab, docs-refresh), each with a chat, each opened in its own group by a sidebar press.
//   node group_move_e2e.mjs <base> <shots>
// Checks, in light and in dark:
//   - at rest the strip is the quiet name tab it was (its height, no accent);
//   - hovered it grows a little, over the panes (no group body moves), and fills with the accent, its name in the
//     accent's foreground;
//   - pressed it stays filled after the pointer leaves (selected); a press elsewhere lets it go;
//   - dragged, the group under the pointer shows Orca's drop overlay on the half it would land on, and nothing moves yet;
//   - released on another group's right half: the group moves there (main to the right of docs-refresh); on another's
//     bottom half: it stacks below it;
//   - after a reload the groups are where they were left;
//   - no console error.
// Whole-window screenshots of each moment go to <shots>.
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
    const shot = (name) => page.screenshot({ path: path.join(shots, `${mode}-${name}.png`) });

    await page.goto(base);
    const row = (name) => page.locator('.fm-sidebody .fm-row--workspace').filter({ hasText: name }).first();
    await row('main').waitFor({ timeout: 60000 });
    // Each workspace pressed in the sidebar: the first fills the empty main group, each next opens beside
    // (sidebar_press_e2e.mjs), each with its chat, so no group is empty (an empty group closes on load).
    for (const name of ['main', 'voice-lab', 'docs-refresh']) {
      await row(name).click();
      await page.locator(`[data-window-group] .fm-window-group-name:text-is("${name}")`).waitFor();
      await page.waitForFunction((n) => [...document.querySelectorAll('[data-window-group]')].some((g) =>
        g.querySelector('.fm-window-group-name')?.textContent === n && g.querySelector('[data-testid="sortable-tab"]')), name, { timeout: 30000 });
    }
    await page.mouse.move(800, 600);
    await page.waitForTimeout(300);

    // Where each group is, by its name: [name, left, top, width, height].
    const groups = () => page.evaluate(() => [...document.querySelectorAll('[data-window-group]')].map((g) => {
      const r = g.getBoundingClientRect();
      return [g.querySelector('.fm-window-group-name').textContent, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
    }));
    const orderLeftToRight = async () => (await groups()).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((g) => g[0]);
    const strip = (name) => page.locator(`[data-window-group]:has(> header .fm-window-group-name:text-is("${name}")) > header`);
    const look = (name) => strip(name).evaluate((head) => {
      const probe = document.createElement('div');
      probe.style.background = 'var(--accent)';
      probe.style.color = 'var(--accent-foreground)';
      document.body.append(probe);
      const accent = getComputedStyle(probe).backgroundColor;
      const onAccent = getComputedStyle(probe).color;
      probe.remove();
      const s = getComputedStyle(head);
      const body = head.parentElement.querySelector('.fm-window-group-body').getBoundingClientRect();
      return { height: head.getBoundingClientRect().height, background: s.backgroundColor, color: s.color, accent, onAccent,
        bodyTop: body.top, selected: head.parentElement.hasAttribute('data-selected') };
    });

    check(`${mode}: three groups, in the order they were opened`, (await orderLeftToRight()).join() === 'main,voice-lab,docs-refresh', (await orderLeftToRight()).join());
    const rest = await look('main');
    check(`${mode}: at rest the strip is the quiet name tab`, rest.background !== rest.accent && rest.height === 24, JSON.stringify(rest));
    await shot('1-rest');

    // Hover: a little taller, over the panes, filled with the accent.
    await strip('main').hover({ position: { x: 120, y: 8 } });
    await page.waitForTimeout(200);
    const hovered = await look('main');
    check(`${mode}: hovered, the strip grows a little`, hovered.height > rest.height && hovered.height <= rest.height + 4, `${rest.height} -> ${hovered.height}`);
    check(`${mode}: hovered, the strip fills with the accent, its name on the accent's foreground`,
      hovered.background === hovered.accent && hovered.color === hovered.onAccent, JSON.stringify(hovered));
    check(`${mode}: hovered, nothing under the strip moves`, hovered.bodyTop === rest.bodyTop, `${rest.bodyTop} -> ${hovered.bodyTop}`);
    await shot('2-hovered');

    // Click: selected, filled after the pointer leaves.
    await strip('main').click({ position: { x: 120, y: 8 } });
    await page.mouse.move(800, 600);
    await page.waitForTimeout(200);
    const selected = await look('main');
    check(`${mode}: clicked, the strip stays filled (selected)`, selected.selected && selected.background === selected.accent, JSON.stringify(selected));
    check(`${mode}: selected, nothing under the strip moves`, selected.bodyTop === rest.bodyTop);
    await shot('3-selected');
    await page.mouse.click(800, 600);
    await page.waitForTimeout(200);
    const let_go = await look('main');
    check(`${mode}: a press elsewhere lets the selection go`, !let_go.selected && let_go.background !== let_go.accent, JSON.stringify(let_go));

    // Drag main's strip onto docs-refresh's right half: the drop overlay shows there, nothing moves yet.
    const before = await groups();
    const at = Object.fromEntries(before.map(([name, left, top, width, height]) => [name, { left, top, width, height }]));
    const start = { x: at.main.left + 120, y: at.main.top + 8 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const target = { x: at['docs-refresh'].left + at['docs-refresh'].width * 0.9, y: at['docs-refresh'].top + at['docs-refresh'].height / 2 };
    await page.mouse.move(target.x, target.y, { steps: 12 });
    await page.waitForTimeout(200);
    const overlay = await page.evaluate(() => {
      const el = document.querySelector('[data-window-group] .tab-drop-overlay');
      if (!el) return null;
      const g = el.closest('[data-window-group]');
      const r = el.getBoundingClientRect();
      const gr = g.getBoundingClientRect();
      return { group: g.querySelector('.fm-window-group-name').textContent, left: r.left - gr.left, width: r.width, groupWidth: gr.width,
        dragging: !!document.querySelector('[data-window-group][data-dragging]') };
    });
    check(`${mode}: mid-drag, docs-refresh shows the drop overlay on its right half`,
      overlay?.group === 'docs-refresh' && Math.abs(overlay.left - overlay.groupWidth / 2) <= 1 && Math.abs(overlay.width - overlay.groupWidth / 2) <= 1 && overlay.dragging,
      JSON.stringify(overlay));
    check(`${mode}: mid-drag, nothing has moved yet`, JSON.stringify(await groups()) === JSON.stringify(before));
    await shot('4-mid-drag');
    await page.mouse.up();
    await page.waitForTimeout(400);
    check(`${mode}: released, main sits right of docs-refresh`, (await orderLeftToRight()).join() === 'voice-lab,docs-refresh,main', (await orderLeftToRight()).join());
    check(`${mode}: released, the drop overlay is gone`, (await page.locator('.tab-drop-overlay').count()) === 0);
    await page.mouse.move(800, 600);
    await page.waitForTimeout(200);
    await shot('5-moved');

    // Drag docs-refresh onto voice-lab's bottom half: it stacks below voice-lab.
    const now = Object.fromEntries((await groups()).map(([name, left, top, width, height]) => [name, { left, top, width, height }]));
    await page.mouse.move(now['docs-refresh'].left + 100, now['docs-refresh'].top + 8);
    await page.mouse.down();
    await page.mouse.move(now['voice-lab'].left + now['voice-lab'].width / 2, now['voice-lab'].top + now['voice-lab'].height * 0.92, { steps: 12 });
    await page.waitForTimeout(200);
    await shot('6-mid-drag-below');
    await page.mouse.up();
    await page.waitForTimeout(400);
    const stacked = Object.fromEntries((await groups()).map(([name, left, top, width, height]) => [name, { left, top, width, height }]));
    check(`${mode}: released on the bottom half, docs-refresh stacks below voice-lab`,
      stacked['docs-refresh'].left === stacked['voice-lab'].left && stacked['docs-refresh'].top > stacked['voice-lab'].top && stacked.main.left > stacked['voice-lab'].left,
      JSON.stringify(stacked));
    await page.mouse.move(800, 600);
    await shot('7-stacked');

    // Reload: the groups come back where they were left (the arrangement and the saved layout; the window's rails may
    // still be drawing, so not the pixels).
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('fire.split-layout.groups')).layout);
    await page.reload();
    await page.locator('[data-window-group]').nth(2).waitFor({ timeout: 60000 });
    await page.waitForTimeout(800);
    const back = Object.fromEntries((await groups()).map(([name, left, top, width, height]) => [name, { left, top, width, height }]));
    const keptBack = await page.evaluate(() => JSON.parse(localStorage.getItem('fire.split-layout.groups')).layout);
    check(`${mode}: after a reload the groups are where they were left`,
      back['docs-refresh'].left === back['voice-lab'].left && back['docs-refresh'].top > back['voice-lab'].top && back.main.left > back['voice-lab'].left
        && Math.abs(back['voice-lab'].height - back['docs-refresh'].height) <= 1 && JSON.stringify(keptBack) === JSON.stringify(kept),
      JSON.stringify(back));
    await shot('8-after-reload');

    check(`${mode}: no console error`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`group move: ${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
