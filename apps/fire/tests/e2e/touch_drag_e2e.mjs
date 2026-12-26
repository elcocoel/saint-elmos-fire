import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Touch and drag polish (the iPad). Driven by test_touch_drag.py on the no-Orca fixture engine (no agent, no
// tokens).
//   node touch_drag_e2e.mjs <base> [<out dir for the ghost's frames>]
// Three panes (1 | (2 / 3)), the first a long transcript read half way. Checks:
//   - edges: on a coarse pointer (the iPad) a finger 21 px either side of the side panel's edge, a pane divider either
//     way and the dock's top line still grabs it (44 pt across), and the line itself is drawn as before; on a fine
//     pointer (the Mac) the same points are the page beside it, not the edge;
//   - carrying a chat's tab, with the mouse (Chromium and WebKit) and with a finger (Chromium): over the top of
//     another pane every transcript holds still: the wheel doesn't scroll it, a scroll the browser makes on its own
//     (its drag or selection scroll near an edge) is put back in the same frame, nothing is selected and no pan is
//     taken; after a cancel and after a drop each transcript is where it was and takes the pointer again;
//   - the ghost under the pointer is Orca 1.4.301's in Fire's tokens: 8px round, an opaque raised fill at 0.96, a
//     hairline, a shadow, 12px type; in light and in dark, at the Mac's size and the iPad's;
//   - no console error.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const playwright = require('playwright-core');

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const out = process.argv[3] ?? null;
if (out) mkdirSync(out, { recursive: true });
const HISTORY = 'fx~fixture-history';

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const post = async (path, body) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify(body) })).json();

const chats = [HISTORY];
for (const word of ['two', 'three']) {
  const started = await post('/api/workspaces/start', { worktree: 'fx~fixture', agent: 'fixture', prompt: `Carry ${word}` });
  check(`chat ${word} started in the fixture app`, started.ok && started.sessionId, JSON.stringify(started).slice(0, 200));
  chats.push(started.sessionId);
}
const [A, B, C] = chats;
const g = (id, tab) => ({ id, activeTabId: tab, tabOrder: [tab], recentTabIds: [tab] });
const leaf = (groupId) => ({ type: 'leaf', groupId });
const layout = JSON.stringify({ groups: { g1: g('g1', A), g2: g('g2', B), g3: g('g3', C) },
  layout: { type: 'split', direction: 'horizontal', first: leaf('g1'), second: { type: 'split', direction: 'vertical', first: leaf('g2'), second: leaf('g3'), ratio: 0.5 }, ratio: 0.5 },
  focusedGroupId: 'g1' });

const VP = (group) => `[data-tab-group-id="${group}"] .fm-transcript-viewport`;
const TAB = (group) => `[data-tab-group-id="${group}"] [data-testid="sortable-tab"]`;
const READ_AT = 200;

const errors = [];
const browsers = {};
async function open(engineName, { touch = false, scheme = 'light' } = {}) {
  browsers[engineName] ??= await launchBrowser(playwright[engineName], engineName === 'chromium'
    ? { headless: true, args: ['--disable-audio-output', '--js-flags=--max-old-space-size=512'] } : { headless: true });
  const context = await browsers[engineName].newContext({
    viewport: touch ? { width: 1180, height: 820 } : { width: 1440, height: 900 }, deviceScaleFactor: 2,
    hasTouch: touch, colorScheme: scheme,
  });
  await context.addInitScript((kept) => { localStorage.setItem('fire.home', 'fx'); localStorage.setItem('fire.split-layout.fx', kept); }, layout);
  const page = await context.newPage();
  const cutShort = (text) => engineName === 'webkit' && /due to access control checks/.test(text);
  page.on('pageerror', (e) => { if (!cutShort(e.message)) errors.push(e.message); });
  page.on('console', (m) => { if (m.type() === 'error' && engineName === 'chromium') errors.push(m.text()); });
  let cdp = null;
  if (engineName === 'chromium') {
    cdp = await context.newCDPSession(page);
    // The iPad: touch is the main pointer, and it doesn't hover.
    if (touch) await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] });
  }
  await page.goto(base);
  await page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id] .fm-transcript-viewport').length === 3, null, { timeout: 30000 });
  await page.waitForSelector('[data-tab-group-id][data-focused] .se-control-dock', { timeout: 30000 });
  await page.waitForTimeout(800);
  await page.evaluate(([sel, top]) => { document.querySelector(sel).scrollTop = top; }, [VP('g1'), READ_AT]);
  await page.waitForTimeout(200);
  return { context, page, cdp };
}

