// Every tab row keeps every tab whole and its × in reach, at any width and tab count, in a bot's group and an ordinary
// one, with a mouse and with a finger, in Chromium and WebKit. Drawn by Fire's own TabGroupPanel with Fire's CSS
// (tab-row-fit/fixture.tsx, served by Vite with the apps' preset), measured in the real browser engines, headless.
//
// What it holds, per row:
//   - a tab is never wider than the row has room for: no tab is cut by the strip while the row still has room after
//     its "+" (v0.2.83: the last tab of a bot's group hard-cut mid-word, its × gone, with empty room after the "+");
//   - a tab's × lies inside its tab, inside the strip's visible box, and a press there lands on it;
//   - with room to spare a tab shows its whole name (up to Orca's 300px maximum);
//   - a tab is never narrower than its minimum, Orca's 144px (--size-tab-min), or the row's room for tabs when that is
//     less; at the minimum its name stays legible: its whole name or at least LEGIBLE px of it (about seven letters),
//     beside its mark and its × (the iPad, v0.2.85: ten chats in a row shrank to bare marks and × and nothing told them
//     apart);
//   - the "+" follows the last tab, and the "+" and a bot's page button stay inside the pane;
//   - the open tab's line is exactly as thin as the line beside an agent's reply (SpeakerTurn).
// Only when the tabs at their minimum can't share the row does the strip scroll; then the open tab is whole and its × in reach,
// and at rest, wherever it was sent (its start, a part of the way, its far end), no tab is cut at the strip's start.
//   tsx --test packages/transcript/test/tab-row-fit.test.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, webkit, type Browser, type Page } from 'playwright-core';
import { elmoVite } from '../../composer-voice/vite-preset.ts';
import { launchBrowser } from '../../../tools/test-browser.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'tab-row-fit');

type Row = { id: string; width: number; bot: boolean; titles: string[]; active: number };
const SQUARES = 64; // two of a row's squares (--size-row, 2rem): a tab's mark and its ×
const MIN = 144; // a tab's minimum (--size-tab-min, 9rem): Orca's
const MAX = 300; // a tab's maximum (drop-indicator.ts, Orca's): a longer name is cut there, whatever the room
const LEGIBLE = 56; // at its minimum, a tab shows its whole name or at least this much of it: about seven letters
const WIDTHS = [1366, 900, 690, 520, 400, 320, 300, 220, 160, 120];
const NAMES = [
  ['Home'],
  ['Home', '∗ Home'],
  ['Home', 'Process Renewal', 'SHOP Website'],
  ['Home', 'Notes', 'A much longer name for a chat about the release', 'Terminal', 'Inbox'],
  // A heavy user's group: ten chats with real names.
  ['Home', 'Process Renewal', 'SHOP Website', 'Release notes v0.3', 'Inbox triage', 'Voice ID tuning', 'Landing page copy',
    'Garden planner', 'Tax paperwork 2026', 'iPad panes'],
];
const ROWS: Row[] = WIDTHS.flatMap((width) => NAMES.flatMap((titles) => [true, false].map((bot) => ({
  id: `${bot ? 'bot' : 'chat'}-${titles.length}-${width}`, width, bot, titles, active: 0,
}))));
// The last tab open too: the open tab gets the × at rest, and a revealed strip scrolls to it.
ROWS.push(...ROWS.filter((row) => row.titles.length > 1).map((row) => ({ ...row, id: `${row.id}-last`, active: row.titles.length - 1 })));

const SLOW_MS = 300_000; // Vite builds the page as the first browser asks for it: on a busy computer that takes minutes

let server: ViteDevServer;
let base: string;
const browsers: Browser[] = [];
let cacheDir: string;

before(async () => {
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-row-fit-'));
  const preset = elmoVite({ app: fixture, mode: 'development' });
  server = await createServer({
    ...preset, configFile: false, root: fixture, cacheDir, logLevel: 'error', clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  });
  await server.listen();
  base = server.resolvedUrls!.local[0];
});

