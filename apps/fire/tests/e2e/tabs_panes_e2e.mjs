import { launchBrowser } from '../../../../tools/test-browser.mjs';
// A chat's working sign where it is drawn, and its name edited in place. Driven by
// test_tabs_panes.py on the no-Orca fixture engine (no agent, no tokens).
//   node tabs_panes_e2e.mjs <base>
// Checks, in a split (the left pane selected, the right showing another chat at work):
//   - Fire's black "Working" row never appears, at rest or while a turn runs;
//   - a chat at work, selected or not: its tab and its agent mark carry the working mark (the mark breathes) and the
//     light beside the x is hidden; its pane carries it too, and the transcript's bottom light rises (opacity 1), one canvas
//     with its own WebGL context, standing on the pane's bottom edge, or on the composer's top edge in the selected pane;
//   - the selected chat's sign comes with the turn and goes when it ends; its light fades back to 0 and gives its canvas back;
//   - nothing moves: the dock and the transcript's bottom edge stay where they were at rest;
//   - the light's canvas is clear where unlit (premultiplied, never an opaque sheet), so with the pane's surface missing
//     for a frame (a tile not painted yet, under load) it still only lights: no dark or white square;
//   - reduced motion: the mark and the light hold still, and the light beside the x shows instead;
//   - no graphics chip (the processor draws WebGL): the light shows and stands still;
//   - focusing the other pane and back: both transcripts stay mounted (the same elements), the reader where they were;
//   - renaming in place: the tab keeps its width, the field has the label's type and tone, no stroke, no fill, the name
//     selected; Escape drops it;
//   - no console error.
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const HISTORY = 'fx~fixture-history';
const LONG = Array(120).fill('one more careful step').join(' ');

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate().catch(() => null);
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}
const post = async (path, body) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify(body) })).json();

// The right pane's chat: started with words long enough to keep it at work through the run.
const started = await post('/api/workspaces/start', { worktree: 'fx~fixture', agent: 'fixture', prompt: `Keep at it ${LONG} ${LONG} ${LONG}` });
const OTHER = started.sessionId;
check('a second chat at work in the fixture app', started.ok && OTHER, JSON.stringify(started));

const g = (id, active, tabs) => ({ id, activeTabId: active, tabOrder: tabs, recentTabIds: [...tabs].reverse() });
const layout = JSON.stringify({
  groups: { g1: g('g1', HISTORY, [HISTORY]), g2: g('g2', OTHER, [OTHER]) },
  layout: { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'g1' }, second: { type: 'leaf', groupId: 'g2' }, ratio: 0.5 },
  focusedGroupId: 'g1',
});

const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--js-flags=--max-old-space-size=512'] });
const errors = [];
// The test browser draws WebGL on the processor, where the light stands still: `chip` answers with a graphics chip's name.
async function open(reducedMotion, chip = true) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion });
  await context.addInitScript((layout) => {
    localStorage.setItem('fire.home', 'fx');
    localStorage.setItem('fire.split-layout.fx', layout);
  }, layout);
  await context.addInitScript((chip) => {
    window.lightDraws = 0;
    const { drawArrays, getParameter } = WebGLRenderingContext.prototype;
    WebGLRenderingContext.prototype.drawArrays = function (...args) { window.lightDraws++; return drawArrays.apply(this, args); };
    if (chip) WebGLRenderingContext.prototype.getParameter = function (name) {
      return name === 0x9246 ? 'ANGLE (Intel, Intel(R) UHD Graphics 620)' : getParameter.call(this, name); // UNMASKED_RENDERER_WEBGL
    };
  }, chip);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base);
  await page.waitForSelector('[data-tab-group-id][data-focused] .se-control-dock', { timeout: 30000 });
  return { context, page };
}
const drawsIn = async (page, ms) => { const at = () => page.evaluate(() => window.lightDraws); const before = await at(); await sleep(ms); return await at() - before; };
const facts = (page) => page.evaluate(([history, other]) => {
  const pane = (id) => document.querySelector(`[data-tab-group-id] [data-tab-id="${id}"]`)?.closest('[data-tab-group-id]');
  const tab = (id) => document.querySelector(`[data-testid="sortable-tab"][data-tab-id="${id}"]`);
  const light = (id) => {
    const glow = pane(id)?.querySelector('.fm-working-light');
    if (!glow) return null;
    // the working light: its box fades; while it is on, one canvas holds the pane's own WebGL context
    const canvas = glow.querySelector(':scope > canvas');
    const gl = canvas?.getContext('webgl');
    // where it stands: its box's bottom against the pane's bottom and the top of the pane's composer (its dock)
    const at = (r) => Math.round(r * 10) / 10;
    const paneDock = pane(id)?.querySelector('.se-control-dock');
    return { opacity: Number(getComputedStyle(glow).opacity), canvas: !!canvas, live: !!gl && !gl.isContextLost(),
      size: canvas ? [canvas.width, canvas.height] : null, bottom: at(glow.getBoundingClientRect().bottom),
      paneBottom: at(glow.parentElement.getBoundingClientRect().bottom), composerTop: paneDock ? at(paneDock.getBoundingClientRect().top) : null };
  };
  const sign = (id) => {
    const t = tab(id);
    const mark = t?.querySelector('.fm-glyph');
    const dot = t?.querySelector(".fm-dot[data-s='working']");
    return { tab: t?.hasAttribute('data-working') ?? false, mark: mark?.hasAttribute('data-working') ?? false,
      markAnimation: mark ? getComputedStyle(mark).animationName : null,
      dotShown: dot ? getComputedStyle(dot).display !== 'none' : false };
  };
  const focused = document.querySelector('[data-tab-group-id][data-focused]');
  const dock = focused?.querySelector('.se-control-dock')?.getBoundingClientRect();
  const host = focused?.querySelector('.fm-rail-host')?.getBoundingClientRect();
  return {
    bar: !!document.querySelector('[data-turn-lifecycle]'),
    selected: { pane: pane(history)?.hasAttribute('data-working') ?? false, ...sign(history), light: light(history) },
    other: { pane: pane(other)?.hasAttribute('data-working') ?? false, ...sign(other), light: light(other) },
    dockTop: dock ? Math.round(dock.top * 10) / 10 : null,
    edge: host ? Math.round(host.bottom * 10) / 10 : null,
  };
}, [HISTORY, OTHER]);

