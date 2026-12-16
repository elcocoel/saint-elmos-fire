// The iPad's edges (windows on iPadOS 26): the page as Fire for iPad shows it, the web view
// below the app's own band and running under the bottom safe area, with the corner radius the app reads from the
// window (--fm-screen-corner, PadEdges.swift). In headless Chromium with touch, the safe-area insets set as the
// iPadOS 26.4 Simulator measures them (bottom 25 in Full Screen Apps and in a window), and each corner the app hands
// the page (18 for a 12.9-inch screen or a maximised window, 30 for a 13-inch, 32 for a smaller window):
//   - the page is not the phone layout, and adds nothing of its own above the panes: the rail, the panel and the pane's
//     tab row start at the page's top (the band above them is the app's);
//   - the usage line sits at the very bottom, as tall as the bottom safe area, its start the corner in from the left,
//     its end twice the corner in from the right (clear of the window's resize grip);
//   - a Mac window (no touch, no insets, no corner) and the phone keep their own feet.
//
//   node ipad_edges_e2e.mjs <base> <shots folder>     (test_ipad_edges.py runs it on the no-Orca engine)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base, shots] = process.argv.slice(2);
assert.ok(base && shots, 'usage: ipad_edges_e2e.mjs <base> <shots folder>');
fs.mkdirSync(shots, { recursive: true });

const CHAT = 'fx~fixture-history';
const STATES = [
  // the 12.9-inch in portrait: 1024 × 1366, less the 32 pt band above the page
  { name: 'ipad-129-full-screen', width: 1024, height: 1334, bottom: 25, corner: 18, start: 18, end: 36 },
  { name: 'ipad-13-full-screen', width: 1032, height: 1344, bottom: 25, corner: 30, start: 30, end: 60 },
  { name: 'ipad-129-landscape-window', width: 1366, height: 992, bottom: 25, corner: 32, start: 32, end: 64 },
  // a screen the app has no reading for: the band's height stands in for the corner
  { name: 'ipad-no-corner', width: 1024, height: 1334, bottom: 25, corner: null, start: 25, end: 50 },
  { name: 'mac-window', width: 1440, height: 900, desktop: true },
  { name: 'iphone', width: 402, height: 874, phone: true, top: 62, bottom: 34, corner: 62 },
];

const browser = await launchBrowser(chromium);
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'ok' : 'FAIL'} ${label}${ok || !detail ? '' : `\n     ${detail}`}`);
  if (!ok) failures++;
};

try {
  for (const state of STATES) {
    const touch = !state.desktop;
    const context = await browser.newContext({
      viewport: { width: state.width, height: state.height }, deviceScaleFactor: 2,
      isMobile: touch, hasTouch: touch, reducedMotion: 'reduce',
    });
    if (state.corner != null) {
      // as the app does (ScreenCorner's script at document start, PadEdges.measureCorner after)
      // (WebKit runs a document-start script once <html> exists; Chromium's init script runs before it does)
      await context.addInitScript((corner) => {
        const set = () => document.documentElement?.style.setProperty('--fm-screen-corner', `${corner}px`);
        if (document.documentElement) { set(); return; }
        const watch = new MutationObserver(() => { if (document.documentElement) { set(); watch.disconnect(); } });
        watch.observe(document, { childList: true });
      }, state.corner);
    }
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    if (!state.desktop) {
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: state.top ?? 0, bottom: state.bottom ?? 0 } });
    }
    await page.goto(base);
    await page.locator('.fm-main').waitFor();
    const phone = await page.waitForFunction((want) => document.documentElement.hasAttribute('data-phone') === want,
      Boolean(state.phone), { timeout: 10000 }).then(() => Boolean(state.phone), () => !state.phone);
    check(`${state.name}: ${state.phone ? 'the phone layout' : 'not the phone layout'}`, phone === Boolean(state.phone));
    if (!state.phone) {
      await page.locator('.fm-rail [data-home="fx"]').click();
      await page.locator(`[data-session-id="${CHAT}"]`).first().click();
      await page.locator('textarea.se-composer-textarea').first().waitFor();
    }
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const box = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return { top: r.top, bottom: r.bottom, height: r.height, left: r.left, right: r.right,
          padStart: parseFloat(s.paddingLeft), padEnd: parseFloat(s.paddingRight), padTop: parseFloat(s.paddingTop) };
      };
      return { vh: document.documentElement.clientHeight, vw: document.documentElement.clientWidth,
        shell: box('.fm-shell'), rail: box('.fm-rail'), panel: box('.fm-sidebar'), tabs: box('.fm-main [role="tablist"]'),
        strip: box('.fm-usage-strip') };
    });
    await page.screenshot({ path: path.join(shots, `${state.name}.png`) });
    const s = m.strip;
    check(`${state.name}: the usage line is there`, Boolean(s));
    if (!s) { await context.close(); continue; }
    if (state.desktop) {
      check(`${state.name}: the Mac's foot is as before (24 high, 12 in at both ends, at the bottom)`,
        s.height === 24 && s.padStart === 12 && s.padEnd === 12 && Math.abs(s.bottom - m.vh) < 0.5, JSON.stringify(s));
    } else if (state.phone) {
      check(`${state.name}: the phone keeps its own foot (centred, both ends alike)`, s.padStart === s.padEnd, JSON.stringify(s));
    } else {
      check(`${state.name}: the usage line sits at the very bottom, as tall as the bottom safe area (${s.top}..${s.bottom} of ${m.vh})`,
        Math.abs(s.bottom - m.vh) < 0.5 && s.height === Math.max(24, state.bottom), JSON.stringify(s));
      check(`${state.name}: its start keeps the corner (${s.padStart} for ${state.start})`, s.padStart === state.start);
      check(`${state.name}: its end keeps twice the corner, clear of the grip (${s.padEnd} for ${state.end})`, s.padEnd === state.end);
      check(`${state.name}: the page adds nothing above the panes (shell ${m.shell?.top}/${m.shell?.padTop}, rail ${m.rail?.top}, `
        + `panel ${m.panel?.top}, tabs ${m.tabs?.top})`,
        m.shell?.top === 0 && m.shell?.padTop === 0 && m.rail?.top === 0 && m.panel?.top === 0 && m.tabs?.top === 0,
        JSON.stringify(m));
    }
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `${failures} check(s) failed; pictures in ${shots}` : `all checks passed; pictures in ${shots}`);
process.exit(failures ? 1 : 0);
