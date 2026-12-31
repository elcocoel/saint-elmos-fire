// The transcript's rhythm guard: every item kind beside every other, in Chromium and WebKit, light and dark.
// A speaker row and its neighbour are --fm-transcript-speaker-gap apart; any two other items are
// --fm-transcript-box-gap apart. Reads Fire's built page CSS (npm run build) and serves it from a local
// port of its own; no engine, no Orca.
//   node apps/fire/tests/e2e/transcript_rhythm_e2e.mjs [dist] [--shots <dir>]
import { launchBrowser } from '../../../../tools/test-browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const args = process.argv.slice(2);
const shotsAt = args.indexOf('--shots');
const shots = shotsAt >= 0 ? args.splice(shotsAt, 2)[1] : null;
const dist = path.resolve(args[0] ?? path.join(repo, 'apps/fire/dist'));
const measureOnly = process.env.RHYTHM_MEASURE_ONLY === '1';
// RHYTHM_HUD=1: the column inside the HUD band, with the HUD's stylesheet (pictures only).
const hud = process.env.RHYTHM_HUD === '1';

const { outputFiles } = await build({
  absWorkingDir: repo, tsconfig: path.join(repo, 'tsconfig.json'), bundle: true, write: false,
  stdin: { contents: fs.readFileSync(path.join(here, 'transcript_rhythm_fixture.tsx'), 'utf8'), resolveDir: repo, loader: 'tsx' },
  external: ['pdfjs-dist/*'], // a PDF's pages, read only when one opens
  loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty' }, jsx: 'automatic', globalName: 'rhythm', format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': 'location.href' }, logLevel: 'error',
});
const css = fs.readFileSync(path.join(dist, 'index.html'), 'utf8').match(/<link rel="stylesheet"[^>]*>/g).join('\n')
  + (hud ? fs.readdirSync(path.join(dist, 'assets')).filter((f) => /^hud-.*\.css$/.test(f)).map((f) => `<link rel="stylesheet" href="/assets/${f}">`).join('') : '');
const page = (mode) => `<!doctype html><html lang="en" data-constellation-theme="pitch" data-constellation-mode="${mode}"
  data-semantic-presentation-version="current"><head><meta charset="utf-8">${css}</head>
  <body class="bg-[var(--background)] font-body text-[var(--text-primary)]" style="margin:0">
  ${hud ? '<div data-hud-shell><div class="hud-band" style="position:static;opacity:1;translate:none;height:auto;overflow:visible">' : ''}<section class="bg-[var(--background)]"><div class="compact-transcript-content mx-auto max-w-reading px-6 py-10"></div></section>${hud ? '</div></div>' : ''}
  <script>${outputFiles[0].text.replace(/<\/script/g, '<\\/script')}</script></body></html>`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/page/')) { res.setHeader('content-type', 'text/html'); return res.end(page(url.pathname.slice(6))); }
  const file = path.join(dist, decodeURIComponent(url.pathname));
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end(); }
  const ext = path.extname(file);
  res.setHeader('content-type', { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' }[ext] ?? 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;

// The cases that are easiest to get wrong, and a card stack, for the before/after page.
const pictures = hud ? { 'hud-speakers': ['you', 'agent', 'card-started', 'agent', 'you', 'card-worker', 'card-coordinator', 'agentPlain'] } : {
  'worker-card': ['you', 'turnBar', 'card-started', 'agent'],
  'memory-lines': ['turnDiff', 'memoryLine', 'you', 'turnBar', 'noticeDivider', 'tidiedLine'],
  'card-stack': ['agent', 'card-worker', 'card-coordinator', 'turnDiff', 'noticeError', 'queue', 'you'],
};

let failures = [];
try {
  for (const type of hud ? [webkit] : [chromium, webkit]) {
    const browser = await launchBrowser(type, { headless: true });
    for (const mode of ['dark', 'light']) {
      const context = await browser.newContext({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: mode });
      const tab = await context.newPage();
      await tab.goto(`${base}/page/${mode}`);
      await tab.evaluate(() => document.fonts.ready);
      const tokens = await tab.evaluate(() => {
        window.stage = rhythm.mount(document.querySelector('.compact-transcript-content'));
        const s = getComputedStyle(document.querySelector('.compact-transcript-content'));
        const px = (name) => { const probe = document.createElement('div'); probe.style.height = s.getPropertyValue(name) || '0'; document.body.append(probe); const h = probe.getBoundingClientRect().height; probe.remove(); return h; };
        return { speaker: px('--fm-transcript-speaker-gap'), box: px('--fm-transcript-box-gap') };
      });
      if (shots) {
        fs.mkdirSync(shots, { recursive: true });
        for (const [name, names] of Object.entries(pictures)) {
          const gaps = await tab.evaluate((names) => { stage.render(names); return stage.gaps(); }, names);
          const column = tab.locator('.compact-transcript-content');
          await column.screenshot({ path: path.join(shots, `${name}-${type.name()}-${mode}.png`) });
          fs.writeFileSync(path.join(shots, `${name}-${type.name()}-${mode}.json`), JSON.stringify(gaps));
        }
      }
      if (!measureOnly) {
        const result = await tab.evaluate(({ tokens }) => {
          const bad = [];
          let pairs = 0;
          const speakers = new Set(rhythm.speakers);
          for (const a of stage.all) for (const b of stage.all) {
            stage.render([a, b]);
            const [{ gap }] = stage.gaps();
            const want = speakers.has(a) || speakers.has(b) ? tokens.speaker : tokens.box;
            pairs++;
            if (Math.abs(gap - want) > 0.5) bad.push(`${a} → ${b}: ${gap}px, want ${want}px`);
          }
          return { bad, pairs };
        }, { tokens });
        console.log(`${type.name()} ${mode}: ${result.pairs} ordered pairs, speaker gap ${tokens.speaker}px, box gap ${tokens.box}px, ${result.bad.length} off`);
        failures.push(...result.bad.map((line) => `${type.name()} ${mode} ${line}`));
      }
      await context.close();
    }
    await browser.close();
  }
} finally {
  server.close();
}
if (failures.length) console.error(failures.slice(0, 60).join('\n') + (failures.length > 60 ? `\n… ${failures.length - 60} more` : ''));
assert.equal(failures.length, 0, `${failures.length} neighbour gaps differ from the rhythm tokens`);
console.log('transcript rhythm: every neighbour gap matches its token');
