// Terminals as tabs in Fire's panes, on a scratch Orca's real terminals (test_terminal_tabs.py brings the
// world up; any scratch world's engine will do by hand):
//   node terminal_tabs_e2e.mjs <engine base> <shots folder>
// Checks, with three chats laid out side by side:
//   - ⌘T opens a terminal as a tab in the focused pane: still three panes, the same sizes, the rail's section unchanged
//     (never Search), the voice still on the pane's chat; a command typed reaches the shell and its answer shows;
//   - the "+" menu opens with Orca's create row (New Terminal, its shortcut in the tooltip), a line, then the agents; its
//     New Terminal opens a terminal in that pane;
//   - Search's New Terminal Tab opens one in the focused pane and Search closes: the rail is back to what it was;
//   - full-screen programs (vim, top, less) take the alternate screen and give it back; colours reach the screen;
//   - Ctrl-A, Ctrl-R and Esc reach the shell and vim with "Terminal first";
//   - a resize reaches the shell (stty size), scrollback keeps 3000 lines, a paste goes in;
//   - a tab dragged to a pane's edge splits beside it, as a chat's does;
//   - ✕ on a terminal running a command asks Orca's question first; Cancel keeps it, Stop and close closes it in Orca and
//     the pane shows the tab before; an idle terminal closes at once; `exit` closes its tab;
//   - a reload keeps the terminal tab and attaches it again;
//   - a terminal's bell rings through Fire's notification settings (a tone, counted, never heard: the browser is muted);
//   - no page error.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const playwright = require('playwright-core');
const { launchBrowser } = await import(new URL('../../../../tools/test-browser.mjs', import.meta.url));

const base = process.argv[2];
const out = process.argv[3];
if (!base || !out) throw new Error('usage: terminal_tabs_e2e.mjs <engine base> <shots folder>');
mkdirSync(out, { recursive: true });

const results = [];
const t0 = Date.now();
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${((Date.now() - t0) / 1000).toFixed(1)}s] ${name}${detail ? ` — ${detail}` : ''}`);
};
const post = async (path, body) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify(body) })).json();
const surface = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });
const command = (action, target, args = {}) => post('/api/commands', { operation: 'invoke', action, target, arguments: args });

// Three chats in the world's workspace (made once; a rerun reuses them).
const tree = await (await fetch(`${base}/api/tree`)).json();
const workspace = tree.projects.flatMap((project) => project.workspaces).find((row) => !row.unregistered);
if (!workspace) throw new Error('the world has no workspace');
for (let i = workspace.chats.length; i < 3; i += 1) {
  const started = await post('/api/workspaces/start', { worktree: workspace.id, agent: 'codex', prompt: `Pane ${i + 1}` });
  check(`chat ${i + 1} started`, started.ok, JSON.stringify(started).slice(0, 160));
}
// Notifications: a terminal's bell is on, through a tone (counted in the page, never heard).
await post('/api/notifications', { enabled: true, terminalBell: true, sound: true, system: false, voice: false,
  preset: 'beep', volume: 50, suppressInView: false, suppressFocused: false });

// TERMINAL_BROWSER=webkit: the Mac shell's engine (WKWebView). WebKit has no clipboard permissions to grant, and its
// headless build has no touch: the clipboard and the iPad pass run in Chromium only.
const engineName = process.env.TERMINAL_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const chromium = engineName === 'chromium';
const browser = await launchBrowser(playwright[engineName], chromium ? { headless: true, args: ['--disable-audio-output'] } : { headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(chromium ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}) });
await context.addInitScript(() => {
  if (!sessionStorage.getItem('terminal-e2e')) {
    sessionStorage.setItem('terminal-e2e', '1');
    localStorage.setItem('fire.panel-open', 'open');
    localStorage.setItem('fire.home', 'orca');
    // the DOM renderer, so the test reads the screen as text
    localStorage.setItem('fire.terminal.device', JSON.stringify({ gpu: 'off' }));
    localStorage.setItem('fire.terminal.preferences', JSON.stringify({ gpu: 'off' }));
  }
  // count tones instead of playing them
  window.__tones = 0;
  const Real = window.AudioContext;
  window.AudioContext = class extends Real { createOscillator() { window.__tones += 1; return super.createOscillator(); } };
});
const page = await context.newPage();
const errors = [];
// WebKit reports a fetch a reload cuts short as "… access control checks"; that is not the terminal's.
page.on('pageerror', (e) => { if (chromium || !/access control checks/.test(e.message)) errors.push(e.message); });
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.fm-main', { timeout: 30000 });
await page.waitForFunction(() => !!document.querySelector('.fm-row[data-session-id]'), null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1500);

const shot = (name) => page.screenshot({ path: `${out}/${name}.png` });
const panes = () => page.evaluate(() => [...document.querySelectorAll('[data-tab-group-id]')].map((el) => {
  const r = el.getBoundingClientRect();
  return { id: el.getAttribute('data-tab-group-id'), x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height),
    terminal: !!el.querySelector('[data-fire-terminal]') };
}));
/** The rail's section shown in the panel (Search…), or '' for the workspace tree. */
const railSection = () => page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Fire"] button[aria-pressed="true"]')]
  .filter((b) => b.getAttribute('aria-label') !== 'Hide panel' && !b.classList.contains('fm-icon--home'))
  .map((b) => b.getAttribute('aria-label')).join(','));
/** The section the panel shows, by its id, whether or not it has a button on the rail. */
const panelSection = async () => (await surface('view.read')).result?.window?.sections?.panel;
const jumpTo = () => page.evaluate(() => [...document.querySelectorAll('h1,h2,h3,[role="heading"]')].some((el) => /Jump to/.test(el.textContent ?? '')));
const screenText = (pane) => page.evaluate((id) => {
  const scope = id ? document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"]`) : document;
  const rows = scope?.querySelector('.fm-terminal-emulator[data-active] .xterm-rows');
  return rows ? [...rows.children].map((row) => row.textContent.replace(/ /g, ' ')).join('\n') : '';
}, pane ?? null);
const waitText = async (pane, pattern, timeout = 15000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const text = await screenText(pane);
    if (pattern.test(text)) return text;
    await page.waitForTimeout(150);
  }
  return screenText(pane);
};
const terminalIn = (pane) => page.locator(`[data-tab-group-id="${pane}"] .fm-terminal-emulator[data-active] .xterm-screen`);
const typeIn = async (pane, text) => {
  await terminalIn(pane).click();
  await page.keyboard.type(text, { delay: 5 });
};
const run = async (pane, line) => { await typeIn(pane, line); await page.keyboard.press('Enter'); };
/** A terminal takes keys once its app says it is ready (before, xterm drops them). */
const ready = (pane) => page.waitForFunction((id) => document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] .fm-terminal-emulator[data-active] .fm-terminal-grid`)
  ?.getAttribute('data-terminal-state') === 'ready', pane, { timeout: 20000 }).catch(() => {});
const terminalTabs = () => page.evaluate(() => [...document.querySelectorAll('[data-tab-id^="terminal:"]')].map((el) => el.getAttribute('data-tab-id')));

// ── three panes side by side ───────────────────────────────────────────────────────────
const arranged = await surface('panes.arrange', { chats: 'all', shape: 'columns' });
check('three chats laid out side by side', arranged.ok, arranged.message ?? '');
await page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 3, null, { timeout: 20000 });
const before = await panes();
await surface('panes.focus', { pane: 2 });
await page.waitForTimeout(800);
const railBefore = await railSection();
const voiceBefore = (await surface('view.read')).result?.voiceAndTyping?.chatId ?? null;
await shot('01-three-panes');

// ── ⌘T in the focused pane ──────────────────────────────────────────────────────────────
await page.locator('.fm-main').click({ position: { x: 600, y: 300 } });
await surface('panes.focus', { pane: 2 });
await page.waitForTimeout(400);
await page.keyboard.press('Meta+t');
await page.waitForFunction(() => document.querySelectorAll('[data-fire-terminal]').length === 1, null, { timeout: 20000 }).catch(() => {});
const afterT = await panes();
check('⌘T: a terminal tab opens', (await terminalTabs()).length === 1, JSON.stringify(await terminalTabs()));
check('⌘T: still three panes, the same sizes', afterT.length === 3 && afterT.every((p, i) => p.w === before[i].w && p.x === before[i].x),
  JSON.stringify(afterT));
check('⌘T: the terminal is in the focused (second) pane', afterT[1]?.terminal && !afterT[0].terminal && !afterT[2].terminal);
check('⌘T: the rail section is unchanged, no Jump to', (await railSection()) === railBefore && !(await jumpTo()), `${railBefore} → ${await railSection()}`);
const voiceAfter = (await surface('view.read')).result?.voiceAndTyping?.chatId ?? null;
check('⌘T: the voice stays on the pane’s chat', voiceAfter === voiceBefore, `${voiceBefore} → ${voiceAfter}`);
const second = afterT[1].id;
await ready(second);
await run(second, 'echo fire-$((6*7))');
check('a typed command reaches the shell', /fire-42/.test(await waitText(second, /fire-42/)));
await shot('02-cmd-t-terminal-in-focused-pane');

// ── ⌘⇧J, Switch between Chat UI and terminal: one session, two views, as Orca's ─────────────
// From the terminal the pane's chat comes back. From a chat only its own terminal would: Orca runs a chat without one,
// so the workspace's other terminals stay where they are and Fire says so.
const frontOf = (pane) => page.evaluate((id) => document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"]`)
  ?.querySelector('[role="tab"][aria-selected="true"]')?.closest('[data-tab-id]')?.getAttribute('data-tab-id') ?? null, pane);
