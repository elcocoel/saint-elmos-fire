// One answer to "the phone's layout or the tablet's", from the room there is, asked again on every change of size
// (packages/side-pane/src/phone.ts): a folding phone is the phone closed and the tablet open, whichever way it is held as it
// folds. The page is looked at as a browser has it, and as Fire's app has it, played beside it (app_box_app.mjs), which says
// its window's room and follows the layout the page chose. The sizes of a folding phone here are Apple's pixels divided by
// three, a guess until its Simulator says otherwise. Run by test_room_layout.py, under tsx.
//
//   node --import tsx room_layout_e2e.mjs <base> [shots folder]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';
import { App } from './app_box_app.mjs';

const [base, shots] = process.argv.slice(2);
if (shots) fs.mkdirSync(shots, { recursive: true });
/** Every size, upright and on its side: its layout, and whether iOS calls its height compact. */
const DEVICES = {
  'iPhone 17 Pro Max': [440, 956, 'phone', 'phone'], 'iPhone SE': [375, 667, 'phone', 'phone'],
  'iPad Pro 11': [834, 1210, 'pad', 'pad'], 'iPad mini': [744, 1133, 'pad', 'pad'],
  'Duo closed': [466, 678, 'phone', 'phone'], 'Duo open': [669, 951, 'pad', 'pad'],
};
const POSES = Object.entries(DEVICES).flatMap(([name, [w, h, up, side]]) => [
  { name: `${name} upright`, width: w, height: h, layout: up, low: false, screen: [w, h] },
  { name: `${name} on its side`, width: h, height: w, layout: side, low: side === 'phone', screen: [w, h] },
]);
/** A folding phone's turns, as its app says them (SideStrip): `signs`, the clock's, camera's and battery's corner, and the
 *  screen's round one. Its Simulator's own numbers (iOS 27.3), here as an example of what iOS may say. */
const SIGNS = [
  { name: 'closed upright', width: 466, height: 678, low: false, screen: [466, 678], round: 0, safe: { right: 84, bottom: 34 }, signs: [382, 0, 84, 174], strip: { side: 'right', left: 2, right: 17, wide: 84, high: 174 } },
  { name: 'closed, turned left', width: 678, height: 466, low: true, screen: [466, 678], round: 0, safe: { left: 84, bottom: 21 }, signs: [0, 0, 84, 82], strip: { side: 'left', left: 17, right: 2, wide: 84, high: 82, camera: { wide: 66, high: 66 } } },
  { name: 'closed, turned right', width: 678, height: 466, low: true, screen: [466, 678], round: 0, safe: { right: 84, bottom: 21 }, signs: [594, 384, 84, 82], strip: { side: 'right', left: 2, right: 17, wide: 84, high: 0, camera: { wide: 66, high: 0 } } },
  { name: 'open on its side', width: 951, height: 669, low: false, screen: [669, 951], round: 55, safe: { right: 84, bottom: 34 }, signs: [867, 0, 84, 124], strip: { side: 'right', left: 16, right: 16, wide: 84, high: 124 } },
  { name: 'open upright', width: 669, height: 951, low: false, screen: [669, 951], round: 55, safe: { top: 82, bottom: 34 }, signs: [525, 0, 144, 82], strip: { side: 'right', left: 16, right: 16, top: true, wide: 144, high: 82 } },
];
const pose = (name) => POSES.find((one) => one.name === name);
const DRAFT = 'half a sen';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function wait(check, name, ms = 8000) {
  const end = performance.now() + ms;
  while (performance.now() < end) { if (await check()) return; await sleep(20); }
  assert.fail(typeof name === 'function' ? await name() : name);
}
async function start(prompt) {
  const response = await fetch(`${base}/api/workspaces/start`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ worktree: 'fx~fixture', agent: 'fixture', prompt }) });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()).sessionId;
}

