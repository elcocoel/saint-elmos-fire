// The UI gate's iPad and iPhone pass: Fire's page drawn as Fire for iPad and iPhone draws it, headless, and what it must
// keep there. Headless browsers have no safe areas, so each state hands the page its insets and its screen corner as the
// app may (the --fm-safe-* variables and --fm-screen-corner on the root; packages/side-pane/src/shell.css), with touch.
//
// iPad (12.9-inch, as Fire for iPad measures it on iPadOS 26: the page below the app's top band, the home indicator's
// band under it; a window on its 1366 x 1024 screen): Full Screen Apps in landscape and portrait, a maximised window, a
// small window. iPhone: a 17 Pro in portrait and landscape, a 13 mini.
//
//   iPad, every state: not the phone layout; the usage line along the bottom in the home indicator's band, its contents
//     clear of the rounded corners; the page's tab bar below the page's top; the top band's colours (the app's
//     PadEdges probe, run here as the app runs it) are the page's bar colour, hairline and stroke, in light and dark.
//   iPhone, every state: the phone layout; the page inside the safe areas; the foot centred low in the home band, clear
//     of the corners; the sheet opens from its button, over the screen, and goes on a tap outside, a picked chat,
//     Escape and a swipe back (the swipe in Chromium: WebKit headless has no touch events to send); the theme button in
//     the sheet opens its menu on top and switches the mode; one pane on top with its tab alone; the composer on two
//     lines, its voice controls stepping aside while the field has the keyboard.
//   iPad and iPhone: one tap on a chat's row opens it, and the row then shows its close x, with 44 pt for a finger; on
//     iPad the x takes the tap where it overlaps the panel's sash, and the sash still drags everywhere else.
//   Follow (Fire for iPad's page follows the Mac's, packages/ui/src/page-follow.ts): another page on the Mac doesn't
//     reload a page with a turn working; once calm, a return to the app reloads it, keeping the panes, the draft and
//     each transcript's place.
//
//   node tools/ui-gate/tablet.mjs <base> <served page folder> <shots folder>   (apps/fire/tests/e2e/test_tablet.py)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { launchBrowser } from '../test-browser.mjs';

const [base, dist, shots] = process.argv.slice(2);
assert.ok(base && dist && shots, 'usage: tablet.mjs <base> <served page folder> <shots folder>');
fs.mkdirSync(shots, { recursive: true });
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

