// Fire's page for the bot settings round trip (test_bot_settings.py): headless Chromium (the bundled one, never a
// window; BOT_PAGE_BROWSER=webkit for the bundled WebKit), driven one JSON command a line on stdin, one JSON answer a
// line on stdout. The Python side drives Orca.
//
//   node bot_settings_page.mjs <base> <shots dir> [--listen <port>]
//
// --listen: the commands come over one loopback connection instead of stdin (a test whose driving side runs inside the
// scratch fence, where WebKit can't start, runs the page from outside it).
//   {"op":"click","sel":"[data-bot-id]","text":"Scout"}  ->  {"ok":true}
//
// ops: device (a new page at width by height, for a finger), size (this window at width by height), tap, goto, click, fill (then Enter or blur), text, count, attr, wait (a selector visible), gone (detached), hover,
// drag, pull (press, move by dx dy, let go), file (an input's file), press (a key), shot, eval, slow (late or failed reads); each takes sel and an optional `text` (has text) and `nth`.
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const engines = require('playwright-core');

const base = (process.argv[2] ?? '').replace(/\/$/, '');
const shots = process.argv[3] ?? '.';
const browser = await launchBrowser(engines[process.env.BOT_PAGE_BROWSER === 'webkit' ? 'webkit' : 'chromium']);
let page;
const errors = [];
// A goto leaves the page: what the old one throws as it goes (WebKit reports its cut-off fetches) is not an error of
// the page loaded next.
let leaving = false;
// WebKit also reports the ResizeObserver spec's notice that an observer resized again in the frame it ran in (the
// composer re-fits inside its observer on purpose, ComposerFit.tsx); the notifications arrive next frame, nothing
// threw. Chromium does not report it. Every other error counts.
const NOTICE = 'ResizeObserver loop completed with undelivered notifications.';
// A page of its own: the desktop's, or (`device`) one a finger uses, at that size.
const open = async (options) => {
  const context = await browser.newContext(options);
  await context.addInitScript(() => { localStorage.setItem('fire.home', 'orca'); });
  page = await context.newPage();
  page.on('pageerror', (error) => {
    const said = String(error.message ?? error);
    if (!leaving && said !== NOTICE) errors.push(said);
  });
};
await open({ viewport: { width: 1440, height: 960 } });

const at = ({ sel, text, nth }) => {
  let found = page.locator(sel);
  if (text) found = found.filter({ hasText: text });
  return nth === undefined ? found.first() : found.nth(nth);
};

const ops = {
  device: async ({ width, height }) => {
    const before = page.context();
    await open({ viewport: { width, height }, screen: { width, height }, hasTouch: true, isMobile: true });
    await before.close();
  },
  size: async ({ width, height }) => { await page.setViewportSize({ width, height }); },
  tap: async (cmd) => { await at(cmd).tap({ timeout: cmd.timeout ?? 10_000 }); },
  goto: async ({ url }) => {
    leaving = true;
    try { await page.goto(`${base}${url ?? '/'}`); } finally { leaving = false; }
  },
  click: async (cmd) => { await at(cmd).click({ timeout: cmd.timeout ?? 10_000 }); },
  hover: async (cmd) => { await at(cmd).hover({ timeout: cmd.timeout ?? 10_000 }); },
  fill: async (cmd) => {
    const field = at(cmd);
    await field.fill(cmd.value, { timeout: cmd.timeout ?? 10_000 });
    if (cmd.enter) await field.press('Enter');
    else if (cmd.blur !== false) await field.evaluate((node) => node.blur());
  },
  text: async (cmd) => ((await at(cmd).count()) ? at(cmd).innerText() : null),
  value: async (cmd) => ((await at(cmd).count()) ? at(cmd).inputValue() : null),
  count: async (cmd) => page.locator(cmd.sel).filter(cmd.text ? { hasText: cmd.text } : {}).count(),
  attr: async (cmd) => ((await at(cmd).count()) ? at(cmd).getAttribute(cmd.name) : null),
  wait: async (cmd) => { await at(cmd).waitFor({ state: 'visible', timeout: cmd.timeout ?? 15_000 }); },
  gone: async (cmd) => { await at(cmd).waitFor({ state: 'detached', timeout: cmd.timeout ?? 15_000 }); },
  drag: async (cmd) => { await at({ sel: cmd.sel }).dragTo(at({ sel: cmd.to }), { timeout: 10_000 }); },
  // A press on the element's middle, moved by dx, dy in steps, and let go (a divider or a sash).
  pull: async (cmd) => {
    const box = await at(cmd).boundingBox();
    if (!box) throw new Error(`nothing to pull at ${cmd.sel}`);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (cmd.dx ?? 0), y + (cmd.dy ?? 0), { steps: 8 });
    await page.mouse.up();
  },
  file: async (cmd) => { await at(cmd).setInputFiles(cmd.path); },
  // A key on the focused element, or on `sel` focused first (Playwright's names: '1', 'Meta+Alt+ArrowDown').
  press: async (cmd) => { if (cmd.sel) await at(cmd).press(cmd.key, { timeout: cmd.timeout ?? 10_000 }); else await page.keyboard.press(cmd.key); },
  // clip: {x, y, width, height} for a close-up of part of the page.
  shot: async (cmd) => { await page.screenshot({ path: path.join(shots, cmd.name), ...(cmd.clip ? { clip: cmd.clip } : {}) }); return path.join(shots, cmd.name); },
  eval: async (cmd) => page.evaluate(cmd.js),
  errors: async () => errors.splice(0),
  // Answers to GET urls matching `url` (a RegExp's source) come `ms` late, or as `status`; neither: as they are again.
  slow: async ({ url, ms = 0, status }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    if (!ms && !status) return;
    await page.route(new RegExp(url), async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (ms) await new Promise((resolve) => { setTimeout(resolve, ms); });
      // A page that moved on cut its request off.
      await (status ? route.fulfill({ status, json: { error: 'Orca didn’t answer' } }) : route.continue()).catch(() => {});
    });
  },
  // The engine's list of apps, with one more on this machine to connect: the rail shows its +. None: as it is again.
  offer: async ({ home }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    if (!home) return;
    await page.route((url) => url.pathname === '/api/homes', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, homes: [...body.homes, home] } });
    });
  },
};

const listen = process.argv.indexOf('--listen');
let input = process.stdin;
let output = process.stdout;
if (listen > 0) {
  const socket = await new Promise((resolve) => {
    const server = net.createServer((conn) => { server.close(); resolve(conn); });
    server.listen(Number(process.argv[listen + 1]), '127.0.0.1');
  });
  input = socket;
  output = socket;
}
const lines = readline.createInterface({ input });
for await (const line of lines) {
  if (!line.trim()) continue;
  let answer;
  try {
    const cmd = JSON.parse(line);
    if (cmd.op === 'quit') break;
    const value = await ops[cmd.op](cmd);
    answer = { ok: true, value: value ?? null };
  } catch (error) {
    answer = { ok: false, error: String(error?.message ?? error).split('\n').slice(0, 3).join(' ') };
  }
  output.write(`${JSON.stringify(answer)}\n`);
}
await browser.close();
if (output !== process.stdout) output.end();
