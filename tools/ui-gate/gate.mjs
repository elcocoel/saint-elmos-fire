#!/usr/bin/env node
import { launchBrowser } from '../test-browser.mjs';
// The one UI gate. Builds a baseline and a candidate from clean
// exports in a scratch folder, shoots whole windows of both on one fixture engine, compares exact RGB, and writes
//   <out>/regions.json         per scene: changed pixels, changed regions (bounds + pixel counts), pixels outside the
//                              allowed zones, the verdict
//   <out>/distance/<scene>.png half-size capture of every candidate scene
//   <out>/index.html           before / after / diff per scene (static, relative paths; any static server serves it)
//   <out>/shots/{before,after,diff}/<scene>.png
//
//   node tools/ui-gate/gate.mjs --files <list.txt> --out .gate/<name>/gate     candidate = baseline + these files
//   node tools/ui-gate/gate.mjs --tree --out …                                 candidate = baseline + the working tree's changes
//   node tools/ui-gate/gate.mjs --live-vs-live --out …                         the noise floor (must be zero)
// Options: --browser webkit|chromium (default chromium), --base <commit> (default: where this branch left main), --scenarios <json>,
//   --widths 1440,1024,600  --themes pitch:dark,saint-elmo:light,blood-guild:dark  --scenes idle,working
//   --port 18960 (18960-18979 only)  --scratch <dir>  --keep (keep the scratch folder)  --reuse-base (reuse a built baseline in scratch)
// Exit 0: every scene passed (expect "identical" scenes unchanged; every change inside its allowed zones). Exit 1 otherwise.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultBase } from './base.mjs';
import { compare, FIXED_TIME, holdStill, page, settle } from './still.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const require = createRequire(path.join(REPO, 'package.json'));
const { chromium, webkit } = require('playwright-core');