// The states. iPad numbers: the iPadOS 26.4 Simulator, iPad Pro 12.9-inch (scene safe area top 32 and bottom 25; the
// page stays below the app's top band, so it sees bottom 25 only; corner 18 for the 12.9-inch screen, 32 for a
// smaller or maximised window; the window's resize grip at the bottom right, inside about twice the corner).
const IPAD = [
  { name: 'ipad-full-screen', width: 1366, height: 992, screen: [1366, 1024], safe: { bottom: 25 }, corner: 18 },
  { name: 'ipad-full-screen-portrait', width: 1024, height: 1334, screen: [1024, 1366], safe: { bottom: 25 }, corner: 18 },
  { name: 'ipad-maximised-window', width: 1366, height: 992, screen: [1366, 1024], safe: { bottom: 25 }, corner: 32 },
  { name: 'ipad-small-window', width: 680, height: 875, screen: [1366, 1024], safe: { bottom: 25 }, corner: 32 },
];
const IPHONE = [
  { name: 'iphone-17-pro', width: 402, height: 874, safe: { top: 62, bottom: 34 }, corner: 62, phone: true },
  { name: 'iphone-17-pro-landscape', width: 874, height: 402, safe: { left: 62, right: 62, bottom: 21 }, corner: 62, phone: true },
  { name: 'iphone-13-mini', width: 375, height: 812, safe: { top: 50, bottom: 34 }, corner: 44, phone: true },
];
const HISTORY = 'fx~fixture-history';
const LAST_LINE = 'That is all for now from the fixture.';

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'ok' : 'FAIL'} ${label}${ok || !detail ? '' : `\n     ${detail}`}`);
  if (!ok) failures++;
};

async function surface(action, args = {}) {
  const response = await fetch(`${base}/api/surface`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ operation: 'invoke', action, arguments: args }),
  });
  return response.json();
}

/** The insets and corner as the app hands them to the page: on the root, from the first moment of every load. */
function insets(state) {
  return ({ safe, corner }) => {
    const set = () => {
      const root = document.documentElement;
      if (!root) return false;
      for (const side of ['top', 'right', 'bottom', 'left']) root.style.setProperty(`--fm-safe-${side}`, `${safe[side] ?? 0}px`);
      root.style.setProperty('--fm-screen-corner', `${corner}px`);
      return true;
    };
    if (!set()) new MutationObserver((_, watch) => { if (set()) watch.disconnect(); }).observe(document, { childList: true });
  };
}

async function open(browser, state, extra = {}) {
  const context = await browser.newContext({
    viewport: { width: state.width, height: state.height }, deviceScaleFactor: 2, hasTouch: true,
    // the screen a window sits on (an iPhone's page fills its screen)
    screen: { width: state.screen?.[0] ?? state.width, height: state.screen?.[1] ?? state.height },
    isMobile: Boolean(state.phone),
    reducedMotion: 'reduce', ...extra,
  });
  await context.addInitScript(insets(state), { safe: state.safe, corner: state.corner });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(base);
  await page.locator('.fm-main').waitFor();
  return { context, page };
}

const box = (page, selector) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width || r.height ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null;
}, selector);

/** The usage line's drawn contents: its leaves with a size. The fixture apps report no usage, so a stand-in reading
 *  ("54%", in the strip's own type) is laid in beside whatever the strip shows, where a provider's chip would sit. */
const footContents = (page) => page.evaluate(() => {
  const strip = document.querySelector('.fm-usage-strip');
  if (!strip) return null;
  if (!strip.querySelector('[data-gate-reading]')) {
    const reading = document.createElement('span');
    reading.setAttribute('data-gate-reading', '');
    reading.textContent = '54%';
    strip.prepend(reading);
  }
  const leaves = [...strip.querySelectorAll('*')].filter((el) => !el.children.length).map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0);
  if (!leaves.length) return { leaves: 0 };
  const s = getComputedStyle(strip);
  return { leaves: leaves.length, left: Math.min(...leaves.map((r) => r.left)), right: Math.max(...leaves.map((r) => r.right)),
    top: Math.min(...leaves.map((r) => r.top)), bottom: Math.max(...leaves.map((r) => r.bottom)), padBottom: parseFloat(s.paddingBottom) };
});

/** The line under the clock, read from the drawn pixels at five places over `width`: its last point stands out
 *  from the one above it, in one colour all along; with no clock (`top` 0) the page's first point is the bar's own. */
async function clockLine(page, top, width) {
  const shot = (await page.screenshot()).toString('base64');
  return page.evaluate(async ({ shot, top, width }) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const ink = canvas.getContext('2d');
    ink.drawImage(image, 0, 0);
    const scale = image.width / innerWidth;
    const at = (x, y) => ink.getImageData(Math.floor(x * scale), Math.floor((y + 0.5) * scale), 1, 1).data.slice(0, 3);
    const far = (a, b) => Math.max(...a.map((part, i) => Math.abs(part - b[i]))); // a gradient's colour may be a step off
    // The places keep clear of the rail's own edge, which runs up through the clock's room.
    const places = [0.05, 0.3, 0.5, 0.7, 0.97].map((part) => width * part);
    if (!top) return { right: places.every((x) => far([...at(x, 0)], [...at(x, 2)]) <= 2), first: places.map((x) => at(x, 0).join()) };
    const seen = places.map((x) => [[...at(x, top - 2)], [...at(x, top - 1)]]);
    return { right: seen.every(([above, line]) => far(above, line) > 8 && far(line, seen[0][1]) <= 2), seen };
  }, { shot, top, width });
}

/** Two panes: a second chat of the fixture app joins the open one as a tab, then the history chat moves to a pane of its own beside it
 *  (a split needs a pane with another chat in it). The history chat's pane has the focus. */
async function splitTwo() {
  const first = await surface('panes.split', { chat: SECOND });
  if (!first.ok) return first;
  return surface('panes.split', { chat: HISTORY, side: 'right' });
}

async function openChat(page, chat, phone) {
  if (phone && (await page.locator('.fm-shell').getAttribute('data-sheet')) !== 'open') await page.locator('.fm-phone-sheet-button').click();
  await page.locator('.fm-rail [data-home="fx"]').click().catch(() => {});
  if (chat.startsWith('echo~')) await page.locator('.fm-rail [data-home="echo"]').click().catch(() => {});
  await page.locator(`[data-session-id="${chat}"]`).first().click();
  await page.locator('textarea.se-composer-textarea').first().waitFor();
}

/** A chat row's x on touch: one tap on another chat's row opens it, and that row then shows its x, on top, with 44 pt
 *  around it for a finger (packages/chat-lifecycle/src/lifecycle.css, under hover: none). On a phone a picked chat puts
 *  the sheet away, so the sheet comes back up to look. */
async function tapShowsClose(page, label, chat, phone) {
  const sheet = async () => {
    if (phone && (await page.locator('.fm-shell').getAttribute('data-sheet')) !== 'open') await page.locator('.fm-phone-sheet-button').click();
  };
  await sheet();
  const row = page.locator(`.fm-sidebar .fm-row[data-session-id="${chat}"]`).first();
  const at = await row.boundingBox();
  if (at) await page.touchscreen.tap(at.x + at.width / 3, at.y + at.height / 2);
  const opened = await page.waitForFunction((id) => document.querySelector(`.fm-sidebar .fm-row[data-session-id="${id}"]`)
    ?.getAttribute('aria-current') === 'true', chat, { timeout: 3000 }).then(() => true, () => false);
  check(`${label}: one tap on a chat's row opens it`, !!at && opened);
  await sheet();
  await page.waitForTimeout(200);
  const close = await page.evaluate((id) => {
    const x = document.querySelector(`.fm-sidebar .fm-row[data-session-id="${id}"]`)?.closest('.fm-row-wrap')?.querySelector('.fm-row-close');
    const r = x?.getBoundingClientRect();
    if (!r?.width) return { shown: false };
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hits = (dx, dy) => x.contains(document.elementFromPoint(cx + dx, cy + dy));
    return { shown: true, onTop: hits(0, 0), reach: [[-21, 0], [21, 0], [0, -21], [0, 21]].every(([dx, dy]) => hits(dx, dy)) };
  }, chat);
  check(`${label}: its row then shows its x, on top (${JSON.stringify(close)})`, close.shown && close.onTop);
  check(`${label}: the x takes a finger across 44 pt`, close.shown && close.reach);
}

