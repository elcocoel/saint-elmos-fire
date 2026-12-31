// The spacing guard: every repeated layout outside the transcript keeps its rhythm, in Chromium and WebKit, light and
// dark. Each layout names its containers and, for any two neighbours, the token their gap must be (the packages/tokens
// rhythm roles). The guard checks the neighbours as Fire draws them, then every ordered pair of the kinds of child a
// container holds, each pair alone in the container, so a kind that brings its own margin fails wherever it lands.
// The transcript has its own guard (transcript_rhythm_e2e.mjs).
//
// It starts what it draws on, headless and on ports of its own: the UI gate's fixture engine (tools/ui-gate/
// fixture_engine.py: Settings, the menus and pop-overs, the windows, the side panel), the first-run test engine as alpha
// (first_run_engine.py: the first run), and a page of Fire's components (spacing_rhythm_fixture.tsx: a bot's page, a
// file list). Both engines fence themselves (tools/engine_env.py). Reads Fire's built page (npm run build).
//   node apps/fire/tests/e2e/spacing_rhythm_e2e.mjs [--dist <dir>] [--app <url>] [--first-run <url>] [--only a,b]
//     [--engines chromium,webkit] [--modes dark,light] [--shots <dir>]
// FIRE_PYTHON: the engine's Python (default .venv/bin/python).
import { launchBrowser } from '../../../../tools/test-browser.mjs';
import { holdStill } from '../../../../tools/ui-gate/still.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const dist = path.resolve(opt('dist', path.join(repo, 'apps/fire/dist')));
const only = opt('only')?.split(',');
const engines = opt('engines', 'chromium,webkit').split(',').map((name) => ({ chromium, webkit })[name]);
const modes = opt('modes', 'dark,light').split(',');
const shots = opt('shots');
const python = process.env.FIRE_PYTHON ?? path.join(repo, '.venv/bin/python');

// ------------------------------------------------------------------ the layouts
// rule(a, b) → the token the gap between neighbours a and b must be; a and b are { cls: Set, tag }.
const is = (x, ...classes) => classes.some((c) => x.cls.has(c));
const SETTINGS = (label) => async (page) => {
  await page.click('[data-command="app.settings"]');
  await page.locator('.fm-settings-page-content').waitFor();
  if (label) { await page.locator('.fm-settings-page-links button', { hasText: label }).first().click(); await page.waitForTimeout(600); }
  await page.evaluate(() => document.querySelectorAll('.fm-settings-page-content details').forEach((d) => { d.open = true; }));
};
const SETTINGS_CONTAINERS = [
  ['.fm-settings-page-content', (a) => is(a, 'fm-settings-page-head') ? 'rhythm-page' : 'rhythm-section', { first: ['fm-settings-page-head'] }],
  ['.fm-settings-page-group', (a, b) => b.tag === 'p' ? 'rhythm-label' : 'rhythm-group', { optional: true, first: ['fm-settings-page-head'] }],
  ['.fm-shortcut-list', () => 'rhythm-group', { optional: true }],
];
const chat = async (page) => { await page.getByText('fire coordinator').first().click(); await page.locator('.se-text-composer-widget').waitFor(); };
const MENU = ['.fm-menu', (a, b) => is(a, 'fm-surface-head') ? 'overlay-panel-padding' : is(b, 'fm-menu-head') ? 'rhythm-group' : 'rhythm-item', { first: ['fm-surface-head'] }];
const WINDOW = [
  ['.fm-handoff', (a) => is(a, 'fm-window-head') ? 'zero' : 'rhythm-group', { first: ['fm-window-head'] }],
  ['.fm-handoff-body', () => 'rhythm-group'],
  ['.fm-handoff-field', () => 'rhythm-label'],
];
const FIRST_RUN_SECTION = (a, b) => is(b, 'fr-budget-label') ? 'rhythm-group'
  : (['p', 'ul'].includes(b.tag) || is(b, 'fr-ram-control', 'fr-memory-meter', 'fr-model-list')) ? 'rhythm-label' : 'rhythm-group';
// Alpha's one page, what everyone sees; the dev page's layouts are held by tools/check-spacing.mjs.
const FIRST_RUN = [
  ['.fr-panel :is(.fr-area, .fr-download-plan, .fr-install-summary)', FIRST_RUN_SECTION, { first: ['fm-disclosure-summary'] }],
  ['.fr-panel .fr-quad', () => 'space-2'],
];
const BOT = [
  ['.fm-bot-scroll', () => 'rhythm-group'],
  ['.fm-bot-scroll :is(.fm-bot-section, .fm-bot-group, .fm-bot-list, .fm-bot-card)', () => 'rhythm-item'],
];
const RULED = (selector) => [selector, () => 'zero', { pitch: true }];

