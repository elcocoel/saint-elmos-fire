#!/usr/bin/env node
import { launchBrowser } from '../test-browser.mjs';
// The perf check: how fast Fire's window answers the user's everyday moves, on a live scratch Orca, in headless bundled
// browsers at 1728x1117 (muted). Run by apps/fire/tests/e2e/perf_world.py (it starts the engine and the chats and passes
// PERF_BASE, PERF_CHATS, PERF_LONG and PERF_STREAM; the browsers run outside the scratch fence, the world inside it).
//
//   node tools/ui-gate/perf.mjs [--base <url> --chats a,b,c] --out <dir> [--passes chromium,counts,webkit,gestures] [--renders]
//                               [--idle 30] [--memory 180] [--trace]
//
// Four passes, each in its own browser:
//   chromium  at --cpu (4 in the suite): the everyday moves (chat switch, panel, rail sections, the Agents list, typing,
//             split, new chat), switching to a chat with a long transcript, dragging the side panel's edge, opening
//             Settings, idle; then while six chats stream long replies (the open one among them): the window at rest,
//             typing, scrolling the panel, hovering rows, dragging the panel's edge, opening a workspace; then the worst
//             case, every workspace open.
//   counts    Chromium at full speed with a React devtools hook: components drawn per second, in the panel apart from
//             the rest, while the chats stream (also with every workspace open), and the chat-options reads. The hook
//             slows the page, so this pass is judged on counts only.
//   webkit    WebKit (the Mac app's engine) at full speed: typing, switching to the long chat, dragging the side
//             panel's and the right panel's edges, opening Settings, and the window, typing, scrolling the panel and
//             dragging its edge while the chats stream.
//   gestures  WebKit at full speed, every gesture (hover, menus, folds, tabs, the dividers, panes, the right panel,
//             Settings, the window's size) with a frame budget and what it should not do (observer time, storage
//             writes, requests); at rest, then the ones work changes while six chats stream.
//
// For each interaction: input to next frame (requestAnimationFrame then a task, both engines; Chromium also gives the
// slowest Event Timing duration, as INP measures it), frame gaps, main-thread busy time (a 50 ms ping's lateness), and in
// Chromium long animation frames with their scripts and layout and style counts (Performance.getMetrics). Idle: what runs
// when nothing happens. Memory: JS heap and DOM nodes over --memory seconds of light use. Writes <out>/perf.json and
// prints each interaction against its budget; exit 1 when one is over. Budgets are measured numbers plus a margin
// (BUDGETS below says where each came from); an interaction with none is printed, not judged.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const require = createRequire(path.join(REPO, 'package.json'));
const { chromium, webkit } = require('playwright-core');

