// Records what Fire's engine answers its own page about the story in story.json, for the demo in Fire for iPhone and iPad:
//     node apps/ios/demo/record.mjs            (Fire's page is built: npm run build; the .venv is there: setup.sh)
// It starts demo_engine.py in a scratch folder, opens the page in a headless WebKit at a phone's and an iPad's width, opens
// every app and each page of Settings, asks for what each chat can be asked, and writes answers.json beside it. demo.js plays
// it back. The chats themselves, step by step, come from demo_engine.py --chats. Another story is another story.json.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright-core';
import { launchBrowser } from '../../../tools/test-browser.mjs';

/** A port nobody has, so what is recorded is never another Fire. */
const freePort = () => new Promise((then) => { const one = createServer().listen(0, '127.0.0.1', () => { const { port: free } = one.address(); one.close(() => then(free)); }); });
const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const story = JSON.parse(readFileSync(here('story.json'), 'utf8'));
const python = here('../../../.venv/bin/python'), port = await freePort(), base = `http://127.0.0.1:${port}`;
const chats = JSON.parse(execFileSync(python, [here('demo_engine.py'), '--chats'], { encoding: 'utf8', maxBuffer: 1 << 28 }));
const OPENED = 1_800_000_000_000;  // demo_engine.py's moment: every time in answers.json counts from it
const id = (name, app = 'orca') => chats.find((one) => one.id === name && one.app === app).sessionId;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'fire-demo-')));
// The window as a person leaves it: Orca's chats, the story's one open, and on a wide window its panes beside it. Each other
// app has its first chat open.
const leaf = (chat) => ({ type: 'leaf', groupId: chat });
const split = (direction, first, second) => ({ type: 'split', direction, first, second, ratio: 0.5 });
const layout = (panes, node) => JSON.stringify({ groups: Object.fromEntries(panes.map((chat) =>
  [chat, { id: chat, activeTabId: chat, tabOrder: [chat], recentTabIds: [chat] }])), layout: node, focusedGroupId: panes[0] });
const [top, ...rest] = story.panes.map((name) => id(name)), site = `r1::${scratch}/work/fire`;
const panes = { 'fire.split-layout.workspace': site, [`fire.split-layout.ws:${site}`]: layout([top, ...rest],
  split('vertical', leaf(top), split('vertical', split('horizontal', leaf(rest[0]), leaf(rest[1])), split('horizontal', leaf(rest[2]), leaf(rest[3]))))) };
const stored = { 'fire.home': 'orca', 'fire.last-chat.orca': top, 'fire.met-apps': JSON.stringify(['orca', ...story.apps.map((app) => app.id)]) };
for (const app of story.apps) {
  const chat = chats.find((one) => one.app === app.id).sessionId;
  stored[`fire.last-chat.${app.id}`] = chat;
  panes[`fire.split-layout.${app.id}`] = layout([chat], leaf(chat));
}
Object.assign(stored, panes);

const engine = spawn(python, [here('demo_engine.py'), '--engine', scratch, String(port)], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PYTHONWARNINGS: 'ignore' } });
const http = {}, sockets = {}, began = Date.now();
/** Nothing of the machine that recorded it: its folder is /Demo, its port is nowhere, and a time counts from the demo's opening. */
const place = (text) => text.replaceAll(scratch.replace('/private', ''), '\u0000').replaceAll('/private\u0000', '\u0000').replaceAll('\u0000/work', '/Demo').replaceAll('\u0000', '/Demo');
const clean = (text) => JSON.parse(place(text),
  (key, value) => (typeof value === 'number' && Math.abs(value - began) < 40 * 864e5 ? value - began + OPENED : value));
