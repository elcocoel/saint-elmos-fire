// The iPad's keyboard never changes Fire's layout. Headless WebKit as an iPad (touch, no hover, the iPad's screen) with
// two chats side by side, the panel open; the composer is focused and the page loses the keyboard's height, the way the
// iOS app's web view does. The layout class (html[data-phone]), the panes, the rail and the panel must stay as they
// were, the composer must sit above the keyboard, and the chat's latest words must stay in view above it. A popover
// open when the keyboard comes up must stay a popover. Run by test_ipad_keyboard.py against the UI gate's fixture
// engine (its chats claude_coord and claude_side). Shots in <out> when given.
import assert from 'node:assert/strict';
import { webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base, out] = process.argv.slice(2);
assert.ok(base, 'Provide the fixture engine URL.');

// A 13-inch iPad in landscape; the full keyboard (with its shortcut bar) is about 367 points tall. A small window
// keeps its own size and loses what the keyboard covers.
const SCREEN = { width: 1024, height: 1366 };
const STATES = [
  { name: 'maximised', width: 1366, height: 1000, keyboard: 367 },
  { name: 'full-screen', width: 1366, height: 1024, keyboard: 367 },
  { name: 'small-window', width: 980, height: 720, keyboard: 300 },
];

const look = () => {
  const shown = (selector) => [...document.querySelectorAll(selector)].some((node) => {
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden';
  });
  const composer = document.querySelector('.se-composer-textarea')?.getBoundingClientRect();
  return {
    phone: document.documentElement.hasAttribute('data-phone'),
    panes: [...document.querySelectorAll('[data-tab-group-id]')].filter((node) => node.getBoundingClientRect().width > 0).length,
    rows: shown('.fm-row'),
    composerInView: composer ? composer.top >= 0 && composer.bottom <= innerHeight : false,
  };
};

// The focused pane's dock while typing: the voice controls step aside for the on-screen keyboard (html[data-keyboard],
// packages/side-pane/src/keyboard.ts), and the chat's latest words stay in view above the composer.
const dock = () => {
  const host = document.querySelector('[data-tab-group-id] [data-widget="control-dock"]');
  const voice = host?.querySelector('[data-widget="voice-controls"]');
  const words = [...document.querySelectorAll('[data-tab-group-id]')][0]?.querySelectorAll('p');
  const last = words?.length ? words[words.length - 1].getBoundingClientRect() : null;
  const top = host?.getBoundingClientRect().top ?? 0;
  return {
    keyboard: document.documentElement.hasAttribute('data-keyboard'),
    voice: !!voice && voice.getBoundingClientRect().height > 0,
    // a line of the latest message shows above the dock
    latestShown: !!last && last.top + 20 <= top,
  };
};

// A popover's shape: the keyboard never turns it into the compact layout's full-window sheet (overlay-skin.css).
const popover = () => {
  const surface = document.querySelector('.se-floating-surface');
  if (!surface) return null;
  const box = surface.getBoundingClientRect();
  return { width: Math.round(box.width), radius: getComputedStyle(surface).borderTopLeftRadius, fillsWindow: Math.round(box.width) >= innerWidth };
};