const args = process.argv.slice(2);
const opt = (n, f) => { const i = args.indexOf(`--${n}`); return i < 0 ? f : args[i + 1]; };
const flag = (n) => args.includes(`--${n}`);
const BASE = opt('base', process.env.PERF_BASE);
const CHATS = (opt('chats', process.env.PERF_CHATS) ?? '').split(',').filter(Boolean);
const LONG = (opt('long', process.env.PERF_LONG) ?? '').split(',').filter(Boolean);
const STREAM = process.env.PERF_STREAM ? JSON.parse(process.env.PERF_STREAM) : null;
const OUT = path.resolve(opt('out', path.join(REPO, '.gate/perf/run')));
const RENDERS = flag('renders');
const TRACE = flag('trace');
const IDLE_S = Number(opt('idle', 30));
const MEMORY_S = Number(opt('memory', 0));
const CPU = Number(opt('cpu', 1)); // Emulation.setCPUThrottlingRate: 4 = a machine (or a busy one) four times slower
const PASSES = (opt('passes', RENDERS ? 'chromium' : 'chromium,counts,webkit,gestures')).split(',').filter(Boolean);
const W = 1728, H = 1117;
if (!BASE || CHATS.length < 3) { console.error('perf: give --base and --chats (three or more), or run under perf_world.py'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

// The budget per interaction: input to next paint (ms), and the longest frame (ms). Google's "good" INP is 200 ms;
// an app window should feel instant, so the budgets are tighter: 100 ms for a click, 50 ms per keystroke.
const BUDGET = {
  'panel-hide': 100, 'panel-show': 100, 'section-explorer': 100, 'section-agents': 150, 'section-source-control': 100,
  'section-search': 100, 'agents-all': 150, 'agents-search': 50, 'section-back-to-chats': 100, 'scroll-agents': 50, 'switch-chat': 100, 'switch-chat-back': 100,
  'new-chat': 150, 'split': 150, 'type-composer': 50, 'composer-grow': 50,
};
// Budgets, per pass: metric -> the most it may be. Each is measured, never guessed:
// the median of three runs of this suite (load 8 to 11) on main with that day's fixes in (the typing field, the
// speech queue, Settings, streamed Markdown, the panel's rows), plus a margin: a time (ms, ms/s) the largest of the median
// x1.5, the median +10 and the slowest run +10, rounded up to 5; a count per second the larger of the median x1.5 and the
// highest run x1.2; chat-options reads at least 2; Markdown parses per update the median + 2.
// On main before those fixes the same runs read, for example: Chromium streaming busy 87 ms/s (with them 27), typing
// p95 while streaming 55 ms (33), Settings next paint 248 ms (120); panel components per s while streaming 1,885 (35);
// Markdown parses per update 12 (2); options reads 22 per 8 s (0); WebKit Settings 98 ms (45), streaming busy 15 ms/s (2).
// Metrics: inpMs (slowest Event Timing, ms), inputP95 (input to next frame, ms), hoverP95, worstGapMs (the worst frame
// gap, ms), janky (frames over 33.4 ms), busyMsPerS (main thread busy, ms per s), styleMs (Chromium's style recalculation, ms), panelPerS (React components drawn per s under the side panel),
// optionReads (chat-options requests in the window), markdownPerUpdate (Markdown parses per commit that parses any).
// The worst case's scroll (every workspace open) is printed, not judged: the transcript's frames set it.
// The divider drags (drag-*, stream-drag-panel) were measured the same way with today's drags (a held sash writes
// its size only on what reads it; three runs, load 6 to 16), with frames over 33.4 ms allowed at most 2. WebKit's worst
// frame while the chats stream is printed, not judged: a reply's own update can share it (32 to 71 ms in five runs, one
// frame each). Main before that
// fix read: WebKit side panel 54 of 86 frames over 33.4 ms, worst 68 ms, busy 290 ms/s (with it 0, 31, 50); the right
// panel 41 of 71, worst 115 (0, 31); Chromium at 4x style 3,727 ms a drag (875) and busy 529 ms/s (255). Chromium's frames
// at 4x are set by the two transcripts laying out at each width, so its drags are judged on style and busy time.
// Every gesture (the gestures pass): WebKit at full speed, at rest and while six chats
// stream. Measured (three runs, load 6 to 9, the perf world plus two long transcripts), with
// the same margins: frames over 33.4 ms the most of three runs + 2 (at least 2), the worst frame as a time above,
// observer time (ResizeObserver and MutationObserver callbacks, ms), storage writes and requests the larger of the
// median x1.5 and the highest run x1.2 (at least 10 ms, 2 writes, 2 requests).
// Focusing the other pane (pane focus: one ChatPane for live and watched, so neither transcript remounts):
// two runs on a fresh perf world, the worst frame at the higher run x1.2.
const BUDGETS = {
  chromium: {
    'switch-long': { inpMs: 100, worstGapMs: 325 },
    'open-settings': { inpMs: 180, worstGapMs: 140 },
    'stream-idle': { worstGapMs: 80, busyMsPerS: 60 },
    'stream-type': { inputP95: 50, worstGapMs: 80 },
    'stream-scroll-panel': { worstGapMs: 90 },
    'stream-hover-rows': { hoverP95: 40 },
    'stream-expand-workspace': { inpMs: 85, worstGapMs: 180 },
    'drag-panel': { styleMs: 1315, busyMsPerS: 385 },
    'stream-drag-panel': { styleMs: 1545, busyMsPerS: 605 },
  },
  counts: {
    'stream-idle': { panelPerS: 60, optionReads: 2, markdownPerUpdate: 4 },
    'stream-expand-workspace': { panelPerS: 310 },
    'stream-all-open-idle': { panelPerS: 150, optionReads: 2 },
  },
  webkit: {
    'type-composer': { inputP95: 30 },
    'switch-long': { worstGapMs: 125 },
    'open-settings': { inputP95: 70, worstGapMs: 110 },
    'stream-idle': { worstGapMs: 40, busyMsPerS: 20 },
    'stream-type': { inputP95: 35 },
    'stream-scroll-panel': { worstGapMs: 30 },
    'drag-panel': { janky: 2, worstGapMs: 50, busyMsPerS: 90 },
    'drag-tools': { janky: 2, worstGapMs: 60, busyMsPerS: 50 },
    'stream-drag-panel': { janky: 2, busyMsPerS: 140 },
  },
  gestures: {
    'g-hover-rows': { janky: 2, worstGapMs: 30, observerMs: 10, stores: 2, requests: 2 },
    'g-hover-tabs': { janky: 2, worstGapMs: 30, observerMs: 10, stores: 2, requests: 2 },
    'g-hover-rail': { janky: 2, worstGapMs: 30, observerMs: 10, stores: 2, requests: 2 },
    'g-switch-chat-tab': { janky: 3, worstGapMs: 65, observerMs: 10, stores: 6, requests: 20 },
    'g-key-next-tab': { janky: 4, worstGapMs: 60, observerMs: 10, stores: 8, requests: 20 },
    'g-menu-model': { janky: 4, worstGapMs: 70, observerMs: 10, stores: 2, requests: 2 },
    'g-menu-new-tab': { janky: 3, worstGapMs: 85, observerMs: 10, stores: 2, requests: 3 },
    'g-menu-row': { janky: 3, worstGapMs: 55, observerMs: 10, stores: 2, requests: 2 },
    'g-fold': { janky: 4, worstGapMs: 55, observerMs: 10, stores: 17, requests: 26 },
    'g-scroll-panel': { janky: 2, worstGapMs: 35, observerMs: 10, stores: 2, requests: 2 },
    'g-scroll-chat': { janky: 2, worstGapMs: 35, observerMs: 10, stores: 2, requests: 2 },
    'g-drag-tab': { janky: 2, worstGapMs: 45, observerMs: 10, stores: 2, requests: 2 },
    'g-drag-split': { janky: 11, worstGapMs: 100, observerMs: 23, stores: 2, requests: 2 },
    'g-switch-pane': { janky: 4, worstGapMs: 50, observerMs: 10, stores: 15, requests: 18 },
    'g-key-panel-toggle': { janky: 6, worstGapMs: 500, observerMs: 197, stores: 11, requests: 20 },
    'g-right-tabs': { janky: 6, worstGapMs: 150, observerMs: 17, stores: 5, requests: 20 },
    'g-type-search': { janky: 4, worstGapMs: 90, observerMs: 10, stores: 5, requests: 2 },
    'g-settings-pages': { janky: 13, worstGapMs: 160, observerMs: 10, stores: 8, requests: 39 },
    'g-scroll-settings': { janky: 2, worstGapMs: 30, observerMs: 10, stores: 2, requests: 2 },
    'g-type-settings-search': { janky: 4, worstGapMs: 135, observerMs: 10, stores: 2, requests: 2 },
    'g-close-settings': { janky: 3, worstGapMs: 135, observerMs: 10, stores: 2, requests: 2 },
    'g-resize-window': { janky: 8, worstGapMs: 70, observerMs: 87, stores: 2, requests: 2 },
    'g-drag-panel-two-panes': { janky: 24, worstGapMs: 115, observerMs: 48, stores: 3, requests: 2 },
    'g-stream-hover-rows': { janky: 3, worstGapMs: 60, observerMs: 10, stores: 2, requests: 2 },
    'g-stream-switch-chat-tab': { janky: 4, worstGapMs: 80, observerMs: 10, stores: 6, requests: 20 },
    'g-stream-fold': { janky: 6, worstGapMs: 85, observerMs: 10, stores: 14, requests: 21 },
    'g-stream-scroll-chat': { janky: 2, worstGapMs: 30, observerMs: 10, stores: 2, requests: 2 },
    'g-stream-drag-panel-two-panes': { janky: 27, worstGapMs: 135, observerMs: 53, stores: 3, requests: 2 },
    'g-stream-drag-split': { janky: 15, worstGapMs: 95, observerMs: 16, stores: 2, requests: 2 },
    'g-stream-switch-pane': { janky: 3, worstGapMs: 47, observerMs: 10, stores: 8, requests: 10 },
    'g-stream-key-panel-toggle': { janky: 8, worstGapMs: 515, observerMs: 161, stores: 11, requests: 20 },
    'g-stream-resize-window': { janky: 8, worstGapMs: 60, observerMs: 96, stores: 2, requests: 2 },
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const r1 = (x) => Math.round(x * 10) / 10;

// In the page before any script: input-to-next-frame, a 50 ms ping, frame pacing, Event Timing and long-animation-frame
// observers, and (with renders) a stand-in React devtools hook that counts, per commit, every component whose render ran
// (fiber.flags & PerformedWork), those under the side panel (the OrcaPanel component) apart.
function instrument(renders) {
  const P = window.__perf = { events: [], loafs: [], inputs: [], lags: [], renders: {}, commits: 0, components: 0, panel: 0, markdown: 0, markdownCommits: 0, frames: null,
    observerN: 0, observerMs: 0, stores: 0 };
  // work nobody sees: time inside ResizeObserver and MutationObserver callbacks, and
  // storage writes
  for (const name of ['ResizeObserver', 'MutationObserver']) {
    const Native = window[name];
    if (!Native) continue;
    window[name] = class extends Native {
      constructor(callback, options) {
        super((entries, observer) => { const t = performance.now(); try { return callback(entries, observer); } finally { P.observerN++; P.observerMs += performance.now() - t; } }, options);
      }
    };
  }
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) { P.stores++; return setItem.call(this, key, value); };
  const onInput = (e) => {
    const now0 = performance.now(); const t = Math.abs(e.timeStamp - now0) > 10000 ? now0 : e.timeStamp; const type = e.type;
    requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => P.inputs.push({ type, ms: performance.now() - t }); ch.port2.postMessage(0); });
  };
  for (const type of ['pointerdown', 'keydown', 'click', 'pointerover']) addEventListener(type, onInput, { capture: true });
  let last = performance.now();
  setInterval(() => { const now = performance.now(); P.lags.push(now - last - 50); last = now; }, 50);
  // frame pacing while an interaction runs: every frame's distance from the last (a smooth slide is 16.7 ms each)
  window.__perfFrames = (on) => {
    if (!on) { const f = P.frames || []; P.frames = null; return f; }
    P.frames = []; let l = performance.now();
    const tick = (t) => { if (!P.frames) return; P.frames.push(t - l); l = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) P.events.push({ name: e.name, start: e.startTime, duration: e.duration,
        processing: e.processingEnd - e.processingStart, delay: e.processingStart - e.startTime, id: e.interactionId });
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch { /* WebKit */ }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) P.loafs.push({ start: e.startTime, duration: e.duration, blocking: e.blockingDuration,
        styleLayout: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0,
        scripts: e.scripts.map((s) => ({ fn: s.sourceFunctionName, src: (s.sourceURL || '').split('/').pop(), char: s.sourceCharPosition,
          duration: s.duration, layout: s.forcedStyleAndLayoutDuration, invoker: s.invoker, type: s.invokerType })) });
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch { /* WebKit */ }
  if (!renders) return;
  const name = (f) => { const t = f.type; if (!t) return null; if (typeof t === 'string') return null;
    return t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || (t.type && (t.type.displayName || t.type.name)) || null; };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map(), supportsFiber: true, isDisabled: false,
    inject(r) { const id = this.renderers.size + 1; this.renderers.set(id, r); return id; },
    onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {},
    // As React DevTools does (didFiberRender): walk only the subtrees this commit touched (a child list unchanged
    // since the last commit is a bailout); a component rendered when it mounted or its PerformedWork flag is set.
    onCommitFiberRoot(_id, root) {
      P.commits++;
      const before = P.markdown;
      const COMP = new Set([0, 1, 11, 14, 15]);
      const stack = [[root.current, root.current.alternate, false]];
      while (stack.length) {
        const [next, prev, under] = stack.pop();
        const isComp = COMP.has(next.tag);
        // found by its props, as a minified build renames components: the side panel (OrcaPanel), and react-markdown's
        // component (a parse of one message or one block of it)
        const props = isComp && next.memoizedProps && typeof next.memoizedProps === 'object' ? next.memoizedProps : null;
        const inPanel = under || (isComp && (name(next) === 'OrcaPanel'
          || (!!props && 'tree' in props && 'selectedId' in props && 'onSelect' in props && 'error' in props)));
        if (isComp && (!prev || (next.flags & 1))) {
          P.components++; if (inPanel) P.panel++;
          const n = name(next) || 'anonymous'; P.renders[n] = (P.renders[n] || 0) + 1;
          // a streamed reply's Markdown: how many messages or blocks each update parses again
          if (props && 'remarkPlugins' in props && typeof props.children === 'string' && !('text' in props)) P.markdown++;
        }
        if (prev && next.child === prev.child) continue;
        for (let c = next.child; c; c = c.sibling) stack.push([c, prev ? c.alternate : null, inPanel]);
      }
      if (P.markdown > before) P.markdownCommits++;
    },
  };
}