const keep = (method, url, body, status, text) => {
  const by = /^\/api\/(world|workspaces\/)/.test(url.pathname) ? decodeURIComponent(url.search) : '';
  const command = body?.operation ? ` ${body.operation} ${body.action ?? ''}` : '';
  http[place(`${method} ${decodeURIComponent(url.pathname)}${by}${command}`)] = { status, body: clean(text) };
};
let browser;
try {
  for (let n = 0; ; n += 1) {  // every app is there
    const seen = await fetch(`${base}/api/companion-projection`).then((one) => one.json(), () => null);
    if (Object.keys(seen?.trees ?? {}).length === story.apps.length + 1) break;
    if (n > 120) throw new Error('The engine did not come up');
    await new Promise((then) => { setTimeout(then, 500); });
  }
  browser = await launchBrowser(webkit);
  for (const [width, height] of [[402, 800], [1180, 800]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await context.addInitScript((keys) => { if (!localStorage.getItem('fire.home')) for (const key in keys) localStorage.setItem(key, keys[key]); }, stored);
    const page = await context.newPage();
    const kept = { ok: true, mac: false, keeps: false, stamp: 'demo', keys: panes };
    await page.route('**/api/panes/layout*', (route) => route.fulfill({ json: kept }));
    page.on('response', async (response) => {
      const url = new URL(response.url());
      if (!url.pathname.startsWith('/api/') || !(response.headers()['content-type'] ?? '').includes('json')) return;
      const text = await response.text().catch(() => ''), request = response.request();
      if (text) keep(request.method(), url, url.pathname === '/api/commands' && request.postDataJSON(), response.status(), text);
    });
    page.on('websocket', (socket) => {
      const path = new URL(socket.url()).pathname, streams = {};
      if (path === '/api/streams') {
        socket.on('framesent', ({ payload }) => { const said = JSON.parse(payload); if (said.op === 'open') streams[said.id] = new URL(said.url, base).pathname; });
        socket.on('framereceived', ({ payload }) => {
          const said = JSON.parse(payload), name = streams[said.id];
          if (name === '/api/lease' && said.type === 'message') (sockets[path] ??= {})[name] = [{ type: said.type, data: said.data }];
        });
      } else socket.on('framereceived', ({ payload }) => {
        const said = clean(payload);
        if (said.topic !== 'models' && !sockets[path]) sockets[path] = [said];  // models: this machine's memory
      });
    });
    await page.goto(base);
    await page.waitForTimeout(9000);
    const press = (selector, index = 0) => page.evaluate(([one, at]) => {
      const all = [...document.querySelectorAll(one)];
      (all.filter((part) => part.offsetParent)[at] ?? all[at])?.click();
    }, [selector, index]).then(() => page.waitForTimeout(1200));
    // Each other app once.
    for (const app of story.apps) {
      await page.evaluate((home) => { localStorage.setItem('fire.home', home); }, app.id);
      await page.reload();
      await page.waitForTimeout(4000);
    }
    await page.evaluate(() => { localStorage.setItem('fire.home', 'orca'); });
    await page.reload();
    await page.waitForTimeout(4000);
    // Each page of Settings.
    await press('.fm-icon[aria-label="Settings"]');
    const pages = '.fm-settings-page-links .fm-picker-trigger[aria-label="Page"]';
    await press(pages);
    const count = await page.locator('.fm-overlay-item').count();
    for (let index = 0; index < count; index += 1) {
      if (index) await press(pages);
      await press('.fm-overlay-item', index);
    }
    await context.close();
  }
  // What each chat can be asked, and what a new one can be started with.
  const ask = async (path) => {
    const response = await fetch(base + path);
    // A question this app doesn't know has no answer to keep: the demo says the same (demo.js, `no`).
    if (response.headers.get('content-type')?.includes('json')) keep('GET', new URL(base + path), null, response.status, await response.text());
      };
  for (const { sessionId } of chats) for (const what of ['options', 'where', 'speech', 'handoff-status', 'agent-pick', 'recovery-options']) await ask(`/api/chats/${encodeURIComponent(sessionId)}/${what}`);
  const projection = JSON.parse(await (await fetch(`${base}/api/companion-projection`)).text());
  for (const tree of Object.values(projection.trees)) for (const project of tree.projects) for (const { id: worktree } of project.workspaces) {
    const at = `worktree=${encodeURIComponent(worktree)}`;
    const raw = await (await fetch(`${base}/api/workspaces/agents?${at}`)).json();
    await ask(`/api/workspaces/agents?${at}`);
    for (const agent of raw.agents ?? []) await ask(`/api/workspaces/models?${at}&agent=${encodeURIComponent(agent)}`);
  }
  // An app names its project after the folder: in every app's list it is the story's.
  for (const tree of Object.values(projection.trees)) for (const project of tree.projects) project.name = story.project;
  // orcaLive: a question in one of Orca's chats comes on its live stream (demo.js, `journals`).
  sockets['/api/companion-projection'] = [clean(JSON.stringify({ ...projection, options: {}, optionFields: {}, orcaLive: true }))];
} finally {
  await browser?.close();
  engine.kill('SIGTERM');
  await new Promise((then) => { engine.on('exit', then); setTimeout(then, 10_000); });
  rmSync(scratch, { recursive: true, force: true });
}

// What a computer says about itself, and what only an agent reads, is not part of the demo.
const GB = 1024 ** 3, models = http['GET /api/models']?.body, setup = http['GET /api/first-run']?.body;
if (models) Object.assign(models, { machine: { totalBytes: 16 * GB, usedBytes: 6 * GB, freePercent: 62, pressure: 'low' }, sources: [], models: [], unloaded: [] });
if (setup?.mac) setup.mac = { chip: '', memoryGb: 16, languages: ['en-US'] };
const said = (path) => http[`GET ${path}`]?.body ?? {};
Object.assign(said('/api/settings/updates'), { apps: [] });
Object.assign(said('/api/settings/updates/latest'), { versions: {} });
Object.assign(said('/api/phone'), { hosts: [], fp: '', name: '' });
delete said('/api/homes').setup;
delete said('/api/homes').downloads;
for (const key in http) {
  if (http[key].body?.unavailable) http[key].body.unavailable = [];
  // The demo's own engine answers these (demo.js).
  if (/^GET \/api\/(commands|companion-projection|chats|tree)$|\/(outline|watch)$|^GET \/api\/sessions\/|^POST \/api\/(chats|turn|lease)/.test(key)) delete http[key];
}
for (const { sessionId } of chats) http[`GET /api/chats/${sessionId}/options`].body.acceptsImages = true;
// Every chat speaks with the voice its sounds are made with (voice.json); there is no other to choose here.
const voice = JSON.parse(readFileSync(here('voice/voice.json'), 'utf8'));
for (const { sessionId } of chats) {
  const body = http[`GET /api/chats/${sessionId}/speech`].body;
  Object.assign(body, { voice: voice.voice.id, fallback: voice.voice.id, voices: [voice.voice], waiting: null, default: { ...body.default, voice: voice.voice.id } });
}
sockets['/api/surface/socket'] = sockets['/api/surface/socket']?.slice(0, 1) ?? [];
const answers = { opened: OPENED, stored: JSON.parse(place(JSON.stringify(stored))), http, sockets, chats, typed: story.typed, speech: voice.said };
const text = JSON.stringify(answers, null, 1);
const private_ = text.match(/127\.0\.0\.1|localhost|\/Users\/[^"\\]*|\/private\/[^"\\]*|\/var\/folders[^"\\]*|[Ff]ixture[^"\\]*/g);
writeFileSync(here('answers.json'), `${text}\n`);
console.log(Object.keys(http).filter((key) => !/\/api\/chats\//.test(key)).join('\n'), `\n${(text.length / 1024).toFixed(0)} KB`);
if (private_) { console.error('Left from the machine that recorded it:', [...new Set(private_)]); process.exitCode = 1; }
