// A stand-in for Fire's shells (apps/mac, apps/desktop) around a start, for test_opening.py: the real splash page
// (fire-splash/index.html, launch.js) over the real window, and the same questions in the same order. It asks
// /api/surface until it answers 200 and shows the engine's "progress: " lines meanwhile; loads the page; asks
// door-probe.js until it has painted, for as long as that shell waits; then lets the splash fade.
//
//   node opening_shell.mjs '{"port", "secret", "log", "shell": "mac"|"desktop", "browser": <storage state or null>, "stay": <ms>,
//                            "film": <folder or null>, "setUp": <what to click, see below> }'
//
// Prints "OPEN {…}" when the splash has gone, with what the window shows then, and "END {…}" after `stay`.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const SPLASH = fileURLToPath(new URL('../../../mac/Resources/fire-splash/', import.meta.url));
const ask = JSON.parse(process.argv[2]);
const origin = `http://127.0.0.1:${ask.port}`;
const PROBE = fs.readFileSync(path.join(SPLASH, 'door-probe.js'), 'utf8');
// What each shell allows: EngineHost.swift and ShellServices.swift, main.cjs.
const SHELL = { mac: { poll: 500, deadline: 120_000, probe: 150, paint: 12_000 },
  desktop: { poll: 450, deadline: 120_000, probe: 60, paint: 4_000 } }[ask.shell ?? 'mac'];
const read = (name) => fs.readFileSync(path.join(SPLASH, name), 'utf8');
const look = vm.runInNewContext(`${read('launch.js')};fireLaunch`)('', read('themes.json'), read('eight.json'), false);

