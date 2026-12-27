#!/usr/bin/env node
// Squeezed-text check (apps/fire/tests/e2e/test_squeeze.py): no text of Fire is drawn in a place too small for it, whatever its length.
//
// It opens Fire's screens headless, in both editions where they differ, at three widths (a desktop window, a small one and
// a phone), and runs the detector (tools/squeeze.mjs) on each: once on the page as it is, then on the same page with
// every sentence twice as long, with one very long word in it, and with a long folder path at its end. That is how a
// comment (a note, a reason, a warning, a progress or failure line) is shown to hold without the rare machine that
// would show it.
//
//   the gallery            every notice, menu, pop-over, window and card, open (apps/fire/tests/surfaces/gallery.tsx)
//   the settings screens   Fire's, every app's and a bot's, in a made-up world (settings_standard_fixture.tsx), as they
//                          are and with every read refused
//   Voice settings         on an 8 GB machine: nothing downloaded, a download running, one that failed with the engine's
//                          longest sentence and its longest short one, everything here (squeeze_engine.py)
//   setup                  both editions' pages on an 8 GB machine
//   the window             the chats, the message box, and the menus and panels it opens (WINDOW below)
//   Orca's places          the side strip, the five screens, one of each, their forms, a bot (ORCA below)
//
// Every find must be named in tools/squeeze-known.json with its reason. A find that isn't there fails, and so does a name
// there that nothing shows any more: take it out with the change that repairs it. An e2e suite can run the same detector
// on what it opens (tools/squeeze-watch.mjs).
//
//   node tools/check-squeeze.mjs                  exit 1 on a new squeeze or a stale name
//   node tools/check-squeeze.mjs --list           every find and where it was seen, exit 0
//   node tools/check-squeeze.mjs --shots <dir>    a picture of each find as well
//   node tools/check-squeeze.mjs --only voice     one part: surfaces, settings, voice, setup, window, orca
// FIRE_WEB_DIST is a built page to use; without it the check builds one.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './test-browser.mjs';
import { findSqueezes, LONG, NUMBERS, stretch, textsOf, unstretch } from './squeeze.mjs';
import { known, said } from './squeeze-watch.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIDTHS = { desktop: 1280, small: 700, phone: 390 };

const args = process.argv.slice(2);
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const only = after('--only'), shots = after('--shots'), list = args.includes('--list') || !!shots;

/** What this window opens, each from a fresh page with a chat in it: its name, then what to press, one after another, and what that opens. */
const WINDOW = [
  ['a chat', []],
  ...['Ship round B: messages', 'Ship round C: tabs and panes', 'Gate: composer pixels', 'Voice tests'].map((name) => [`the chat ${name}`, [`.fm-row:has-text("${name}")`]]),
  ['Models on this machine', ['[aria-label="Models on this machine"]'], '.fm-models-panel'],
  ['the New Tab menu', ['[aria-label="New tab"]'], '.fm-tab-new-menu'],
  ['the usage panel', ['[aria-label^="Context "]'], '.fm-context-card'],
  ['Chat settings', ['[aria-label="Chat settings"]'], '.fm-chat-gear-menu'],
  ['Hand off', ['[aria-label^="Hand Off"]'], '.fm-handoff'],
  ['Continue in terminal', ['[aria-label^="Continue in terminal"]'], '.fm-lifecycle-toast'],
  ['the voice picker', ['[aria-label^="Voice: "]'], '.fm-voice-picker'],
  ['the model picker', ['[aria-label^="Model and reasoning effort"]'], '.fm-model-choice'],
  ['a conversation that could not start', ['[aria-label="Start conversation"]'], '.fm-attention-line'],
  ['Appearance', ['[aria-label="Appearance"]'], '.fm-appearance'],
  ['Settings', ['[aria-label="Settings"]'], '.fm-settings-root, .fr-surface-frame'],
];

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const running = [];
const stop = () => { for (const child of running.splice(0)) { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); } } };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'squeeze-'));
process.on('exit', () => { stop(); fs.rmSync(scratch, { recursive: true, force: true }); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

const python = process.env.CHECK_PYTHON ? path.resolve(process.env.CHECK_PYTHON) : path.join(REPO, '.venv/bin/python');
/** Every sentence the engine has for a failure (boxes/said.py), with the longest names in them, longest first; each with
 *  the short one a card shows. */
const FAILURES = (() => {
  const asked = spawnSync(python, ['-c', `import json, sys
sys.path[:0] = ['engine']
from fire_engine.boxes import said
all = [line.format(name='Chatterbox Multilingual', host='objects.githubusercontent.com') for line in said.SENTENCES]
all.append(said.no_room('Chatterbox Multilingual', '3.1 GB', '400 MB'))
print(json.dumps(sorted(([line, said.short(line)] for line in all), key=lambda pair: -len(pair[0]))))`], { cwd: REPO, encoding: 'utf8' });
  if (asked.status !== 0) throw new Error(`boxes/said.py did not answer:\n${asked.stderr}`);
  return JSON.parse(asked.stdout);
})();
/** What every refused read or write says. */
const REFUSAL = FAILURES[0][0];
/** A scratch engine of the tests', answering on its own port. */
async function engine(script, given, port, edition) {
  const log = path.join(scratch, `${port}.log`), out = fs.openSync(log, 'w');
  const child = spawn(python, [path.join(REPO, 'apps/fire/tests/e2e', script), ...given], { cwd: REPO, detached: true,
    stdio: ['ignore', out, out], env: { ...process.env, FIRE_EDITION: edition } });
  running.push(child);
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) break;
    if (await fetch(`http://127.0.0.1:${port}/api/voice-boxes`).then((r) => r.ok, () => false)) return `http://127.0.0.1:${port}`;
    await wait(200);
  }
  throw new Error(`${script} did not come up:\n${fs.readFileSync(log, 'utf8').slice(-3000)}`);
}