/** One browser session on Fire's page, with what each pass needs to measure an interaction. */
async function session(pass) {
  const isWebKit = pass === 'webkit' || pass === 'gestures';
  const renders = pass === 'counts' || RENDERS;
  const browser = await launchBrowser(isWebKit ? webkit : chromium, { headless: true,
    ...(isWebKit ? {} : { args: ['--disable-audio-output', '--force-color-profile=srgb', '--enable-blink-features=LongAnimationFrameTiming'] }) });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, colorScheme: 'light', locale: 'en-US' });
  // Settings › Sidebar on Fire's earlier panel, which these moves and their budgets were made for (walk.mjs does the same).
  await ctx.addInitScript(() => { try { localStorage.setItem('fire.home', 'orca'); localStorage.setItem('fire.sidebar.organizer', 'fire'); } catch { /* none */ } });
  await ctx.addInitScript(instrument, renders);
  const page = await ctx.newPage();
  const cdp = isWebKit ? null : await ctx.newCDPSession(page);
  const cpu = pass === 'chromium' ? CPU : 1;
  if (cdp) {
    await cdp.send('Performance.enable', { timeDomain: 'timeTicks' });
    if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  }
  const net = [];
  page.on('requestfinished', async (r) => {
    let bytes = 0;
    try { bytes = (await r.sizes()).responseBodySize; } catch { /* gone */ }
    net.push({ at: Date.now(), method: r.method(), path: r.url().replace(BASE, '/').split('?')[0], query: r.url().split('?')[1] ?? '', bytes });
  });
  const metrics = async () => cdp ? Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value])) : null;
  const take = () => page.evaluate(() => { const p = window.__perf;
    const out = { events: p.events, loafs: p.loafs, inputs: p.inputs, lags: p.lags, renders: p.renders, commits: p.commits, components: p.components, panel: p.panel,
      observerN: p.observerN, observerMs: p.observerMs, stores: p.stores,
      markdown: p.markdown, markdownCommits: p.markdownCommits };
    p.events = []; p.loafs = []; p.inputs = []; p.lags = []; p.renders = {}; p.commits = 0; p.components = 0; p.panel = 0; p.markdown = 0; p.markdownCommits = 0;
    p.observerN = 0; p.observerMs = 0; p.stores = 0; return out; });

  const results = [];
  async function measure(name, act, { settle = 1500 } = {}) {
    await sleep(300); await take(); const m0 = await metrics(); const n0 = net.length; const t0 = Date.now();
    if (TRACE && cdp) await browser.startTracing(page, { path: path.join(OUT, `${pass}-${name}.trace.json`), screenshots: false,
      categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8.execute', 'blink.user_timing'] });
    await page.evaluate(() => window.__perfFrames(true));
    let error = null;
    try { await act(); } catch (e) { error = e.message.split('\n')[0]; }
    const acted = Date.now() - t0;
    await sleep(settle);
    if (TRACE && cdp) await browser.stopTracing();
    const frames = (await page.evaluate(() => window.__perfFrames(false))).slice(1);
    const m1 = await metrics(); const got = await take(); const secs = (Date.now() - t0) / 1000;
    const reqs = net.slice(n0);
    const worst = got.events.reduce((a, e) => Math.max(a, e.duration), 0);
    const long = got.loafs.filter((l) => l.duration > 50).sort((a, b) => b.duration - a.duration);
    const inputs = got.inputs.filter((i) => i.type !== 'pointerover').map((i) => i.ms);
    const hovers = got.inputs.filter((i) => i.type === 'pointerover').map((i) => i.ms);
    const r = { name, pass, error, actedMs: acted, cpu, rows: await page.locator('.fm-list-row').count().catch(() => 0), inpMs: Math.round(worst),
      budgetMs: pass === 'chromium' ? BUDGET[name] ?? null : null,
      inputN: inputs.length, inputP50: Math.round(pct(inputs, 0.5)), inputP95: Math.round(pct(inputs, 0.95)), hoverP95: Math.round(pct(hovers, 0.95)),
      events: got.events.length, frames: frames.length, janky: frames.filter((d) => d > 33.4).length,
      worstGapMs: Math.round(Math.max(0, ...frames)), longFrames: long.length, longestFrameMs: Math.round(long[0]?.duration ?? 0),
      busyMsPerS: r1(got.lags.filter((x) => x > 4).reduce((a, x) => a + x, 0) / secs),
      topScripts: long.slice(0, 3).flatMap((l) => l.scripts.sort((a, b) => b.duration - a.duration).slice(0, 2)
        .map((s) => ({ frameMs: Math.round(l.duration), ms: Math.round(s.duration), fn: s.fn || s.invoker, src: `${s.src}:${s.char}`, forcedLayoutMs: Math.round(s.layout) }))),
      requests: reqs.length, requestKB: Math.round(reqs.reduce((a, q) => a + q.bytes, 0) / 1024),
      optionReads: reqs.filter((q) => /^\/api\/chats\/[^/]+\/options$/.test(q.path)).length,
      bigRequests: reqs.filter((q) => q.bytes > 50000).map((q) => `${q.method} ${q.path}?${q.query.slice(0, 60)} ${Math.round(q.bytes / 1024)}KB`),
      commits: got.commits, componentsPerS: Math.round(got.components / secs), panelPerS: Math.round(got.panel / secs),
      observerN: got.observerN, observerMs: Math.round(got.observerMs), stores: got.stores,
      over16: frames.filter((d) => d > 17.5).length,
      markdownPerUpdate: got.markdownCommits ? r1(got.markdown / got.markdownCommits) : 0,
      renders: Object.entries(got.renders).sort((a, b) => b[1] - a[1]).slice(0, 80) };
    if (m0 && m1) Object.assign(r, { layouts: m1.LayoutCount - m0.LayoutCount, layoutMs: Math.round((m1.LayoutDuration - m0.LayoutDuration) * 1000),
      styles: m1.RecalcStyleCount - m0.RecalcStyleCount, styleMs: Math.round((m1.RecalcStyleDuration - m0.RecalcStyleDuration) * 1000),
      scriptMs: Math.round((m1.ScriptDuration - m0.ScriptDuration) * 1000), taskMs: Math.round((m1.TaskDuration - m0.TaskDuration) * 1000),
      nodes: m1.Nodes, heapMB: +(m1.JSHeapUsedSize / 1048576).toFixed(1) });
    else r.nodes = await page.evaluate(() => document.getElementsByTagName('*').length);
    // judged: the everyday moves against BUDGET (Chromium timing pass only); everything else against BUDGETS
    const over = [];
    if (r.budgetMs != null && !renders && (r.inpMs > r.budgetMs || r.longestFrameMs > Math.max(r.budgetMs, 50) * 2)) over.push(`next paint ${r.inpMs} / longest frame ${r.longestFrameMs} (budget ${r.budgetMs})`);
    const limits = BUDGETS[pass]?.[name] ?? {};
    for (const [metric, max] of Object.entries(limits)) if (!(renders && pass !== 'counts') && r[metric] > max) over.push(`${metric} ${r[metric]} > ${max}`);
    r.limits = limits; r.over = over.length > 0; r.overBy = over;
    results.push(r);
    const shown = pass === 'counts'
      ? `components ${r.componentsPerS}/s panel ${r.panelPerS}/s commits ${r.commits} Markdown per update ${r.markdownPerUpdate} option reads ${r.optionReads} nodes ${r.nodes}`
      : `input p50/p95 ${r.inputP50}/${r.inputP95} ms${pass === 'chromium' ? ` next paint ${String(r.inpMs).padStart(4)} ms (budget ${r.budgetMs})  longest frame ${String(r.longestFrameMs).padStart(4)} ms` : ''}  worst frame ${r.worstGapMs}  janky ${r.janky}/${r.frames}  busy ${r.busyMsPerS} ms/s${r.layouts != null ? `  layout ${r.layouts}/${r.layoutMs}ms  style ${r.styles}/${r.styleMs}ms  script ${r.scriptMs}ms` : ''}  ${r.requests} req ${r.requestKB} KB  nodes ${r.nodes}${RENDERS ? `  commits ${r.commits}` : ''}`;
    console.log(`${pass.padEnd(8)} ${name.padEnd(24)} ${error ? 'ERROR ' + error : shown}${r.over ? '  OVER: ' + over.join(', ') : ''}`);
    return r;
  }
  return { browser, ctx, page, cdp, net, metrics, take, measure, results, renders };
}

/** Fire's page, the panel drawn, a chat open. */
async function open(s, chat) {
  const { page } = s;
  await page.goto(BASE);
  await page.locator('.fm-row--workspace').first().waitFor({ timeout: 30000 });
  await page.locator('.fm-rail button[aria-label="Search"]').waitFor({ timeout: 30000 });
  if (!await page.locator(`.fm-row[data-session-id="${CHATS[0]}"]`).first().isVisible()) await page.locator('.fm-row--workspace').first().click();
  await sleep(3000);
  await openChat(s, chat);
  await sleep(2500);
}
async function openChat({ page }, chat) {
  const row = page.locator(`.fm-row[data-session-id="${chat}"]`).first();
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await page.locator(`[role="tab"][data-tab-id="${chat}"][aria-selected="true"]`).first().waitFor({ timeout: 15000 });
  await page.locator('.fm-model-trigger').first().waitFor({ timeout: 15000 });
}
const click = ({ page }, sel) => page.locator(sel).first().click();

// ── live streams: six chats with long replies, the open one among them ───────────────────────────────────────────────
// the open one is the chat with a long transcript when there is one: its reply's Markdown is drawn after the history's.
// The worst case (every workspace open) gets six other chats, so its window also starts as their replies start.
const OPEN_WHILE_STREAMING = () => LONG[0] ?? CHATS[0];
const STREAMED = () => [OPEN_WHILE_STREAMING(), ...CHATS.slice(3, 8)];
const STREAMED_ALL_OPEN = () => [CHATS[8], CHATS[9], CHATS[10], CHATS[11], CHATS[1], CHATS[2]].filter(Boolean);
async function chatStates() {
  const states = {};
  const t = await (await fetch(new URL('api/tree', BASE))).json();
  const stack = (t.projects ?? []).flatMap((p) => p.workspaces ?? []);
  while (stack.length) { const w = stack.pop(); stack.push(...(w.children ?? [])); for (const c of w.chats ?? []) states[c.sessionId] = c.state; }
  return states;
}
async function startStreams(chats = STREAMED()) {
  if (!STREAM) return false;
  // the last pass's replies end first, so every pass measures the same six streams from their start
  for (let i = 0; i < 120; i++) { const st = await chatStates().catch(() => ({})); if (!chats.some((c) => st[c] === 'working')) break; await sleep(1000); }
  const { spawnSync } = await import('node:child_process');
  const [cmd, ...rest] = STREAM;
  const done = spawnSync(cmd, [...rest, chats.join(',')], { stdio: 'pipe', timeout: 120000 });
  if (done.status !== 0) { console.log('perf: streams did not start', done.stderr?.toString().slice(-300)); return false; }
  // measured from 2.5 s after the replies start: the chats turning to working and the
  // first of the open chat's text steps (it reaches the page every 5 s or so) fall inside the first window
  await sleep(2500);
  return true;
}
const scrollPanel = async ({ page }, n = 30) => { const box = await page.locator('.fm-sidebody').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(300, box.height / 2));
  for (let i = 0; i < n; i++) { await page.mouse.wheel(0, i < n / 2 ? 240 : -240); await sleep(16); } };
