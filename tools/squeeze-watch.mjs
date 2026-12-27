// The squeeze detector (tools/squeeze.mjs) on every screen an e2e suite reaches, when FIRE_SQUEEZE_WATCH asks for it:
// whenever a page has been still for half a second it is looked at. apps/fire/tests/e2e/test_browser.mjs puts it on every
// browser; the suite itself does nothing.
//   FIRE_SQUEEZE_WATCH=fail   a squeezed text that tools/squeeze-known.json doesn't name fails the suite as it ends
//   FIRE_SQUEEZE_WATCH=list   says what it finds and never fails
//   FIRE_SQUEEZE_WATCH=longer the same, and looks at each screen under the stress pass as well (its words are back before it is drawn)
//   FIRE_SQUEEZE_LOG=<file>   writes each find there too, with its suite, for a run of many suites
import fs from 'node:fs';
import path from 'node:path';
import { findSqueezes, LONG, NUMBERS, stretch, unstretch } from './squeeze.mjs';

const LIST = new URL('./squeeze-known.json', import.meta.url);
/** Today's finds, by where the text is: `now` with the page's own words, `longer` only under the stress pass. */
export const known = () => JSON.parse(fs.readFileSync(LIST, 'utf8'));

/** One line for a find. */
export const said = (f) => `${f.way ? `[${f.way}] ` : ''}${f.kind}${f.side ? ` (${f.side})` : ''}  ${f.at}${f.over ? `  over  ${f.over}` : ''}  ${f.chars ?? '?'} characters wide, ${f.lines} line(s)  "${f.text.slice(0, 90)}"`;

/** In the page: look once it is still (nothing changed for `still` ms, no animation that ends is running), and tell a find
 *  only when a second look, a moment later, sees the same. */
function watch({ find, numbers, still, stress }) {
  if (window.top !== window) return;
  const look = new Function(`return (${find})`)();
  const told = new Set();
  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(run, still); };
  const moving = () => document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity);
  const [longer, back] = stress ? [stress.stretch, stress.unstretch].map((fn) => new Function(`return (${fn})`)()) : [];
  const see = () => {
    const found = look(numbers);
    if (stress) for (const mode of ['twice', 'word', 'real']) { longer({ mode, long: stress.long }); found.push(...look(numbers).map((f) => ({ ...f, way: mode }))); back(); }
    seen.takeRecords(); // the look's own changes are no change of the page
    return new Map(found.map((f) => [`${f.kind} ${f.at} ${stress ? f.way : f.text}`, f]));
  };
  function run() {
    if (!document.body || document.hidden) return;
    if (moving()) return later();
    const first = see();
    if ([...first.keys()].every((key) => told.has(key))) return;
    timer = setTimeout(() => {
      if (moving()) return later();
      for (const [key, f] of see()) if (first.has(key) && !told.has(key)) { told.add(key); window.__squeezed?.(f); }
    }, still);
  }
  const seen = new MutationObserver(later);
  seen.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  addEventListener('resize', later);
}

/** Every page this browser opens is watched; the process ends with 1 when one had a squeeze nobody knows. */
export function watchSqueezes(browser) {
  const mode = process.env.FIRE_SQUEEZE_WATCH ?? '';
  if (!mode) return browser;
  const list = known().now, fresh = new Map();
  const ready = new WeakSet();
  const on = async (context) => {
    if (ready.has(context)) return context;
    ready.add(context);
    await context.exposeBinding('__squeezed', (_source, f) => { const key = mode === 'longer' ? `${f.way} ${f.at}` : f.at; if (!(f.at in list) && !fresh.has(key)) fresh.set(key, f); });
    await context.addInitScript(watch, { find: findSqueezes.toString(), numbers: NUMBERS, still: 500,
      stress: mode === 'longer' ? { stretch: stretch.toString(), unstretch: unstretch.toString(), long: LONG } : null });
    return context;
  };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => on(await newContext(options));
  browser.newPage = async (options) => {
    const context = await browser.newContext(options), page = await context.newPage();
    page.on('close', () => void context.close().catch(() => {})); // as Playwright's own newPage: the page's context goes with it
    return page;
  };
  process.on('exit', () => {
    if (!fresh.size) return;
    if (process.env.FIRE_SQUEEZE_LOG) fs.appendFileSync(process.env.FIRE_SQUEEZE_LOG, [...fresh.values()].map((f) => `${path.basename(process.argv[1] ?? '')}  ${said(f)}\n`).join(''));
    console.log(`squeezed text (tools/squeeze.mjs) on a screen of ${path.basename(process.argv[1] ?? 'this suite')}:`);
    for (const f of fresh.values()) console.log(`  ${said(f)}`);
    if (!['list', 'longer'].includes(mode)) process.exitCode = 1;
  });
  return browser;
}