/** A page at a pose. `app`: Fire's app around it. `panes`: two chats side by side. `safe`: the system's safe areas. */
async function open(browser, at, { chats, app = false, panes = false, list = 'closed', safe = {}, touch = true } = {}) {
  const size = { width: at.width, height: at.height };
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' });
  await context.addInitScript(({ screen: [w, h], chats, panes, list, safe }) => {
    // the screen's own sides, as iOS tells them: upright, whichever way it is held, and only another when the test says so
    window.__screen = [w, h];
    for (const [name, i] of [['width', 0], ['height', 1]]) Object.defineProperty(screen, name, { configurable: true, get: () => window.__screen[i] });
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('a silent run', 'NotAllowedError'));
    const root = () => { for (const [side, px] of Object.entries(safe)) document.documentElement.style.setProperty(`--fm-safe-${side}`, `${px}px`); };
    if (document.documentElement) root(); else new MutationObserver((_, watch) => { if (document.documentElement) { root(); watch.disconnect(); } }).observe(document, { childList: true });
    if (sessionStorage.getItem('once')) return;
    sessionStorage.setItem('once', '1');
    localStorage.setItem('fire.home', 'fx');
    localStorage.setItem('fire.last-chat', chats[0]);
    localStorage.setItem('fire.panel-open', list);
    const groups = Object.fromEntries(chats.slice(0, panes ? 2 : 1).map((chat, i) => [`g${i}`, { id: `g${i}`, activeTabId: chat, tabOrder: [chat], recentTabIds: [chat] }]));
    const layout = panes ? { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'g0' }, second: { type: 'leaf', groupId: 'g1' }, ratio: 0.5 } : { type: 'leaf', groupId: 'g0' };
    localStorage.setItem('fire.split-layout.fx', JSON.stringify({ groups, layout, focusedGroupId: 'g0' }));
  }, { screen: at.screen ?? [at.width, at.height], chats, panes, list, safe });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => { if (!/WebSocket is already in CLOSING/.test(error.message)) errors.push(error.message); });
  const box = app ? new App(page, { height: 124, room: { ...size, low: at.low, ...(at.strip ? { strip: at.strip } : {}) } }) : null;
  if (box) await box.install();
  await page.goto(base);
  await page.locator('.se-composer-textarea').first().waitFor({ state: 'attached' });
  const layout = () => page.evaluate(() => (document.documentElement.hasAttribute('data-phone') ? 'phone' : 'pad'));
  const to = async (next, { screen = true } = {}) => {
    if (screen) await page.evaluate((sides) => { window.__screen = sides; }, next.screen);
    if (box) void box.turns({ width: next.width, height: next.height, low: next.low, ...(next.strip ? { strip: next.strip } : {}) });
    await page.setViewportSize({ width: next.width, height: next.height });
  };
  const done = async () => { await context.close(); assert.deepEqual(errors, []); };
  return { page, box, layout, to, done };
}
const shot = async (it, name) => { if (shots) { await sleep(400); await it.page.screenshot({ path: `${shots}/${name}.png` }); } };

/** Every pose after every other, once each: a walk over all the changes there are. */
function everyChange(poses) {
  const left = new Map(poses.map((from) => [from, poses.filter((to) => to !== from)]));
  const walk = [], trail = [poses[0]];
  while (trail.length) {
    const next = left.get(trail.at(-1)).pop();
    if (next) trail.push(next); else walk.push(trail.pop());
  }
  return walk.reverse();
}

