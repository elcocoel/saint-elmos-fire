// The launch screen's eight prints (apps/mac/Resources/fire-splash): paint.js puts a print's two files together in the
// theme's accent, and where the print is clear the splash's own background shows. In Chromium (Windows, Linux) and
// WebKit (the Mac, iPhone and iPad), the real page in every theme, light and dark.
//
//   node splash_art_e2e.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const playwright = createRequire(import.meta.url)('playwright-core');
const SPLASH = fileURLToPath(new URL('../../../mac/Resources/fire-splash/', import.meta.url));
const read = (name) => fs.readFileSync(path.join(SPLASH, name), 'utf8');
const data = (name) => `data:image/webp;base64,${fs.readFileSync(path.join(SPLASH, name), 'base64')}`;
const fireLaunch = vm.runInNewContext(`${read('launch.js')};fireLaunch`);
const eight = JSON.parse(read('eight.json')), { themes } = JSON.parse(read('themes.json'));
const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const CLEAR = ['care', 'ease', 'soul', 'calm'];  // with a clear area; ethics has thin lines of it, the rest none

/** One print painted, against its two files: the worst difference in alpha and in colour, and a clear and an inked spot. */
const paint = async ([base, ink, accent]) => {
  const [b, i] = await Promise.all([base, ink].map(async (src) => { const img = new Image(); img.src = src; await img.decode(); return img; }));
  const pixels = (image) => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [1024, 1536];
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.getContext('2d').getImageData(0, 0, 1024, 1536).data;
  };
  const out = paintFirePrint(b, i, `rgb(${accent})`), got = pixels(out), black = pixels(b), spot = pixels(i);
  let alpha = 0, colour = 0, clear = null, inked = null;
  for (let p = 0, at = 0; p < got.length; p += 4, at++) {
    alpha = Math.max(alpha, Math.abs(got[p + 3] - black[p + 3] - spot[p + 3]));
    for (let c = 0; c < 3; c++) {
      const want = (black[p + c] * black[p + 3] + accent[c] * spot[p + 3]) / 255;
      colour = Math.max(colour, Math.abs(got[p + c] * got[p + 3] / 255 - want));
    }
    // A spot with the same all round it, so the page's scaling leaves it alone.
    const x = at % 1024, y = (at - x) / 1024;
    if (x < 12 || y < 12 || x > 1011 || y > 1523) continue;
    const all = (of, step) => [-step, step, -step * 1024, step * 1024].every((by) => [0, 3].every((c) => of[(at + by) * 4 + c] === of[p + c]));
    if (!clear && got[p + 3] === 0 && all(got, 12)) clear = { at: [x, y] };
    if (!inked && spot[p + 3] > 220 && all(spot, 1) && all(black, 1)) inked = { at: [x, y], ink: spot[p + 3] / 255, rest: black[p] * black[p + 3] / 255 };
  }
  return { size: [out.width, out.height], alpha, colour, clear, inked };
};

for (const engine of ['chromium', 'webkit']) {
  const browser = await launchBrowser(playwright[engine]);
  try {
    const bench = await (await browser.newContext()).newPage();
    await bench.addScriptTag({ content: read('paint.js') });
    for (const print of eight) {
      const seen = await bench.evaluate(paint, [data(print.base), data(print.mask), [30, 120, 210]]);
      const name = `${engine} ${print.id}`;
      assert.deepEqual(seen.size, [print.width, print.height], name);
      assert(seen.alpha <= 1 && seen.colour <= 3, `${name}: the two files add up to the print ${JSON.stringify(seen)}`);
      assert(seen.inked, `${name}: has the accent`);
      assert.equal(!!seen.clear, CLEAR.includes(print.id), `${name}: is clear where the print is`);

      // The real page: 1536 high, so the print stands pixel for pixel, flush right.
      const context = await browser.newContext({ viewport: { width: 2048, height: 1536 }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      for (const [id, modes] of Object.entries(themes)) for (const mode of ['light', 'dark']) {
        const saved = JSON.stringify({ values: { 'constellation.appearance.themeId': id, 'constellation.appearance.mode': mode } });
        const launch = { ...fireLaunch(saved, read('themes.json'), read('eight.json'), false), print };
        await page.goto('about:blank');
        await page.goto(`${pathToFileURL(path.join(SPLASH, 'index.html'))}#${encodeURIComponent(JSON.stringify(launch))}`);
        await page.waitForSelector('.print canvas');
        const accent = rgb(modes[mode].accent).map((v) => v * seen.inked.ink + seen.inked.rest);
        for (const [spot, want] of [[seen.clear?.at, rgb(modes[mode].background)], [seen.inked.at, accent]]) {
          if (!spot) continue;
          const shot = await page.screenshot({ clip: { x: 1024 + spot[0], y: spot[1], width: 1, height: 1 } });
          const drawn = await bench.evaluate(async (src) => {
            const img = new Image(); img.src = src; await img.decode();
            const g = document.createElement('canvas').getContext('2d'); g.drawImage(img, 0, 0);
            return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
          }, `data:image/png;base64,${shot.toString('base64')}`);
          assert(drawn.every((v, c) => Math.abs(v - want[c]) <= 3), `${name} in ${id}, ${mode}: ${drawn} where the theme has ${want}`);
        }
      }
      await context.close();
      console.log(`ok ${name}: alpha ${seen.alpha} colour ${seen.colour.toFixed(1)}`);
    }
  } finally {
    await browser.close();
  }
}
console.log('splash art: all ok');