/** Fire's own words: a text that stands whole in the source is copy; any other is data (a server, a model, a path). */
const SOURCE = (() => {
  const files = spawnSync('git', ['ls-files', 'packages', 'apps/fire/src', 'engine/fire_engine', 'engine/connections', 'engine/saint_elmo_kit'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 26 }).stdout.split('\n')
    .filter((file) => /\.(tsx?|py|json)$/.test(file) && !/(^|\/)(tests?|fixtures)\/|fixture|preview/i.test(file));
  return files.map((file) => { try { return fs.readFileSync(path.join(REPO, file), 'utf8'); } catch { return ''; } }).join('\n').replaceAll('&apos;', "'");
})();
/** A figure and its unit, and the dot between two facts, which any copy may carry. */
const FIGURE = /\s·\s|\d[\d.,:]*\s?(?:[KMGT]?B\b|%|min\b|[hds]\b)?/;
const asked = new Map();
const isCopy = (text) => { if (!asked.has(text)) asked.set(text, text.split(FIGURE).every((part) => SOURCE.includes(part.trim()))); return asked.get(text); };

let page_dist;
function dist() {
  if (page_dist) return page_dist;
  if (process.env.FIRE_WEB_DIST) return (page_dist = path.resolve(process.env.FIRE_WEB_DIST));
  page_dist = path.join(scratch, 'dist');
  const built = spawnSync('npx', ['vite', 'build', '--logLevel', 'error', '--outDir', page_dist, '--emptyOutDir'], { cwd: path.join(REPO, 'apps/fire'), encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production' } }); // the dev server that drew the first parts leaves its own mode here, and that page stays empty
  if (built.status !== 0) throw new Error(`the page did not build:\n${built.stdout}${built.stderr}`);
  return page_dist;
}

const browser = await launchBrowser((await import('playwright-core')).chromium, { args: ['--disable-audio-output'] });
const finds = new Map();
let screens = 0;

async function context(size, { refuse = null, script = null } = {}) {
  const width = WIDTHS[size], phone = size === 'phone';
  const made = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: 'light', locale: 'en-US', timezoneId: 'UTC',
    reducedMotion: 'reduce', ...(phone ? { hasTouch: true } : {}) });
  made.setDefaultTimeout(60_000);
  if (phone) await made.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.documentElement.setAttribute('data-phone', '')));
  await made.addInitScript(() => { window.open = () => null; HTMLMediaElement.prototype.play = async () => {}; });
  if (script) await made.addInitScript(script, REFUSAL);
  if (refuse) await made.route(refuse, (route) => (route.request().method() === 'GET' ? route.continue()
    : route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: REFUSAL }) })));
  return made;
}