/** iPad: where the current row's x and its 44 pt overlap the panel's sash and its 44 pt, the x takes the tap (the
 *  smaller, later control on top); the sash still drags everywhere else along the edge. The tap is caught before the
 *  page acts on it, so no chat is hidden. */
async function closeOverSash(page, label) {
  const at = await page.evaluate(() => {
    const x = document.querySelector('.fm-sidebar .fm-row[aria-current="true"]')?.closest('.fm-row-wrap')?.querySelector('.fm-row-close');
    const sash = document.querySelector('.fm-sash[data-sash-size^="panel-"]');
    const panel = document.querySelector('.fm-sidebar')?.getBoundingClientRect();
    const r = x?.getBoundingClientRect();
    if (!r?.width || !sash || !panel) return null;
    const cy = r.top + r.height / 2;
    const cx = r.left + r.width / 2;
    // a point the x's 44 pt and the sash's 44 pt both cover: the sash has it with nothing above
    const overlap = { x: Math.min(cx + 21, panel.right - 2), y: cy };
    const raw = document.elementFromPoint(overlap.x, overlap.y);
    x.style.visibility = 'hidden';
    const under = document.elementFromPoint(overlap.x, overlap.y);
    x.style.visibility = '';
    const away = { x: panel.right, y: Math.max(cy + 120, panel.top + panel.height * 0.75) };
    return { overlap, xHas: x.contains(raw), sashUnder: sash.contains(under), beside: sash.contains(document.elementFromPoint(panel.right + 10, cy)),
      awayIsSash: sash.contains(document.elementFromPoint(away.x, away.y)), away, width: panel.width };
  });
  check(`${label}: the x and the sash overlap beside the current row (${JSON.stringify(at)})`, !!at && at.sashUnder);
  await page.evaluate(() => {
    window.__closeTaps = 0;
    window.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest('.fm-row-close')) { window.__closeTaps++; event.stopPropagation(); event.preventDefault(); }
    }, { capture: true });
  });
  if (at) await page.touchscreen.tap(at.overlap.x, at.overlap.y);
  check(`${label}: there, the x takes the tap`, !!at && at.xHas && (await page.evaluate(() => window.__closeTaps)) === 1);
  check(`${label}: the sash keeps the edge beside the row and along it`, !!at && at.beside && at.awayIsSash);
  if (!at) return;
  const drag = async (dx) => {
    await page.mouse.move(at.away.x, at.away.y);
    await page.mouse.down();
    await page.mouse.move(at.away.x + dx / 2, at.away.y, { steps: 5 });
    await page.mouse.move(at.away.x + dx, at.away.y, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    return (await box(page, '.fm-sidebar'))?.width ?? 0;
  };
  // wider where the window has room, else narrower (a small window may already hold the panel at its widest)
  let width = await drag(60);
  if (Math.abs(width - at.width) <= 20) width = await drag(-60);
  check(`${label}: and still drags the panel there (${at.width} → ${width})`, Math.abs(width - at.width) > 20);
}