const terminalTab = await frontOf(second);
await terminalIn(second).click();
await page.keyboard.press('Meta+Shift+J');
await page.waitForFunction((id) => !document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] [data-fire-terminal]`), second, { timeout: 5000 }).catch(() => {});
const chatTab = await frontOf(second);
check('⌘⇧J in the terminal: the pane’s chat shows, in the same pane', !!chatTab && !chatTab.startsWith('terminal:')
  && !(await panes())[1].terminal && (await panes()).length === 3, `${terminalTab} → ${chatTab}`);
await shot('02a-toggle-terminal-to-chat');
await page.locator(`[data-tab-group-id="${second}"]`).click({ position: { x: 40, y: 160 } });
await page.keyboard.press('Meta+Shift+J');
await page.waitForTimeout(600);
check('⌘⇧J on a chat: no other terminal is brought in front', (await frontOf(second)) === chatTab
  && (await panes()).every((p) => !p.terminal), JSON.stringify(await panes()));
const toggled = await surface('terminal.toggleChat');
check('terminal.toggleChat on a chat says it has no terminal', !toggled.ok && /This chat has no terminal\./.test(JSON.stringify(toggled)),
  JSON.stringify(toggled).slice(0, 200));
await shot('02b-toggle-on-chat-stays');
await page.locator(`[data-tab-group-id="${second}"] [data-tab-id="${terminalTab}"]`).first().click();
await page.waitForFunction((id) => !!document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] [data-fire-terminal]`), second, { timeout: 20000 }).catch(() => {});
await ready(second);
check('the terminal tab comes back with its session', /fire-42/.test(await waitText(second, /fire-42/)));

// ── the "+" menu: the create row ─────────────────────────────────────────────────────────
const third = afterT[2].id;
await page.locator(`[data-tab-group-id="${third}"] [data-tab-new-button]`).click();
const menu = page.locator('.fm-tab-new-menu');
await menu.waitFor({ timeout: 5000 });
const create = menu.locator('[data-create-row-item="terminal"]');
check('the "+" menu opens with New Terminal first', await create.count() === 1
  && await page.evaluate(() => document.querySelector('.fm-tab-new-menu [role="menuitem"]')?.getAttribute('data-create-row-item') === 'terminal'));
check('a line between the create row and the agents', await menu.locator('.fm-tab-new-separator').count() === 1);
await create.hover();
await page.waitForTimeout(700);
const tip = await page.evaluate(() => [...document.querySelectorAll('[role="tooltip"]')].map((el) => el.textContent).join(' | '));
check('its tooltip says New Terminal and ⌘T', /New Terminal/.test(tip) && /⌘T|Cmd\+T|⌘ ?T/.test(tip), tip);
await shot('03-plus-menu-create-row');
await create.click();
await page.waitForFunction((id) => !!document.querySelector(`[data-tab-group-id="${id}"] [data-fire-terminal]`), third, { timeout: 20000 }).catch(() => {});
check('the "+" New Terminal opens in that pane', (await panes())[2]?.terminal && (await panes()).length === 3);
await ready(third);
await shot('04-plus-terminal-in-third-pane');

// ── Search's quick action ─────────────────────────────────────────────────────────────────
const firstPane = afterT[0].id;
await surface('panes.focus', { pane: 1 });
await page.waitForTimeout(300);
const searchButton = page.locator('.fm-rail [aria-label="Search"]').first();
await searchButton.click();
await page.waitForTimeout(800);
check('Search opens as Jump to…', await jumpTo());
await shot('05-search-open');
const railWithSearch = await railSection();
await page.getByRole('button', { name: 'New Terminal Tab' }).click();
await page.waitForFunction((id) => !!document.querySelector(`[data-tab-group-id="${id}"] [data-fire-terminal]`), firstPane, { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(500);
check('Search’s New Terminal Tab opens in the focused pane', (await panes())[0]?.terminal && (await panes()).length === 3);
check('Search closes after its jump', !(await jumpTo()), `rail ${railWithSearch} → ${await railSection()}`);
await shot('06-search-terminal-search-closed');

// ── Search's quick action by its command: the panel comes back to what it was (Activity here) ──
await surface('sections.toggle', { section: 'activity' });
await page.waitForTimeout(600);
const panelBefore = await panelSection();
await surface('search.quickAction', { action: 'new-terminal' });
await page.waitForTimeout(300);
const panelDuring = await panelSection();
await page.waitForFunction(() => document.querySelectorAll('[data-tab-id^="terminal:"]').length >= 4, null, { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(500);
check('search.quickAction: Search closes, the panel is what it was', panelBefore === 'activity' && !(await jumpTo()) && (await panelSection()) === 'activity',
  `${panelBefore} → ${panelDuring} → ${await panelSection()}`);
await surface('sections.toggle', { section: 'activity' });
await page.waitForTimeout(300);

// ── full-screen programs, colours, keys with Terminal first ───────────────────────────────
await page.evaluate(async () => {
  await fetch('/api/commands', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'invoke', action: 'settings.shortcuts.update', arguments: { terminalPolicy: 'terminal-first' } }) });
});
await page.waitForTimeout(300);
const term = second;
await run(term, 'clear; printf "\\033[31mRED\\033[0m \\033[1;32mGREEN\\033[0m\\n"');
await waitText(term, /RED GREEN/);
const colours = await page.evaluate((id) => {
  const rows = document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] .fm-terminal-emulator[data-active] .xterm-rows`);
  const spans = [...(rows?.querySelectorAll('span') ?? [])];
  const red = spans.find((s) => s.textContent === 'RED');
  const green = spans.find((s) => s.textContent === 'GREEN');
  return { red: red ? getComputedStyle(red).color : null, green: green ? getComputedStyle(green).color : null };
}, term);
check('colours reach the screen', colours.red && colours.green && colours.red !== colours.green, JSON.stringify(colours));
await shot('07-colours');

const altScreen = () => page.evaluate((id) => !!document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] .fm-terminal-emulator[data-active] .xterm-screen`)
  && /vim|VIM|~/.test(''), term);
await run(term, 'vim -u NONE -N');
const vimScreen = await waitText(term, /~\s*\n~/);
check('vim draws its screen', /~/.test(vimScreen));
await page.keyboard.type('ihello-from-fire', { delay: 5 });
await page.keyboard.press('Escape');
await page.keyboard.type(':q!', { delay: 5 });
await page.keyboard.press('Enter');
const afterVim = await waitText(term, /RED GREEN/);
check('Esc reaches vim (insert mode left, :q! quits)', !/~\s*\n~/.test(afterVim) && /RED GREEN/.test(afterVim), afterVim.slice(-200));
await shot('08-after-vim');