// ---------------------------------------------------------------- arguments
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const flag = (name) => args.includes(`--${name}`);
const mode = flag('live-vs-live') ? 'live-vs-live' : flag('tree') ? 'tree' : opt('files') ? 'files' : null;
if (!mode) { console.error('Give --files <list.txt>, --tree or --live-vs-live (see the header of tools/ui-gate/gate.mjs).'); process.exit(2); }
const OUT = path.resolve(opt('out', path.join(REPO, '.gate/ui-gate/run')));
const scenarios = JSON.parse(fs.readFileSync(path.resolve(opt('scenarios', path.join(HERE, 'scenarios.json'))), 'utf8'));
const widths = opt('widths') ? opt('widths').split(',').map(Number) : null;
const viewports = widths ? widths.map((w) => scenarios.viewports.find(([vw]) => vw === w) ?? [w, 900]) : scenarios.viewports;
const themes = opt('themes') ? opt('themes').split(',').map((t) => t.split(':')) : scenarios.themes;
const sceneNames = opt('scenes') ? opt('scenes').split(',') : null;
const scenes = scenarios.scenes.filter((s) => !sceneNames || sceneNames.includes(s.name));
// --files-root <dir>: read the --files overlay from this folder instead of the working tree (a snapshot)
const FILES_ROOT = path.resolve(opt('files-root', REPO));
const PORT = Number(opt('port', 18960));
if (PORT < 18960 || PORT > 18979) { console.error('Ports 18960-18979 only.'); process.exit(2); }
const SCRATCH = path.resolve(opt('scratch', path.join(os.tmpdir(), 'ui-gate')));
const POOL = Number(opt('pool', 3));
const CAPS = { build: 900, engine: 60, scene: 90, run: 3600 }; // seconds; every step is capped
const t0 = Date.now();
const log = (...m) => console.log(`[ui-gate ${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...m);
setTimeout(() => { console.error('ui-gate: the whole-run cap was reached; stopping.'); cleanup(); process.exit(3); }, CAPS.run * 1000).unref();

// ---------------------------------------------------------------- baseline and candidate exports
function git(...a) { const r = spawnSync('git', ['-C', REPO, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.status) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout; }
const BASE = opt('base') ?? defaultBase(REPO);
const FULL = git('rev-parse', '--verify', `${BASE}^{commit}`).trim();

function exportTree(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const tar = spawnSync('sh', ['-c', `git -C '${REPO}' archive ${FULL} | tar -x -C '${dir}'`], { encoding: 'utf8' });
  if (tar.status) throw new Error(`export failed: ${tar.stderr}`);
  // node_modules: every package symlinked from the repo, except @elmo (workspace links, which must point inside this export)
  const nm = path.join(dir, 'node_modules');
  fs.mkdirSync(path.join(nm, '@elmo'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) {
    if (e === '@elmo' || e === '.cache' || e === '.vite') continue;
    fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(nm, e));
  }
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules/@elmo'))) {
    const target = fs.readlinkSync(path.join(REPO, 'node_modules/@elmo', e));
    fs.symlinkSync(target, path.join(nm, '@elmo', e));
  }
  for (const v of ['.venv']) if (fs.existsSync(path.join(REPO, v))) fs.symlinkSync(path.join(REPO, v), path.join(dir, v));
}

/** The files the candidate lays on top of the baseline: [path, 'put' | 'delete'][]. Reads the working tree, never writes it. */
function overlayList() {
  if (mode === 'live-vs-live') return [];
  if (mode === 'files') {
    const lines = fs.readFileSync(path.resolve(opt('files')), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    return lines.map((f) => [f, fs.existsSync(path.join(FILES_ROOT, f)) ? 'put' : 'delete']);
  }
  const WEB = /^(apps|packages)\/|^(package\.json|package-lock\.json|tsconfig\.json)$/;
  const changed = git('diff', '--name-only', FULL).split('\n').filter(Boolean);
  const untracked = git('ls-files', '-o', '--exclude-standard').split('\n').filter(Boolean);
  return [...new Set([...changed, ...untracked])].filter((f) => WEB.test(f) && !/\/(dist[^/]*|node_modules|\.vite)\//.test(f))
    .map((f) => [f, fs.existsSync(path.join(REPO, f)) ? 'put' : 'delete']);
}
function applyOverlay(dir, list) {
  for (const [f, how] of list) {
    const to = path.join(dir, f);
    if (how === 'delete') { fs.rmSync(to, { force: true }); continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(mode === 'files' ? FILES_ROOT : REPO, f), to);
  }
}

function build(dir, outDist, label) {
  if (fs.existsSync(path.join(outDist, 'index.html')) && flag('reuse-base') && label === 'before') { log(`${label}: reusing ${outDist}`); return; }
  log(`${label}: building (vite, apps/fire)`);
  const r = spawnSync(process.execPath, [path.join(dir, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', outDist, '--emptyOutDir'], {
    cwd: path.join(dir, 'apps/fire'), encoding: 'utf8', timeout: CAPS.build * 1000, maxBuffer: 1 << 28,
    env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=2048' },
  });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `build-${label}.log`), `${r.stdout}\n${r.stderr}`);
  if (r.status) throw new Error(`${label} build failed (see ${path.join(OUT, `build-${label}.log`)}):\n${(r.stderr || r.stdout).split('\n').slice(-15).join('\n')}`);
}

// ---------------------------------------------------------------- fixture engine
let engine = null;
function cleanup() { try { engine?.kill('SIGTERM'); } catch { /* gone */ } }
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

async function startEngine(baseDir, dist, port) {
  const made = (scenarios.madeThemes ?? []).map((f) => path.resolve(HERE, f));
  engine = spawn(path.join(baseDir, '.venv/bin/python'), [path.join(HERE, 'fixture_engine.py'), baseDir, dist, String(port), ...made], {
    cwd: baseDir, env: { ...process.env, FIRE_STATE: fs.mkdtempSync(path.join(os.tmpdir(), 'ui-gate-state-')) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  engine.stdout.on('data', (d) => { output += d; });
  engine.stderr.on('data', (d) => { output += d; });
  const until = Date.now() + CAPS.engine * 1000;
  while (Date.now() < until) {
    if (engine.exitCode !== null) throw new Error(`The fixture engine exited:\n${output.slice(-1500)}`);
    if (output.includes('Fixture ready')) {
      for (let i = 0; i < 40; i++) {
        const ok = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.status < 500, () => false);
        if (ok) return;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`The fixture engine did not start in ${CAPS.engine}s:\n${output.slice(-1500)}`);
}

// ---------------------------------------------------------------- shooting
const sceneId = (s, theme, mode_, w) => `${s.name}-${theme}-${mode_}-${w}`;

async function shoot(browser, base, dist, side, scene, theme, themeMode, [w, h], zonesOut) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: themeMode, timezoneId: 'UTC', locale: 'en-US' });
  try {
    await ctx.addInitScript(([theme, themeMode, scene]) => {
      const set = (k, v) => localStorage.setItem(k, v);
      set('constellation.appearance.themeId', theme);
      set('constellation.appearance.mode', themeMode);
      set('fire.last-chat', scene.chat);
      set('fire.panel-open', 'open');
      if (scene.split) {
        const leaf = (i) => ({ type: 'leaf', groupId: `g${i}` });
        const groups = Object.fromEntries(scene.split.map((id, i) => [`g${i}`, { id: `g${i}`, activeTabId: id, tabOrder: [id], recentTabIds: [id] }]));
        set('fire.split-layout', JSON.stringify({ groups, layout: { type: 'split', direction: 'horizontal', first: leaf(0), second: leaf(1), ratio: 0.5 }, focusedGroupId: 'g0' }));
      }
    }, [theme, themeMode, scene]);
    await holdStill(ctx, scenarios.fixedTime ?? FIXED_TIME);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${base}/**`, async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/test-fixture/')) return route.continue();
      const file = path.join(dist, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
      return route.continue();
    });
    // The engine shares its settings with every window, so the first one's theme would be drawn in them all.
    await page.route(`${base}/api/settings/shared`, (route) => route.fulfill({ status: 404 }));
    let nested = false;
    for (let attempt = 0; attempt < 5 && !nested; attempt++) {
      await page.goto(base);
      nested = await page.waitForFunction(() => document.querySelectorAll('.fm-row[data-crew="worker"]').length >= 4, null, { timeout: 10000 }).then(() => true, () => false);
    }
    if (!nested) throw new Error(`${side} ${sceneId(scene, theme, themeMode, w)}: the crew never nested`);
    // the scene's own precondition (the fixture's state reaches the page on the engine's beat): wait for it, or fail loudly
    for (const [kind, sel, n] of (scene.ready ?? []).map((r) => [r.present ? 'present' : 'absent', r.present ?? r.absent, r.count])) {
      const ok = await page.waitForFunction(([kind, sel, n]) => { const c = document.querySelectorAll(sel).length; return kind === 'absent' ? c === 0 : n != null ? c === n : c > 0; }, [kind, sel, n], { timeout: 30000 }).then(() => true, () => false);
      if (!ok) throw new Error(`${side} ${sceneId(scene, theme, themeMode, w)}: the scene's precondition never held (${kind} ${sel}${n != null ? ` x${n}` : ''})`);
    }
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(w - 2, h - 2);
    // settle: three screenshots in a row must match (the light, the rings and the transcript have stopped)
    const { png, settled } = await settle(page);
    if (!settled) errors.push('the window never settled (three identical screenshots in a row)');
    if (zonesOut && scene.allow) {
      zonesOut[side] = await page.evaluate((allow) => allow.flatMap((a) => [...document.querySelectorAll(a.selector)].map((el) => {
        const r = el.getBoundingClientRect(); const p = a.pad ?? 0;
        const y = a.bottom ? r.bottom - a.bottom : r.top;
        return [Math.floor(r.left - p), Math.floor(y - p), Math.ceil(r.width + 2 * p), Math.ceil(r.bottom - y + 2 * p)];
      })), scene.allow);
    }
    return { png, errors };
  } finally { await ctx.close(); }
}