const HOST = `<!doctype html><title>Fire</title><style>html,body{margin:0;height:100%;overflow:hidden}
iframe{position:fixed;inset:0;width:100%;height:100%;border:0}#splash{z-index:1}</style>
<iframe id="window" name="window"></iframe>
<iframe id="splash" name="splash" src="/fire-splash/index.html#${encodeURIComponent(JSON.stringify(look))}"></iframe>`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.ttf': 'font/ttf', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((request, response) => {
  const asked = new URL(request.url, 'http://x').pathname;
  if (asked === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end(HOST);
  const file = path.join(SPLASH, asked.replace('/fire-splash/', ''));
  if (!file.startsWith(SPLASH) || !fs.existsSync(file)) return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const browser = await launchBrowser(chromium);
const size = { width: 1280, height: 800 };
const context = await browser.newContext({ viewport: size, reducedMotion: 'no-preference',
  ...(ask.browser ? { storageState: ask.browser } : {}), ...(ask.film ? { deviceScaleFactor: 2 } : {}) });
await context.addCookies([{ name: 'fire_session', value: ask.secret, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict' }]);
const page = await context.newPage();
const problems = [];
page.on('pageerror', (error) => problems.push(String(error.message).slice(0, 200)));
const sent = [];
page.on('request', (request) => { if (request.method() !== 'GET') sent.push(new URL(request.url()).pathname); });
await page.goto(`http://127.0.0.1:${server.address().port}/`);
// A film of it, without sound: the frames as they were drawn and ffmpeg's list of how long each stood.
let film = null;
if (ask.film) {
  fs.mkdirSync(ask.film, { recursive: true });
  film = { cast: await context.newCDPSession(page), frames: [] };
  film.cast.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const name = `${String(film.frames.length).padStart(5, '0')}.jpg`;
    fs.writeFileSync(path.join(ask.film, name), Buffer.from(data, 'base64'));
    film.frames.push([name, metadata.timestamp]);
    film.cast.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await film.cast.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 2560, maxHeight: 1600 });
}
const splash = page.frame('splash'), fire = () => page.frame('window');

/** What the person sees in the window (under the splash, or after it). */
const shows = () => fire().evaluate(() => {
  const words = (node) => (node?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const boxes = [...document.querySelectorAll('textarea')].filter((box) => box.offsetParent);
  return { text: words(document.body).slice(0, 4000),
    tabs: [...document.querySelectorAll('[role=tab]')].map(words).filter(Boolean),
    box: boxes.map((box) => !box.disabled && !box.readOnly),
    focus: document.activeElement?.tagName ?? null };
});

const at = {}, lines = [];
const began = Date.now();
const since = () => (Date.now() - (at.up ?? began)) / 1000;
/** The engine's lines for the splash, read from its log as the Mac does. */
const tell = async () => {
  const all = fs.existsSync(ask.log) ? [...fs.readFileSync(ask.log, 'utf8').matchAll(/^progress: (.*)$/gm)].map((line) => line[1]) : [];
  if (all.length === lines.length) return;
  lines.splice(0, lines.length, ...all);
  await splash.evaluate((line) => window.FireSplash.progress(line), all.at(-1));
};
await splash.waitForFunction(() => window.FireSplash);
await splash.evaluate(() => window.FireSplash.progress('Starting…'));
const picture = () => splash.evaluate(() => document.getElementById('words').textContent);
const first = await picture();
for (;;) {
  await tell();
  const status = await fetch(`${origin}/api/surface`, { headers: { Cookie: `fire_session=${ask.secret}` }, signal: AbortSignal.timeout(2000) })
    .then(async (answer) => (answer.ok && (await answer.json()).origins.fire !== origin ? 0 : answer.status), () => 0);
  if (status) at.up ??= Date.now();
  if (status === 200) break;
  if (Date.now() - began > SHELL.deadline) { console.log(`OPEN ${JSON.stringify({ failed: 'Fire did not become ready' })}`); process.exit(1); }
  await sleep(SHELL.poll);
}
await tell();
const answered = since();
await page.evaluate((url) => new Promise((done) => { const frame = document.getElementById('window'); frame.onload = done; frame.src = url; }), `${origin}/`);
const loaded = since();
let painted = false;
for (const end = Date.now() + SHELL.paint; Date.now() < end;) {
  painted = await fire().evaluate(PROBE).catch(() => false) === true;
  if (painted) break;
  await sleep(SHELL.probe);
}
const seen = { answered, loaded, painted: painted ? since() : null, window: await shows(), samePicture: first === await picture(), lines: [...lines] };
// What is drawn under the splash as it fades: the half-empty window a person would have seen.
await splash.evaluate(() => new Promise((done) => window.FireSplash.dismiss(done)));
await page.evaluate(() => document.getElementById('splash').remove());
seen.gone = since();
seen.after = await shows();
console.log(`OPEN ${JSON.stringify(seen)}`);

for (const step of ask.setUp ?? []) {  // the first launch: what the person opens, for the next ones to find
  if (step.rail) await fire().locator(`.fm-rail [data-home="${step.rail}"]`).first().click();
  if (step.chat) await fire().getByText(step.chat).first().click();
  if (step.words) await fire().getByText(step.words).first().waitFor({ timeout: 15_000 });
}
if (ask.setUp) {
  await sleep(1500);
  await fire().evaluate(() => window.dispatchEvent(new Event('blur')));
  await sleep(1500);
  await context.storageState({ path: ask.keep });
}

// Afterwards: the questions a shell would ask, for as long as the test stays. The splash has no reason to come back.
const held = [];
for (const end = Date.now() + (ask.stay ?? 0); Date.now() < end; await sleep(250)) {
  const answer = await fetch(`${origin}/api/surface`, { headers: { Cookie: `fire_session=${ask.secret}` } }).then((r) => r.status, () => 0);
  const probe = await fire().evaluate(PROBE).catch(() => null);
  if (answer === 503 || probe === false) held.push(since());
}
console.log(`END ${JSON.stringify({ held, window: await shows(), problems, sent: [...new Set(sent)] })}`);
if (film) {
  await film.cast.send('Page.stopScreencast');
  const ends = [...film.frames.slice(1).map(([, time]) => time), Date.now() / 1000];
  fs.writeFileSync(path.join(ask.film, 'frames.txt'),
    film.frames.map(([name, time], at) => `file '${name}'\nduration ${Math.max(0.001, ends[at] - time).toFixed(3)}\n`).join('') + `file '${film.frames.at(-1)[0]}'\n`);  // named twice: ffmpeg drops the last one's time
}
await context.close();
await browser.close();
server.close();