// top: the scratch world's sandbox refuses it ("operation not permitted"); a curses program stands in for htop/top.
await run(term, 'top');
const topScreen = await waitText(term, /Processes|PID|Load Avg|operation not permitted/i);
console.log(`     top in the scratch world: ${/operation not permitted/.test(topScreen) ? 'refused by its sandbox' : 'drew'}`);
if (!/operation not permitted/.test(topScreen)) { await page.keyboard.press('q'); await waitText(term, /RED GREEN/, 8000); }
await run(term, `python3 -c 'import curses; curses.wrapper(lambda s: (curses.start_color(), curses.init_pair(1, 3, 4), s.bkgd(" ", curses.color_pair(1)), s.addstr(1, 2, "CURSES-FULL-SCREEN"), s.refresh(), s.getch()))'`);
const cursesScreen = await waitText(term, /CURSES-FULL-SCREEN/);
check('a full-screen curses program draws (in place of top)', /CURSES-FULL-SCREEN/.test(cursesScreen) && !/RED GREEN/.test(cursesScreen));
await shot('09-curses-full-screen');
await page.keyboard.press('x');
check('…and gives the screen back', /RED GREEN/.test(await waitText(term, /RED GREEN/, 8000)));

await run(term, 'seq -f "line-%g" 1 200 > .fire-terminal-less.txt; less .fire-terminal-less.txt; rm -f .fire-terminal-less.txt');
const lessScreen = await waitText(term, /line-1\b/);
check('less pages a file', /line-1\b/.test(lessScreen) && !/line-200/.test(lessScreen));
await page.keyboard.press('G');
check('less goes to the end (G)', /line-200/.test(await waitText(term, /line-200/)));
await page.keyboard.press('q');
await waitText(term, /RED GREEN/, 8000);

// Ctrl-A: the cursor to the line's start; Ctrl-R: the shell's history search.

// Claude Code's own TUI, where this machine has it: the world's scratch HOME has no login, so it shows its first-run
// screen (no account, non-essential traffic off). Its picker answers the arrow keys; Ctrl-C gives the shell back.
await run(term, 'clear; command -v claude >/dev/null && echo CLAUDE-HERE || echo CLAUDE-ABSENT');
const claudeThere = /CLAUDE-HERE/.test(await waitText(term, /CLAUDE-(HERE|ABSENT)/));
if (!claudeThere) console.log('     Claude Code: not installed on this machine, its TUI is not run');
else {
  await run(term, 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 claude');
  const welcome = await waitText(term, /Choose the text style/, 30000);
  check('Claude Code’s TUI draws its screen', /Welcome to Claude Code/.test(welcome) && /Choose the text style/.test(welcome),
    welcome.split('\n').filter(Boolean).slice(-4).join(' | '));
  await shot('09b-claude-code-tui');
  const picked = async () => (/❯\s*(?:✔\s*)?([A-Za-z][^\n]*?)\s*$/m.exec(await screenText(term)) ?? [])[1] ?? null;
  await page.waitForTimeout(300);
  const before = await picked();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(600);
  const after = await picked();
  check('its picker answers the arrow keys', !!before && !!after && before !== after, `${before} → ${after}`);
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(800);
  // The shell, not Claude Code's input, works out the marker: only a shell prints CLAUDE-42.
  await run(term, 'echo CLAUDE-$((40+2))');
  check('Ctrl-C ends it and gives the shell back', /CLAUDE-42/.test(await waitText(term, /CLAUDE-42/, 10000)));
  await run(term, 'clear; printf "\\033[31mRED\\033[0m \\033[1;32mGREEN\\033[0m\\n"');
  await waitText(term, /RED GREEN/);
}
await typeIn(term, 'echo tail-end');
await page.keyboard.press('Control+a');
await page.keyboard.type('X', { delay: 5 });
await page.keyboard.press('Control+e');
await page.keyboard.press('Enter');
const ctrlA = await waitText(term, /command not found: Xecho|Xecho: command not found/);
check('Ctrl-A reaches the shell', /command not found: Xecho|Xecho: command not found/.test(ctrlA), ctrlA.split('\n').filter(Boolean).slice(-3).join(' / '));
await page.waitForTimeout(300);
await page.keyboard.press('Control+r');
const ctrlR = await waitText(term, /bck-i-search|reverse-i-search/);
check('Ctrl-R reaches the shell', /bck-i-search|reverse-i-search/.test(ctrlR));
await page.keyboard.press('Control+g');
await page.keyboard.press('Control+c');

// Resize: the shell learns the new size.
await run(term, 'clear; stty size');
const sizeBefore = (await waitText(term, /^\d+ \d+/m)).match(/^(\d+) (\d+)/m)?.slice(1).join('x');
await page.setViewportSize({ width: 1100, height: 760 });
await page.waitForTimeout(800);
await run(term, 'clear; stty size');
await page.waitForTimeout(600);
const sizeAfter = (await waitText(term, /^\d+ \d+/m)).match(/^(\d+) (\d+)/m)?.slice(1).join('x');
check('a resize reaches the shell', sizeBefore && sizeAfter && sizeBefore !== sizeAfter, `${sizeBefore} → ${sizeAfter}`);
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(600);

// Scrollback: 3000 lines, the first still there after a scroll up.
await run(term, 'clear; seq 1 3000');
await waitText(term, /^3000$/m);
const box = await terminalIn(term).boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
for (let i = 0; i < 2000 && !/^1$/m.test(await screenText(term)); i += 25) {
  for (let n = 0; n < 25; n += 1) await page.mouse.wheel(0, -4000);
  await page.waitForTimeout(30);
}
const topRows = await screenText(term);
check('scrollback keeps the start of 3000 lines (wheel to the top)', /^1$/m.test(topRows) && /^2$/m.test(topRows), topRows.split('\n').slice(0, 3).join(' / '));
await shot('10-scrollback-top');
await page.keyboard.press('End').catch(() => {});

// Paste: the clipboard goes into the shell.
if (chromium) {
await page.evaluate(() => navigator.clipboard.writeText('echo pasted-$((2+3))'));
await terminalIn(term).click();
await page.keyboard.press('Meta+v');
await page.keyboard.press('Enter');
check('a paste goes in', /pasted-5/.test(await waitText(term, /pasted-5/)));

// Copy: the selection goes to the clipboard.
await run(term, 'clear; echo copy-me-please');
await waitText(term, /copy-me-please/);
await page.evaluate(() => navigator.clipboard.writeText(''));
const rowBox = await page.evaluate((id) => {
  const rows = document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] .fm-terminal-emulator[data-active] .xterm-rows`);
  const row = [...(rows?.children ?? [])].find((r) => r.textContent.includes('copy-me-please') && !r.textContent.includes('echo'));
  const r = row?.getBoundingClientRect();
  return r ? { x: r.x, y: r.y + r.height / 2, h: r.height } : null;
}, term);
if (rowBox) {
  await page.mouse.move(rowBox.x + 2, rowBox.y);
  await page.mouse.down();
  await page.mouse.move(rowBox.x + 160, rowBox.y, { steps: 8 });
  await page.mouse.up();
}
await page.keyboard.press('Meta+c');
await page.waitForTimeout(300);
const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
check('a selection copies', /copy-me-please|copy/.test(copied), JSON.stringify(copied));
}

// ── the bell ───────────────────────────────────────────────────────────────────────────────
await page.waitForTimeout(3500); // past the last ring (zsh beeps on Ctrl-G above): one ring a workspace each 3 s
const tonesBefore = await page.evaluate(() => window.__tones);
await run(term, 'printf "\\a"');
await page.waitForTimeout(1500);
const tonesAfter = await page.evaluate(() => window.__tones);
check('a terminal’s bell rings through Fire’s notifications', tonesAfter > tonesBefore, `${tonesBefore} → ${tonesAfter}`);

// ── Orca's terminal, 1x1: its menu, links, live title and copy ─────────────────
const termHandle = await page.evaluate((id) => {
  const tab = document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] [data-tab-id^="terminal:"][aria-selected="true"]`)
    ?? document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] [data-tab-id^="terminal:"]`);
  return tab?.getAttribute('data-tab-id')?.split(':').slice(2).join(':') ?? '';
}, term);
const cell = () => page.evaluate(() => {
  const measure = document.querySelector('.xterm-char-measure-element');
  const r = measure?.getBoundingClientRect();
  return r && measure.textContent ? r.width / measure.textContent.length : 8;
});
/** Where `text` sits on screen in the pane's terminal (its first character), on a row that doesn't hold `not`. */
const textAt = async (pane, text, not = 'echo') => {
  const width = await cell();
  return page.evaluate(({ id, text, not, width }) => {
    const rows = document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] .fm-terminal-emulator[data-active] .xterm-rows`);
    const row = [...(rows?.children ?? [])].find((r) => r.textContent.includes(text) && !r.textContent.includes(not));
    if (!row) return null;
    const r = row.getBoundingClientRect();
    const index = row.textContent.replace(/ /g, ' ').indexOf(text);
    return { x: r.x + (index + 2) * width, y: r.y + r.height / 2 };
  }, { id: pane, text, not, width });
};