export const LAYOUTS = [
  { name: 'settings-daily', on: 'app', open: SETTINGS(null), containers: SETTINGS_CONTAINERS },
  { name: 'settings-appearance', on: 'app', open: SETTINGS('Appearance'), containers: SETTINGS_CONTAINERS },
  { name: 'settings-agents', on: 'app', open: SETTINGS('Agents'), containers: SETTINGS_CONTAINERS },
  { name: 'settings-privacy', on: 'app', open: SETTINGS('Privacy'), containers: SETTINGS_CONTAINERS },
  { name: 'settings-updates', on: 'app', open: SETTINGS('Updates'), containers: SETTINGS_CONTAINERS },
  { name: 'menu-appearance', on: 'app', open: (p) => p.click('[data-command="appearance.menu"]'), containers: [MENU] },
  // The voice chip by what it is: its words are the chat's voice, or "No voice yet" where this machine has none ready.
  { name: 'popover-voice', on: 'app', open: async (p) => { await chat(p); await p.locator('.fm-voice-chip').first().click(); },
    containers: [['.fm-popover--voice .fm-voice-picker', () => 'rhythm-group'], ['.fm-popover--voice .fm-voice-section', () => 'rhythm-label']] },
  { name: 'popover-model', on: 'app', open: async (p) => { await chat(p); await p.getByText(/OPUS 5.5/i).first().click(); },
    containers: [['.fm-model-choice', () => 'space-2']] },
  { name: 'popover-models', on: 'app', open: (p) => p.click('[data-command="models.open"]'), containers: [['.fm-models-list', () => 'space-2']] },
  { name: 'window-handoff', on: 'app', open: async (p) => { await chat(p); await p.click('.fm-handoff-trigger[aria-label="Hand Off to Another Agent"]'); }, containers: WINDOW },
  { name: 'window-add-project', on: 'app', open: (p) => p.click('[data-add-project-head]'), containers: WINDOW },
  { name: 'side-panel', on: 'app', open: async () => {}, containers: [RULED('.fm-sidebody'), RULED('.fm-section'), RULED('.fm-fold-inner')] },
  { name: 'first-run', on: 'firstRun', open: async (p) => { await p.locator('.fr-install-summary > summary').click(); }, containers: FIRST_RUN },
  { name: 'bot-home', on: 'fixture', containers: BOT },
  { name: 'bot-connectors', on: 'fixture', containers: BOT },
  { name: 'bot-chats', on: 'fixture', containers: BOT },
  { name: 'file-list', on: 'fixture', containers: [RULED('.fm-explorer-list')] },
].filter((layout) => !only || only.includes(layout.name));