const hoverRows = async ({ page }, n = 30) => { const rows = page.locator('.fm-row'); const count = Math.min(n, await rows.count());
  for (let i = 0; i < count; i++) { const b = await rows.nth(i).boundingBox().catch(() => null); if (b && b.y > 0 && b.y < H - 20) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 2 }); } };
const typeSentence = async ({ page }) => { const c = page.locator('textarea.se-composer-textarea').last(); await c.click();
  await page.keyboard.type('the side panel feels slow when agents stream', { delay: 45 });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A'); await page.keyboard.press('Backspace'); };
// opening a closed workspace from the panel and closing it again
const expandWorkspace = async ({ page }) => { const ws = page.locator('.fm-row--workspace').nth(2); await ws.scrollIntoViewIfNeeded(); await ws.click(); await sleep(500); await ws.click(); };
async function allWorkspacesOpen(s, chat = STREAMED_ALL_OPEN()[0]) {
  const ids = []; const t = await (await fetch(new URL('api/tree', BASE))).json();
  const stack = (t.projects ?? []).flatMap((p) => p.workspaces ?? []);
  while (stack.length) { const w = stack.pop(); ids.push(w.id); stack.push(...(w.children ?? [])); }
  await s.page.evaluate((ids) => { localStorage.setItem('fire.panel-folds', JSON.stringify({ sections: [], workspaces: Object.fromEntries(ids.map((id) => [id, true])), earlier: [] })); }, ids);
  await open(s, chat);
}
// dragging a divider (the side panel's edge unless told): pointer down on it, 64 moves 16 ms apart (out 128 px and back),
// pointer up; a smooth drag keeps every frame at 16.7 ms
const dragSash = async ({ page }, size = 'panel-width', sign = 1) => {
  const box = await page.locator(`.fm-sash[data-sash-size="${size}"]`).first().boundingBox();
  const x0 = box.x + box.width / 2, y0 = box.y + Math.min(box.height / 2, 400);
  await page.mouse.move(x0, y0); await sleep(200);
  const t0 = Date.now(); await page.mouse.down();
  for (let i = 1; i <= 64; i++) {
    await page.mouse.move(x0 + (i <= 32 ? i : 64 - i) * 4 * sign, y0);
    const wait = t0 + i * 16 - Date.now(); if (wait > 0) await sleep(wait);
  }
  await page.mouse.up();
};
const openTools = async (s) => {
  await click(s, '.fm-context-rail button[aria-label="Explorer"]');
  await s.page.locator('.fm-sash[data-sash-size="tools-width"]').first().waitFor({ timeout: 10000 }); await sleep(1500);
};
const openSettings = async ({ page }) => {
  await page.locator('.fm-rail button[aria-label="Settings"]').first().click();
  await page.locator('.fm-settings-root').first().waitFor({ timeout: 15000 });
};
const closeSettings = async ({ page }) => { await page.keyboard.press('Escape'); await page.locator('.fm-settings-root').first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => {}); };