// The context menu: Orca's rows for a one-pane terminal, in Orca's order.
await run(term, 'clear');
await page.waitForTimeout(300);
const termBox = await terminalIn(term).boundingBox();
await page.mouse.click(termBox.x + 40, termBox.y + 60, { button: 'right' });
await page.waitForTimeout(300);
const menuRows = await page.evaluate(() => [...document.querySelectorAll('[role="menu"][aria-label="Terminal actions"] [role="menuitem"]')]
  .map((el) => el.textContent.trim()));
// Orca's TerminalContextMenu for a one-pane terminal with a split button (the gate checks these words against Orca's
// file), every row: FIRE_TERMINAL_MENU_LEAVES_OUT is empty.
const expectedRows = ['Copy', 'Add to chat', 'Select All', 'Paste', 'Quick Commands', 'Fork Agent Session…', 'Copy Context', 'Split Terminal Right',
  'Split Terminal Down', 'Set Title…', 'Copy Terminal ID', 'Copy Pane ID', 'Close tab', 'Clear Screen', 'Reset Terminal'];
check('right-click: Orca’s menu rows, in Orca’s order', JSON.stringify(menuRows) === JSON.stringify(expectedRows),
  `${JSON.stringify(menuRows)} vs ${JSON.stringify(expectedRows)}`);
check('the menu’s groups are ruled off as Orca’s', await page.locator('[aria-label="Terminal actions"] [role="separator"]').count() >= 3);
await shot('13-terminal-context-menu');
if (chromium) await page.evaluate(() => navigator.clipboard.writeText(''));
await page.locator('[aria-label="Terminal actions"] [role="menuitem"]', { hasText: 'Copy Terminal ID' }).click();
await page.waitForTimeout(300);
check('Copy Terminal ID says so', /Terminal ID copied/.test(await page.locator(`[data-tab-group-id="${term}"] .fm-terminal-status`).allTextContents().then((t) => t.join(' '))));
if (chromium) {
  const copiedId = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  check('Copy Terminal ID copies the terminal’s handle', !!termHandle && copiedId === termHandle, `${copiedId} vs ${termHandle}`);
}

// Links: a plain click shows Orca's actions (System Browser, the copy button); Cmd/Ctrl-click opens directly.
await page.evaluate(() => { window.__opened = []; window.open = (url) => { window.__opened.push(String(url)); return null; }; });
await run(term, 'clear; echo "see https://example.com/fire-link here"');
await waitText(term, /see https:\/\/example\.com\/fire-link here/);
const linkAt = await textAt(term, 'https://example.com/fire-link');
if (linkAt) {
  await page.mouse.move(linkAt.x, linkAt.y);
  await page.waitForTimeout(200);
  await page.mouse.click(linkAt.x, linkAt.y);
  await page.waitForTimeout(300);
  const pop = await page.evaluate(() => {
    const box = document.querySelector('[data-terminal-link-action-popover]');
    return box ? { destination: box.querySelector('[data-terminal-link-destination]')?.textContent ?? '',
      rows: [...box.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent), copy: !!box.querySelector('[aria-label="Copy link"]') } : null;
  });
  check('a plain click on a URL shows Orca’s link actions', pop?.destination === 'https://example.com/fire-link'
    && /System Browser/.test(pop.rows[0] ?? '') && pop.copy, JSON.stringify(pop));
  await shot('14-terminal-link-actions');
  await page.locator('[data-terminal-link-action-popover] [role="menuitem"]', { hasText: 'System Browser' }).click();
  await page.waitForTimeout(200);
  check('its System Browser row opens the link', (await page.evaluate(() => window.__opened)).includes('https://example.com/fire-link'));
  await page.evaluate(() => { window.__opened = []; });
  // xterm hovers a link again only when the pointer reaches another cell, so come back one cell along.
  const along = { x: linkAt.x + await cell(), y: linkAt.y };
  await page.mouse.move(along.x, along.y);
  await page.waitForTimeout(150);
  await page.keyboard.down('Meta');
  await page.mouse.click(along.x, along.y);
  await page.keyboard.up('Meta');
  await page.waitForTimeout(300);
  const metaOpened = await page.evaluate(() => window.__opened);
  const metaPopover = await page.locator('[data-terminal-link-action-popover]').count();
  check('⌘-click on a URL opens it with no popover', metaOpened.includes('https://example.com/fire-link') && !metaPopover,
    JSON.stringify({ metaOpened, metaPopover }));
  await page.keyboard.press('Escape');
} else check('the link is on screen', false, await screenText(term));

// A file path: Open file shows it in Fire's file viewer.
await run(term, 'clear; echo "at README.md:1 now"');
await waitText(term, /at README\.md:1 now/);
const fileAt = await textAt(term, 'README.md:1');
if (fileAt) {
  await page.mouse.move(fileAt.x, fileAt.y);
  await page.waitForTimeout(200);
  await page.mouse.click(fileAt.x, fileAt.y);
  await page.waitForTimeout(300);
  const fileRows = await page.evaluate(() => [...document.querySelectorAll('[data-terminal-link-action-popover] [role="menuitem"]')].map((el) => el.textContent));
  check('a plain click on a file path offers Open file', /Open file/.test(fileRows[0] ?? ''), JSON.stringify(fileRows));
  await page.locator('[data-terminal-link-action-popover] [role="menuitem"]', { hasText: 'Open file' }).click().catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll('[data-tab-id]')].some((el) => /README\.md/.test(el.getAttribute('data-tab-id') ?? '')),
    null, { timeout: 10000 }).catch(() => {});
  check('Open file shows it in Fire’s file viewer', await page.evaluate(() => [...document.querySelectorAll('[data-tab-id]')]
    .some((el) => /README\.md/.test(el.getAttribute('data-tab-id') ?? ''))));
  await shot('15-terminal-file-link-opened');
  // Put the panes back as they were: the file's tab closes.
  await page.locator('[data-tab-id*="README.md"]').first().hover().catch(() => {});
  await page.locator('[data-tab-id*="README.md"] [aria-label^="Close"]').first().click().catch(() => {});
  await page.waitForTimeout(300);
} else check('the file path is on screen', false, await screenText(term));

// The tab's title follows the PTY's, as Orca's host reports it.
const termTabId = `terminal:orca:${termHandle}`;
await surface('panes.focus', { pane: 2 });
await page.locator(`[data-tab-id="${termTabId}"]`).first().click().catch(() => {});
await ready(term);
await run(term, 'printf "\\033]0;fire-live-title\\007"');
await page.waitForFunction((id) => /fire-live-title/.test(document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.textContent ?? ''),
  termTabId, { timeout: 10000 }).catch(() => {});
