import { launchBrowser } from '../../../../tools/test-browser.mjs';
// One end-to-end pass over the surfaces page (gallery.tsx): each surface opens, then closes by each of its ways out
// (Escape, a press outside, its ×), in WebKit (the Mac app's web view) and Chromium (Windows and Linux), light and dark.
// An agent's question has none: it stays until answered.
//   apps/fire/tests/surfaces/serve.sh 19180 &   node apps/fire/tests/surfaces/ways_out.mjs [base] [items]
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium, webkit } = require('playwright-core');
const base = process.argv[2] || 'http://127.0.0.1:19180/tests/surfaces/';
const only = process.argv[3] ? process.argv[3].split(',').map(Number) : null;

const CLOSE = '.fm-close, .se-dismiss-control, [aria-label="Close"]';
let failures = 0;
const MUTE_WEBKIT = () => {
  Object.defineProperty(HTMLMediaElement.prototype, 'muted', { get: () => true, set: () => {}, configurable: true });
  const Base = window.AudioContext || window.webkitAudioContext;
  if (Base) window.AudioContext = window.webkitAudioContext = class extends Base { constructor(...args) { super(...args); this.suspend(); } resume() { return Promise.resolve(); } };
};
for (const [name, type, options] of [['WebKit', webkit, { headless: true }], ['Chromium', chromium, { headless: true, args: ['--disable-audio-output'] }]]) {
  const browser = await launchBrowser(type, options);
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, colorScheme: scheme });
    // WebKit has no mute flag: its media and Web Audio stay silent (a test page never plays through the speakers)
    if (name === 'WebKit') await context.addInitScript(MUTE_WEBKIT);
    const page = await context.newPage();
    await page.goto(base);
    const items = await page.evaluate(() => window.__surfaces);
    for (const [index, item] of items.entries()) {
      const n = index + 1;
      if (only && !only.includes(n)) continue;
      const open = async () => {
        await page.goto(`${base}?item=${n}`);
        await page.waitForSelector(item.surface, { timeout: 5000 });
        await page.waitForTimeout(300);
      };
      const gone = async () => {
        try { await page.waitForSelector(item.surface, { state: 'detached', timeout: 1500 }); return true; } catch { return false; }
      };
      const results = [];
      try {
        await open();
        if (!item.ways.length) {
          await page.keyboard.press('Escape');
          await page.mouse.click(4, 4);
          results.push(await gone() ? 'closed without an answer' : 'stays');
        }
        for (const way of item.ways) {
          await open();
          if (way === 'escape') await page.keyboard.press('Escape');
          if (way === 'outside') await page.mouse.click(4, 4);
          if (way === 'close') await page.locator(`${item.surface} >> css=${CLOSE}`).or(page.locator(CLOSE)).first().click();
          results.push(`${way} ${await gone() ? 'ok' : 'FAILED'}`);
        }
      } catch (error) {
        results.push(`FAILED to open: ${String(error.message).split('\n')[0]}`);
      }
      const bad = results.some((r) => /FAILED|closed without/.test(r));
      if (bad) failures += 1;
      console.log(`${name} ${scheme} ${n} ${item.name}: ${results.join(', ')}`);
    }
  }
  await browser.close();
}
console.log(failures ? `${failures} surface(s) failed` : 'every surface closes every way it should');
process.exit(failures ? 1 : 0);