// ── the passes ────────────────────────────────────────────────────────────────────────────────────────────────────────
async function chromiumPass() {
  const s = await session('chromium'); const { page, measure } = s;
  await open(s, CHATS[0]);
  await measure('switch-chat', () => openChat(s, CHATS[1]));
  await measure('switch-chat-back', () => openChat(s, CHATS[0]));
  await measure('panel-hide', () => click(s, '.fm-rail button[aria-label="Hide panel"]'));
  await measure('panel-show', () => click(s, '.fm-rail button[aria-label="Show panel"]'));
  await measure('section-explorer', () => click(s, '.fm-context-rail button[aria-label="Explorer"]'));
  await measure('section-agents', async () => {
    await click(s, '.fm-context-rail button[aria-label="Agents"]');
    await page.waitForFunction(() => document.querySelectorAll('.fm-lwd-row, [class*="lwd"] [role="option"], [class*="list-with-details"] li').length > 0, null, { timeout: 15000 }).catch(() => {});
  }, { settle: 3000 });
  // Agents in every scope: the whole history (a heavy user's has about 2000 records; the vault answers 1000)
  await measure('agents-all', async () => {
    await page.locator('.fm-list-scope button', { hasText: 'All' }).first().click();
    // the whole history listed (its count, three digits or more); a windowed list draws only the rows in view
    await page.waitForFunction(() => /\d[\d,]{2,} session/.test(document.querySelector('.fm-list-result')?.textContent ?? ''), null, { timeout: 20000 });
  }, { settle: 2000 });
  await measure('scroll-agents', async () => {
    const r = await page.locator('.fm-list-scroll').first().boundingBox();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 400); await sleep(16); }
  });
  await measure('agents-search', async () => {
    await page.locator('.fm-list-search input').first().click();
    await page.keyboard.type('panel rail', { delay: 60 });
  });
  // the rail's labels are in sentence case ("Source control"); either case is the same button
  await measure('section-source-control', () => click(s, '.fm-context-rail button[aria-label="Source control" i]'));
  await measure('section-search', () => click(s, '.fm-rail button[aria-label="Search"]'), { settle: 2500 });
  await measure('section-back-to-chats', () => click(s, '.fm-rail-homes button[aria-label="Orca\'s chats"]'));
  // the composer: 40 keystrokes, then 6 new lines so it grows
  await page.locator('.fm-row[data-session-id]').first().isVisible();
  const composer = page.locator('[contenteditable="true"], textarea').first();
  await measure('type-composer', async () => { await composer.click(); await page.keyboard.type('the panel feels clunky when I switch it', { delay: 40 }); });
  await measure('composer-grow', async () => { for (let i = 0; i < 6; i++) { await page.keyboard.press('Shift+Enter'); await page.keyboard.type('more', { delay: 30 }); } });
  await page.keyboard.press('Control+A').catch(() => {}); await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace');
  await measure('split', async () => {
    const row = page.locator(`.fm-row[data-session-id="${CHATS[2]}"]`).first();
    await row.scrollIntoViewIfNeeded(); const r = await row.boundingBox();
    const body = await page.locator('[data-tab-group-body-id]').first().boundingBox();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await page.mouse.down();
    const tx = body.x + body.width - 20, ty = body.y + body.height / 3;
    for (let i = 1; i <= 20; i++) await page.mouse.move(r.x + (tx - r.x) * i / 20, r.y + (ty - r.y) * i / 20);
    await sleep(150); await page.mouse.up();
    await page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 2, null, { timeout: 8000 });
  }, { settle: 2500 });
  await measure('new-chat', async () => {
    await click(s, '[aria-label="New tab"]');
    await page.locator('.fm-tab-new-item[title^="New Codex chat"]').first().click({ timeout: 15000 });
    await page.locator('.fm-model-trigger').first().waitFor({ timeout: 30000 });
  }, { settle: 3000 });
  // a chat with a long transcript: the click, then the worst frame while it arrives
  if (LONG.length) await measure('switch-long', () => openChat(s, LONG[0]), { settle: 2500 });
  await measure('drag-panel', () => dragSash(s), { settle: 300 });
  await measure('open-settings', () => openSettings(s), { settle: 1200 });
  await closeSettings(s);

  // idle: nothing happens for IDLE_S seconds
  await sleep(2000); await s.take(); const i0 = await s.metrics(); const n0 = s.net.length;
  await sleep(IDLE_S * 1000);
  const i1 = await s.metrics(); const idleGot = await s.take(); const idleReq = s.net.slice(n0);
  const byPath = {};
  for (const q of idleReq) { const k = `${q.method} ${q.path.replace(/(codex|claude)_[0-9a-f_]+/, '<chat>')}`; byPath[k] ??= { n: 0, KB: 0 }; byPath[k].n++; byPath[k].KB += q.bytes / 1024; }
  const idle = { seconds: IDLE_S, requestsPerMin: +(idleReq.length * 60 / IDLE_S).toFixed(1), KBPerMin: Math.round(idleReq.reduce((a, q) => a + q.bytes, 0) / 1024 * 60 / IDLE_S),
    byPath: Object.fromEntries(Object.entries(byPath).sort((a, b) => b[1].n - a[1].n).map(([k, v]) => [k, `${v.n} (${Math.round(v.KB)} KB)`])),
    scriptMsPerS: +((i1.ScriptDuration - i0.ScriptDuration) * 1000 / IDLE_S).toFixed(1), taskMsPerS: +((i1.TaskDuration - i0.TaskDuration) * 1000 / IDLE_S).toFixed(1),
    layoutsPerS: +((i1.LayoutCount - i0.LayoutCount) / IDLE_S).toFixed(2), stylesPerS: +((i1.RecalcStyleCount - i0.RecalcStyleCount) / IDLE_S).toFixed(2),
    longFrames: idleGot.loafs.filter((l) => l.duration > 50).length, commitsPerS: RENDERS ? +(idleGot.commits / IDLE_S).toFixed(2) : null,
    renders: Object.entries(idleGot.renders).sort((a, b) => b[1] - a[1]).slice(0, 80) };
  console.log(`idle ${IDLE_S}s: ${idle.requestsPerMin} req/min ${idle.KBPerMin} KB/min, script ${idle.scriptMsPerS} ms/s, ${idle.layoutsPerS} layouts/s, ${idle.stylesPerS} style recalcs/s${RENDERS ? `, ${idle.commitsPerS} commits/s` : ''}`);
  console.log('  ', JSON.stringify(idle.byPath));

  // memory: light use (switch chats, open and close the panel) for MEMORY_S seconds
  const memory = [];
  if (MEMORY_S > 0) {
    const end = Date.now() + MEMORY_S * 1000; let i = 0;
    while (Date.now() < end) {
      await s.cdp.send('HeapProfiler.collectGarbage').catch(() => {});
      const m = await s.metrics(); memory.push({ s: Math.round((MEMORY_S * 1000 - (end - Date.now())) / 1000), heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners });
      try { await openChat(s, CHATS[i++ % 3]); await click(s, '.fm-context-rail button[aria-label="Agents"]'); await sleep(1500); await click(s, '.fm-rail-homes button[aria-label="Orca\'s chats"]'); } catch { /* keep sampling */ }
      await sleep(8000);
    }
    console.log('memory', memory.map((m) => `${m.s}s ${m.heapMB}MB ${m.nodes}n`).join(' | '));
  }

  // while six chats stream long replies, the open one among them
  if (await openChat(s, OPEN_WHILE_STREAMING()).then(() => startStreams(), () => false)) {
    await measure('stream-idle', () => sleep(8000), { settle: 0 });
    await measure('stream-type', () => typeSentence(s));
    await measure('stream-scroll-panel', () => scrollPanel(s));
    await measure('stream-hover-rows', () => hoverRows(s));
    await measure('stream-drag-panel', () => dragSash(s), { settle: 300 });
    await measure('stream-expand-workspace', () => expandWorkspace(s));
    // the worst case: every workspace open, while six other chats start their replies
    await allWorkspacesOpen(s);
    if (await startStreams(STREAMED_ALL_OPEN())) await measure('stream-all-open-scroll-panel', () => scrollPanel(s));
  }
  await s.browser.close();
  return { results: s.results, idle, memory };
}