after(async () => {
  await Promise.all(browsers.map((b) => b.close()));
  await server?.close();
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

type Facts = {
  id: string; pane: number; strip: { left: number; right: number; scrolls: boolean }; plus: { left: number; right: number } | null;
  rowEnd: { left: number; right: number } | null; spare: number; room: number;
  tabs: { title: string; active: boolean; left: number; right: number; whole: boolean; named: boolean; marked: boolean; nameShown: number;
    x: { left: number; right: number; hit: boolean } | null }[];
}[];

async function measure(page: Page, rows: Row[]): Promise<Facts> {
  await page.evaluate((rows) => (window as unknown as { mountRows: (r: unknown) => void }).mountRows(rows), rows);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page.evaluate((rows) => (window as unknown as { measureRows: (r: unknown) => Facts }).measureRows(rows), rows);
}

function judge(facts: Facts, where: string): string[] {
  const bad: string[] = [];
  for (const row of facts) {
    const at = `${where} ${row.id} (${row.pane}px)`;
    const roomy = row.spare > 1;
    for (const tab of row.tabs) {
      const name = `${at} tab "${tab.title}"`;
      if (!tab.x) { bad.push(`${name}: no ×`); continue; }
      if (tab.x.left < tab.left - 0.5 || tab.x.right > tab.right + 0.5) bad.push(`${name}: its × lies outside it`);
      if (!row.strip.scrolls || tab.active || roomy) {
        if (!tab.whole) bad.push(`${name}: cut by the strip (${tab.left.toFixed(0)}–${tab.right.toFixed(0)} in ${row.strip.left.toFixed(0)}–${row.strip.right.toFixed(0)})`);
        if (!tab.x.hit) bad.push(`${name}: a press on its × misses it`);
      }
      if (roomy && !tab.named && tab.right - tab.left < MAX - 1.5) bad.push(`${name}: its name is cut with ${row.spare.toFixed(0)}px to spare`);
      // Narrowed tabs keep their mark beside their ×: the strip scrolls before a tab is a bare ×.
      if (tab.right - tab.left >= SQUARES && !tab.marked) bad.push(`${name}: ${(tab.right - tab.left).toFixed(0)}px wide and its mark cut`);
      const width = tab.right - tab.left;
      const floor = Math.min(MIN, row.room);
      if (width < floor - 1.5) bad.push(`${name}: narrowed to ${width.toFixed(0)}px, under its minimum ${floor.toFixed(0)}px`);
      if (width >= MIN - 1.5 && !tab.named && tab.nameShown < LEGIBLE) bad.push(`${name}: ${width.toFixed(0)}px wide and only ${tab.nameShown.toFixed(0)}px of its name shows`);
    }
    if (row.strip.scrolls && roomy) bad.push(`${at}: the strip scrolls with ${row.spare.toFixed(0)}px to spare`);
    if (row.plus && row.plus.left < row.strip.right - 0.5) bad.push(`${at}: the + lies over the tabs`);
    for (const [what, c] of [['+', row.plus], ['page button', row.rowEnd]] as const) {
      if (c && (c.left < -0.5 || c.right > row.pane + 0.5)) bad.push(`${at}: the ${what} is outside the pane`);
    }
  }
  return bad;
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]] as const) {
  for (const touch of [false, true]) {
    test(`tab rows keep every tab whole and its × in reach: ${engine}, ${touch ? 'a finger' : 'a mouse'}`, async () => {
      const browser = await launchBrowser(type, { timeout: SLOW_MS });
      browsers.push(browser);
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, hasTouch: touch });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(base, { timeout: SLOW_MS });
      await page.waitForFunction(() => 'mountRows' in window, null, { timeout: SLOW_MS });
      await page.evaluate(() => document.fonts.ready);
      const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
      assert.equal(coarse, touch, `${engine}: (pointer: coarse) is ${coarse}`);
      const bad: string[] = [];
      // A few rows at a time, so each stays in the viewport and elementFromPoint sees it.
      for (let i = 0; i < ROWS.length; i += 10) bad.push(...judge(await measure(page, ROWS.slice(i, i + 10)), engine));
      // At rest a scrolled strip starts on a whole tab, at any place it was sent to, its far end too.
      for (const share of [0.37, 0.5, 1]) {
        for (let i = 0; i < ROWS.length; i += 10) {
          const rows = ROWS.slice(i, i + 10);
          await measure(page, rows);
          const rest = await page.evaluate(({ rows, share }) => (window as unknown as { restRows: (r: unknown, s: number) => Promise<{ id: string; scroll: number; furthest: number; cut: { left: number; right: number } | null }[]> }).restRows(rows, share), { rows, share });
          for (const row of rest) if (row.cut) bad.push(`${engine} ${row.id}: sent to ${share} and at rest at ${row.scroll.toFixed(0)} of ${row.furthest.toFixed(0)}, a tab is cut at its start (${row.cut.left.toFixed(0)}–${row.cut.right.toFixed(0)})`);
        }
      }
      // The open tab's line is as thin as the line beside an agent's reply (in a row of several tabs; one tab has none).
      await measure(page, [ROWS.find((row) => row.titles.length === 3 && row.width === 690 && row.bot)!]);
      const lines = await page.evaluate(() => (window as unknown as { lineThickness: () => { reply: number; tabLine: number | null } }).lineThickness());
      assert.ok(lines.reply > 0, `${engine}: the reply has its line`);
      assert.equal(lines.tabLine, lines.reply, `${engine}: the open tab's line is the reply line's thickness`);
      assert.deepEqual(errors, []);
      assert.deepEqual(bad, [], `\n${bad.join('\n')}`);
      await context.close();
    });
  }
}