/** The engine's guard wants its session cookie, so the fixture state is set from a page of the engine itself. */
async function setFlips(browser, base, scene) {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  try {
    await page.goto(`${base}/api/health`);
    const codes = await page.evaluate(async ([flips]) => {
      const post = async (u) => (await fetch(u, { method: 'POST' })).status;
      const out = [await post('/test-fixture/reset')];
      for (const [chat, to] of Object.entries(flips)) out.push(await post(`/test-fixture/state/${chat}/${to}`));
      return out;
    }, [scene.flips ?? {}]);
    if (codes.some((c) => c !== 200)) throw new Error(`could not set the fixture state (${codes.join(',')})`);
  } finally { await ctx.close(); }
}

// ---------------------------------------------------------------- main
async function main() {
  fs.mkdirSync(SCRATCH, { recursive: true });
  const work = fs.mkdtempSync(path.join(SCRATCH, 'run-'));
  const overlay = overlayList();
  log(`baseline ${FULL.slice(0, 7)}; candidate: ${mode}${overlay.length ? `, ${overlay.length} file(s) on top` : ''}`);
  const baseDir = path.join(work, 'base'); const candDir = path.join(work, 'cand');
  exportTree(baseDir); exportTree(candDir); applyOverlay(candDir, overlay);
  const distB = path.join(work, 'dist-before'); const distA = path.join(work, 'dist-after');
  build(baseDir, distB, 'before');
  build(candDir, distA, 'after');
  const port = PORT;
  const base = `http://127.0.0.1:${port}`;
  await startEngine(baseDir, distB, port);
  log(`fixture engine on ${port}`);
  // --browser webkit: the same scenes in headless WebKit (Safari's engine, the Mac shell's view); Chromium by default.
  const browser = opt('browser', 'chromium') === 'webkit'
    ? await launchBrowser(webkit, { headless: true })
    : await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--force-color-profile=srgb', '--disable-lcd-text', '--disable-gpu', '--disable-partial-raster', '--js-flags=--max-old-space-size=512'] });
  const results = [];
  const problems = [];
  try {
    for (const dir of ['before', 'after', 'diff']) fs.mkdirSync(path.join(OUT, 'shots', dir), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'distance'), { recursive: true });
    for (const scene of scenes) {
      await setFlips(browser, base, scene);
      const jobs = [];
      for (const [theme, themeMode] of themes) for (const vp of viewports) jobs.push({ theme, themeMode, vp });
      const done = [];
      let next = 0;
      const worker = async () => {
        while (next < jobs.length) {
          const job = jobs[next++]; const id = sceneId(scene, job.theme, job.themeMode, job.vp[0]);
          const zones = {};
          try {
            // each side is shot back to back so the side panel's ages can't differ
            const before = await Promise.race([shoot(browser, base, distB, 'before', scene, job.theme, job.themeMode, job.vp, zones), new Promise((_, rej) => setTimeout(() => rej(new Error('cap')), CAPS.scene * 1000 * 2))]);
            const after = await Promise.race([shoot(browser, base, distA, 'after', scene, job.theme, job.themeMode, job.vp, zones), new Promise((_, rej) => setTimeout(() => rej(new Error('cap')), CAPS.scene * 1000 * 2))]);
            fs.writeFileSync(path.join(OUT, 'shots/before', `${id}.png`), before.png);
            fs.writeFileSync(path.join(OUT, 'shots/after', `${id}.png`), after.png);
            done.push({ id, scene, ...job, before: before.png, after: after.png, zones: [...(zones.before ?? []), ...(zones.after ?? [])], errors: [...before.errors, ...after.errors] });
          } catch (e) { problems.push(`${id}: ${e.message}`); done.push({ id, scene, ...job, failed: e.message }); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(POOL, jobs.length) }, worker));
      const ready = done.filter((d) => !d.failed).sort((a, b) => a.id.localeCompare(b.id));
      const compared = await compare(browser, ready);
      ready.forEach((d, i) => {
        const c = compared[i];
        fs.writeFileSync(path.join(OUT, 'shots/diff', `${d.id}.png`), Buffer.from(c.diff, 'base64'));
        fs.writeFileSync(path.join(OUT, 'distance', `${d.id}.png`), Buffer.from(c.half, 'base64'));
        const identical = c.count === 0 && !c.sizeDiffers;
        const pass = scene.expect === 'identical' ? identical : c.outside === 0 && !c.sizeDiffers && (scene.allow || mode === 'live-vs-live' ? true : true);
        const problem = c.sizeDiffers ? 'the window size differs' : d.errors.length ? `page errors: ${d.errors.slice(0, 2).join('; ')}` : '';
        results.push({ id: d.id, scene: scene.name, theme: d.theme, mode: d.themeMode, width: d.vp[0], height: d.vp[1], changed: c.count, outside: scene.allow ? c.outside : (scene.expect === 'identical' ? c.count : null),
          expect: scene.expect ?? (scene.allow ? 'changes only inside the allowed zones' : 'report only'), pass: pass && !problem, problem, zones: d.zones, regions: c.regions });
      });
      for (const d of done.filter((x) => x.failed)) results.push({ id: d.id, scene: scene.name, theme: d.theme, mode: d.themeMode, width: d.vp[0], height: d.vp[1], changed: 0, pass: false, problem: d.failed, regions: [] });
      log(`${scene.name}: ${ready.length}/${jobs.length} scenes shot`);
    }
  } finally { await browser.close(); cleanup(); }
  results.sort((a, b) => a.id.localeCompare(b.id));
  const failed = results.filter((r) => !r.pass);
  const changed = results.filter((r) => r.changed);
  const summary = `Baseline ${FULL.slice(0, 7)} vs ${mode === 'live-vs-live' ? 'itself (noise floor)' : mode === 'files' ? `${overlay.length} file(s) from ${path.basename(opt('files'))}` : 'the working tree'}. ${results.length} scenes: ${results.length - failed.length} pass, ${failed.length} fail; ${changed.length} changed at all.`;
  fs.writeFileSync(path.join(OUT, 'regions.json'), JSON.stringify({ baseline: FULL, mode, overlay: overlay.map(([f]) => f), viewports, themes, summary, results }, null, 1));
  fs.writeFileSync(path.join(OUT, 'index.html'), page(results, { title: `${BASE} vs ${mode}`, summary }));
  for (const r of results) console.log(`${r.pass ? 'ok  ' : 'FAIL'} ${r.id}: ${r.changed ? `${r.changed} px changed${r.outside != null ? `, ${r.outside} outside the allowed zones` : ''}` : 'identical'}${r.problem ? ` (${r.problem})` : ''}`);
  console.log(`\n${summary}\nreport: ${path.join(OUT, 'index.html')} (serve with: python3 -m http.server <port> --bind 127.0.0.1 -d ${OUT})`);
  if (problems.length) console.log(`problems:\n${problems.join('\n')}`);
  if (!flag('keep')) fs.rmSync(work, { recursive: true, force: true }); else console.log(`scratch kept: ${work}`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e.stack || e.message); cleanup(); process.exit(1); });
