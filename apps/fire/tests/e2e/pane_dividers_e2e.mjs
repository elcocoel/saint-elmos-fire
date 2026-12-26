import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Pane dividers as in Orca 1.4.301. Driven by test_pane_dividers.py on the no-Orca fixture engine (no agent, no tokens).
//   node pane_dividers_e2e.mjs <base> [<out dir for frames>]      PANE_DIVIDERS_BROWSER=webkit for the Mac shell's engine
// Checks, on four chats laid out by panes.arrange (an agent's command, as the user's own agent would send it):
//   - the grid is built as in Orca, columns first: chats read left to right then down, the line between the columns runs
//     the full height, each column has its own line between its two panes;
//   - each column's line moves only that column's two panes, and the other column's line stays where it was;
//   - the line between the columns moves the whole column (it is one split, as in Orca) and leaves each column's line
//     where it was;
//   - the line follows the hand from where it was grabbed (a grab off the line's centre doesn't jump it);
//   - a click on a line without a move writes nothing; a window blur ends a drag where it was and later moves do nothing;
//   - a line stops at Orca's minimum, 15% of its split; a reload keeps every size;
//   - a layout saved before this change (rows first) loads as it was and each row's line moves on its own;
//   - no console error.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const playwright = require('playwright-core');
const engineName = process.env.PANE_DIVIDERS_BROWSER === 'webkit' ? 'webkit' : 'chromium';

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const out = process.argv[3] ?? null;
if (out) mkdirSync(out, { recursive: true });
const HISTORY = 'fx~fixture-history';
const KEPT = 'fire.split-layout.fx';

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const post = async (path, body) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify(body) })).json();
const surface = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });

// Three more chats beside the fixture's own: four panes.
const chats = [HISTORY];
for (const word of ['two', 'three', 'four']) {
  const started = await post('/api/workspaces/start', { worktree: 'fx~fixture', agent: 'fixture', prompt: `Pane ${word}` });
  check(`chat ${word} started in the fixture app`, started.ok && started.sessionId, JSON.stringify(started).slice(0, 200));
  chats.push(started.sessionId);
}
const [A, B, C, D] = chats;

const browser = await launchBrowser(playwright[engineName], engineName === 'chromium'
  ? { headless: true, args: ['--disable-audio-output', '--js-flags=--max-old-space-size=512'] } : { headless: true });
const errors = [];
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript((kept) => {
  localStorage.setItem('fire.home', 'fx');
  // Count the panes' saves, so a click that changes nothing can be seen to write nothing.
  const set = Storage.prototype.setItem;
  window.__paneSaves = 0;
  Storage.prototype.setItem = function (key, value) {
    if (key === kept && this.getItem(key) !== value) window.__paneSaves += 1;
    return set.call(this, key, value);
  };
}, KEPT);
const page = await context.newPage();
// WebKit logs its own viewport notice as a console error, and a fetch that a reload cuts short as "… due to access
// control checks" (an uncaught rejection there); neither is about the panes, so in WebKit those two don't count.
const cutShort = (text) => engineName === 'webkit' && /due to access control checks/.test(text);
page.on('pageerror', (e) => { if (!cutShort(e.message)) errors.push(e.message); });
page.on('console', (m) => { if (m.type() === 'error' && engineName === 'chromium') errors.push(m.text()); });

const fourPanes = () => page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 4, null, { timeout: 30000 });