/** One screen: as it is, then under the stress pass. */
async function look(page, screen, size) {
  screens++;
  await page.evaluate(() => document.fonts.ready);
  const keep = async (how, way) => {
    let found = await page.evaluate(findSqueezes, NUMBERS);
    if (found.some((f) => how === 'now' || !finds.has(`${how} ${f.at}`))) { // a menu still opening, a line still moving: only what a second look sees too
      await page.waitForTimeout(500);
      const again = new Set((await page.evaluate(findSqueezes, NUMBERS)).map((f) => f.at));
      found = found.filter((f) => again.has(f.at));
    }
    for (const f of found) {
      const key = `${how} ${f.at}`;
      const old = finds.get(key);
      if (old) { old.seen.add(`${screen}, ${size}`); continue; }
      const find = { how, way, seen: new Set([`${screen}, ${size}`]), ...f };
      finds.set(key, find);
      if (shots) await page.screenshot({ path: path.join(shots, find.shot = `${String(finds.size).padStart(3, '0')}-${how}-${way ?? 'plain'}.png`) });
    }
  };
  await keep('now', null);
  for (const mode of ['twice', 'word', 'real']) {
    const texts = await page.evaluate(textsOf); // each time: what came late is told apart from names too
    const fixed = texts.filter(isCopy), names = texts.filter((text) => !isCopy(text) && text.split(/\s+/).length < 3 && /^\P{Nd}*\p{L}{3}/u.test(text));
    await page.evaluate(stretch, { mode, long: LONG, names, fixed });
    await keep('longer', mode);
    await page.evaluate(unstretch);
  }
}
const each = (work) => Promise.all(Object.keys(WIDTHS).map(work));
/** Screens that didn't open: each fails the check, and the others are still looked at. */
const missed = [];
const attempt = async (screen, size, work) => { try { await work(); } catch (error) { missed.push(`${screen}, ${size}: ${String(error.message).split('\n')[0]}`); } };