// ── the band's colours: the app's own probe (apps/ios/Sources/PadEdges.swift, "observe"), run in the page ──────────
const PAD_EDGES = fs.readFileSync(path.join(ROOT, 'apps/ios/Sources/PadEdges.swift'), 'utf8');
const OBSERVE = /private static let observe = """\n([\s\S]*?)\n\s*"""/.exec(PAD_EDGES)?.[1];

async function bandSays(page) {
  return page.evaluate(() => window.__edges.at(-1) ?? null);
}

async function checkBand(page, label) {
  check(`${label}: the app's band probe is found in PadEdges.swift`, Boolean(OBSERVE));
  if (!OBSERVE) return;
  await page.evaluate((source) => {
    window.__edges = [];
    window.webkit = { messageHandlers: { fireEdges: { postMessage: (said) => window.__edges.push(said) } } };
    (0, eval)(source);
  }, OBSERVE);
  for (const mode of ['Light', 'Dark']) {
    await page.locator('.fm-rail [aria-label="Appearance"]').click();
    const menu = page.getByRole('menu', { name: 'Appearance' });
    await menu.getByText(mode, { exact: true }).click();
    await page.keyboard.press('Escape');
    // The band's message carries colours only; light or dark reaches the app by itself (LaunchTheme, Splash.swift).
    await page.waitForFunction((want) => document.documentElement.getAttribute('data-constellation-mode') === want
      && window.__edges.at(-1)?.band === getComputedStyle(document.querySelector('.fm-usage-strip')).backgroundColor,
      mode.toLowerCase(), { timeout: 5000 }).catch(() => {});
    const said = await bandSays(page);
    const drawn = await page.evaluate(() => {
      const s = getComputedStyle(document.querySelector('.fm-usage-strip'));
      return { mode: document.documentElement.getAttribute('data-constellation-mode'), band: s.backgroundColor, line: s.borderTopColor, stroke: parseFloat(s.borderTopWidth) };
    });
    check(`${label}, ${mode}: the band is the page's bar colour, its line the page's hairline (${JSON.stringify(said)})`,
      drawn.mode === mode.toLowerCase() && said?.band === drawn.band && said.line === drawn.line && said.stroke === drawn.stroke && said.stroke > 0,
      `the page draws ${JSON.stringify(drawn)}`);
  }
}