/** Each chat's pane box (by chat id). */
const boxes = () => page.evaluate((ids) => Object.fromEntries(ids.map((id) => {
  const pane = document.querySelector(`[data-tab-group-id] [data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]');
  const r = pane?.getBoundingClientRect();
  return [id, r ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null];
})), chats);

/** The lines on screen: their centre, their box and which way they run. */
const lines = () => page.evaluate(() => [...document.querySelectorAll('.tab-group-split-resize-handle')].map((handle) => {
  const r = handle.getBoundingClientRect();
  return { vertical: handle.classList.contains('is-vertical'), x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, w: r.width, h: r.height };
}));

let frame = 0;
const shot = async (name) => { if (out) await page.screenshot({ path: `${out}/${String(++frame).padStart(2, '0')}-${name}.png` }); };

/** Drag from a point by (dx, dy) in steps, a frame kept halfway and held at the end. */
async function drag(from, dx, dy, name) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const steps = 12;
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(from.x + (dx * i) / steps, from.y + (dy * i) / steps);
    if (i === steps / 2) await shot(`${name}-during`);
  }
  await shot(`${name}-held`);
  await page.mouse.up();
  await page.waitForTimeout(250);
}

const near = (a, b, slack = 2) => Math.abs(a - b) <= slack;
const same = (p, q) => near(p.x, q.x) && near(p.y, q.y) && near(p.w, q.w) && near(p.h, q.h);
const saves = () => page.evaluate(() => window.__paneSaves);
const kept = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), KEPT);

// ── the grid, from the agent's command ──
await page.goto(base);
// The page answers an agent once it has its chats; until then the command says the surface or chat isn't there.
let laid = null;
for (const deadline = Date.now() + 30000; Date.now() < deadline;) {
  laid = await surface('panes.arrange', { chats: [A, B, C, D] });
  if (laid.ok) break;
  await page.waitForTimeout(500);
}
check('panes.arrange lays the four chats out, columns first: (1 / 2) | (3 / 4)', laid.ok && laid.result?.view?.layout === '(1 / 2) | (3 / 4)',
  `${laid.result?.said ?? laid.message} · ${laid.result?.view?.layout}`);
await fourPanes();
await page.waitForTimeout(400);
let at = await boxes();
await shot('grid');
check('chats read left to right, then down', at[A] && at[B] && at[C] && at[D] && near(at[A].y, at[B].y) && at[B].x > at[A].x
  && near(at[C].x, at[A].x) && at[C].y > at[A].y && near(at[D].x, at[B].x) && near(at[D].y, at[C].y), JSON.stringify(at));
let seen = await lines();
const middle = seen.find((l) => l.vertical);
const leftLine = seen.find((l) => !l.vertical && l.x < at[B].x);
const rightLine = seen.find((l) => !l.vertical && l.x > at[B].x);
check('three lines: one between the columns, the full height; one in each column', seen.length === 3 && middle && leftLine && rightLine
  && near(middle.h, at[A].h + at[C].h + leftLine.h, 3), JSON.stringify(seen));

// The left column's line, grabbed 2px below its centre, 120px down.
let before = at;
await drag({ x: leftLine.x, y: leftLine.y + 2 }, 0, 120, 'left-column-line');
at = await boxes();
check('the left column\'s line moves its two panes, by the hand\'s travel (no jump to the pointer)', near(at[A].h, before[A].h + 120, 0.5)
  && near(at[C].h, before[C].h - 120, 0.5), `1 h ${before[A].h} → ${at[A].h}, 3 h ${before[C].h} → ${at[C].h}`);
check('… and leaves the right column as it was', same(at[B], before[B]) && same(at[D], before[D]), JSON.stringify({ b: at[B], d: at[D] }));
seen = await lines();
check('… and the right column\'s line and the middle line stay put', near(seen.find((l) => !l.vertical && l.x > at[B].x)?.y, rightLine.y)
  && near(seen.find((l) => l.vertical)?.x, middle.x), JSON.stringify(seen));
let layout = (await kept())?.layout;
check('the drag is kept on the left column\'s own split only', layout?.first?.ratio > 0.6 && layout?.second?.ratio === 0.5 && layout?.ratio === 0.5,
  JSON.stringify({ middle: layout?.ratio, left: layout?.first?.ratio, right: layout?.second?.ratio }));

// The right column's line, 100px up.
before = at;
await drag({ x: rightLine.x, y: rightLine.y }, 0, -100, 'right-column-line');
at = await boxes();
check('the right column\'s line moves only the right column', near(at[B].h, before[B].h - 100, 1) && near(at[D].h, before[D].h + 100, 1)
  && same(at[A], before[A]) && same(at[C], before[C]), `2 h ${before[B].h} → ${at[B].h}; 1 ${JSON.stringify(at[A])}`);

// The line between the columns, 150px right: one split, so the whole column moves, as in Orca.
before = at;
seen = await lines();
const middleNow = seen.find((l) => l.vertical);
await drag({ x: middleNow.x, y: at[A].y + at[A].h / 2 }, 150, 0, 'middle-line');
at = await boxes();
check('the line between the columns moves both panes on each side (one split, as in Orca)', near(at[A].w, before[A].w + 150, 1)
  && near(at[C].w, before[C].w + 150, 1) && near(at[B].w, before[B].w - 150, 1) && near(at[D].w, before[D].w - 150, 1),
  `1 w ${before[A].w} → ${at[A].w}, 3 w ${before[C].w} → ${at[C].w}`);
check('… and leaves each column\'s own line where it was', [A, B, C, D].every((id) => near(at[id].h, before[id].h) && near(at[id].y, before[id].y)));

// A click on a line, with no move, changes nothing and writes nothing.
before = at;
const savedBefore = await saves();
seen = await lines();
const clickAt = seen.find((l) => !l.vertical && l.x < at[B].x);
await page.mouse.click(clickAt.x, clickAt.y + 1);
await page.waitForTimeout(250);
at = await boxes();
check('a click on a line moves nothing and saves nothing', [A, B, C, D].every((id) => same(at[id], before[id])) && (await saves()) === savedBefore,
  `saves ${savedBefore} → ${await saves()}`);

// A window blur ends a drag where it was; later moves do nothing.
before = at;
await page.mouse.move(clickAt.x, clickAt.y);
await page.mouse.down();
await page.mouse.move(clickAt.x, clickAt.y + 30, { steps: 4 });
await page.evaluate(() => window.dispatchEvent(new Event('blur')));
await page.mouse.move(clickAt.x, clickAt.y + 200, { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(250);
at = await boxes();
check('a window blur ends the drag where it was; the moves after it do nothing', near(at[A].h, before[A].h + 30, 1), `1 h ${before[A].h} → ${at[A].h}`);
layout = (await kept())?.layout;
check('… and that size is kept', Math.abs(layout?.first?.ratio * (at[A].h + at[C].h) - at[A].h) < 2, JSON.stringify(layout?.first?.ratio));

// Orca's minimum: a line stops at 15% of its split.
seen = await lines();
const left2 = seen.find((l) => !l.vertical && l.x < at[B].x);
await drag({ x: left2.x, y: left2.y }, 0, -2000, 'left-column-minimum');
at = await boxes();
const column = at[A].h + at[C].h;
check('a line stops at Orca\'s minimum (15% of its split)', at[A].h >= column * 0.14 && at[A].h <= column * 0.16, `1 h ${at[A].h} of ${column}`);

// A reload keeps every size.
const left = at;
await page.reload();
await fourPanes();
await page.waitForTimeout(400);
at = await boxes();
check('a reload keeps every pane\'s size', [A, B, C, D].every((id) => same(at[id], left[id])), JSON.stringify({ left, at }));
await shot('reloaded');

// A layout saved before this change (rows first) loads as it was; each row's line moves on its own.
const g = (id, tab) => ({ id, activeTabId: tab, tabOrder: [tab], recentTabIds: [tab] });
const leaf = (groupId) => ({ type: 'leaf', groupId });
const split = (direction, first, second, ratio = 0.5) => ({ type: 'split', direction, first, second, ratio });
const rowsFirst = { groups: { ga: g('ga', A), gb: g('gb', B), gc: g('gc', C), gd: g('gd', D) },
  layout: split('vertical', split('horizontal', leaf('ga'), leaf('gb'), 0.4), split('horizontal', leaf('gc'), leaf('gd'))), focusedGroupId: 'ga' };
await page.evaluate(([key, value]) => localStorage.setItem(key, value), [KEPT, JSON.stringify(rowsFirst)]);
await page.reload();
await fourPanes();
await page.waitForTimeout(400);
at = await boxes();
check('a layout saved rows first loads as it was', near(at[A].y, at[B].y) && near(at[C].y, at[D].y) && at[C].y > at[A].y
  && near(at[A].w / (at[A].w + at[B].w), 0.4, 0.01), JSON.stringify(at));
before = at;
seen = await lines();
const topLine = seen.find((l) => l.vertical && l.y < at[C].y);
await drag({ x: topLine.x, y: topLine.y }, 120, 0, 'saved-rows-top-line');
at = await boxes();
check('… and its top row\'s line moves only the top row', near(at[A].w, before[A].w + 120, 1) && same(at[C], before[C]) && same(at[D], before[D]),
  `1 w ${before[A].w} → ${at[A].w}`);
layout = (await kept())?.layout;
check('… and it is still kept rows first', layout?.direction === 'vertical' && layout?.first?.direction === 'horizontal', JSON.stringify(layout?.direction));

check('no console error', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