/** Vite over the source, for the pages that are drawn without an engine; `work` gets its address. */
async function served(work) {
  const { createServer } = await import('vite');
  const root = path.join(REPO, 'apps/fire');
  const server = await createServer({ root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'error', cacheDir: path.join(scratch, 'vite'),
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  await server.listen();
  try { await work(server, server.resolvedUrls.local[0]); } finally { await server.close(); }
}

// ── Every notice, menu, pop-over, window and card, each open in its real state (apps/fire/tests/surfaces) ──
const surfaces = () => served(async (_server, local) => {
  const base = new URL('tests/surfaces/', local).href;
  await each(async (size) => {
    const made = await context(size, { refuse: /\/api\// });
    const page = await made.newPage();
    await page.goto(`${base}?item=1`, { timeout: 60_000 });
    await page.waitForFunction(() => window.__surfaces, null, { timeout: 60_000 });
    for (const [index, item] of (await page.evaluate(() => window.__surfaces)).entries()) {
      await attempt(`the gallery's ${index + 1}, ${item.name}`, size, async () => {
        await page.goto(`${base}?item=${index + 1}`);
        await page.locator(`${item.surface}, .fm-handoff`).first().waitFor({ state: 'attached' });
        await page.waitForTimeout(350);
        await look(page, `the gallery's ${index + 1}, ${item.name}`, size);
      });
    }
    await made.close();
  });
});

// ── The settings screens ──
const settings = () => served(async (server, local) => {
    const html = await server.transformIndexHtml('/squeeze-settings', '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>'
      + '<script type="module" src="/tests/e2e/settings_standard_fixture.tsx"></script></body></html>');
    const base = new URL('squeeze-settings', local).href;
    /** The fixture answers its own reads (window.fetch); every one but the forms themselves is refused instead. */
    const refused = (refusal) => {
      let now = window.fetch;
      const over = (answer) => async (input, init) => {
        const url = String(input?.url ?? input);
        return /\/api\//.test(url) && !/kind=(settingsForm|\w*Scope)|\/bot-one\//.test(url)
          ? new Response(JSON.stringify({ error: refusal }), { status: 503, headers: { 'Content-Type': 'application/json' } }) : answer(input, init);
      };
      Object.defineProperty(window, 'fetch', { configurable: true, get: () => now, set: (own) => { now = over(own); } });
    };
    /** As many apps in the Open in menu as it takes (eight), with the names those apps have. */
    const filled = () => {
      let now = window.fetch;
      const apps = ['Visual Studio Code', 'Cursor', 'Windsurf', 'IntelliJ IDEA Ultimate', 'Android Studio', 'Sublime Text', 'Finder', 'Terminal']
        .map((label, at) => ({ id: `app-${at}`, label, command: label, enabled: true }));
      const over = (answer) => async (input, init) => /\/api\/settings\/open-in/.test(String(input?.url ?? input))
        ? new Response(JSON.stringify({ revision: 'one', presets: [], apps }), { headers: { 'Content-Type': 'application/json' } }) : answer(input, init);
      Object.defineProperty(window, 'fetch', { configurable: true, get: () => now, set: (own) => { now = over(own); } });
    };
    for (const [state, script] of [['', null], [', every read refused', refused], [', every place filled', filled]]) await each(async (size) => {
      const made = await context(size, { script });
      await made.route('**/squeeze-settings', (route) => route.fulfill({ contentType: 'text/html', body: html }));
      const page = await made.newPage();
      await page.goto(`${base}#fire`, { timeout: 60_000 });
      const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
      await panel.waitFor({ timeout: 60_000 });
      const choose = async (picker, name) => { await panel.getByRole('button', { name: picker, exact: true }).click(); await page.getByRole('menuitemradio', { name, exact: true }).click(); };
      const choices = async (picker) => {
        await panel.getByRole('button', { name: picker, exact: true }).click();
        await page.getByRole('menuitemradio').first().waitFor();
        const names = await page.getByRole('menuitemradio').allTextContents();
        await page.keyboard.press('Escape');
        return names;
      };
      const beside = size !== 'phone';
      for (const owner of script === filled ? ['Fire Settings'] : await choices('Settings for')) {
        await choose('Settings for', owner);
        const links = panel.getByRole('navigation', { name: owner === 'Fire Settings' ? 'Fire sections' : owner, exact: true });
        for (const name of beside ? await links.getByRole('button').allTextContents() : await choices('Page')) {
          if (beside) await links.getByRole('button', { name, exact: true }).click(); else await choose('Page', name);
          await page.waitForTimeout(200);
          await page.evaluate(() => document.querySelectorAll('.fm-settings-root details:not([open])').forEach((fold) => { fold.open = true; }));
          await page.evaluate(() => document.querySelectorAll('.fm-mcp-servers [aria-expanded="false"]').forEach((row) => row.click()));
          await page.waitForTimeout(150);
          await look(page, `${owner}, ${name}${state}`, size);
        }
      }
      if (!state) for (const name of ['root', 'agent', 'permissions', 'soul', 'memory', 'tools', 'skills', 'sharing']) {
        await page.goto('about:blank');
        await page.goto(`${base}#bot/${name}`);
        await page.locator('[data-bot-settings]').waitFor();
        await page.waitForTimeout(200);
        await look(page, `a bot's settings, ${name}`, size);
      }
      await made.close();
    });
});

// ── Fire's window on the fixture chats, and Voice settings on it ──
/** What a scratch engine may be asked to change; everything else a page sends is refused with a long reason. */
const REFUSED = /\/api\/(?!chats\/(select|[^/]+\/(options|speech|front))|lease|claude-theme|panes|homes\/front|continuity|commands|orca\/sidebar)/;
async function chatPage(base, size, before) {
  const made = await context(size, { refuse: REFUSED });
  const page = await made.newPage();
  await before?.(page);
  await page.goto(base, { timeout: 60_000 });
  const chat = () => page.evaluate(() => [...document.querySelectorAll('.fm-row')].find((row) => row.textContent.includes('fire coordinator'))?.click());
  await page.waitForSelector('[data-command="layout.toggle"]', { state: 'attached' });
  await page.waitForTimeout(600);
  if (!await page.locator('.fm-row').count()) { await page.locator('[data-command="layout.toggle"]').first().evaluate((el) => el.click()); await page.locator('.fm-row').first().waitFor(); }
  await chat();
  await page.locator('.se-voice-settings-trigger').first().waitFor({ state: 'attached' });
  await page.waitForTimeout(300);
  return page;
}
const press = (page, selector) => page.locator(selector).filter({ visible: true }).first().evaluate((el) => {
  for (const [Kind, type] of [[PointerEvent, 'pointerdown'], [MouseEvent, 'mousedown'], [PointerEvent, 'pointerup'], [MouseEvent, 'mouseup']]) {
    el.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, composed: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  }
  el.click();
});

const devHere = () => { // the public export has no dev-only files: it runs alpha alone
  const files = JSON.parse(fs.readFileSync(path.join(REPO, 'engine/fire_engine/editions.json'), 'utf8')).devOnly.files;
  return files.every((file) => fs.existsSync(path.join(REPO, file)));
};
const editions = () => (devHere() ? ['alpha', 'dev'] : ['alpha']);

/** Light's eight voices, as the engine lists them once they are here; the scratch engine has none. */
const withVoices = (page) => page.route(/\/api\/chats\/[^/]+\/speech/, async (route) => {
  if (route.request().method() !== 'GET') return route.continue();
  const answer = await route.fetch(), speech = await answer.json();
  const names = ['Ada (Female, Direct)', 'Ben (Male, Friendly)', 'Nora (Female, Fast)', 'Eddy (Male, Fast)', 'Ryan (Male, Calm)', 'Josh (Male, Deep)', 'Mia (Female, Warm)', 'Leo (Male, Bright)'];
  const voices = names.map((name, at) => ({ id: `voice-${at}`, name, lang: 'en', engine: 'kitten', gender: at % 2 ? 'male' : 'female' }));
  await route.fulfill({ response: answer, json: { ...speech, waiting: null, voice: 'voice-0', voices } });
});

async function voice() {
  for (const edition of editions()) {
    const port = await freePort(), base = await engine('squeeze_engine.py', ['chats', dist(), String(port)], port, edition);
    const boxes = (await (await fetch(`${base}/api/voice-boxes`)).json()).boxes.map((row) => row.id);
    const failed = ([error, errorShort]) => ({ state: 'failed', error, errorDetails: 'OSError: [Errno 28] No space left on device', ...(errorShort ? { errorShort } : {}) });
    const widest = [...FAILURES].sort((a, b) => (b[1]?.length ?? 0) - (a[1]?.length ?? 0))[0];
    const all = (state) => Object.fromEntries(boxes.map((id) => [id, typeof state === 'function' ? state(id) : { state }]));
    for (const [name, states] of [['nothing downloaded', {}], ['downloading', all('downloading')], ['the longest failure', all(() => failed(FAILURES[0]))], ['the longest short failure', all(() => failed(widest))], ['all here', all('ready')]]) {
      const set = await fetch(`${base}/test-fixture/boxes`, { method: 'POST', headers: { Origin: base }, body: JSON.stringify(states) });
      if (!set.ok) throw new Error(`the scratch engine refused its test state: ${set.status}`);
      await each(async (size) => {
        const listed = name === 'all here' && edition === 'alpha';
        const page = await chatPage(base, size, listed ? withVoices : undefined);
        await press(page, '.se-voice-settings-trigger');
        await page.locator('.fm-voice-box').first().waitFor();
        await page.waitForTimeout(400);
        if (listed && size !== 'phone') await attempt("Light's eight voices", size, async () => { // the page scrolls: a list inside it that scrolls too shows two bars and cuts its rows
          await page.locator('.fm-alpha-voice-voices .fm-voice-row').nth(7).waitFor();
          const over = await page.locator('.fm-alpha-voice-voices').evaluate((list) => list.scrollHeight - list.clientHeight);
          if (over > 1) throw new Error(`the list of voices is ${over}px too low for them and scrolls inside the page`);
        });
        await look(page, `Voice settings (${edition}), ${name}`, size);
        await page.context().close();
      });
    }
    stop();
  }
}

/** A chat whose app gives these options, in what the page reads and in what it is sent. */
const withOptions = (given) => async (page) => {
  const put = (value) => {
    if (Array.isArray(value)) return value.map(put);
    if (!value || typeof value !== 'object') return value;
    const out = Object.fromEntries(Object.entries(value).map(([key, one]) => [key, put(one)]));
    return Array.isArray(out.models) && 'model' in out ? { ...out, ...given } : out;
  };
  const again = (text) => { try { return JSON.stringify(put(JSON.parse(text))); } catch { return text; } };
  await page.route(/\/api\/(companion-projection|chats\/[^/]+\/options)(\?|$)/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, body: again(await answer.text()) });
  });
  await page.routeWebSocket(/\/api\/companion-projection/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => socket.send(typeof message === 'string' ? again(message) : message));
  });
};
const choice = (key, value, ...labels) => ({ key, title: key, value, editable: true, choices: labels.map((label) => ({ value: label, label })) });
const EFFORTS = ['low', 'medium', 'high', 'xhigh'];
/** Codex's chat: the model in use carries an effort, a speed and the app's own settings beside its name, and two pins. */
const CODEX = { model: 'gpt-6.3-astra', effort: 'medium', fastMode: false, pinsDefault: true, pinned: {},
  models: ['GPT-6.3-Astra', 'GPT-6.2-Astra', 'GPT-6.2-Sol'].map((label, at) => ({ id: label.toLowerCase(), label, isDefault: !at, efforts: EFFORTS, defaultEffort: 'medium', supportsFastMode: true })),
  settings: [choice('Personality', 'default', 'default', 'friendly'), choice('Context', 'persistent', 'persistent', 'fresh')] };