// ------------------------------------------------------------------ what it draws on
const freePort = () => new Promise((done) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const started = [];
async function waitUp(url, proc, log) {
  for (let i = 0; i < 240; i++) {
    if (proc.exitCode != null) throw new Error(`the engine for ${url} stopped; see ${log}`);
    try { const r = await fetch(url + 'api/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`the engine for ${url} did not come up; see ${log}`);
}
async function startEngine(kind) {
  const port = await freePort();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `spacing-${kind}-`));
  const log = path.join(scratch, 'engine.log');
  const out = fs.openSync(log, 'w');
  let proc;
  if (kind === 'app') {
    proc = spawn(python, [path.join(repo, 'tools/ui-gate/fixture_engine.py'), repo, dist, String(port), path.join(repo, 'tools/ui-gate/made-theme.json')],
      { cwd: repo, stdio: ['ignore', out, out], detached: true });
  } else {
    const library = path.join(scratch, 'library');
    fs.cpSync(path.join(repo, 'packages/saint-elmo-contract/connect/examples/skeleton-py'), path.join(library, 'echo'), { recursive: true });
    for (const dir of ['state', 'home']) fs.mkdirSync(path.join(scratch, dir));
    const folder = fs.mkdtempSync('/tmp/spacing-fr-'); // short: the toy bridge's socket path stays under 104 bytes
    const env = { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', FIRE_STATE: path.join(scratch, 'state'), FIRE_NO_OPEN: '1',
      FIRE_WEB_DIST: dist, FIRE_DIR: folder, FIRE_ORCA_RUNTIME: path.join(scratch, 'no-orca/orca-runtime.json'),
      FIRE_ORCA_APPS: path.join(scratch, 'no-orca/Orca.app'), FIRE_TEST_LIBRARY: library, FIRE_EDITION: 'alpha',
      FIRE_TEST_MAC: JSON.stringify({ chip: 'Apple M4', memoryGb: 16, languages: ['sv-SE', 'en-US'] }), FIRE_TEST_DOWNLOAD_S: '4',
      FIRE_BOXES_ADOPT: '0' };
    for (const key of ['FIRE_PORT', 'FIRE_ALLOWED_CHATS', 'FIRE_LIBRARY']) delete env[key];
    proc = spawn(python, [path.join(here, 'first_run_engine.py'), '--door', `fire=${port}`, '--no-warm'],
      { cwd: path.join(repo, 'engine'), env, stdio: ['ignore', out, out], detached: true });
    started.push({ dir: folder });
  }
  started.push({ proc, dir: scratch });
  const url = `http://127.0.0.1:${port}/`;
  await waitUp(url, proc, log);
  return kind === 'app' ? url : url + '?first-run';
}
function stopAll() {
  for (const { proc, dir } of started) {
    if (proc && proc.exitCode == null) { try { process.kill(-proc.pid, 'SIGTERM'); } catch {} }
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function fixtureServer() {
  const { outputFiles } = await build({
    absWorkingDir: repo, tsconfig: path.join(repo, 'tsconfig.json'), bundle: true, write: false,
    stdin: { contents: fs.readFileSync(path.join(here, 'spacing_rhythm_fixture.tsx'), 'utf8'), resolveDir: repo, loader: 'tsx' },
    external: ['pdfjs-dist/*'], // a PDF's pages, read only when one opens
    loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty' }, jsx: 'automatic', globalName: 'spacing', format: 'iife',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': 'location.href' }, logLevel: 'error',
  });
  const css = fs.readFileSync(path.join(dist, 'index.html'), 'utf8').match(/<link rel="stylesheet"[^>]*>/g).join('\n');
  const html = (mode, name) => `<!doctype html><html lang="en" data-constellation-theme="pitch" data-constellation-mode="${mode}"
    data-semantic-presentation-version="current"><head><meta charset="utf-8">${css}</head>
    <body class="bg-[var(--background)] font-body text-[var(--text-primary)]" style="margin:0">
    <div id="stage" style="inline-size:var(--size-panel, 20rem);block-size:100vh;display:flex;flex-direction:column"></div>
    <script>${outputFiles[0].text.replace(/<\/script/g, '<\\/script')}</script>
    <script>spacing.mount(document.getElementById('stage'), ${JSON.stringify(name)})</script></body></html>`;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const m = url.pathname.match(/^\/fixture\/(dark|light)\/([\w-]+)$/);
    if (m) { res.setHeader('content-type', 'text/html'); return res.end(html(m[1], m[2])); }
    const file = path.join(dist, decodeURIComponent(url.pathname));
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' }[path.extname(file)] ?? 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}/fixture/`, close: () => server.close() };
}

// ------------------------------------------------------------------ in the page
/** For each container: its neighbours as drawn, then every ordered pair of its kinds alone in it. */
function measure(containers) {
  const TOKENS = ['rhythm-label', 'rhythm-item', 'rhythm-group', 'rhythm-section', 'rhythm-page', 'overlay-panel-padding', 'space-2'];
  const root = getComputedStyle(document.documentElement);
  const px = (name) => { if (name === 'zero') return 0; const p = document.createElement('div'); p.style.height = root.getPropertyValue('--' + name) || '0'; document.body.append(p); const h = p.getBoundingClientRect().height; p.remove(); return h; };
  const token = Object.fromEntries(TOKENS.map((t) => [t, px(t)]).concat([['zero', 0]]));
  const visible = (el) => { const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden' || s.position === 'absolute' || s.position === 'fixed') return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const kids = (el) => { const out = []; for (const c of el.children) { const s = getComputedStyle(c); if (s.display === 'contents') out.push(...kids(c)); else if (visible(c)) out.push(c); } return out; };
  const info = (el) => ({ cls: new Set(el.classList), tag: el.tagName.toLowerCase() });
  const kindOf = (el) => el.tagName.toLowerCase() + [...el.classList].filter((c) => /^(fm|fr|se)-/.test(c)).sort().map((c) => '.' + c).join('');
  const gapOf = (a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().bottom;
  const bad = [], seen = [];
  let pairs = 0;
  for (const [selector, ruleSource, opts] of containers) {
    const is = (x, ...classes) => classes.some((c) => x.cls.has(c));
    // eslint-disable-next-line no-new-func
    const rule = new Function('is', 'return ' + ruleSource)(is);
    const els = [...document.querySelectorAll(selector)].filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.height; });
    if (!els.length) { if (!opts?.optional) bad.push(`${selector}: not drawn`); continue; }
    for (const el of els) {
      const ks = kids(el).filter((k, i, all) => i === 0 || all[i - 1].getBoundingClientRect().bottom <= k.getBoundingClientRect().top + 0.5);
      const name = `${selector} (${kindOf(el)})`;
      seen.push(name);
      for (let i = 0; i + 1 < ks.length; i++) {
        const want = rule(info(ks[i]), info(ks[i + 1]));
        const gap = gapOf(ks[i], ks[i + 1]);
        pairs++;
        if (Math.abs(gap - token[want]) > 0.5) bad.push(`${name}: ${kindOf(ks[i])} → ${kindOf(ks[i + 1])}: ${Math.round(gap * 10) / 10}px, want ${want} ${token[want]}px`);
      }
      if (opts?.pitch) {
        const rows = ks.filter((k) => /fm-row-wrap|fm-world-row|^$/.test(k.className) || k.querySelector(':scope > .fm-world-row, :scope > .fm-tree-action-row'));
        const heights = new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)));
        if (heights.size > 1) bad.push(`${name}: rows of ${[...heights].join(', ')}px, want one pitch`);
      }
      // every ordered pair of its kinds, alone in the container
      const byKind = new Map();
      for (const k of ks) if (!byKind.has(kindOf(k))) byKind.set(kindOf(k), k);
      if (byKind.size < 2 || ks.length !== kids(el).length) continue;
      const originals = [...el.childNodes];
      const samples = [...byKind.values()];
      for (const a of samples) for (const b of samples) {
        if ((opts?.first ?? []).some((c) => b.classList.contains(c))) continue; // a head only ever starts its container
        const ca = a.cloneNode(true), cb = b.cloneNode(true);
        el.replaceChildren(ca, cb);
        const want = rule(info(a), info(b));
        const gap = gapOf(ca, cb);
        pairs++;
        if (visible(ca) && visible(cb) && Math.abs(gap - token[want]) > 0.5) bad.push(`${name} [pair]: ${kindOf(a)} → ${kindOf(b)}: ${Math.round(gap * 10) / 10}px, want ${want} ${token[want]}px`);
      }
      el.replaceChildren(...originals);
    }
  }
  return { bad, pairs, seen, token };
}