async function countsPass() {
  const s = await session('counts');
  await open(s, OPEN_WHILE_STREAMING());
  if (await startStreams()) {
    await s.measure('stream-idle', () => sleep(8000), { settle: 0 });
    await s.measure('stream-expand-workspace', () => expandWorkspace(s));
    await allWorkspacesOpen(s);
    if (await startStreams(STREAMED_ALL_OPEN())) await s.measure('stream-all-open-idle', () => sleep(8000), { settle: 0 });
  }
  await s.browser.close();
  return { results: s.results };
}

async function webkitPass() {
  const s = await session('webkit');
  await open(s, CHATS[0]);
  await s.measure('type-composer', () => typeSentence(s));
  if (LONG.length) await s.measure('switch-long', () => openChat(s, LONG[0]), { settle: 2500 });
  await s.measure('drag-panel', () => dragSash(s), { settle: 300 });
  // the right panel's edge (the Explorer open beside the chat; it opens before the measure and closes after it)
  await openTools(s);
  await s.measure('drag-tools', () => dragSash(s, 'tools-width', -1), { settle: 300 });
  await click(s, '.fm-context-rail button[aria-label="Explorer"]');
  if (LONG.length) await openChat(s, CHATS[0]);
  await s.measure('open-settings', () => openSettings(s), { settle: 1200 });
  await closeSettings(s);
  if (await openChat(s, OPEN_WHILE_STREAMING()).then(() => startStreams(), () => false)) {
    await s.measure('stream-idle', () => sleep(8000), { settle: 0 });
    await s.measure('stream-type', () => typeSentence(s));
    await s.measure('stream-scroll-panel', () => scrollPanel(s));
    await s.measure('stream-drag-panel', () => dragSash(s), { settle: 300 });
  }
  await s.browser.close();
  return { results: s.results };
}

