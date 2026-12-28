// Records what Fire's engine answers its own page about the made-up chats (demo_home.py, words.json), for the demo in
// Fire for iPhone: node record.mjs <engine url>. Writes answers.json beside it. demo.js plays it back.
import { readFileSync, writeFileSync } from 'node:fs';
import { webkit } from 'playwright-core';
import { launchBrowser } from '../../../tools/test-browser.mjs';

// The window as a person leaves it: the first chat open.
const stored = { 'fire.home': 'demo', 'fire.last-chat.demo': 'demo~demo', 'fire.met-apps': '["demo"]' };
const layout = { ok: true, mac: false, keeps: false, stamp: 'demo', keys: { 'fire.split-layout.demo': JSON.stringify({
  groups: { demo: { id: 'demo', activeTabId: 'demo~demo', tabOrder: ['demo~demo'], recentTabIds: ['demo~demo'] } },
  layout: { type: 'leaf', groupId: 'demo' }, focusedGroupId: 'demo' }) } };
const words = JSON.parse(readFileSync(new URL('words.json', import.meta.url), 'utf8'));
const base = process.argv[2], http = {}, sockets = {};
const folder = process.argv[3];  // the scratch folder, said as /Demo
const clean = (text) => JSON.parse(text.replaceAll(`/private${folder}`, '/Demo').replaceAll(folder, '/Demo').replaceAll('Fixture small', 'Demo').replaceAll('Fixture', 'Demo').replaceAll('fixture', 'demo')
  .replace(/Orca isn't on this computer[^"\\]*/g, 'This is a demo.'));
const browser = await launchBrowser(webkit);
for (const [width, height] of [[402, 800], [1180, 800]]) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await context.addInitScript((keys) => { for (const key in keys) localStorage.setItem(key, keys[key]); }, { ...stored, ...layout.keys });
  const page = await context.newPage();
  await page.route('**/api/panes/layout*', (route) => route.fulfill({ json: layout }));
  page.on('response', async (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/') || !(response.headers()['content-type'] ?? '').includes('json')) return;
    const text = await response.text().catch(() => '');
    // These answer by what is asked for (demo.js, `asked`).
    const body = url.pathname === '/api/commands' && response.request().postDataJSON();
    if (text) http[`${response.request().method()} ${url.pathname}${url.pathname === '/api/world' ? url.search : body ? ` ${body.operation} ${body.action ?? ''}` : ''}`] = { status: response.status(), body: clean(text) };
  });
  page.on('websocket', (socket) => {
    const path = new URL(socket.url()).pathname, streams = {};
    if (path === '/api/streams') {
      socket.on('framesent', ({ payload }) => { const said = JSON.parse(payload); if (said.op === 'open') streams[said.id] = new URL(said.url, base).pathname; });
      socket.on('framereceived', ({ payload }) => {
        const said = clean(payload), name = streams[said.id];
        if (name && said.type === 'message') (sockets[path] ??= {})[name] = [...((sockets[path][name] ?? []).filter((one) => one.data !== said.data)), { type: said.type, data: said.data }];
      });
    } else socket.on('framereceived', ({ payload }) => {
      const said = clean(payload);
      if (said.topic === 'models') return;  // this machine's memory
      (sockets[path] ??= []).push(said);
    });
  });
  await page.goto(base);
  await page.waitForTimeout(9000);
  // Each other chat once, and each page of Settings.
  const press = (selector, index = 0) => page.evaluate(([selector, index]) => {
    const all = [...document.querySelectorAll(selector)];
    (all.filter((one) => one.offsetParent)[index] ?? all[index])?.click();
  }, [selector, index]).then(() => page.waitForTimeout(1200));
  const rows = await page.evaluate(() => [...document.querySelectorAll('.fm-row')].map((one) => one.textContent));
  for (const { title } of [...words.chats].reverse()) await press('.fm-row', rows.findIndex((row) => row.includes(title)));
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
await browser.close();
// Nothing of the machine that recorded it.
const GB = 1024 ** 3, models = http['GET /api/models']?.body, setup = http['GET /api/first-run']?.body;
if (models) Object.assign(models, { machine: { totalBytes: 16 * GB, usedBytes: 6 * GB, freePercent: 62, pressure: 'low' }, sources: [], models: [], unloaded: [] });
if (setup?.mac) setup.mac = { chip: '', memoryGb: 16, languages: ['en-US'] };
const said = (path) => http[`GET ${path}`]?.body ?? {};
Object.assign(said('/api/settings/updates'), { apps: [] });
Object.assign(said('/api/settings/updates/latest'), { versions: {} });
Object.assign(said('/api/phone'), { hosts: [], fp: '', name: '' });
Object.assign(said('/api/tree'), { reason: null });
for (const key in http) if (http[key].body?.unavailable) http[key].body.unavailable = [];
delete http['GET /api/commands'];  // what an agent may do with the window: long, and there is no agent
const events = sockets['/api/streams']['/api/events'];
sockets['/api/streams']['/api/events'] = events.filter((one) => JSON.parse(one.data).chat?.sessionId === 'demo~demo' || JSON.parse(one.data).sessionId === 'demo~demo').slice(-3);
for (const path of ['/ws/view-changes', '/api/surface/socket', '/api/notifications/socket', '/api/companion-projection']) sockets[path] = sockets[path]?.slice(0, 1) ?? [];
for (const stream of Object.keys(sockets['/api/streams'])) if (stream !== '/api/events') sockets['/api/streams'][stream] = sockets['/api/streams'][stream].slice(-1);
writeFileSync(new URL('answers.json', import.meta.url), JSON.stringify({ stored: { ...stored, ...layout.keys }, answers: words.answers, http, sockets }, null, 1) + '\n');
console.log(Object.keys(http).join('\n'), Object.entries(sockets).map(([k, v]) => `\n${k} ${Array.isArray(v) ? v.length : JSON.stringify(Object.fromEntries(Object.entries(v).map(([a, b]) => [a, b.length])))}`).join(''));
