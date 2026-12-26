// A terminal tab survives Orca restarting (inventory row 51), as Orca's own window does: its terminal daemon keeps the
// shell, and the pane attaches again with its output and the same shell (test_terminal_restart.py restarts the world's
// orcad, never the daemon).
//   node terminal_restart_e2e.mjs <engine base> <sync folder>
// The sync folder is how this page and the test take turns: this writes `restart`, the test writes `restarted`.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const playwright = require('playwright-core');
const { launchBrowser } = await import(new URL('../../../../tools/test-browser.mjs', import.meta.url));

const [base, sync] = process.argv.slice(2);
if (!base || !sync) throw new Error('usage: terminal_restart_e2e.mjs <engine base> <sync folder>');
mkdirSync(sync, { recursive: true });

const results = [];
const t0 = Date.now();
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${((Date.now() - t0) / 1000).toFixed(1)}s] ${name}${detail ? ` — ${detail}` : ''}`);
};
const post = async (path, body) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify(body) })).json();
const command = (action, target, args = {}) => post('/api/commands', { operation: 'invoke', action, target, arguments: args });
const surface = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });

const tree = await (await fetch(`${base}/api/tree`)).json();
const workspace = tree.projects.flatMap((project) => project.workspaces).find((row) => !row.unregistered);
if (!workspace) throw new Error('the world has no workspace');
if (!workspace.chats.length) await post('/api/workspaces/start', { worktree: workspace.id, agent: 'codex', prompt: 'Restart' });

const engineName = process.env.TERMINAL_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const browser = await launchBrowser(playwright[engineName], { headless: true, ...(engineName === 'chromium' ? { args: ['--disable-audio-output'] } : {}) });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.addInitScript(() => {
  if (!sessionStorage.getItem('restart-e2e')) {
    sessionStorage.setItem('restart-e2e', '1');
    localStorage.setItem('fire.panel-open', 'open');
    localStorage.setItem('fire.home', 'orca');
    localStorage.setItem('fire.terminal.device', JSON.stringify({ gpu: 'off' }));
    localStorage.setItem('fire.terminal.preferences', JSON.stringify({ gpu: 'off' }));
  }
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => { if (engineName === 'chromium' || !/access control checks/.test(e.message)) errors.push(e.message); });
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.fm-main', { timeout: 30000 });
await page.waitForFunction(() => !!document.querySelector('[data-tab-group-id]'), null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1500);

const grid = '.fm-terminal-emulator[data-active] .fm-terminal-grid';
const state = () => page.evaluate((sel) => document.querySelector(sel)?.getAttribute('data-terminal-state') ?? null, grid);
const screen = () => page.evaluate(() => {
  const rows = document.querySelector('.fm-terminal-emulator[data-active] .xterm-rows');
  return rows ? [...rows.children].map((row) => row.textContent.replace(/ /g, ' ')).join('\n') : '';
});
const until = async (ok, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return true; await page.waitForTimeout(200); } return false; };

await surface('panes.arrange', { chats: 'all', shape: 'columns' });
await page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length >= 1, null, { timeout: 20000 }).catch(() => {});
await page.locator('.fm-main').click({ position: { x: 600, y: 300 } });
await surface('panes.focus', { pane: 1 });
await page.waitForTimeout(400);
await page.keyboard.press('Meta+t');
const opened = await until(async () => (await state()) === 'ready', 30000);
check('a terminal tab opens', opened, String(await state()));
const tab = await page.evaluate(() => document.querySelector('[data-tab-id^="terminal:"]')?.getAttribute('data-tab-id') ?? null);
await page.locator(grid).click();
await page.keyboard.type('R51=kept; echo marker-$((50+1))', { delay: 5 });
await page.keyboard.press('Enter');
check('the marker shows', await until(async () => /marker-51\n/.test(await screen() + '\n'), 10000));

// Every state the tab passes through from here on, so the check below sees it go down and come back.
await page.evaluate((sel) => {
  const node = document.querySelector(sel);
  const seen = window.__restartStates = [node?.getAttribute('data-terminal-state') ?? null];
  if (node) new MutationObserver(() => seen.push(node.getAttribute('data-terminal-state')))
    .observe(node, { attributes: true, attributeFilter: ['data-terminal-state'] });
}, grid);
const seen = () => page.evaluate(() => window.__restartStates ?? []);

// Orca restarts (the test restarts the world's orcad only), then the page is asked again.
writeFileSync(`${sync}/restart`, '1');
const restarted = await until(async () => existsSync(`${sync}/restarted`), 120000);
check('Orca restarted', restarted);
const dropped = await until(async () => (await seen()).some((value) => value !== 'ready'), 60000);
check('the tab notices Orca went away', dropped, JSON.stringify(await seen()));
const back = await until(async () => { const all = await seen(); const down = all.findIndex((value) => value !== 'ready');
  return down >= 0 && all.slice(down).includes('ready') && (await state()) === 'ready'; }, 90000);
check('the tab attaches again on its own, as Orca’s pane does', back, JSON.stringify(await seen()));
check('it never asks the user to press Reconnect', !(await seen()).includes('unavailable'), JSON.stringify(await seen()));
const handle = tab?.split(':').slice(2).join(':');
const listed = await command('terminals.list', { home: 'orca', kind: 'workspace', id: workspace.id }, { includePreview: false });
check('Orca still lists the same terminal', (listed?.result?.view?.terminals ?? []).some((row) => row.handle === handle),
  JSON.stringify(listed?.message ?? null));
check('its output is still on the screen', /marker-51/.test(await screen()));
await page.locator(grid).click().catch(() => {});
await page.keyboard.type('echo still-$R51', { delay: 5 });
await page.keyboard.press('Enter');
check('typing reaches the same shell', await until(async () => /still-kept/.test(await screen()), 10000), (await screen()).slice(-300));
check('no page error', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();
const failed = results.filter((row) => !row.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