check('the tab’s title follows the shell’s (OSC 0), as Orca’s does', /fire-live-title/.test(
  await page.locator(`[data-tab-id="${termTabId}"]`).first().textContent().catch(() => '')),
  JSON.stringify({ tab: await page.locator(`[data-tab-id="${termTabId}"]`).first().textContent().catch(() => null),
    shown: await command('terminals.show', { home: 'orca', kind: 'terminal', id: termHandle }).catch((e) => String(e)) }));

// Copy trims the shared gutter (Orca's terminalCopyTrimsGutter, on by default).
if (chromium) {
  await run(term, 'clear; printf "  gut-one\\n  gut-two\\n"');
  // The output's rows, not the typed line's (it shows before the shell runs it, and in a narrow pane it wraps).
  let one = null;
  let two = null;
  for (let i = 0; i < 40 && !(one && two); i++) {
    if (i) await page.waitForTimeout(150);
    one = await textAt(term, 'gut-one', '\\');
    two = await textAt(term, 'gut-two', '\\');
  }
  if (!(one && two)) check('copy drops the indent every line shares', false, `the output never showed: ${JSON.stringify(await screenText(term))}`);
  else {
    const width = await cell();
    await page.mouse.move(one.x - 4 * width, one.y);
    await page.mouse.down();
    await page.mouse.move(two.x + 7 * width, two.y, { steps: 8 });
    await page.mouse.up();
    const selected = await page.evaluate((id) => document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] .fm-terminal-emulator[data-active] .xterm-selection`)?.childElementCount ?? -1, term);
    const focused = await page.evaluate(() => document.activeElement?.className ?? null);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.keyboard.press('Meta+c');
    let trimmed = '';
    for (let i = 0; i < 12 && !trimmed; i++) {
      await page.waitForTimeout(250);
      trimmed = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    }
    check('copy drops the indent every line shares', /^gut-one\r?\ngut-two/.test(trimmed), JSON.stringify({ trimmed, selected, focused, one, two }));
  }
}

// Rename Tab on a terminal (Orca's tab.rename): a double-click on its title, the name kept by Orca (terminals.rename).
await page.locator(`[data-tab-id="${termTabId}"]`).first().dblclick().catch(() => {});
const renameInput = page.locator(`[data-tab-id="${termTabId}"] [data-tab-rename-input]`).first();
await renameInput.waitFor({ timeout: 3000 }).catch(() => {});
if (await renameInput.count()) {
  await renameInput.fill('fire-renamed');
  await renameInput.press('Enter');
}
await page.waitForFunction((id) => /fire-renamed/.test(document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.textContent ?? ''),
  termTabId, { timeout: 10000 }).catch(() => {});
const renamedShown = await command('terminals.show', { home: 'orca', kind: 'terminal', id: termHandle }).catch(() => null);
check('Rename on a terminal tab: the tab and Orca keep the name', /fire-renamed/.test(
  await page.locator(`[data-tab-id="${termTabId}"]`).first().textContent().catch(() => ''))
  && renamedShown?.result?.view?.terminal?.title === 'fire-renamed', JSON.stringify(renamedShown?.result?.view?.terminal?.title ?? null));

// A file dropped from the system: no path reaches the page yet (the shells don't hand one over), so the terminal does as
// Orca's web client does: nothing is typed, and Orca's words say why.
{
  await run(term, 'clear');
  await page.waitForTimeout(300);
  await page.evaluate((id) => {
    const pane = document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] .fm-terminal-pane`);
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'dropped-shot.png', { type: 'image/png' }));
    for (const type of ['dragover', 'drop']) pane?.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
  }, term);
  const said = await page.getByText('Orca couldn’t read a path for the dropped files.', { exact: false }).first()
    .waitFor({ timeout: 3000 }).then(() => true, () => false);
  await page.waitForTimeout(300);
  check('a file dropped on a terminal says Orca’s words and types nothing (as Orca’s web client)', said && !/dropped-shot/.test(await screenText(term)));
}

// Match Claude Code to the terminal theme (Orca's desktop sync): only in the Chromium run, whose HOME is the scratch
// world's, the engine's own. Never the real ~/.claude.
if (chromium && process.env.HOME && process.env.HOME.includes('/.gate/')) {
  const claude = `${process.env.HOME}/.claude`;
  mkdirSync(claude, { recursive: true });
  writeFileSync(`${claude}/settings.json`, `${JSON.stringify({ theme: 'dark', model: 'opus' }, null, 2)}\n`);
  const setSync = (on) => page.evaluate((on) => {
    const raw = JSON.parse(localStorage.getItem('fire.terminal.preferences') ?? '{}');
    localStorage.setItem('fire.terminal.preferences', JSON.stringify({ ...raw, claudeCodeThemeSync: on }));
    window.dispatchEvent(new Event('fire:terminal-preferences'));
  }, on);
  const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : null);
  const until = async (ok) => { for (let i = 0; i < 40 && !ok(); i++) await page.waitForTimeout(250); };
  await setSync(true);
  await until(() => readJson(`${claude}/settings.json`)?.theme === 'custom:fire');
  const fireTheme = readJson(`${claude}/themes/fire.json`);
  const on = readJson(`${claude}/settings.json`);
  check('Claude Code theme: on writes Fire’s palette and selects it, as Orca’s desktop', fireTheme?.name === 'Fire'
    && /^#[0-9a-f]{6}$/i.test(fireTheme?.overrides?.text ?? '') && on?.theme === 'custom:fire' && on?.model === 'opus',
    JSON.stringify({ fireTheme, on }));
  await setSync(false);
  // Orca's restore puts the user's theme back, then releases its file: the user's previous base, no overrides.
  await until(() => readJson(`${claude}/settings.json`)?.theme === 'dark'
    && Object.keys(readJson(`${claude}/themes/fire.json`)?.overrides ?? { x: 1 }).length === 0);
  const off = readJson(`${claude}/settings.json`);
  const released = readJson(`${claude}/themes/fire.json`);
  check('Claude Code theme: off puts the user’s theme back', off?.theme === 'dark' && off?.model === 'opus'
    && released?.base === 'dark' && Object.keys(released?.overrides ?? {}).length === 0, JSON.stringify({ off, released }));
}

// ── a terminal tab dragged to a pane's edge splits beside it ───────────────────────────────
const dragged = (await terminalTabs())[0];
const fromTab = page.locator(`[data-tab-id="${dragged}"]`).first();
const targetPane = page.locator(`[data-tab-group-id="${third}"]`);
const fb = await fromTab.boundingBox();
const tb = await targetPane.boundingBox();
if (fb && tb) {
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
  await page.mouse.down();
  await page.mouse.move(fb.x + fb.width / 2 + 20, fb.y + fb.height / 2 + 10, { steps: 4 });
  await page.mouse.move(tb.x + tb.width - 12, tb.y + tb.height / 2, { steps: 12 });
  await page.waitForTimeout(300);
  await page.mouse.up();
}
await page.waitForTimeout(800);
check('a terminal tab dragged to an edge splits beside it, as a chat does', (await panes()).length === 4, JSON.stringify(await panes()));
const draggedPane = await page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id'), dragged);
await ready(draggedPane);
await run(draggedPane, 'echo moved-$((40+2))');
check('the moved terminal still takes keys, in its narrow pane', /moved-42/.test(await waitText(draggedPane, /moved-42/)),
  (await screenText(draggedPane)).split('\n').filter(Boolean).slice(-3).join(' / '));
await shot('11-terminal-split-by-drag');