// ── every gesture: WebKit (the Mac app's engine) at full speed, each gesture with a frame
// budget (frames over 33.4 ms and the worst frame) and what it should not do: time in observers, storage writes,
// requests. At rest, then the ones work changes while six chats stream.
const hoverAll = async ({ page }, sel, n = 30) => { const els = page.locator(sel); const count = Math.min(n, await els.count());
  for (let i = 0; i < count; i++) { const b = await els.nth(i).boundingBox().catch(() => null); if (b && b.y > 0 && b.y < H - 10 && b.x < W) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 }); } };
const wheel = async ({ page }, sel, n = 30, dy = 240) => { const b = await page.locator(sel).first().boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); for (let i = 0; i < n; i++) { await page.mouse.wheel(0, i < n / 2 ? dy : -dy); await sleep(16); } };
const dragFrom = async ({ page }, x0, y0, dx, dy, n = 64) => { await page.mouse.move(x0, y0); await sleep(150); const t = Date.now(); await page.mouse.down();
  for (let i = 1; i <= n; i++) { const k = i <= n / 2 ? i : n - i; await page.mouse.move(x0 + k * dx, y0 + k * dy); const w = t + i * 16 - Date.now(); if (w > 0) await sleep(w); }
  await page.mouse.up(); };
const centreOf = async ({ page }, sel) => { const b = await page.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const splitWith = async (s, chat) => { const { page } = s;
  if (await page.locator('[data-tab-group-id]').count() >= 2) return;
  const [x, y] = await centreOf(s, `.fm-row[data-session-id="${chat}"]`); const b = await page.locator('[data-tab-group-body-id]').first().boundingBox();
  await page.mouse.move(x, y); await page.mouse.down(); const tx = b.x + b.width - 20, ty = b.y + b.height / 3;
  for (let i = 1; i <= 20; i++) await page.mouse.move(x + (tx - x) * i / 20, y + (ty - y) * i / 20);
  await sleep(150); await page.mouse.up(); await page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length >= 2, null, { timeout: 8000 }); await sleep(1500); };
