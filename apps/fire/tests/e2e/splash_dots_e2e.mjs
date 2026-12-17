// The launch screen's line while Fire waits (apps/mac/Resources/fire-splash/index.html): "Starting" and "Connecting to …"
// end in three dots that bounce in the theme's accent; nothing else on the line moves, and nothing else has them. In
// Chromium (Windows, Linux) and WebKit (the Mac), wide and narrow, light and dark.
//
//   node splash_dots_e2e.mjs [<folder for pictures>]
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
const fireLaunch = vm.runInNewContext(`${read('launch.js')};fireLaunch`);
const pictures = process.argv[2];
const SIZES = { wide: [1280, 800], large: [1920, 1200], square: [900, 900], narrow: [480, 900] };

/** Everything the line shows, measured: its words and dots, where they stand, and what a screen reader gets. */
const look = () => {
  const box = (id) => document.getElementById(id).getBoundingClientRect();
  const status = document.getElementById('status'), dots = document.getElementById('dots');
  const range = document.createRange();
  range.setStart(document.getElementById('line'), 0);
  range.setEnd(document.getElementById('last'), document.getElementById('last').childNodes.length);
  const words = range.getBoundingClientRect(), drawn = [...dots.children].map((dot) => dot.getBoundingClientRect());
  const shown = dots.getClientRects().length > 0;
  return { text: status.textContent, title: status.title, shown, hushed: dots.getAttribute('aria-hidden') === 'true',
    words: [words.left, words.top, words.width, words.height], spacing: parseFloat(getComputedStyle(status).letterSpacing),
    size: parseFloat(getComputedStyle(status).fontSize),
    left: words.left, right: shown ? box('dots').right : words.right, gap: box('dots').left - words.right,
    middle: (() => { const side = document.querySelector('.side').getBoundingClientRect(); return side.left + side.width / 2; })(),
    tops: drawn.map((r) => r.top), dot: drawn[0]?.width, foot: innerHeight - (drawn[0]?.bottom ?? 0),
    colour: getComputedStyle(dots.children[0]).backgroundColor, cursor: getComputedStyle(document.querySelector('.cursor')).backgroundColor,
    moves: dots.getAnimations({ subtree: true }).length };
};

for (const engine of ['chromium', 'webkit']) {
  const browser = await launchBrowser(playwright[engine]);
  try {
    for (const dark of [false, true]) for (const [size, [width, height]] of Object.entries(SIZES)) {
      const name = `${engine} ${size} ${dark ? 'dark' : 'light'}`;
      const launch = fireLaunch('', read('themes.json'), read('eight.json'), dark);
      const url = `${pathToFileURL(path.join(SPLASH, 'index.html'))}#${encodeURIComponent(JSON.stringify(launch))}`;
      const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'no-preference', deviceScaleFactor: 2 });
      const page = await context.newPage();
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      const say = (line, share) => page.evaluate(([line, share]) => window.FireSplash.progress(line, share), [line, share]);

      for (const [line, words] of [['Starting…', 'Starting'], ['Connecting to Orca', 'Connecting to Orca'], ['Connecting to Claude Code...', 'Connecting to Claude Code']]) {
        await say(line);
        const first = await page.evaluate(look);
        assert.equal(first.text, words, `${name}: the words, and no "…" beside the dots`);
        assert.equal(first.title, words);
        assert(first.shown && first.hushed && first.moves === 3, `${name}: three dots, not read out`);
        assert.equal(first.colour, first.cursor, `${name}: the colour of the block after the sentence`);
        assert(Math.abs((first.left + first.right) / 2 - first.middle) < 1, `${name}: centred with the dots in it ${JSON.stringify(first)}`);
        assert(first.gap > 0 && first.gap < first.size && first.dot > 2 && first.dot < first.size / 2, `${name}: small, right after the words`);
        const tops = new Set();
        for (let i = 0; i < 12; i++) {
          const now = await page.evaluate(look);
          assert.deepEqual(now.words, first.words, `${name}: the words stand still`);
          tops.add(now.tops.map((top) => top.toFixed(1)).join());
          await page.waitForTimeout(60);
        }
        assert(tops.size > 3, `${name}: the dots move`);
        if (pictures) await page.screenshot({ path: path.join(pictures, `${name} ${words}.png`.replaceAll(' ', '-')) });
      }

      // The same line again (the Mac sends it at every layout) changes nothing a screen reader would read again.
      const touched = await page.evaluate(async () => {
        let seen = 0;
        const watch = new MutationObserver((list) => { seen += list.length; });
        watch.observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true });
        window.FireSplash.progress('Connecting to Claude Code...');
        window.FireSplash.room(0);
        await new Promise((done) => setTimeout(done, 50));
        return seen;
      });
      assert.equal(touched, 0, name);

      for (const [line, share, text] of [['Starting', 0.42, 'Starting · 42%'], ['Downloading the newest version', null, null],
        ["It didn't start on this machine. Try again, or show the logs.", null, null], ['', null, null]]) {
        await say(line, share);
        const now = await page.evaluate(look);
        assert(!now.shown && now.text === (text ?? line), `${name}: no dots on "${line}" ${share ?? ''}`);
      }
      await say('Starting…');
      await page.evaluate(() => window.FireSplash.room(48));
      const buttons = await page.evaluate(look);
      assert(!buttons.shown && buttons.text === 'Starting…', `${name}: none over the shell's buttons`);
      await page.evaluate(() => window.FireSplash.room(0));

      await page.emulateMedia({ reducedMotion: 'reduce' });
      const still = await page.evaluate(look);
      assert(still.shown && still.moves === 0 && new Set(still.tops).size === 1, `${name}: reduced motion, the dots stand still`);
      await context.close();
      console.log(`ok ${name}`);
    }

    // A long name in a narrow window: two lines, and the dots stay with the last word.
    const context = await browser.newContext({ viewport: { width: 320, height: 700 } });
    const page = await context.newPage();
    await page.goto(String(pathToFileURL(path.join(SPLASH, 'index.html'))));
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => window.FireSplash.progress('Connecting to the neighbourhood gardening assistant'));
    const [last, dots] = await page.evaluate(() => ['last', 'dots'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.top, r.bottom]; }));
    assert(dots[0] >= last[0] - 1 && dots[1] <= last[1] + 1, `${engine}: the dots stay with the last word`);
    if (pictures) await page.screenshot({ path: path.join(pictures, `${engine}-long-name.png`) });
    await context.close();
  } finally {
    await browser.close();
  }
}
console.log('splash dots: all ok');