/** Goose's: one model, no effort. */
const GOOSE = { model: 'made-up', effort: null, models: [{ id: 'made-up', label: 'made-up', efforts: [] }], settings: [], permissionModes: [], permission: choice('Mode', 'Autonomous', 'Autonomous') };

/** The message box as real chats fill it, at the sizes it was seen squeezed. */
async function messageBox(base, size) {
  await attempt("the model list of a Codex chat", size, async () => {
    const page = await chatPage(base, size, withOptions(CODEX));
    if (await page.locator('.fm-composer-tab').filter({ visible: true }).count()) await press(page, '.fm-composer-tab');
    await press(page, '.fm-model-trigger');
    const name = page.locator('.fm-model-row[data-current] .fm-model-item-label');
    await name.waitFor();
    await page.waitForTimeout(400);
    const lines = await name.evaluate((el) => { const range = document.createRange(); range.selectNodeContents(el); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; });
    if (lines > 1) throw new Error(`the model in use stands on ${lines} lines beside its settings`);
    await look(page, 'the model list of a Codex chat', size);
    await page.context().close();
  });
  if (size !== 'desktop') return;
  await attempt('the message box at 150 %', size, async () => { // 898 wide leaves it the room it had there: icons, and the model's name
    const page = await chatPage(base, size, withOptions(GOOSE));
    await page.setViewportSize({ width: 898, height: 567 });
    const name = page.locator('.fm-model-label-short').filter({ visible: true }).first();
    await name.waitFor();
    const said = await name.textContent();
    if (said !== GOOSE.model) throw new Error(`the model ${GOOSE.model} is called ${said}`);
    await page.context().close();
  });
  await attempt('the message box beside an open page', size, async () => { // 400 wide: what doesn't fit is one press away, all of it
    const page = await chatPage(base, size, withOptions({ ...GOOSE, model: 'opus', effort: 'medium', models: [{ id: 'opus', label: 'Opus 5.6', efforts: EFFORTS }] }));
    await page.addStyleTag({ content: '.fm-main { max-width: 400px !important; }' });
    await page.waitForTimeout(700);
    if (await page.locator('.fm-composer-tab').filter({ visible: true }).count()) await press(page, '.fm-composer-tab');
    await page.waitForTimeout(500);
    for (const control of ['.se-composer-attach', '.fm-permission-trigger', '.fm-model-trigger', '.fm-voice-chip', '.se-composer-send']) {
      if (!await page.locator(`.se-control-dock ${control}`).filter({ visible: true }).count()) throw new Error(`${control} can't be reached`);
    }
    await look(page, 'the message box beside an open page', size);
    await page.context().close();
  });
}