const top = (page, group = 'g1') => page.evaluate((sel) => Math.round(document.querySelector(sel)?.scrollTop ?? -1), VP(group));
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

// ── edges ──
/** Each edge on screen: its line's centre and which way it runs, and what a pointer 21 px either side of it lands on. */
const probeEdges = (page) => page.evaluate(() => {
  const edges = [
    ['the side panel\'s edge', document.querySelector(".fm-sash[data-sash-size='panel-width']"), '.fm-sash'],
    ['the divider between side-by-side panes', document.querySelector('.tab-group-split-resize-handle.is-vertical'), '.tab-group-split-resize-handle'],
    ['the divider between stacked panes', document.querySelector('.tab-group-split-resize-handle.is-horizontal'), '.tab-group-split-resize-handle'],
    ['the dock\'s top line', document.querySelector('[data-tab-group-id="g1"] .se-control-dock-resize-handle'), '.se-control-dock-resize-handle'],
  ];
  return edges.map(([name, el, owner]) => {
    if (!el) return { name, missing: true };
    const r = el.getBoundingClientRect();
    const across = r.height > r.width; // a line running down is crossed left to right
    // a quarter along: half way down, the stacked panes' divider meets the side-by-side one
    const cx = across ? r.left + r.width / 2 : r.left + r.width / 4, cy = across ? r.top + r.height / 4 : r.top + r.height / 2;
    const hits = [-21, 21].map((d) => {
      const hit = across ? document.elementFromPoint(cx + d, cy) : document.elementFromPoint(cx, cy + d);
      return hit?.closest(owner) === el;
    });
    return { name, hits, box: { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 } };
  });
});

const fine = await open('chromium');
const mac = await probeEdges(fine.page);
await fine.context.close();
const coarse = await open('chromium', { touch: true });
const ipad = await probeEdges(coarse.page);
for (const [i, edge] of ipad.entries()) {
  check(`iPad: a finger 21 px either side of ${edge.name} grabs it (44 pt across)`, !edge.missing && edge.hits.every(Boolean), JSON.stringify(edge));
  const macEdge = mac[i];
  check(`Mac: 21 px either side of ${edge.name} is the page beside it, not the edge`, !macEdge.missing && macEdge.hits.every((h) => !h), JSON.stringify(macEdge));
  const thin = (b) => Math.min(b.w, b.h);
  check(`… ${edge.name} is drawn as before on the iPad (the element keeps its size)`, !edge.missing && !macEdge.missing && thin(edge.box) === thin(macEdge.box),
    `${thin(macEdge.box)} → ${thin(edge.box)}`);
}
await coarse.context.close();