// ── iPad ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function ipad(browser, state) {
  const { context, page } = await open(browser, state);
  const label = state.name;
  try {
    check(`${label}: not the phone layout`, !(await page.evaluate(() => document.documentElement.hasAttribute('data-phone'))));
    const vars = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fm-safe-bottom').trim());
    check(`${label}: the page reads the insets the app hands it (--fm-safe-bottom ${vars})`, vars === `${state.safe.bottom}px`);
    await openChat(page, HISTORY, false);
    await tapShowsClose(page, `${label}, the second chat`, SECOND, false);
    await tapShowsClose(page, `${label}, back`, HISTORY, false);
    await page.waitForTimeout(300);
    await footContents(page); // lays the stand-in reading in
    await page.waitForTimeout(100);
    const foot = await footContents(page);
    const strip = await box(page, '.fm-usage-strip');
    check(`${label}: the usage line runs along the bottom (${JSON.stringify(strip)})`,
      !!strip && Math.abs(strip.bottom - state.height) < 1 && strip.left <= 0.5 && Math.abs(strip.right - state.width) < 1);
    check(`${label}: it fills the home indicator's band (${strip?.height} ≥ ${state.safe.bottom})`, !!strip && strip.height >= state.safe.bottom - 0.5);
    check(`${label}: its contents sit in it, clear of the ${state.corner} pt corners and of the resize grip, twice the corner wide (${JSON.stringify(foot)})`,
      !!foot?.leaves && foot.left >= state.corner - 0.5 && foot.right <= state.width - 2 * state.corner + 0.5
        && foot.top >= strip.top - 0.5 && foot.bottom <= state.height + 0.5);
    const tabs = await box(page, '[data-tab-group-strip-id]');
    const shell = await box(page, '.fm-shell');
    check(`${label}: the page starts at its top, the pane's tabs below it (${tabs?.top})`,
      !!shell && shell.top === 0 && !!tabs && tabs.top >= 0 && tabs.bottom <= state.height / 4);
    await page.screenshot({ path: path.join(shots, `${label}.png`) });
    if (label === 'ipad-full-screen' || label === 'ipad-small-window') await checkBand(page, label);
    await closeOverSash(page, label);
  } finally {
    await context.close();
  }
}