async function windows() {
  const port = await freePort(), base = await engine('squeeze_engine.py', ['chats', dist(), String(port)], port, 'alpha');
  await each(async (size) => {
    for (const [name, presses, opens] of WINDOW) await attempt(name, size, async () => {
      const page = await chatPage(base, size);
      let there = true;
      for (const selector of presses) {
        if (!await page.locator(selector).filter({ visible: true }).first().waitFor({ timeout: size === 'desktop' ? 20_000 : 4000 }).then(() => true, () => false)) { there = false; break; } // not on this width (a phone has fewer)
        await press(page, selector);
        await page.waitForTimeout(450);
      }
      if (there && opens) await page.locator(opens).filter({ visible: true }).first().waitFor();
      if (there) await look(page, name, size);
      else if (size === 'desktop') throw new Error(`${name}: nothing to press at ${presses}. Did it move? Say where in WINDOW.`);
      await page.context().close();
    });
    await messageBox(base, size);
  });
  stop();
}

/** Orca's own places in Fire on a made-up Orca (orca_screens_engine.py), each from a fresh page with a workspace chosen:
 *  its name, then what to press, one after another ([selector, words in it]), and what that opens. */
const RAIL = '[data-command="layout.toggle"], .fm-phone-sheet-button';
const place = (name) => [`button[aria-label="${name}"]`];
const ORCA = [
  ['the list of projects', []],
  ...['Explorer', 'Search files', 'Agents', 'Source control', 'Checks'].map((name) => [`the workspace's ${name}`, [place(name)]]),
  ...[['Tasks', 'Slow first load', 'New issue'], ['Artifacts', 'Release notes'], ['Skills', 'review-migration'], ['Automations', 'Morning triage', 'New automation'], ['Agent dashboard']]
    .flatMap(([name, item, make]) => [[name, [place(name)], '.fm-section-page'],
      ...(item ? [[`one of ${name}`, [place(name), ['.fm-section-page .fm-list-row-button', item]], '.fm-section-page-detail']] : []),
      ...(make ? [[make, [place(name), ['.fm-section-page button', make]], 'dialog']] : [])]),
  ...['Workspace options', 'New bot or group', 'View activity', 'Workspace board', 'Add project'].map((name) => [name, [place(name)]]),
  ['a bot', [['.fm-row', 'Ada']]],
];
async function orca() {
  if (!fs.existsSync(path.join(REPO, 'tools/orca-parity/make_worlds.ts'))) return; // private: the public checkout has no made-up Orca
  const worlds = path.join(scratch, 'worlds');
  const made = spawnSync('npx', ['tsx', '--tsconfig', 'packages/orca-sidebar/tsconfig.json', 'tools/orca-parity/make_worlds.ts', worlds], { cwd: REPO, encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`the made-up Orcas were not made:\n${made.stderr}`);
  const port = await freePort(), base = await engine('squeeze_engine.py', ['orca', dist(), String(port), path.join(worlds, 'bots.json')], port, 'alpha');
  await each(async (size) => {
    for (const [name, presses, opens] of ORCA) await attempt(name, size, async () => {
      const page = await (await context(size)).newPage();
      await page.goto(base, { timeout: 60_000 });
      const find = ([selector, words]) => page.locator(selector, words ? { hasText: words } : {}).filter({ visible: true }).first();
      await page.locator('[data-home-section="automations"]').first().waitFor({ state: 'attached' });
      await page.waitForTimeout(500);
      if (!await page.locator('.fm-row--workspace').filter({ visible: true }).count()) { await page.locator(RAIL).filter({ visible: true }).first().click(); await page.waitForTimeout(400); }
      let there = true;
      for (const step of [...(/^the workspace's/.test(name) ? [['.fm-row--workspace', 'feat-a']] : []), ...presses]) {
        const target = find(step);
        if (!await target.waitFor({ timeout: size === 'desktop' ? 20_000 : 4000 }).then(() => true, () => false)) { there = false; break; } // not on this width
        await target.click();
        await page.waitForTimeout(600);
      }
      if (there && opens) await page.locator(opens).filter({ visible: true }).first().waitFor();
      if (!presses.length) { // a workspace's state: its mark, its word and its time stand on one line, apart
        await page.locator('.fm-row--workspace [data-orca-part="TitleStatus"] [data-orca-item] svg').first().waitFor({ state: 'attached' }).catch(() => {});
        const states = await page.evaluate(() => [...document.querySelectorAll('.fm-row--workspace [data-orca-part="TitleStatus"]')].flatMap((state) => {
          const parts = [...state.querySelectorAll('svg, .fm-trail')], words = document.createRange();
          const word = [...state.querySelectorAll('[data-orca-item]')].flatMap((mark) => [...mark.childNodes]).find((node) => node.nodeType === 3);
          if (!word || !parts.some((part) => part.matches('svg'))) return [];
          words.selectNodeContents(word);
          const at = words.getBoundingClientRect(), middle = (at.top + at.bottom) / 2;
          return [parts.every((part) => { const box = part.getBoundingClientRect(); return box.top < middle && box.bottom > middle && (box.right < at.left || box.left > at.right); })];
        }));
        if (!states.length) throw new Error('no workspace with a mark beside its state. The made-up Orca has one that failed.');
        if (states.includes(false)) throw new Error("a workspace's state stands on two lines, or its word touches its time");
      }
      if (there) await look(page, name, size);
      else if (size === 'desktop') throw new Error('nothing to press. Did it move? Say where in ORCA.');
      await page.context().close();
    });
  });
  stop();
}

async function setup() {
  for (const edition of editions()) {
    const port = await freePort(), folder = fs.mkdtempSync(path.join(scratch, 'setup-'));
    const child = spawn(python, [path.join(REPO, 'apps/fire/tests/e2e/setup_preview.py'), '--port', String(port), '--machines', 'm1', '--edition', edition, '--web-dist', dist()],
      { cwd: REPO, detached: true, stdio: ['ignore', fs.openSync(path.join(folder, 'log'), 'w'), 'inherit'] });
    running.push(child);
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 300 && !await fetch(`${base}/api/voice-boxes`).then((r) => r.ok, () => false); i++) await wait(200);
    await each(async (size) => {
      const made = await context(size, { refuse: /\/api\/(first-run\/start|voice-boxes|homes)/ });
      const page = await made.newPage();
      await page.goto(`${base}/?first-run`, { timeout: 60_000 });
      await page.locator('.fr-overlay .fr-foot').waitFor();
      if (edition === 'alpha') { await page.locator('.fr-tile button').first().waitFor(); await page.locator('.fr-themes .fr-theme, .fm-themes button').first().waitFor(); }
      await page.waitForTimeout(700);
      await look(page, `setup (${edition})`, size);
      // an app whose sign-in or download fails says why in its own tile
      if (await page.locator('.fr-tile button').count()) {
        await page.locator('.fr-tile button').last().evaluate((el) => el.click());
        await page.waitForTimeout(500);
        await look(page, `setup (${edition}), an app that failed`, size);
      }
      if (edition === 'dev') { // its second page
        await page.locator('.fr-foot .fm-overlay-control--prominent').first().evaluate((el) => el.click());
        await page.locator('.fr-row[data-action] button').first().waitFor();
        await page.waitForTimeout(700);
        await look(page, `setup (${edition}), the apps`, size);
        for (let press = 0; press < 5 && !await page.locator('.fr-row[data-action] .fr-error').count(); press++) { // the next status read can take the first one back
          await page.locator('.fr-row[data-action] button').first().evaluate((el) => el.click());
          await page.locator('.fr-row[data-action] .fr-error').first().waitFor({ timeout: 4000 }).catch(() => {});
        }
        await page.waitForTimeout(700);
        await look(page, `setup (${edition}), an app that failed`, size);
      }
      await made.close();
    });
    // The first window at 100, 125 and 150 %: what it downloads, opened, is in sight whole; two rows of apps at 100 % only
    // (lower, a second row would take the room the downloads open into: each area scrolls by itself there).
    if (edition === 'alpha') for (const height of [705, 620, 567]) await attempt(`setup in a window of 1040 × ${height}`, 'desktop', async () => {
      const made = await context('desktop'), page = await made.newPage();
      await page.setViewportSize({ width: 1040, height });
      await page.goto(`${base}/?first-run`, { timeout: 60_000 });
      const summary = page.locator('.fr-quad .fr-install-summary > summary');
      await summary.waitFor();
      await page.waitForTimeout(700);
      const cut = (selector) => page.evaluate((what) => [...document.querySelectorAll(what)].filter((el) => {
        let { top, bottom } = el.getBoundingClientRect();
        for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflowY !== 'visible') { const box = up.getBoundingClientRect(); if (top < box.top - 1 || bottom > box.bottom + 1) return true; }
        return false;
      }).length, selector);
      const tiles = await page.locator('[data-area="apps"] .fr-tile').evaluateAll((all) => { const rows = [...new Set(all.map((el) => el.offsetTop))].sort((a, b) => a - b).slice(0, 2); all.forEach((el) => el.toggleAttribute('data-first-two', rows.includes(el.offsetTop))); return rows.length; });
      if (height === 705 && (tiles < 2 || await cut('[data-first-two]'))) { if (shots) await page.screenshot({ path: path.join(shots, `apps-${height}.png`) }); throw new Error('the second row of apps is cut'); }
      await summary.evaluate((el) => el.click());
      await page.waitForTimeout(400);
      if (await cut('.fr-quad .fr-receipt-line')) throw new Error('what it downloads opens out of sight');
      await made.close();
    });
    stop();
  }
}

const PARTS = { surfaces, settings, voice, setup, window: windows, orca };
if (shots) fs.mkdirSync(shots, { recursive: true });
const began = Date.now();
try {
  for (const [name, part] of Object.entries(PARTS)) if (!only || only === name) await part();
} finally { await browser.close(); stop(); }

const names = known();
const fresh = [...finds.values()].filter((f) => !(f.at in names[f.how]));
const stale = only || missed.length ? [] : ['now', 'longer'].flatMap((how) => Object.entries(names[how]).filter(([at]) => !finds.has(`${how} ${at}`)).map(([at]) => `${how}: ${at}`));
const tell = (f) => console.log(`${f.how === 'now' ? 'now   ' : `longer (${f.way})`}  ${said(f)}\n        ${[...f.seen].slice(0, 4).join('; ')}${f.seen.size > 4 ? `; and ${f.seen.size - 4} more` : ''}${f.shot ? `  ${f.shot}` : ''}`);
if (list) {
  [...finds.values()].sort((a, b) => (b.how === 'now') - (a.how === 'now')).forEach(tell);
  if (shots) fs.writeFileSync(path.join(shots, 'finds.json'), JSON.stringify([...finds.values()].map((f) => ({ ...f, seen: [...f.seen] })), null, 1));
} else {
  fresh.forEach(tell);
  for (const name of stale) console.log(`tools/squeeze-known.json: no longer squeezed, take it out: ${name}`);
}
const count = (how) => [...finds.values()].filter((f) => f.how === how).length;
console.log(`squeeze: ${screens} screens looked at in ${Math.round((Date.now() - began) / 1000)} s; ${count('now')} squeezed today, ${count('longer')} with longer text, ${fresh.length} of them new`);
for (const screen of missed) console.log(`did not open: ${screen}`);
if (!list && (fresh.length || stale.length || missed.length)) {
  if (fresh.length) console.log('A comment needs a line of its own, the full width of its row. tools/squeeze.mjs says what counts; --shots <dir> takes the pictures.');
  process.exit(1);
}
process.exit(0);