// ── carrying a chat ──
/** Lift pane 2's tab and bring it to the top of pane 1, over its transcript; `step` moves the pointer or the finger. */
async function carry(page, step) {
  const tab = await page.locator(TAB('g2')).first().boundingBox();
  const vp = await page.locator(VP('g1')).boundingBox();
  const from = { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 };
  const to = { x: vp.x + vp.width / 2, y: vp.y + 6 };
  await step.down(from);
  for (let i = 1; i <= 16; i += 1) await step.move({ x: from.x + ((to.x - from.x) * i) / 16, y: from.y + ((to.y - from.y) * i) / 16 });
  for (let i = 0; i < 8; i += 1) await step.move({ x: to.x + (i % 2 ? 3 : -3), y: to.y });
  return to;
}
const mouse = (page) => ({
  down: async (p) => { await page.mouse.move(p.x, p.y); await page.mouse.down(); },
  move: async (p) => { await page.mouse.move(p.x, p.y); await page.waitForTimeout(16); },
  up: () => page.mouse.up(),
});
const finger = (page, cdp) => {
  const send = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1 }] : [] });
  return {
    down: async (p) => { await send('touchStart', p); await page.waitForTimeout(400); }, // the hold that lifts it
    move: async (p) => { await send('touchMove', p); await page.waitForTimeout(16); },
    up: () => send('touchEnd'),
  };
};
// Orca's test id; before it, the ported markup's own classes.
const GHOST_SELECTOR = '[data-testid="tab-drag-preview"], .pointer-events-none.flex.h-full.w-full.items-center';
const heldState = (page) => page.evaluate(([sel, GHOST]) => {
  const v = document.querySelector(sel);
  const cs = getComputedStyle(v);
  return { held: v.hasAttribute('data-held'), pointer: cs.pointerEvents, touch: cs.touchAction, select: cs.userSelect || cs.webkitUserSelect,
    selected: getSelection()?.toString() ?? '', ghost: !!document.querySelector(GHOST) };
}, [VP('g1'), GHOST_SELECTOR]);

async function carryChecks(label, page, step, { wheel }) {
  const before = await top(page);
  const at = await carry(page, step);
  const state = await heldState(page);
  check(`${label}: carrying a tab to the top of another pane lifts it (the ghost shows)`, state.ghost);
  check(`${label}: … every transcript is held: no pointer, no pan, no selection`, state.held && state.pointer === 'none' && state.touch === 'none'
    && state.select === 'none' && state.selected === '', JSON.stringify(state));
  if (wheel) {
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(250);
    check(`${label}: … the wheel over the transcript doesn't scroll it`, (await top(page)) === before, `${before} → ${await top(page)}`);
  }
  // What the browser's own drag or selection scroll near an edge does: it moves the reader.
  await page.evaluate((sel) => { document.querySelector(sel).scrollTop -= 120; }, VP('g1'));
  await frames(page);
  check(`${label}: … a scroll the browser makes on its own is put back in the same frame`, (await top(page)) === before, `${before} → ${await top(page)}`);
  for (let i = 0; i < 6; i += 1) await step.move({ x: at.x, y: at.y - 2 * i }); // up over the tab strip
  check(`${label}: … still where it was after moving up over the strip`, (await top(page)) === before, `${before} → ${await top(page)}`);
  await page.keyboard.press('Escape');
  await step.up();
  await page.waitForTimeout(250);
  const after = await heldState(page);
  check(`${label}: a cancel leaves the transcript where it was, taking the pointer again`, (await top(page)) === before && !after.held
    && after.pointer !== 'none', `${before} → ${await top(page)} ${JSON.stringify(after)}`);
}

async function dropChecks(label, page, step) {
  // Pane 2's chat dropped into pane 3: pane 1 is not touched and its reader stays where it was.
  const before = await top(page);
  const tab = await page.locator(TAB('g2')).first().boundingBox();
  const target = await page.locator(VP('g3')).boundingBox();
  const from = { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 };
  const via = (await page.locator(VP('g1')).boundingBox());
  const to = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
  await step.down(from);
  const path = [{ x: via.x + via.width / 2, y: via.y + 6 }, to];
  let p = from;
  for (const next of path) {
    for (let i = 1; i <= 10; i += 1) await step.move({ x: p.x + ((next.x - p.x) * i) / 10, y: p.y + ((next.y - p.y) * i) / 10 });
    p = next;
  }
  await page.evaluate((sel) => { document.querySelector(sel).scrollTop -= 90; }, VP('g1'));
  await frames(page);
  await step.up();
  await page.waitForTimeout(600);
  const panes = await page.evaluate(() => document.querySelectorAll('[data-tab-group-id]').length);
  check(`${label}: a drop into another pane lands (two panes left)`, panes === 2, `${panes} panes`);
  const held = await page.evaluate(() => document.querySelectorAll('[data-held]').length);
  check(`${label}: … and pane 1's transcript is where it was, nothing held`, (await top(page)) === before && held === 0, `${before} → ${await top(page)}, ${held} held`);
}