for (const [engine, type] of [['WebKit', webkit], ['Chromium', chromium]]) {
  const browser = await launchTestBrowser(type, { headless: true });
  try {
    const chats = [await start('date one'), await start('date two')];

    // each size as it opens, in a browser and in the app; the desktop is neither, at any width
    for (const app of [false, true]) {
      for (const at of POSES) {
        const it = await open(browser, at, { chats, app });
        await wait(async () => await it.layout() === at.layout, async () => `${engine}, ${at.name}${app ? ' in the app' : ''}: opens as the ${at.layout}, not the ${await it.layout()}`);
        if (app) await wait(() => it.box.layout === at.layout, `${engine}, ${at.name}: the app is told`);
        await it.done();
      }
    }
    for (const [width, height] of [[1440, 900], [700, 900], [420, 700]]) {
      const it = await open(browser, { width, height }, { chats, touch: false });
      await sleep(200);
      assert.equal(await it.layout(), 'pad', `${engine}: a desktop window ${width} wide is no phone`);
      await it.done();
    }
    console.log(`ok ${engine}: the layout each size opens in`);

    // an iPad's windows, which are no screen of their own: low ones stay the tablet's, narrow ones are the phone's
    for (const app of [false, true]) {
      for (const [width, height, layout] of [[980, 600, 'pad'], [700, 500, 'pad'], [375, 1000, 'phone']]) {
        const it = await open(browser, { width, height, low: false, screen: [1024, 1366] }, { chats, app });
        await wait(async () => await it.layout() === layout, `${engine}: an iPad's window of ${width} by ${height} is the ${layout}`);
        await it.done();
      }
    }

    // every change from one size to another, with a chat open and a message half written
    const walk = everyChange(POSES);
    for (const app of [false, true]) {
      const it = await open(browser, walk[0], { chats, app, list: app ? 'open' : 'closed' });
      const field = it.page.locator('.se-composer-textarea').first();
      if (app) {
        await wait(() => it.box.shown && it.box.doc?.chat === chats[0], `${engine}: the app's box opens the chat`);
        it.box.type(DRAFT);
        await it.box.say({ word: 'typing', on: true, up: false });
        await wait(async () => await field.inputValue() === DRAFT, 'the words are the page\'s too');
      } else { await field.fill(DRAFT); await field.evaluate((node) => node.setSelectionRange(4, 4)); }
      await field.evaluate((node) => { window.__field = node; });
      const opened = it.box?.opened.length;
      for (let i = 1; i < walk.length; i += 1) {
        const [from, at] = [walk[i - 1], walk[i]], step = `${engine}, ${from.name} to ${at.name}${app ? ' in the app' : ''}`;
        // The app's word is what counts there: a screen that goes on naming its first sides changes nothing.
        const before = it.box?.log.length;
        await it.to(at, { screen: !app });
        await wait(async () => await it.layout() === at.layout, async () => `${step}: the ${at.layout}, not the ${await it.layout()}`);
        const now = await it.page.evaluate(() => {
          const node = document.querySelector('.se-composer-textarea');
          return { same: node === window.__field, words: node.value, caret: node.selectionStart, typing: document.activeElement === node,
            chat: document.querySelector('[data-tab-group-id][data-focused] [data-active="true"]')?.textContent, over: document.documentElement.scrollWidth - innerWidth };
        });
        assert.deepEqual([now.same, now.words, now.over], [true, DRAFT, 0], `${step}: the same box, its words and no page wider than its window (${JSON.stringify(now)})`);
        if (!app) { assert.deepEqual([now.caret, now.typing], [4, true], `${step}: the caret and the keyboard stay`); continue; }
        await wait(() => it.box.layout === at.layout, `${step}: the app is told`);
        // On a phone the box has the whole width, and is told only how far over the foot; in the tablet's its pane.
        await wait(() => {
          const place = it.box.log.slice(before).findLast((word) => word.word === 'place') ?? it.box.pane;
          return at.layout === 'phone' ? place.width === undefined : place.width > 0 && place.left >= 48 && place.left + place.width <= at.width + 1;
        }, () => `${step}: the box's place (${JSON.stringify(it.box.pane)})`);
        assert.equal(it.box.log.slice(before).filter((word) => ['away', 'hide', 'open', 'blur'].includes(word.word) || (word.word === 'covered' && word.on)).length, 0, `${step}: the box stays, with its keyboard`);
      }
      if (app) { it.box.type('tence'); await wait(async () => await field.inputValue() === `${DRAFT}tence`, 'and it goes on taking letters'); assert.equal(it.box.opened.length, opened); }
      await it.done();
      console.log(`ok ${engine}: ${walk.length - 1} changes of size${app ? ' in the app' : ''}, a message half written`);
    }

    // open, two chats stand side by side whichever way it is held, as on an iPad; closed, one shows
    for (const [name, count] of [['Duo closed upright', 1], ['Duo open upright', 2], ['Duo open on its side', 2]]) {
      const it = await open(browser, pose(name), { chats, app: true, panes: true });
      await sleep(300);
      const seen = await it.page.evaluate(() => [...document.querySelectorAll('[data-tab-group-id]')].filter((pane) => pane.getBoundingClientRect().width > 0).length);
      assert.equal(seen, count, `${engine}, ${name}: ${count} in view`);
      await shot(it, `${engine}-two-app-${name.replaceAll(' ', '-')}`);
      await it.done();
    }
    for (const name of ['Duo open on its side', 'iPad mini upright', 'iPad mini on its side', 'iPad Pro 11 upright']) {
      const it = await open(browser, pose(name), { chats, panes: true });
      const panes = await it.page.evaluate(() => [...document.querySelectorAll('[data-tab-group-id]')].map((pane) => pane.getBoundingClientRect()).filter((pane) => pane.width > 0 && pane.right <= innerWidth + 0.5).length);
      assert.equal(panes, 2, `${engine}, ${name}: two chats side by side, whole`);
      await shot(it, `${engine}-two-${name.replaceAll(' ', '-')}`);
      await it.done();
    }
    console.log(`ok ${engine}: the inner screen upright`);

    // the strip with the clock and the camera, on either side: nothing of Fire's under it, and the other side as it was
    const side = pose('Duo open on its side');
    for (const safe of [{ right: 89 }, { left: 89 }, { left: 20, right: 89 }]) {
      for (const list of ['open', 'closed']) {
        const it = await open(browser, side, { chats, list, safe });
        await it.page.waitForTimeout(500);
        const under = await it.page.evaluate(({ left = 0, right = 0 }) => {
          const bad = [], shell = document.querySelector('.fm-shell');
          for (const node of shell.querySelectorAll('button, a, textarea, input, [role="tab"], time, p, span, .fm-usage-strip, .fm-rail, .fm-main, .fm-sidebar')) {
            const at = node.getBoundingClientRect(), style = getComputedStyle(node);
            if (!at.width || !at.height || style.visibility === 'hidden' || node.closest('[aria-hidden="true"]')) continue;
            if (at.left < left - 0.5 || at.right > innerWidth - right + 0.5) bad.push(`${node.className || node.tagName}: ${Math.round(at.left)} to ${Math.round(at.right)}`);
          }
          const main = document.querySelector('.fm-main').getBoundingClientRect(), rail = document.querySelector('.fm-rail').getBoundingClientRect();
          return { bad, rail: rail.left, end: innerWidth - main.right };
        }, safe);
        if (list === 'open' && safe.right && !safe.left) await shot(it, `${engine}-strip-right`);
        assert.deepEqual([under.rail, under.end], [safe.left ?? 0, safe.right ?? 0], `${engine}: each side keeps its own (${JSON.stringify(safe)})`);
        assert.deepEqual(under.bad, [], `${engine}: nothing under the strip, the list ${list} (${JSON.stringify(safe)})`);
        await it.done();
      }
    }
    console.log(`ok ${engine}: the strip`);

    // an app that says where the signs are: Fire has the whole screen, and only what is pressed or read gives way to them
    for (const at of SIGNS) for (const list of ['closed', 'open']) for (const panes of [false, true]) {
      const phone = at.name.startsWith('closed');
      if (phone && list === 'open') continue; // there the list is a sheet over the chat
      // two chats at a pane's least width can be wider than this screen, as in an iPad's window; no rule of its own makes room
      if (!phone && panes && (at.name === 'open upright' || list === 'open')) continue;
      const what = `${engine}, ${at.name}, the list ${list}, ${panes ? 'two chats' : 'one chat'}`;
      const it = await open(browser, at, { chats, app: true, list, panes, safe: at.safe });
      await wait(() => it.page.evaluate(() => document.documentElement.matches('[data-side-strip], [data-top-signs]')), `${what}: the page hears where the signs are`);
      await sleep(500);
      const seen = await it.page.evaluate(({ signs: [x, y, wide, high], round }) => {
        const bad = [], name = (node) => node.getAttribute('aria-label') ?? node.title ?? node.innerText ?? node.className;
        for (const view of document.querySelectorAll('.fm-transcript-viewport')) view.scrollTop = 0;
        const drawn = (box) => box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
        const meets = (box) => box.left < x + wide - 0.5 && box.right > x + 0.5 && box.top < y + high - 0.5 && box.bottom > y + 0.5;
        // a mark whose corner lies outside the screen's round one
        const cut = (box) => round > 0 && [[box.left, box.top], [box.right, box.top], [box.left, box.bottom], [box.right, box.bottom]].some(([px, py]) => {
          const cx = Math.min(px, innerWidth - px), cy = Math.min(py, innerHeight - py);
          return cx < round && cy < round && Math.hypot(round - cx, round - cy) > round + 0.5;
        });
        for (const node of document.querySelectorAll('.fm-shell :is(button, a, input, textarea, [role="tab"])')) {
          if (node.closest('.fm-app-ground, .fm-app-box, .fm-transcript-viewport, [aria-hidden="true"], [inert]') || getComputedStyle(node).visibility === 'hidden') continue;
          const box = node.getBoundingClientRect(), mark = node.querySelector('svg')?.getBoundingClientRect() ?? box;
          if (!drawn(box)) continue;
          if (meets(box)) bad.push(`${name(node)} under the signs (${[box.left, box.right, box.top, box.bottom].map(Math.round)})`);
          if (cut(mark)) bad.push(`${name(node)} in the round corner`);
        }
        const text = (node) => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()]; };
        // a chat runs on under the signs, from its first line: its words go as far as in any other pane: the same margin at both ends, whatever stands over them
        for (const words of document.querySelectorAll('.fm-main .compact-transcript-content')) {
          const { paddingLeft, paddingRight } = getComputedStyle(words), more = parseFloat(paddingRight) - parseFloat(paddingLeft);
          if (words.getBoundingClientRect().width && (more < 0 || more > 12)) bad.push(`the words keep ${paddingLeft} and ${paddingRight}`);
        }
        // the bars a file, a page and the find field have at the top of a pane: their buttons end before the signs
        for (const pane of document.querySelectorAll('.fm-main [data-tab-group-id]')) if (pane.getBoundingClientRect().width) {
          const stand = document.createElement('div');
          stand.style.cssText = 'position:absolute;inset:0;z-index:9';
          stand.innerHTML = ['fm-file-header', 'fm-section-page-head', 'fm-section-page-tools'].map((bar) => `<div class="${bar}" style="display:flex;justify-content:space-between"><i data-end>i</i><i data-end>x</i></div>`).join('')
            + '<div class="fm-chat-find"><i data-end>i</i><i data-end>x</i></div>';
          (pane.querySelector('[data-tab-group-body-id]') ?? pane).append(stand);
          for (const end of stand.querySelectorAll('[data-end]')) if (meets(end.getBoundingClientRect())) bad.push(`${end.parentElement.className} under the signs`);
          stand.remove();
        }
        // an opened image is the one window that stands clear of the signs whole, not its buttons alone
        const opened = document.createElement('div');
        opened.className = 'fm-backdrop fm-pz-backdrop';
        opened.innerHTML = '<div class="fm-pz-dialog"></div>';
        document.body.append(opened);
        const viewer = opened.firstChild.getBoundingClientRect();
        if (meets(viewer) || viewer.left < 0 || viewer.top < 0 || viewer.right > innerWidth || viewer.bottom > innerHeight || viewer.height < innerHeight / 2)
          bad.push(`an opened image at ${[viewer.left, viewer.right, viewer.top, viewer.bottom].map(Math.round)}`);
        opened.remove();
        // the usage line is the iPhone's closed and the iPad's open, but there both its ends keep the curve alone
        const foot = () => { const line = document.querySelector('.fm-usage-strip'), { height, paddingBottom, alignItems } = getComputedStyle(line);
          return JSON.stringify([height, paddingBottom, alignItems, text(line).map((box) => [box.top, box.bottom, box.width].map(Math.round))]); };
        const root = document.documentElement, marks = ['data-side-strip', 'data-top-signs'].map((name) => [name, root.getAttribute(name)]), stands = foot();
        for (const [name] of marks) root.removeAttribute(name);
        const plain = foot();
        for (const [name, value] of marks) if (value !== null) root.setAttribute(name, value);
        if (stands !== plain) bad.push(`the usage line ${stands}, without the signs ${plain}`);
        if (!root.hasAttribute('data-phone')) {
          const { paddingLeft, paddingRight } = getComputedStyle(document.querySelector('.fm-usage-strip')), margin = `${12 + parseFloat(root.style.getPropertyValue('--fm-curve'))}px`;
          if (paddingLeft !== margin || paddingRight !== margin) bad.push(`the usage line keeps ${paddingLeft} and ${paddingRight}`); // Fire's margin and the curve
        }
        const from = (selector) => { const box = document.querySelector(selector)?.getBoundingClientRect(); return box && [Math.round(box.top), Math.round(innerWidth - box.right)]; };
        return { bad, rail: from('.fm-rail')?.[0], main: from('.fm-main'), usage: from('.fm-usage-strip')?.[1] };
      }, at);
      if (engine === 'WebKit') await shot(it, `${engine}-signs-${at.name.replaceAll(/[ ,]+/g, '-')}-${list}-${panes ? 'two' : 'one'}`);
      assert.deepEqual(seen.bad, [], `${what}: nothing to press or read under a sign`);
      assert.deepEqual(seen.main, [0, 0], `${what}: the chats begin at the top and go to the edge`);
      assert.equal(seen.usage, 0, `${what}: the usage line too`);
      // the new-chat menu opens at the bar, and ends before them
      if (!panes && at.signs[1] === 0 && at.strip.side === 'right') {
        await it.page.locator('.fm-tab-new').locator('visible=true').first().click();
        const menu = it.page.locator('.fm-tab-new-menu');
        await menu.waitFor();
        await sleep(100);
        const box = await menu.boundingBox();
        assert.ok(box.x + box.width <= at.signs[0] || box.y >= at.signs[3], `${what}: the new-chat menu ends before the signs (${JSON.stringify(box)})`);
      }
      if (!phone) assert.equal(seen.rail, 0, `${what}: and the rail`);
      await it.done();
    }
    console.log(`ok ${engine}: the signs in every turn`);

    // the phone's list: upright over all but a rail's width, on its side as wide as the tablet's; there a folding phone's
    // stands at the screen's edge, and only what would touch the camera begins 12 past it
    const iphone = { ...pose('iPhone 17 Pro Max on its side'), safe: { left: 62, right: 62, bottom: 21 } };
    for (const at of [...SIGNS.filter((one) => one.name.startsWith('closed')), iphone, pose('iPhone 17 Pro Max upright')]) {
      const it = await open(browser, at, { chats, app: true, safe: at.safe }), what = `${engine}, ${at.name}, the list`;
      if (at.strip) await wait(() => it.page.evaluate(() => document.documentElement.matches('[data-side-strip]')), `${what}: the page hears where the signs are`);
      await it.page.getByRole('button', { name: 'Show panel' }).first().click();
      await wait(() => it.page.evaluate(() => document.querySelector('.fm-shell').dataset.sheet === 'open'), `${what} opens`);
      await sleep(300);
      const seen = await it.page.evaluate(() => {
        const at = (selector) => { const { left, right, top } = document.querySelector(selector).getBoundingClientRect(); return [left, right, top].map(Math.round); };
        const probe = document.createElement('i'); probe.style.cssText = 'position:absolute;width:var(--size-sidebar)';
        document.querySelector('.fm-main').append(probe); const usual = Math.round(probe.getBoundingClientRect().width); probe.remove();
        return { usual, rail: at('.fm-rail'), first: at('.fm-rail button')[2], panel: at('.fm-sidebar'), logo: at('.fm-sidebar .fm-brand')[0], field: at('.fm-sidebar .fm-filter input'), body: at('.fm-sidebar .fm-sidebody')[0] };
      });
      const side = at.width > at.height, camera = at.strip?.side === 'left' ? at.strip.camera : null, rail = 48 + (at.strip ? 0 : at.safe?.left ?? 0);
      assert.deepEqual([seen.rail[0], seen.rail[1], seen.panel[0], seen.body], [0, rail, rail, rail], `${what}: the rail at the edge, the panel beside it (${JSON.stringify(seen)})`);
      assert.equal(seen.panel[1], side ? rail + seen.usual : at.width - 48, `${what}: how wide (${JSON.stringify(seen)})`);
      assert.deepEqual([seen.first, seen.logo, seen.field[0]], camera ? [camera.high + 12, camera.wide + 12, camera.wide + 12] : [8, rail + 16, rail + 8], `${what}: what stands beside the camera (${JSON.stringify(seen)})`);
      assert.equal(seen.field[1], seen.panel[1] - 8, `${what}: the field ends where it did`);
      if (engine === 'WebKit') await shot(it, `${engine}-sheet-${at.name.replaceAll(/[ ,]+/g, '-')}`);
      await it.page.mouse.click(at.width - 10, at.height / 2);
      await wait(() => it.page.evaluate(() => document.querySelector('.fm-shell').dataset.sheet === 'closed'), `${what}: a tap on the chat closes it`);
      await it.done();
    }
    console.log(`ok ${engine}: the phone's list in every turn`);
  } finally { await browser.kill(); }
}