// ── close: running asks first; idle closes; exit closes ──────────────────────────────────
const [runningTab] = await terminalTabs();
const runningPane = await page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id'), runningTab);
await page.locator(`[data-tab-id="${runningTab}"]`).first().click();
await page.waitForTimeout(400);
await run(runningPane, 'sleep 60');
await page.waitForTimeout(1200);
const closeButton = () => page.locator(`[data-tab-id="${runningTab}"]`).first().locator('button[aria-label^="Close"]');
await page.locator(`[data-tab-id="${runningTab}"]`).first().hover();
await closeButton().click();
const asked = await page.getByText('Stop the running command?').waitFor({ timeout: 8000 }).then(() => true, () => false);
check('✕ on a running command asks first (Orca’s words)', asked);
await shot('12-close-asks-while-running');
await page.getByRole('button', { name: 'Cancel' }).click().catch(() => {});
await page.waitForTimeout(500);
check('Cancel keeps the terminal', (await terminalTabs()).includes(runningTab));
await page.locator(`[data-tab-id="${runningTab}"]`).first().hover();
await closeButton().click();
await page.getByText('Stop the running command?').waitFor({ timeout: 8000 }).catch(() => {});
await page.getByRole('button', { name: 'Stop and close' }).click();
await page.waitForFunction((id) => !document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`), runningTab, { timeout: 10000 }).catch(() => {});
check('Stop and close closes the tab', !(await terminalTabs()).includes(runningTab));
const handle = runningTab.split(':').slice(2).join(':');
// Orca closes the terminal just after the tab goes: asked again for up to 5 s.
let stillListed = true;
for (let i = 0; i < 20 && stillListed; i++) {
  if (i) await page.waitForTimeout(250);
  const listed = await command('terminals.list', { home: 'orca', kind: 'workspace', id: workspace.id });
  stillListed = (listed.result?.view?.terminals ?? []).some((row) => row.handle === handle);
}
check('…and the terminal in Orca', !stillListed);
const paneAfterClose = await page.evaluate((id) => document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] [aria-selected="true"], [data-tab-group-id="${CSS.escape(id)}"] [data-active-tab]`)?.textContent ?? null, runningPane);
await shot('13-closed-shows-tab-before');

const [idleTab] = await terminalTabs();
if (idleTab) {
  const idlePane = await page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id'), idleTab);
  await page.locator(`[data-tab-id="${idleTab}"]`).first().click();
  await page.locator(`[data-tab-id="${idleTab}"]`).first().hover();
  await page.locator(`[data-tab-id="${idleTab}"]`).first().locator('button[aria-label^="Close"]').click();
  await page.waitForTimeout(1500);
  check('an idle terminal closes at once', !(await terminalTabs()).includes(idleTab) && !(await page.getByText('Stop the running command?').isVisible()));
  // Reopen Closed Tab (⌘⇧T): a fresh shell in the same pane, as Orca's recently-closed-terminal-tabs; never the old one.
  const beforeReopen = new Set(await terminalTabs());
  await page.keyboard.press('Meta+Shift+KeyT');
  await page.waitForFunction((n) => document.querySelectorAll('[data-tab-id^="terminal:"]').length > n, beforeReopen.size, { timeout: 20000 }).catch(() => {});
  const reopened = (await terminalTabs()).find((id) => !beforeReopen.has(id));
  const reopenedPane = reopened && await page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id'), reopened);
  check('⌘⇧T reopens the closed terminal as a new shell in its pane, as Orca', !!reopened && reopened !== idleTab && reopenedPane === idlePane,
    `${idleTab} → ${reopened} in ${reopenedPane} (was ${idlePane})`);
  if (reopened) {
    // A fresh shell that ends before anything is typed in it keeps its pane open, its output kept (Orca's
    // keepsUntouchedFreshPane: how a failed start stays visible); its ✕ still closes it.
    await ready(reopenedPane);
    const freshHandle = reopened.split(':').slice(2).join(':');
    await command('terminals.send', { home: 'orca', kind: 'terminal', id: freshHandle }, { text: 'exit 7', enter: true });
    const stoppedState = await page.waitForFunction((id) => document.querySelector(`[data-tab-group-id="${CSS.escape(id)}"] .fm-terminal-emulator[data-active] .fm-terminal-grid`)
      ?.getAttribute('data-terminal-state') === 'stopped', reopenedPane, { timeout: 10000 }).then(() => true, () => false);
    await page.waitForTimeout(500);
    check('a fresh terminal whose shell ends untouched stays open, as Orca keeps it', stoppedState && (await terminalTabs()).includes(reopened));
    await page.locator(`[data-tab-id="${reopened}"]`).first().hover();
    await page.locator(`[data-tab-id="${reopened}"]`).first().locator('button[aria-label^="Close"]').click().catch(() => {});
    await page.waitForTimeout(1000);
  }
}