try {
  // ── motion allowed ──
  const { context, page } = await open('no-preference');
  const other = await waitFor(async () => { const f = await facts(page); return f.other.pane && f.other.light?.opacity === 1 ? f : null; }, 15000);
  check('the chat at work in the pane that is not selected: its pane carries the mark and its light has risen', !!other, JSON.stringify(other?.other));
  // A tab shows a chat exactly as the side panel's row does, so the logo breathes
  // and the row's light beside the x shows too; no tab-only hidden light.
  check('its tab and its agent mark carry the working mark; the mark breathes; the light beside the x shows, as in the side panel row',
    other && other.other.tab && other.other.mark && other.other.markAnimation === 'fm-pulse' && other.other.dotShown, JSON.stringify(other?.other));
  check('its light runs while it works: one canvas with its own live WebGL context', other?.other.light?.canvas && other.other.light.live && other.other.light.size?.[0] > 0,
    JSON.stringify(other?.other.light));
  check('with no composer in its pane, its light stands on the pane\'s bottom edge',
    other?.other.light && other.other.light.composerTop === null && Math.abs(other.other.light.bottom - other.other.light.paneBottom) < 1, JSON.stringify(other?.other.light));
  const moves = await drawsIn(page, 1000);
  check('on a graphics chip it moves', moves >= 3, `${moves} frames in a second`);
  // The light never paints a sheet (dark squares under load): its canvas is premultiplied and clear where unlit,
  // so when the pane's surface under it is missing for a frame (a tile not painted yet), its own black never shows.
  const pixels = await page.evaluate(() => new Promise((resolve) => {
    const canvas = document.querySelector('[data-tab-group-id]:not([data-focused]) .fm-working-light > canvas');
    const gl = canvas?.getContext('webgl');
    if (!gl) return resolve(null);
    requestAnimationFrame(() => { // after the light's own frame, before it is shown
      const d = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, d);
      let clear = 0, sheet = 0, bad = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] === 0) clear++;
        if (d[i + 3] === 255 && (d[i] + d[i + 1] + d[i + 2] < 6 || d[i] + d[i + 1] + d[i + 2] > 759)) sheet++;
        if (Math.max(d[i], d[i + 1], d[i + 2]) > d[i + 3]) bad++;
      }
      resolve({ pixels: d.length / 4, clear, sheet, bad, attributes: gl.getContextAttributes().premultipliedAlpha });
    });
  }));
  check('the light\'s canvas is clear where unlit: no opaque black or white sheet, premultiplied',
    pixels && pixels.attributes && pixels.clear > 0 && pixels.sheet === 0 && pixels.bad === 0, JSON.stringify(pixels));
  const otherBox = await page.evaluate(() => {
    const r = document.querySelector('[data-tab-group-id]:not([data-focused]) .fm-working-light').getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const veil = (css) => page.evaluate((css) => { document.getElementById('fm-test-veil')?.remove(); if (!css) return;
    const s = document.createElement('style'); s.id = 'fm-test-veil'; s.textContent = css; document.head.append(s); }, css);
  const GAP = '[data-tab-group-id]:not([data-focused]) .fm-rail-host { background: transparent !important; } [data-tab-group-id]:not([data-focused]) .fm-rail-host > section { visibility: hidden !important; }';
  await veil(`${GAP} [data-tab-group-id]:not([data-focused]) .fm-working-light { visibility: hidden !important; }`);
  await sleep(150);
  const bare = (await page.screenshot({ clip: otherBox })).toString('base64');
  await veil(GAP);
  await sleep(150);
  const lit = (await page.screenshot({ clip: otherBox })).toString('base64');
  await veil(null);
  const gap = await page.evaluate(async ([bare, lit, blend]) => {
    const load = async (b64) => { const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode();
      const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; };
    const B = await load(bare), L = await load(lit);
    // screen only ever brightens, multiply only ever darkens: a sheet shows as the opposite, far past rounding
    let wrong = 0;
    for (let i = 0; i < B.length; i += 4) {
      const d = (L[i] + L[i + 1] + L[i + 2]) - (B[i] + B[i + 1] + B[i + 2]);
      if (blend === 'screen' ? d < -6 : d > 6) wrong++;
    }
    return { blend, pixels: B.length / 4, wrong };
  }, [bare, lit, await page.evaluate(() => getComputedStyle(document.querySelector('[data-tab-group-id]:not([data-focused]) .fm-working-light')).mixBlendMode)]);
  check('with the pane\'s surface missing for a frame, the light still only lights (no dark or white square)', gap.wrong === 0, JSON.stringify(gap));
  const rest = await facts(page);
  check('the selected chat at rest: no mark, no light, no black "Working" row',
    !rest.selected.pane && !rest.selected.tab && !rest.selected.mark && rest.selected.light?.opacity === 0 && !rest.bar, JSON.stringify(rest.selected));

  // A turn in the selected chat: its sign comes at once and goes when the turn ends; nothing moves, no row ever shows.
  const box = page.locator('[data-tab-group-id][data-focused] .se-composer-textarea');
  await box.click();
  await box.fill(`Take your time ${LONG}`);
  await page.keyboard.press('Enter');
  const on = await waitFor(async () => { const f = await facts(page); return f.selected.pane && f.selected.tab && f.selected.mark ? f : null; }, 3000, 50);
  check('a turn starts: the selected chat\'s tab, mark and pane carry the working mark at once', !!on, JSON.stringify(on?.selected));
  let barSeen = false; let moved = null; let peak = 0; let under = null;
  const during = await waitFor(async () => {
    const f = await facts(page);
    barSeen ||= f.bar;
    if (f.dockTop !== rest.dockTop || f.edge !== rest.edge) moved ??= { rest: [rest.dockTop, rest.edge], now: [f.dockTop, f.edge] };
    peak = Math.max(peak, f.selected.light?.opacity ?? 0);
    const l = f.selected.light;
    if (l?.canvas && (l.composerTop === null || Math.abs(l.bottom - l.composerTop) >= 1)) under ??= l;
    return !f.selected.pane ? f : null;
  }, 60000, 100);
  check('the turn ran and ended', !!during);
  check('the light rose to full while it worked', peak === 1, String(peak));
  check('in the selected pane the light stands on the composer\'s top edge, never under the composer', under === null, JSON.stringify(under));
  check('no black "Working" row, at any moment of the turn', !barSeen);
  check('nothing moved: the dock and the transcript\'s bottom edge stayed where they were at rest', moved === null, JSON.stringify(moved));
  // the light fades out over its fade setting (6 s by default), then gives its canvas back
  const settled = await waitFor(async () => { const f = await facts(page); return f.selected.light?.opacity === 0 && !f.selected.light.canvas ? f : null; }, 9000, 50);
  check('the turn ended: the mark went, the light faded back to 0 and gave its canvas and context back',
    settled && !settled.selected.tab && !settled.selected.mark && !settled.selected.light.canvas,
    JSON.stringify(settled?.selected));

  // Focusing the other pane and back: both transcripts stay mounted (the same elements) and the reader stays where they
  // scrolled to (ChatPane: one component, live or watched).
  const viewports = '[data-tab-group-id] section.fm-transcript-viewport';
  const left = page.locator('[data-tab-group-id="g1"] section.fm-transcript-viewport');
  const lb = await left.boundingBox();
  await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
  for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -200); await sleep(30); }
  await sleep(500);
  const marked = await page.evaluate((sel) => { window.__viewports = [...document.querySelectorAll(sel)];
    return { count: window.__viewports.length, top: window.__viewports[0]?.scrollTop }; }, viewports);
  const clickPane = async (id) => { const b = await page.locator(`[data-tab-group-id="${id}"] section.fm-transcript-viewport`).boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + 40);
    return waitFor(() => page.locator(`[data-tab-group-id="${id}"][data-focused]`).count(), 5000); };
  const away = await clickPane('g2');
  await sleep(1500);
  const back = await clickPane('g1');
  await sleep(1500);
  const after = await page.evaluate(() => ({ kept: window.__viewports.filter((v) => v.isConnected).length, top: window.__viewports[0]?.scrollTop }));
  check('focusing the other pane and back keeps both transcripts mounted', marked.count === 2 && away && back && after.kept === 2,
    JSON.stringify({ marked, away, back, after }));
  check('and the reader where they scrolled to', after.top === marked.top, JSON.stringify({ before: marked.top, after: after.top }));

  // Renaming in place.
  const tab = page.locator(`[data-testid="sortable-tab"][data-tab-id="${HISTORY}"]`);
  const atRest = await tab.evaluate((t) => {
    const label = t.querySelector('.tab-label'); const s = getComputedStyle(label);
    return { width: t.getBoundingClientRect().width, height: t.getBoundingClientRect().height, font: s.font, color: s.color,
      left: label.getBoundingClientRect().left };
  });
  await tab.dblclick();
  const field = page.locator('[data-tab-rename-input="true"]');
  await field.waitFor();
  await sleep(200);
  const editing = await tab.evaluate((t) => {
    const f = t.querySelector('[data-tab-rename-input="true"]'); const s = getComputedStyle(f);
    return { width: t.getBoundingClientRect().width, height: t.getBoundingClientRect().height, font: s.font, color: s.color,
      left: f.getBoundingClientRect().left, border: s.borderTopWidth, background: s.backgroundColor, padding: s.paddingLeft,
      outline: s.outlineStyle, selected: document.activeElement === f && f.selectionStart === 0 && f.selectionEnd === f.value.length && f.value.length > 0 };
  });
  check('renaming in place: the tab keeps its size', Math.abs(editing.width - atRest.width) < 0.5 && Math.abs(editing.height - atRest.height) < 0.5,
    JSON.stringify({ rest: [atRest.width, atRest.height], editing: [editing.width, editing.height] }));
  check("the field has the label's type, tone and place", editing.font === atRest.font && editing.color === atRest.color
    && Math.abs(editing.left - atRest.left) < 0.5, JSON.stringify({ atRest, editing }));
  check('no stroke, no fill, no padding, no outline; the name is selected', editing.border === '0px' && editing.background === 'rgba(0, 0, 0, 0)'
    && editing.padding === '0px' && editing.outline === 'none' && editing.selected, JSON.stringify(editing));
  await field.press('Escape');
  check('Escape drops it, the name unchanged', (await field.count()) === 0 && (await tab.getAttribute('data-tab-title')) === 'An older chat');
  await context.close();

  // ── reduced motion ──
  const still = await open('reduce');
  const held = await waitFor(async () => { const f = await facts(still.page); return f.other.pane && f.other.light?.opacity === 1 ? f : null; }, 15000);
  check('reduced motion: the light shows, held still; the mark holds still; the light beside the x shows instead',
    held && held.other.light.canvas && held.other.light.live && held.other.markAnimation === 'none' && held.other.dotShown, JSON.stringify(held?.other));
  await still.context.close();

  // ── no graphics chip ──
  const plain = await open('no-preference', false);
  const steady = await waitFor(async () => { const f = await facts(plain.page); return f.other.pane && f.other.light?.opacity === 1 ? f : null; }, 15000);
  const draws = await drawsIn(plain.page, 1000);
  check('where the processor draws it, the light shows and stands still: it takes nothing from the app at work',
    steady && steady.other.light.canvas && steady.other.light.live && draws === 0, `${draws} frames in a second, ${JSON.stringify(steady?.other.light)}`);
  await plain.context.close();
} finally {
  await browser.close();
}
check('no console errors', errors.length === 0, errors.join(' | '));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