const browser = await launchBrowser(webkit);
try {
  for (const state of STATES) {
    const context = await browser.newContext({
      viewport: { width: state.width, height: state.height }, screen: SCREEN, deviceScaleFactor: 1, hasTouch: true,
      reducedMotion: 'reduce', colorScheme: 'dark',
    });
    await context.addInitScript(([screenSize]) => {
      // An iPad's screen stays its size when the keyboard shortens the page; Playwright's moves with the viewport.
      for (const side of ['width', 'height', 'availWidth', 'availHeight']) {
        Object.defineProperty(screen, side, { configurable: true, get: () => screenSize[side.replace('avail', '').toLowerCase()] });
      }
      localStorage.setItem('fire.last-chat', 'claude_coord');
      localStorage.setItem('fire.panel-open', 'open');
      const leaf = (i) => ({ type: 'leaf', groupId: `g${i}` });
      const groups = Object.fromEntries(['claude_coord', 'claude_side'].map((id, i) => [`g${i}`, { id: `g${i}`, activeTabId: id, tabOrder: [id], recentTabIds: [id] }]));
      localStorage.setItem('fire.split-layout', JSON.stringify({ groups, layout: { type: 'split', direction: 'horizontal', first: leaf(0), second: leaf(1), ratio: 0.5 }, focusedGroupId: 'g0' }));
    }, [SCREEN]);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    await page.goto(base);
    await page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 2 && document.querySelector('.fm-row') && document.querySelector('.se-composer-textarea'));
    // The page draws its message box a second time as it finishes loading, well under a second in: one focused before that
    // is gone with its focus. So the box must have stood for a second first.
    await page.waitForFunction(() => {
      const box = document.querySelector('.se-composer-textarea');
      const held = (window.__box ??= { box: null, since: 0 });
      if (held.box !== box) Object.assign(held, { box, since: performance.now() });
      return !!box && performance.now() - held.since > 1000;
    });
    const touch = await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches);
    assert.ok(touch, 'the page must see a touch screen that cannot hover, as an iPad');
    const before = await page.evaluate(look);
    assert.deepEqual(before, { phone: false, panes: 2, rows: true, composerInView: true }, `${state.name}: the iPad's layout before typing`);
    assert.deepEqual(await page.evaluate(dock), { keyboard: false, voice: true, latestShown: true }, `${state.name}: the dock before typing`);
    if (out) await page.screenshot({ path: `${out}/${state.name}-1-before.png` });

    // A hardware keyboard: the field has focus and only the shortcut bar takes the page's foot. The dock stays whole.
    await page.locator('.se-composer-textarea').first().focus();
    await page.setViewportSize({ width: state.width, height: state.height - 60 });
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(dock), { keyboard: false, voice: true, latestShown: true }, `${state.name}: a hardware keyboard's shortcut bar`);
    await page.setViewportSize({ width: state.width, height: state.height });

    // The on-screen keyboard.
    await page.setViewportSize({ width: state.width, height: state.height - state.keyboard });
    await page.waitForTimeout(500);
    const typing = await page.evaluate(look);
    if (out) await page.screenshot({ path: `${out}/${state.name}-2-keyboard.png` });
    assert.deepEqual(typing, before, `${state.name}: the keyboard changed the layout`);
    assert.deepEqual(await page.evaluate(dock), { keyboard: true, voice: false, latestShown: true }, `${state.name}: the dock with the keyboard up`);
    await page.keyboard.type('Typing on the iPad');

    // The keyboard goes down with the field.
    await page.locator('.se-composer-textarea').first().blur();
    await page.setViewportSize({ width: state.width, height: state.height });
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(look), before, `${state.name}: the layout after the keyboard went down`);
    assert.deepEqual(await page.evaluate(dock), { keyboard: false, voice: true, latestShown: true }, `${state.name}: the dock after the keyboard went down`);

    // A popover open while the keyboard comes up (typing in it, or in the composer behind it) stays a popover.
    await page.locator('.se-voice-settings-trigger').first().click();
    await page.locator('.se-floating-surface').waitFor();
    const open = await page.evaluate(popover);
    assert.equal(open.fillsWindow, false, `${state.name}: voice settings opens as a popover`);
    await page.evaluate(() => document.querySelector('.se-composer-textarea')?.focus());
    await page.setViewportSize({ width: state.width, height: state.height - state.keyboard });
    await page.waitForTimeout(500);
    if (out) await page.screenshot({ path: `${out}/${state.name}-3-popover-keyboard.png` });
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard')), true, `${state.name}: the keyboard is up`);
    assert.deepEqual(await page.evaluate(popover), open, `${state.name}: the keyboard turned the popover into a sheet`);
    console.log(`ok ${state.name}: ${state.height} to ${state.height - state.keyboard} points, the layout kept, the popover too`);
    await context.close();
  }
} finally {
  await browser.close();
}