const [exitTab] = await terminalTabs();
if (exitTab) {
  const exitPane = await page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id'), exitTab);
  await page.locator(`[data-tab-id="${exitTab}"]`).first().click();
  await run(exitPane, 'exit');
  await page.waitForFunction((id) => !document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`), exitTab, { timeout: 10000 }).catch(() => {});
  check('exit closes its tab', !(await terminalTabs()).includes(exitTab));
}

// ── a reload keeps a terminal tab and attaches it again ────────────────────────────────────
const tabsBefore = new Set(await terminalTabs());
await page.keyboard.press('Meta+t');
await page.waitForFunction((n) => document.querySelectorAll('[data-tab-id^="terminal:"]').length > n, tabsBefore.size, { timeout: 20000 }).catch(() => {});
const kept = (await terminalTabs()).find((id) => !tabsBefore.has(id));
const keptPane = await page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id'), kept);
await ready(keptPane);
await run(keptPane, 'echo before-reload');
await waitText(keptPane, /before-reload/);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector(`[data-tab-id="${kept}"]`, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1500);
const keptAfter = await page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id'), kept);
check('a reload keeps the terminal tab', !!keptAfter);
check('…attached again, with its screen', /before-reload/.test(await waitText(keptAfter, /before-reload/)));
await shot('14-after-reload');

// ── floating workspace: on by default ──────────────────────────────────────────────────────
// ⌘⌥T (Orca's tab.newAgent): the default agent opens in the focused pane, as a chat or in a terminal (Orca's "Open agents as").
{
  const chatTabs = () => page.evaluate(() => [...document.querySelectorAll('[data-tab-id]')].map((el) => el.getAttribute('data-tab-id'))
    .filter((id) => id && !id.startsWith('terminal:') && !id.includes('file:')));
  const before = new Set(await chatTabs());
  const focusedPane = await page.evaluate(() => document.querySelector('[data-tab-group-id][data-focused], [data-tab-group-id][data-focused-pane]')?.getAttribute('data-tab-group-id') ?? null);
  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
  await page.keyboard.press('Meta+Alt+KeyT');
  await page.waitForFunction((n) => [...document.querySelectorAll('[data-tab-id]')].filter((el) => {
    const id = el.getAttribute('data-tab-id') ?? ''; return !id.startsWith('terminal:') && !id.includes('file:');
  }).length > n, before.size, { timeout: 20000 }).catch(() => {});
  const added = (await chatTabs()).filter((id) => !before.has(id));
  const addedPane = added[0] && await page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id'), added[0]);
  check('⌘⌥T opens the default agent’s chat in the focused pane (Orca’s tab.newAgent)', added.length >= 1 && (!focusedPane || addedPane === focusedPane),
    `${JSON.stringify(added)} in ${addedPane} (focused ${focusedPane})`);
  // It ends again, so the phone and the next browser start from the same three: an agent in a terminal closes in Orca, a
  // chat stays there, out of the panes.
  for (const id of added) {
    if (!id.startsWith('agent:')) { await surface('chats.hide', { chats: [id] }); continue; }
    await command('terminals.close', { home: 'orca', kind: 'terminal', id: id.split(':').slice(2).join(':') });
    await page.waitForFunction((tab) => !document.querySelector(`[data-tab-id="${CSS.escape(tab)}"]`), id, { timeout: 10000 }).catch(() => {});
  }
}
// Settings › Terminal: Maximum running terminals and Manage sessions (Orca's desktop sections, through Orca's RPC).
{
  const made = await command('terminals.create', { home: 'orca', kind: 'workspace', id: workspace.id });
  const spare = made?.result?.view?.terminal?.handle;
  const listed = async () => ((await command('terminals.list', { home: 'orca', kind: 'workspace', id: workspace.id }, { includePreview: false }))
    ?.result?.view?.terminals ?? []).map((row) => row.handle);
  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
  await page.keyboard.press('Meta+,');
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  await panel.waitFor({ timeout: 8000 }).catch(() => {});
  await panel.getByRole('navigation', { name: 'Fire sections', exact: true }).getByRole('button', { name: 'Terminal', exact: true }).click().catch(() => {});
  const sessions = panel.locator('[data-terminal-sessions]');
  await sessions.locator('summary').click().catch(() => {});
  await sessions.locator(`[data-session-handle="${spare}"]`).waitFor({ timeout: 10000 }).catch(() => {});
  check('Manage sessions lists every terminal, named as Orca’s table names them', !!spare
    && await sessions.locator(`[data-session-handle="${spare}"]`).count() === 1
    && /Sessions \(\d+\)/.test(await sessions.textContent().catch(() => '')), JSON.stringify({ spare }));
  check('Restart daemon shows only when Orca says its daemon is severed', await sessions.getByRole('button', { name: 'Restart daemon' }).count() === 0);
  const refused = await surface('terminal.sessions.kill', { handle: spare ?? 'none' });
  check('an agent cannot kill a session (the user’s own)', refused.code === 'user_only' && (await listed()).includes(spare), JSON.stringify(refused));
  await sessions.getByRole('button', { name: 'Kill all sessions' }).click().catch(() => {});
  const askedAll = await page.getByText('Kill all terminal sessions?').waitFor({ timeout: 5000 }).then(() => true, () => false);
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click().catch(() => {});
  check('Kill all asks first, in Orca’s words; Cancel keeps them', askedAll && (await listed()).includes(spare));
  await sessions.locator(`[data-session-handle="${spare}"]`).getByRole('button', { name: /^Kill session / }).click().catch(() => {});
  await page.getByText('Kill this session?').waitFor({ timeout: 5000 }).catch(() => {});
  await page.getByRole('button', { name: 'Kill session', exact: true }).click().catch(() => {});
  let gone = false;
  for (let i = 0; i < 20 && !gone; i++) { await page.waitForTimeout(250); gone = !(await listed()).includes(spare); }
  check('Kill session asks, then Orca closes that terminal', gone);
  // Maximum running terminals: Orca's value, changed by the user's Enter, put back after.
  await panel.locator('.fm-settings-fold > summary', { hasText: 'Scrolling and keys' }).first().click().catch(() => {});
  const limitInput = panel.getByLabel('Maximum running terminals');
  const before = (await command('terminals.limit'))?.result?.view?.maxTerminals;
  await limitInput.waitFor({ timeout: 5000 }).catch(() => {});
  check('the limit field shows Orca’s limit', String(before) === await limitInput.inputValue().catch(() => ''), JSON.stringify(before));
  await limitInput.fill(String(before - 1)).catch(() => {});
  await limitInput.press('Enter').catch(() => {});
  let after = before;
  for (let i = 0; i < 20 && after === before; i++) { await page.waitForTimeout(250); after = (await command('terminals.limit'))?.result?.view?.maxTerminals; }
  check('Enter saves the limit in Orca (terminalDaemon.setLimit)', after === before - 1, JSON.stringify({ before, after }));
  const agentLimit = await surface('terminal.limit.set', { maxTerminals: 1, daemonNonce: 'x' });
  check('an agent cannot change the limit', agentLimit.code === 'user_only', JSON.stringify(agentLimit));
  await limitInput.fill(String(before)).catch(() => {});
  await limitInput.press('Enter').catch(() => {});
  for (let i = 0; i < 20 && after !== before; i++) { await page.waitForTimeout(250); after = (await command('terminals.limit'))?.result?.view?.maxTerminals; }
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
}
check('the Floating Workspace button shows by default', await page.locator('[aria-label="Floating Workspace"]').count() >= 1);
// Row 54, Orca's floating workspace: terminal tabs in Orca's own floating scope (its folder, '~' by default), each
// splittable, kept (with their splits) across a reload; a tab's ✕ closes its terminals in Orca.
{
  const floating = page.locator('dialog.fm-floating-workspace');
  const floatingText = () => page.evaluate(() => [...(document.querySelector('dialog.fm-floating-workspace .fm-terminal-emulator[data-active] .xterm-rows')?.children ?? [])]
    .map((row) => row.textContent.replace(/ /g, ' ')).join('\n'));
  const floatingWait = async (pattern, timeout = 15000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { const text = await floatingText(); if (pattern.test(text)) return text; await page.waitForTimeout(150); }
    return floatingText();
  };
  const confirmNew = async (button) => {
    const tabsBefore = await floating.locator('[role="tablist"] [role="tab"]').count();
    await button.click();
    const ask = page.getByRole('alertdialog', { name: 'New Terminal Tab' });
    await ask.waitFor({ timeout: 5000 }).catch(() => {});
    await ask.getByRole('button', { name: 'New Terminal Tab', exact: true }).click().catch(() => {});
    await page.waitForFunction((n) => document.querySelectorAll('dialog.fm-floating-workspace [role="tablist"] [role="tab"]').length > n
      && !!document.querySelector('dialog.fm-floating-workspace .fm-terminal-emulator[data-active] .fm-terminal-grid'), tabsBefore, { timeout: 20000 }).catch(() => {});
  };
  const floatingTabs = () => floating.locator('[role="tablist"] [role="tab"]');
  await page.locator('button[aria-label="Floating Workspace"]').first().click();
  await floating.waitFor({ timeout: 5000 }).catch(() => {});
  await confirmNew(floating.getByRole('button', { name: 'New Terminal', exact: true }));
  await floating.locator('.fm-terminal-emulator[data-active] .xterm-screen').click();
  // Said in two short words, not as the path itself: a long one wraps in this narrow terminal.
  await page.keyboard.type('[ "$PWD" = "$HOME" ] && echo "its ${PWD##*/}"', { delay: 5 });
  await page.keyboard.press('Enter');
  const home = await floatingWait(/^its home\s*$/m);
  check('row 54: the floating workspace’s terminal starts in Orca’s floating folder (~, the host’s home)', /^its home\s*$/m.test(home),
    home.split('\n').filter(Boolean).slice(-3).join(' | '));
  await floating.getByRole('button', { name: 'Split right', exact: true }).click().catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('dialog.fm-floating-workspace .fm-terminal-emulator').length === 2, null, { timeout: 15000 }).catch(() => {});
  check('row 54: a floating terminal splits, as Orca’s do', await floating.locator('.fm-terminal-emulator').count() === 2);
  await confirmNew(floating.getByRole('tablist').getByRole('button', { name: 'New Terminal Tab', exact: true }));
  check('row 54: + opens another terminal tab in the floating workspace', await floatingTabs().count() === 2
    && await floating.locator('.fm-terminal-emulator').count() === 1, JSON.stringify(await floatingTabs().allTextContents()));
  await shot('16-floating-workspace-tabs');
  await page.keyboard.press('Escape');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('button[aria-label="Floating Workspace"]').first().waitFor({ timeout: 20000 }).catch(() => {});
  await page.locator('button[aria-label="Floating Workspace"]').first().click();
  await floating.waitFor({ timeout: 5000 }).catch(() => {});
  await floatingTabs().first().click().catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('dialog.fm-floating-workspace .fm-terminal-emulator').length === 2, null, { timeout: 15000 }).catch(() => {});
  check('row 54: the floating tabs and their splits are kept across a reload', await floatingTabs().count() === 2
    && await floating.locator('.fm-terminal-emulator').count() === 2);
  const second = await floatingTabs().nth(1).textContent();
  await floating.getByRole('button', { name: `Close ${second}`, exact: true }).click().catch(() => {});
  await floating.getByRole('button', { name: `Close ${await floatingTabs().first().textContent()}`, exact: true }).click().catch(() => {});
  await floating.getByRole('button', { name: 'New Terminal', exact: true }).waitFor({ timeout: 10000 }).catch(() => {});
  check('row 54: a tab’s ✕ closes it; with none left, New Terminal', await floatingTabs().count() === 0
    && await floating.getByRole('button', { name: 'New Terminal', exact: true }).count() === 1);
  await page.keyboard.press('Escape');
}
await shot('15-final');

check('no page error', errors.length === 0, errors.slice(0, 3).join(' | '));
await page.evaluate(async () => {
  await fetch('/api/commands', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'invoke', action: 'settings.shortcuts.update', arguments: { terminalPolicy: 'fire-first' } }) });
});
await context.close();

// ── iPad and phone (Chromium with touch): the iPad gets terminals; a phone gets none ──────
if (chromium) {
  const cdpSwipe = async (target, cdp, from, to) => {
    const steps = 12;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
    for (let i = 1; i <= steps; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }] });
      await target.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const ipad = await browser.newContext({ viewport: { width: 1024, height: 1334 }, hasTouch: true, isMobile: false });
  await ipad.addInitScript(() => {
    localStorage.setItem('fire.panel-open', 'closed');
    localStorage.setItem('fire.terminal.device', JSON.stringify({ gpu: 'off' }));
  });
  const pad = await ipad.newPage();
  pad.on('pageerror', (e) => errors.push('ipad: ' + e.message));
  await pad.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await pad.waitForSelector('.fm-main', { timeout: 30000 });
  await pad.waitForTimeout(2500);
  await surface('panes.arrange', { chats: 'all', shape: 'columns' });
  await pad.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 3, null, { timeout: 20000 }).catch(() => {});
  await surface('panes.focus', { pane: 1 });
  await pad.waitForTimeout(800);
  const coarse = await pad.evaluate(() => matchMedia('(pointer: coarse)').matches);
  const firstPad = await pad.evaluate(() => document.querySelector('[data-tab-group-id]')?.getAttribute('data-tab-group-id'));
  await pad.locator(`[data-tab-group-id="${firstPad}"] [data-tab-new-button]`).tap();
  await pad.locator('.fm-tab-new-menu [data-create-row-item="terminal"]').waitFor({ timeout: 5000 });
  const target = await pad.locator('.fm-tab-new-menu [data-create-row-item="terminal"]').boundingBox();
  check('iPad: New Terminal is a 44 pt target for a finger', coarse && target && target.width >= 44 && target.height >= 44,
    `coarse ${coarse}, ${target && `${Math.round(target.width)}x${Math.round(target.height)}`}`);
  const plus = await pad.locator(`[data-tab-group-id="${firstPad}"] [data-tab-new-button]`).boundingBox();
  console.log(`     iPad: the strip's "+" draws ${plus && `${Math.round(plus.width)}x${Math.round(plus.height)}`}; its finger area is checked below`);
  await pad.screenshot({ path: `${out}/20-ipad-plus-menu.png` });
  await pad.locator('.fm-tab-new-menu [data-create-row-item="terminal"]').tap();
  await pad.waitForFunction((id) => !!document.querySelector(`[data-tab-group-id="${id}"] [data-fire-terminal]`), firstPad, { timeout: 20000 }).catch(() => {});
  check('iPad: a tap on New Terminal opens it in that pane', await pad.locator(`[data-tab-group-id="${firstPad}"] [data-fire-terminal]`).count() === 1);
  await pad.waitForFunction((id) => document.querySelector(`[data-tab-group-id="${id}"] .fm-terminal-grid`)?.getAttribute('data-terminal-state') === 'ready', firstPad, { timeout: 20000 }).catch(() => {});
  // A soft keyboard sends text as input events, not key presses: insertText is that.
  await pad.locator(`[data-tab-group-id="${firstPad}"] .xterm-screen`).tap();
  await pad.keyboard.insertText('echo ipad-$((5*5))');
  await pad.keyboard.press('Enter');
  const padText = async () => pad.evaluate((id) => [...(document.querySelector(`[data-tab-group-id="${id}"] .xterm-rows`)?.children ?? [])].map((r) => r.textContent).join('\n'), firstPad);
  let seen = '';
  for (let i = 0; i < 60 && !/ipad-25/.test(seen); i += 1) { seen = await padText(); await pad.waitForTimeout(200); }
  check('iPad: text typed as a soft keyboard sends it reaches the shell', /ipad-25/.test(seen));
  await pad.locator(`[data-tab-group-id="${firstPad}"] .xterm-screen`).tap();
  await pad.keyboard.insertText('clear; seq 1 400');
  await pad.keyboard.press('Enter');
  for (let i = 0; i < 60 && !/^400$/m.test(seen); i += 1) { seen = await padText(); await pad.waitForTimeout(200); }
  const cdp = await ipad.newCDPSession(pad);
  const grid = await pad.locator(`[data-tab-group-id="${firstPad}"] .xterm-screen`).boundingBox();
  for (let i = 0; i < 8; i += 1) {
    await cdpSwipe(pad, cdp, { x: grid.x + grid.width / 2, y: grid.y + 80 }, { x: grid.x + grid.width / 2, y: grid.y + grid.height - 40 });
  }
  await pad.waitForTimeout(400);
  const swiped = await padText();
  check('iPad: a finger swipe scrolls the terminal back', !/^400$/m.test(swiped), swiped.split('\n').filter(Boolean).slice(0, 2).join(' / '));
  // The strip's "+" for a finger: a tap 7 px before its drawn box (inside its 44 pt; after it, the strip's own buttons
  // may sit closer and take the tap themselves).
  const plusNow = await pad.locator(`[data-tab-group-id="${firstPad}"] [data-tab-new-button]`).boundingBox();
  const near = plusNow && await pad.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-tab-new-button]') ? 'the +' : (document.elementFromPoint(x, y)?.tagName ?? 'none'),
    { x: plusNow.x - 7, y: plusNow.y + plusNow.height / 2 });
  check('iPad: the strip’s "+" takes a finger 7 px beside it (44 pt)', near === 'the +', `${plusNow && `${Math.round(plusNow.width)}x${Math.round(plusNow.height)}`}, ${near}`);
  await pad.screenshot({ path: `${out}/21-ipad-terminal.png` });
  // the terminal tab made here closes again, so the world stays tidy
  const padTab = await pad.evaluate((id) => document.querySelector(`[data-tab-group-id="${id}"] [data-tab-id^="terminal:"]`)?.getAttribute('data-tab-id'), firstPad);
  if (padTab) { await pad.locator(`[data-tab-id="${padTab}"] button[aria-label^="Close"]`).first().tap().catch(() => {}); await pad.waitForTimeout(1200); }
  await ipad.close();

  const phone = await browser.newContext({ viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true });
  const tel = await phone.newPage();
  tel.on('pageerror', (e) => errors.push('phone: ' + e.message));
  await tel.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await tel.waitForSelector('.fm-main', { timeout: 30000 });
  await tel.waitForTimeout(2500);
  await surface('panes.arrange', { chats: 'all', shape: 'columns' });
  await tel.waitForSelector('[data-tab-new-button]', { timeout: 20000 }).catch(() => {});
  const telPlus = tel.locator('[data-tab-new-button]').first();
  check('phone: a chat’s "+" is there', await telPlus.count() === 1);
  await telPlus.tap();
  await tel.locator('.fm-tab-new-menu').waitFor({ timeout: 5000 }).catch(() => {});
  await tel.keyboard.press('Meta+t');
  await tel.waitForTimeout(1500);
  check('phone: ⌘T opens nothing', await tel.locator('[data-fire-terminal]').count() === 0);
  check('phone: no New Terminal (terminals stay off on a phone)', await tel.locator('[data-create-row-item="terminal"]').count() === 0);
  check('phone: no Floating Workspace button', await tel.locator('[aria-label="Floating Workspace"]').count() === 0);
  await tel.screenshot({ path: `${out}/22-phone.png` });
  await phone.close();
  check('no page error on the iPad or phone', errors.length === 0, errors.slice(0, 3).join(' | '));
}
await browser.close();
const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