for (const engineName of ['chromium', 'webkit']) {
  const { context, page } = await open(engineName);
  await carryChecks(`${engineName}, mouse`, page, mouse(page), { wheel: true });
  await dropChecks(`${engineName}, mouse`, page, mouse(page));
  await context.close();
}
{
  const { context, page, cdp } = await open('chromium', { touch: true });
  await carryChecks('chromium, finger', page, finger(page, cdp), { wheel: false });
  await dropChecks('chromium, finger', page, finger(page, cdp));
  await context.close();
}

// ── the ghost ──
for (const [device, touch] of [['Mac', false], ['iPad', true]]) {
  for (const scheme of ['light', 'dark']) {
    const { context, page, cdp } = await open('chromium', { touch, scheme });
    const step = touch ? finger(page, cdp) : mouse(page);
    const tab = await page.locator(TAB('g2')).first().boundingBox();
    const vp = await page.locator(VP('g1')).boundingBox();
    const from = { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 };
    const to = { x: vp.x + vp.width * 0.35, y: vp.y + vp.height * 0.6 };
    await step.down(from);
    for (let i = 1; i <= 16; i += 1) await step.move({ x: from.x + ((to.x - from.x) * i) / 16, y: from.y + ((to.y - from.y) * i) / 16 });
    await page.waitForTimeout(200);
    const look = await page.evaluate((GHOST) => {
      const ghost = document.querySelector(GHOST);
      if (!ghost) return null;
      const probe = document.createElement('div');
      probe.style.cssText = 'background: var(--surface-elevated); border-color: var(--hairline); color: var(--text-primary)';
      document.body.append(probe);
      const want = getComputedStyle(probe);
      const cs = getComputedStyle(ghost);
      const r = ghost.getBoundingClientRect();
      const result = { radius: cs.borderTopLeftRadius, fill: cs.backgroundColor, wantFill: want.backgroundColor, border: `${cs.borderTopWidth} ${cs.borderTopColor}`,
        wantBorder: `1px ${want.borderTopColor}`, color: cs.color, wantColor: want.color, shadow: cs.boxShadow, size: cs.fontSize, opacity: cs.opacity,
        x: r.x, y: r.y, w: r.width, h: r.height };
      probe.remove();
      return result;
    }, GHOST_SELECTOR);
    const label = `the ghost, ${device}, ${scheme}`;
    check(`${label}: Orca's 8px corner`, look?.radius === '8px', look?.radius);
    check(`${label}: an opaque raised fill, the page's own`, look && look.fill === look.wantFill && !/rgba\(.*, 0\)$/.test(look.fill), `${look?.fill} want ${look?.wantFill}`);
    check(`${label}: a touch of see-through, still readable (0.96)`, look?.opacity === '0.96', look?.opacity);
    check(`${label}: a hairline, a shadow, the page's ink at 12px`, look && look.border === look.wantBorder && look.shadow !== 'none'
      && look.color === look.wantColor && look.size === '12px', look && `${look.border} · ${look.shadow.slice(0, 40)} · ${look.color} · ${look.size}`);
    if (out && look) {
      await page.screenshot({ path: `${out}/ghost-${device.toLowerCase()}-${scheme}.png`,
        clip: { x: look.x - 28, y: look.y - 20, width: Math.max(220, look.w + 56), height: look.h + 52 } });
    }
    await page.keyboard.press('Escape');
    await step.up();
    await context.close();
  }
}

check('no console error', errors.length === 0, errors.slice(0, 3).join(' | '));
for (const b of Object.values(browsers)) await b.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