// ── iPhone ────────────────────────────────────────────────────────────────────────────────────────────────────
async function iphone(browser, state) {
  const { context, page } = await open(browser, state);
  const label = state.name;
  const safe = { top: 0, right: 0, bottom: 0, left: 0, ...state.safe };
  try {
    check(`${label}: the phone layout`, await page.waitForFunction(() => document.documentElement.hasAttribute('data-phone'), null, { timeout: 10000 }).then(() => true, () => false));
    const button = await box(page, '.fm-phone-sheet-button');
    check(`${label}: the panel button sits inside the safe area (${JSON.stringify(button)})`,
      !!button && Math.abs(button.top - safe.top) < 1 && Math.abs(button.left - safe.left) < 1);

    // the line under the clock, over the whole width, the page's and the sheet's; none where there is no clock
    const line = await clockLine(page, safe.top, state.width);
    check(`${label}: ${safe.top ? 'a line ends the clock\'s room' : 'no line where there is no clock'} (${JSON.stringify(line)})`, line.right);

    // the sheet: its button, a tap outside, a picked chat, Escape
    const shell = page.locator('.fm-shell');
    await page.locator('.fm-phone-sheet-button').click();
    check(`${label}: the panel button brings up the sheet`, (await shell.getAttribute('data-sheet')) === 'open');
    await page.waitForTimeout(100);
    const over = await clockLine(page, safe.top, (await box(page, '.fm-sidebar'))?.right ?? 0);
    check(`${label}: the sheet has it at the same height (${JSON.stringify(over)})`, over.right);
    const rail = await box(page, '.fm-rail');
    const panel = await box(page, '.fm-sidebar');
    check(`${label}: the rail and the panel come up together, on the screen (${rail?.left}, ${panel?.right})`,
      !!rail && !!panel && rail.left >= -0.5 && panel.left >= rail.right - 1 && panel.right <= state.width + 0.5
      // upright over most of the screen; on its side as wide as the iPad's list, 264
      && (state.width > state.height ? Math.abs(panel.right - panel.left - 264) <= 0.5 : panel.right > state.width / 2));
    await page.touchscreen.tap(state.width - 8, state.height / 2);
    check(`${label}: a tap beside the sheet puts it away`, await page.waitForFunction(() => document.querySelector('.fm-shell')?.getAttribute('data-sheet') === 'closed', null, { timeout: 3000 }).then(() => true, () => false));
    await page.locator('.fm-phone-sheet-button').click();
    await page.keyboard.press('Escape');
    check(`${label}: Escape puts the sheet away`, (await shell.getAttribute('data-sheet')) === 'closed');
    await openChat(page, HISTORY, true);
    check(`${label}: picking a chat puts the sheet away`, (await shell.getAttribute('data-sheet')) === 'closed');
    await tapShowsClose(page, `${label}, the second chat`, SECOND, true);
    await page.screenshot({ path: path.join(shots, `${label}-row-close.png`) });
    await tapShowsClose(page, `${label}, back`, HISTORY, true);
    await page.keyboard.press('Escape');

    // the theme button in the sheet
    await page.locator('.fm-phone-sheet-button').click();
    await page.locator('.fm-rail [aria-label="Appearance"]').click();
    const menu = page.getByRole('menu', { name: 'Appearance' });
    const onTop = await menu.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && el.contains(hit) && r.right <= window.innerWidth + 0.5;
    }).catch(() => false);
    check(`${label}: the theme button in the sheet opens its menu, on top`, onTop);
    const was = await page.evaluate(() => document.documentElement.getAttribute('data-constellation-mode'));
    const want = was === 'dark' ? 'Light' : 'Dark';
    await menu.getByText(want, { exact: true }).click().catch(() => {});
    const now = await page.evaluate(() => document.documentElement.getAttribute('data-constellation-mode'));
    check(`${label}: and switches the mode (${was} → ${now})`, now === want.toLowerCase());
    await page.keyboard.press('Escape');
    if ((await shell.getAttribute('data-sheet')) === 'open') await page.keyboard.press('Escape');

    // the page inside the safe areas, the foot in the home band
    await page.waitForTimeout(200);
    const tabs = await box(page, '[data-tab-group-strip-id]');
    const textarea = await box(page, 'textarea.se-composer-textarea');
    check(`${label}: the chat sits inside the safe areas (tabs ${JSON.stringify(tabs)})`,
      !!tabs && tabs.top >= safe.top - 0.5 && tabs.left >= safe.left - 0.5 && tabs.right <= state.width - safe.right + 0.5
        && !!textarea && textarea.left >= safe.left - 0.5 && textarea.right <= state.width - safe.right + 0.5);
    await footContents(page); // lays the stand-in reading in
    await page.waitForTimeout(100);
    const foot = await footContents(page);
    const strip = await box(page, '.fm-usage-strip');
    check(`${label}: the usage foot fills the home band (${JSON.stringify(strip)})`,
      !!strip && Math.abs(strip.bottom - state.height) < 1 && strip.height >= safe.bottom - 0.5);
    check(`${label}: its contents centred low in it, above the indicator, clear of the ${state.corner} pt corners (${JSON.stringify(foot)})`,
      !!foot?.leaves && Math.abs((foot.left + foot.right) / 2 - state.width / 2) <= 2 && foot.left >= state.corner - 0.5
        && foot.right <= state.width - state.corner + 0.5 && foot.top >= strip.top - 0.5 && foot.padBottom >= 8
        && foot.bottom <= state.height - foot.padBottom + 0.5);

    // the composer on two lines
    const voice = await box(page, '[data-widget="voice-controls"]');
    check(`${label}: the composer's field on its own line, the voice controls under it`,
      !!textarea && !!voice && voice.top >= textarea.bottom - 0.5, `field ${JSON.stringify(textarea)} voice ${JSON.stringify(voice)}`);
    await page.locator('textarea.se-composer-textarea').first().focus();
    check(`${label}: with the keyboard on the field, the voice controls step aside`, (await box(page, '[data-widget="voice-controls"]')) === null);
    await page.locator('textarea.se-composer-textarea').first().blur();

    // one pane on top: split another chat beside it
    const split = await splitTwo();
    check(`${label}: a second pane opens (${split.ok ? 'ok' : JSON.stringify(split)})`, split.ok === true);
    await page.waitForTimeout(500);
    const shown = await page.evaluate(() => {
      const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const panes = [...document.querySelectorAll('.fm-main [data-tab-group-id]')].filter(visible);
      const tabs = [...document.querySelectorAll('.fm-main [data-tab-group-strip-id] [role="tab"]')].filter(visible);
      return { panes: panes.length, tabs: tabs.length, all: document.querySelectorAll('.fm-main [data-tab-group-id]').length };
    });
    check(`${label}: on top, one pane and its tab alone (${JSON.stringify(shown)})`, shown.all >= 2 && shown.panes === 1 && shown.tabs === 1);
    await page.screenshot({ path: path.join(shots, `${label}.png`) });
  } finally {
    await context.close();
  }
}