// ------------------------------------------------------------------ run
const failures = [];
let fixture;
try {
  const needs = new Set(LAYOUTS.map((l) => l.on));
  const base = {
    app: needs.has('app') ? opt('app') ?? await startEngine('app') : null,
    firstRun: needs.has('firstRun') ? opt('first-run') ?? await startEngine('firstRun') : null,
  };
  if (needs.has('fixture')) { fixture = await fixtureServer(); base.fixture = fixture.url; }
  for (const type of engines) {
    const browser = await launchBrowser(type, { headless: true });
    try {
      for (const mode of modes) {
        for (const layout of LAYOUTS) {
          const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: mode });
          await holdStill(context);
          const page = await context.newPage();
          try {
            await page.goto(layout.on === 'fixture' ? `${base.fixture}${mode}/${layout.name}` : base[layout.on]);
            await page.evaluate(() => document.fonts.ready);
            if (layout.on !== 'fixture') await page.waitForTimeout(1500);
            if (layout.open) await layout.open(page);
            await page.waitForTimeout(500);
            if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${layout.name}-${type.name()}-${mode}.png`) }); }
            const result = await page.evaluate(measure, layout.containers.map(([s, r, o]) => [s, r.toString(), o]));
            console.log(`${type.name()} ${mode} ${layout.name}: ${result.pairs} pairs in ${result.seen.length} containers, ${result.bad.length} off`);
            failures.push(...result.bad.map((line) => `${type.name()} ${mode} ${layout.name}: ${line}`));
          } catch (error) {
            failures.push(`${type.name()} ${mode} ${layout.name}: ${error.message.split('\n')[0]}`);
          } finally { await context.close(); }
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture?.close();
  stopAll();
}
if (failures.length) console.error(failures.slice(0, 80).join('\n') + (failures.length > 80 ? `\n… ${failures.length - 80} more` : ''));
assert.equal(failures.length, 0, `${failures.length} neighbour gaps differ from the rhythm`);
console.log('spacing rhythm: every neighbour gap matches its token');