const paneSash = '.tab-group-split-resize-handle';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const GESTURES = {
  'hover-rows': (s) => hoverAll(s, '.fm-sidebody .fm-row', 30),
  'hover-tabs': (s) => hoverAll(s, '[role="tab"][data-tab-id]', 10),
  'hover-rail': (s) => hoverAll(s, '.fm-rail button, .fm-context-rail button', 14),
  'switch-chat-tab': async (s) => { const t = s.page.locator(`[role="tab"][data-tab-id="${CHATS[2]}"]`).first(); await t.click(); await s.page.locator(`[role="tab"][data-tab-id="${CHATS[2]}"][aria-selected="true"]`).first().waitFor({ timeout: 10000 }); },
  'key-next-tab': async (s) => { await s.page.locator('[data-tab-group-body-id]').first().click({ position: { x: 40, y: 40 } }).catch(() => {}); await s.page.keyboard.press('Control+Tab'); },
  'menu-model': async (s) => { await click(s, '.fm-model-trigger'); await s.page.locator('[role="menu"], [role="listbox"], [role="dialog"]').first().waitFor({ timeout: 5000 }); await sleep(300); await s.page.keyboard.press('Escape'); },
  'menu-new-tab': async (s) => { await click(s, '[aria-label="New tab"]'); await s.page.locator('.fm-tab-new-item').first().waitFor({ timeout: 5000 }); await sleep(300); await s.page.keyboard.press('Escape'); },
  'menu-row': async (s) => { await s.page.locator(`.fm-row[data-session-id="${CHATS[3]}"]`).first().click({ button: 'right' }); await s.page.locator('[role="menu"]').first().waitFor({ timeout: 5000 }); await sleep(300); await s.page.keyboard.press('Escape'); },
  'fold': async (s) => { const ws = s.page.locator('.fm-row--workspace').nth(3); await ws.scrollIntoViewIfNeeded(); await ws.click(); await sleep(600); await ws.click(); },
  'scroll-panel': (s) => wheel(s, '.fm-sidebody'),
  'scroll-chat': (s) => wheel(s, '[data-tab-group-body-id]', 40, -300),
  'drag-tab': async (s) => { const [x, y] = await centreOf(s, `[role="tab"][data-tab-id="${CHATS[1]}"]`); await dragFrom(s, x, y, 5, 0, 40); },
  'drag-panel-two-panes': async (s) => { await splitWith(s, CHATS[4]); await dragSash(s); },
  'drag-split': async (s) => { await splitWith(s, CHATS[4]); const b = await s.page.locator(paneSash).first().boundingBox(); await dragFrom(s, b.x + b.width / 2, b.y + b.height / 2, 4, 0); },
  'switch-pane': async (s) => { await splitWith(s, CHATS[4]); const g = s.page.locator('[data-tab-group-body-id]'); for (const i of [0, 1]) { const b = await g.nth(i).boundingBox(); await s.page.mouse.click(b.x + b.width / 2, b.y + 60); await sleep(300); } },
  'key-panel-toggle': async (s) => { await s.page.locator('[data-tab-group-body-id]').first().click({ position: { x: 40, y: 40 } }).catch(() => {}); await s.page.keyboard.press(`${MOD}+B`); await sleep(500); await s.page.keyboard.press(`${MOD}+B`); },
  'right-tabs': async (s) => { await click(s, '.fm-context-rail button[aria-label="Explorer"]'); await sleep(600); await click(s, '.fm-context-rail button[aria-label="Source control" i]'); await sleep(600);
    await click(s, '.fm-context-rail button[aria-label="Source control" i]'); },
  'type-search': async (s) => { await click(s, '.fm-rail button[aria-label="Search"]'); await sleep(800); await s.page.locator('input[type="search"], input[placeholder*="earch" i]').first().click(); await s.page.keyboard.type('panel render', { delay: 60 });
    await click(s, '.fm-rail-homes button[aria-label="Orca\'s chats"]'); },
  'settings-pages': async (s) => { await openSettings(s); await sleep(600); const nav = s.page.locator('.fm-settings-page-links:not(.fm-settings-owner) button'); const n = Math.min(6, await nav.count());
    for (let i = 1; i <= n; i++) { await nav.nth(i % n).click(); await sleep(250); } },
  'scroll-settings': (s) => wheel(s, '.fm-settings-root', 30, 240),
  'type-settings-search': async (s) => { await s.page.locator('.fm-window-settings-search input').first().click(); await s.page.keyboard.type('voice', { delay: 70 }); },
  'close-settings': (s) => closeSettings(s),
  'resize-window': async ({ page }) => { for (let i = 1; i <= 24; i++) { const k = i <= 12 ? i : 24 - i; await page.setViewportSize({ width: W - k * 20, height: H - k * 8 }); await sleep(16); } },
};
const STREAM_GESTURES = ['hover-rows', 'switch-chat-tab', 'fold', 'scroll-chat', 'drag-panel-two-panes', 'drag-split', 'switch-pane', 'key-panel-toggle', 'resize-window'];

async function gesturesPass() {
  const s = await session('webkit');
  await open(s, CHATS[0]);
  for (const c of [CHATS[2], CHATS[1], CHATS[0]]) { await openChat(s, c); await sleep(600); }
  for (const [name, act] of Object.entries(GESTURES)) {
    if (name === 'drag-panel-two-panes') await splitWith(s, CHATS[4]); // the split opens before, not inside, the measure
    await s.measure(`g-${name}`, () => act(s), { settle: 800 });
  }
  // back to one chat in view, Settings closed, before the chats stream
  await s.page.keyboard.press('Escape'); await sleep(500);
  const opened = await openChat(s, OPEN_WHILE_STREAMING()).then(() => true, (e) => { console.log('gestures: the streaming chat did not open:', e.message.split('\n')[0]); return false; });
  if (opened && await startStreams()) {
    for (const name of STREAM_GESTURES) await s.measure(`g-stream-${name}`, () => GESTURES[name](s), { settle: 800 });
  }
  await s.browser.close();
  return { results: s.results };
}

async function main() {
  const passes = {}; let idle = null; let memory = [];
  const failed = [];
  for (const pass of PASSES) {
    try {
      if (pass === 'chromium') { const got = await chromiumPass(); passes.chromium = got.results; idle = got.idle; memory = got.memory; }
      else if (pass === 'counts') passes.counts = (await countsPass()).results;
      else if (pass === 'webkit') passes.webkit = (await webkitPass()).results;
      else if (pass === 'gestures') passes.gestures = (await gesturesPass()).results;
    } catch (e) {
      // a pass that could not run is a failure of its own; the others still report
      console.log(`${pass}: the pass failed: ${e.message.split('\n')[0]}`);
      failed.push({ name: `${pass} pass`, error: e.message.split('\n')[0] });
    }
  }
  // idle budgets: nothing moves, so nothing should lay out; the live streams carry changes, so polls stay few
  // requests: today's polls (144/min when measured) are the ceiling, so it can only
  // go down; lower it to 30 when the polls move to the live streams.
  const IDLE_BUDGET = { layoutsPerS: 1, requestsPerMin: 150 };
  if (idle) {
    idle.over = idle.layoutsPerS > IDLE_BUDGET.layoutsPerS || idle.requestsPerMin > IDLE_BUDGET.requestsPerMin;
    idle.budget = IDLE_BUDGET;
    console.log(`idle budget (${IDLE_BUDGET.layoutsPerS} layout/s, ${IDLE_BUDGET.requestsPerMin} req/min): ${idle.over ? 'OVER' : 'ok'}`);
  }
  const results = Object.values(passes).flat();
  const over = [...results.filter((r) => r.over || r.error), ...failed, ...(idle?.over ? [idle] : [])];
  fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify({ base: BASE, viewport: `${W}x${H}`, cpu: CPU, renders: RENDERS, passes: PASSES,
    results: passes.chromium ?? [], counts: passes.counts ?? [], webkit: passes.webkit ?? [], gestures: passes.gestures ?? [], failed, idle, memory }, null, 1));
  console.log(`\n${results.length} interactions in ${PASSES.join(', ')}, ${over.length} over budget or failed${RENDERS ? ' (a --renders run: timings not judged)' : ''}. ${path.join(OUT, 'perf.json')}`);
  process.exit(!RENDERS && over.length ? 1 : 0);
}
main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