/** The sheet's swipe back, in Chromium (real touch events through CDP). */
async function swipe(state) {
  const browser = await launchBrowser(chromium);
  try {
    const { context, page } = await open(browser, state);
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await page.locator('.fm-phone-sheet-button').click();
    await page.waitForTimeout(100);
    const y = state.height / 2;
    const from = (await box(page, '.fm-sidebar')).right - 20;
    await touch('touchStart', from, y);
    for (let x = from; x > 10; x -= 30) await touch('touchMove', x, y);
    await touch('touchEnd', 10, y);
    const gone = await page.waitForFunction(() => document.querySelector('.fm-shell')?.getAttribute('data-sheet') === 'closed', null, { timeout: 3000 }).then(() => true, () => false);
    check(`${state.name}: a swipe back toward the left edge puts the sheet away`, gone);
    await context.close();
  } finally {
    await browser.close();
  }
}

// ── follow the Mac's page ─────────────────────────────────────────────────────────────────────────────────────
async function follow(browser) {
  const state = IPAD[0];
  const probe = await browser.newPage();
  const agent = `${await probe.evaluate(() => navigator.userAgent)} FirePhone/1 FireBuild/6`;
  await probe.close();
  const { context, page } = await open(browser, state, { userAgent: agent });
  const label = 'follow';
  const index = path.join(dist, 'index.html');
  const original = fs.readFileSync(index, 'utf8');
  let loads = 0;
  page.on('load', () => { loads++; });
  // a turn working in any of the window's chats (the composer sends to the focused pane's)
  const working = async () => ((await surface('view.read')).result?.chats ?? []).some((c) => c.working === true);
  const until = async (test, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await page.waitForTimeout(150); } return false; };
  try {
    await openChat(page, HISTORY, false);
    const split = await splitTwo();
    check(`${label}: two panes open (${split.ok ? 'ok' : JSON.stringify(split)})`, split.ok === true);
    const own = await page.evaluate(() => document.querySelector('meta[name="fire-page"]')?.content ?? null);
    check(`${label}: the page carries its id (${own})`, typeof own === 'string' && own.length === 16);

    // a turn working holds the page: another page on the Mac and a return to the app don't reload it
    const composer = page.locator('textarea.se-composer-textarea').first();
    await composer.fill(`A long one: ${'words that keep the fixture streaming for a while '.repeat(60)}`);
    await composer.press('Enter');
    const started = await until(working, 10000);
    fs.writeFileSync(index, original.replace('</head>', '<!-- the Mac updated its page --></head>'));
    const before = loads;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(1500);
    const stillWorking = await working();
    check(`${label}: a turn working holds the page (${started && stillWorking ? 'measured' : 'the turn ended too soon to measure'})`,
      started && stillWorking && loads === before);
    check(`${label}: the turn ends`, await until(async () => !(await working()), 180000));

    // calm again: the chat scrolled away from its newest row, half a message typed, then the user comes back
    const findView = () => {
      const views = new Set();
      for (const row of document.querySelectorAll('[data-rail-item]')) {
        for (let node = row.parentElement; node; node = node.parentElement) {
          const overflow = getComputedStyle(node).overflowY;
          if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) { views.add(node); break; }
        }
      }
      return [...views].sort((a, b) => b.scrollHeight - a.scrollHeight)[0] ?? null;
    };
    const place = await page.evaluate((find) => {
      const view = (0, eval)(`(${find})`)();
      if (!view) return null;
      view.scrollTop = Math.round((view.scrollHeight - view.clientHeight) / 2);
      const top = view.getBoundingClientRect().top;
      const first = [...view.querySelectorAll('[data-rail-item]')].find((r) => r.getBoundingClientRect().bottom > top);
      return first ? { row: first.getAttribute('data-rail-item'), offset: first.getBoundingClientRect().top - top } : null;
    }, findView.toString());
    check(`${label}: the chat scrolls away from its newest row (${JSON.stringify(place)})`, !!place);
    await page.waitForTimeout(300);
    const draft = 'half a thought, kept';
    await composer.fill(draft);
    await page.waitForTimeout(800); // the draft keeper writes after a pause in typing
    const reloaded = page.waitForEvent('load', { timeout: 10000 }).then(() => true, () => false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    check(`${label}: once calm, a return to the app reloads into the Mac's newer page`, await reloaded);
    await page.locator('.fm-main').waitFor();
    const next = await page.evaluate(() => document.querySelector('meta[name="fire-page"]')?.content ?? null);
    check(`${label}: the page is the newer one (${own} → ${next})`, !!next && next !== own);
    const panes = await until(() => page.evaluate(() => document.querySelectorAll('.fm-main [data-tab-group-id]').length >= 2), 10000);
    check(`${label}: the panes are kept`, panes);
    const kept = await until(() => page.locator('textarea.se-composer-textarea').evaluateAll((all, want) => all.some((el) => el.value === want), draft), 10000);
    check(`${label}: the draft is kept`, kept);
    if (place) {
      await page.locator(`[data-rail-item="${place.row}"]`).waitFor({ timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const back = await page.evaluate((kept) => {
        const row = document.querySelector(`[data-rail-item="${CSS.escape(kept.row)}"]`);
        let view = row?.parentElement;
        while (view && !(['auto', 'scroll'].includes(getComputedStyle(view).overflowY) && view.scrollHeight > view.clientHeight)) view = view.parentElement;
        return row && view ? row.getBoundingClientRect().top - view.getBoundingClientRect().top : null;
      }, place);
      check(`${label}: the chat keeps its place (row ${place.row} at ${place.offset.toFixed(1)} → ${back?.toFixed(1)})`,
        back !== null && Math.abs(back - place.offset) <= 2);
    }
    await page.screenshot({ path: path.join(shots, `${label}.png`) });
    await page.locator('textarea.se-composer-textarea').first().fill('');
    await page.waitForTimeout(800);
  } finally {
    fs.writeFileSync(index, original);
    await context.close();
  }
}

// A second chat in the fixture app, for the split.
const started = await fetch(`${base}/api/workspaces/start`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify({ worktree: 'fx~fixture', agent: 'fixture', prompt: 'a second chat for the tablet pass' }),
}).then((r) => r.json());
const SECOND = started?.sessionId;
assert.ok(typeof SECOND === 'string' && SECOND.startsWith('fx~'), `a second fixture chat: ${JSON.stringify(started)}`);

const only = process.env.TABLET_ONLY; // ipad, iphone, swipe or follow: one part alone while working on it
const runs = (part) => !only || only.split(',').includes(part);
const browser = await launchBrowser(webkit);
try {
  if (runs('ipad')) for (const state of IPAD) await ipad(browser, state);
  if (runs('iphone')) for (const state of IPHONE) await iphone(browser, state);
  if (runs('swipe')) await swipe(IPHONE[0]);
  if (runs('follow')) await follow(browser);
} finally {
  await browser.close();
}
console.log(failures ? `${failures} check(s) failed; pictures in ${shots}` : `all checks passed; pictures in ${shots}`);
process.exit(failures ? 1 : 0);
