// A terminal agent in Fire, Orca's way, on a scratch Orca whose "Open agents as" is Terminal
// (test_terminal_agent.py brings the world up and starts the chats):
//   node terminal_agent_e2e.mjs <engine base> <shots folder> <terminal agent chat id> <structured chat id>
// Checks:
//   - the agent Fire started in a terminal is listed as a chat and opens as one tab, in Orca's view (the terminal);
//   - its terminal is the agent's own PTY: its own output shows, and keys reach it as typed (a prompt, a slash command,
//     ↑ for history, Esc, Ctrl-C), as in a real terminal;
//   - "Continue in chat" in the pane's title bar flips the same tab to the chat view: the agent's own transcript,
//     with the turn just typed in the terminal; "Show terminal" and ⌘⇧J flip it back, in the chat view and in the
//     terminal; the pane, the tab and the session stay the same (nothing forked: the transcript's turns are the terminal's);
//   - voice and typing follow it; Fire's composer is under its chat view, and under its terminal its voice and strip;
//   - a structured chat still has no terminal: ⌘⇧J says so;
//   - files dropped on its terminal: their paths typed, quoted (the app hands them over; without it, Orca's words why);
//   - a reload keeps the tab and its view; the same at iPad width; no page error.
// Step 2, Fire's composer on the agent's PTY; its terminal's voice and strip:
//   - under its terminal there is no text box: the voice controls float over the terminal, at its top right to begin
//     with; a drag moves them (kept inside the terminal, kept on this device across a reload); a strip below the
//     terminal holds the composer's bottom row: access and the model, read-only (the CLI's own), and the voice chip;
//   - a message from the chat view's composer goes into the PTY (a paste, then Enter); while the agent works it waits,
//     and goes in once the turn has ended;
//   - the "+" menu starts an agent where Orca's "Open agents as" says (here a terminal), and its setup offers Open in;
//   - with a fifth argument (a fake mic's clip, Chromium): spoken words go into the PTY, the reply is spoken from the
//     agent's transcript (the speech log lists it), and a barge-in sends Esc to the PTY.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const playwright = require('playwright-core');
const { launchBrowser } = await import(new URL('../../../../tools/test-browser.mjs', import.meta.url));

const [base, out, agentId, chatId, clip] = process.argv.slice(2);
if (!base || !out || !agentId || !chatId) throw new Error('usage: terminal_agent_e2e.mjs <base> <shots> <agent chat> <chat>');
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
// Orca's card folds its agents behind its marks in Orca's compact activity mode (its default for a new profile), as Fire's
// panel draws it: a press on the workspace opens the card's rows, as the user does (tools/ui-gate/walk.mjs showRows).
const showRows = async (p, id) => {
  const listed = p.locator(`.fm-row[data-session-id="${id}"]`).first();
  if (await listed.isVisible().catch(() => false)) return;
  // Its fold is Orca's own (collapsedGroups); the row may carry no aria-expanded, so a press on the workspace opens it.
  for (let i = 0; i < 2 && !(await listed.isVisible().catch(() => false)); i += 1) {
    await p.locator('.fm-row--workspace').first().click().catch(() => {});
    await listed.waitFor({ state: 'visible', timeout: 7500 }).catch(() => {});
  }
};

const engineName = process.env.TERMINAL_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const chromium = engineName === 'chromium';
const browser = await launchBrowser(playwright[engineName], chromium ? { headless: true, args: ['--disable-audio-output'] } : { headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => {
  if (!sessionStorage.getItem('agent-e2e')) {
    sessionStorage.setItem('agent-e2e', '1');
    localStorage.setItem('fire.panel-open', 'open');
    localStorage.setItem('fire.home', 'orca');
    localStorage.setItem('fire.terminal.device', JSON.stringify({ gpu: 'off' }));
    localStorage.setItem('fire.terminal.preferences', JSON.stringify({ gpu: 'off' }));
  }
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => { if (chromium || !/access control checks/.test(e.message)) errors.push(e.message); });
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.fm-main', { timeout: 30000 });
await page.waitForFunction(() => !!document.querySelector('.fm-row[data-session-id], .fm-row--workspace'), null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1000);
const shot = (name) => page.screenshot({ path: `${out}/${name}.png` });

const row = page.locator(`.fm-row[data-session-id="${agentId}"]`);
const tab = page.locator(`[data-tab-id="${agentId}"]`);
const pane = () => page.evaluate((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"]`)
  ?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id') ?? null, agentId);
const view = () => page.evaluate(() => document.querySelector('.fm-agent-view')?.getAttribute('data-agent-view') ?? null);
const switchLabel = () => page.evaluate(() => document.querySelector('[data-agent-view-switch]')?.getAttribute('aria-label') ?? null);
const screenText = () => page.evaluate(() => {
  const rows = document.querySelector('.fm-agent-view .fm-terminal-emulator[data-active] .xterm-rows');
  return rows ? [...rows.children].map((r) => r.textContent.replace(/ /g, ' ')).join('\n') : '';
});
const waitText = async (pattern, timeout = 15000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const text = await screenText();
    if (pattern.test(text)) return text;
    await page.waitForTimeout(150);
  }
  return screenText();
};
const transcript = () => page.evaluate(() => document.querySelector('.fm-agent-view')?.closest('[data-tab-group-id]')
  ?.textContent ?? '');
const waitTranscript = async (pattern, timeout = 15000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (pattern.test(await transcript())) return true;
    await page.waitForTimeout(200);
  }
  return false;
};
const ready = () => page.waitForFunction(() => document.querySelector('.fm-agent-view .fm-terminal-emulator[data-active] .fm-terminal-grid')
  ?.getAttribute('data-terminal-state') === 'ready', null, { timeout: 20000 }).catch(() => {});
const terminal = page.locator('.fm-agent-view .fm-terminal-emulator[data-active] .xterm-screen');
const typeKeys = async (text) => { await terminal.click(); await page.keyboard.type(text, { delay: 5 }); };

// ── listed as a chat, opens as one tab in Orca's view ───────────────────────────────────────
await showRows(page, agentId);
check('the terminal agent is listed as a chat', await row.count() === 1);
await row.first().click();
await tab.first().waitFor({ timeout: 15000 }).catch(() => {});
await page.waitForFunction(() => !!document.querySelector('.fm-agent-view [data-fire-terminal]'), null, { timeout: 20000 }).catch(() => {});
const paneId = await pane();
check('it opens as one tab, in the terminal view (Orca’s viewMode)', await tab.count() === 1 && (await view()) === 'terminal');
check('the title bar offers Continue in chat', (await switchLabel()) === 'Continue in chat', await switchLabel());
await ready();
const opened = await waitText(/Turn 1\. Paris/);
check('the terminal is the agent’s own: its first turn shows', /Codex \(scratch\) · session/.test(opened) && /Turn 1\. Paris/.test(opened),
  opened.split('\n').filter(Boolean).slice(0, 4).join(' | '));
await shot('01-terminal-view-own-output');

// ── keys reach the agent as typed ───────────────────────────────────────────────────────────
await typeKeys('say alpha');
await page.keyboard.press('Enter');
check('a prompt typed in the terminal reaches the agent', /Turn 2\. Alpha\./.test(await waitText(/Turn 2\. Alpha\./)));
await typeKeys('/status');
await page.keyboard.press('Enter');
check('a slash command reaches it', /Session: [0-9a-f-]{36}/.test(await waitText(/Session: /)));
await terminal.click();
await page.keyboard.press('ArrowUp');
check('↑ brings back the last line (its history)', /› \/status\s*$/m.test(await waitText(/› \/status\s*$/m, 5000)));
await page.keyboard.press('Escape');
check('Esc reaches it', /Esc: the line is cleared\./.test(await waitText(/Esc: the line is cleared/, 5000)));
await page.keyboard.type('abc');
await page.keyboard.press('Control+c');
check('Ctrl-C reaches it (and does not end it)', /Ctrl-C: the line is cleared/.test(await waitText(/Ctrl-C: the line is cleared/, 5000)));
await shot('02-terminal-keys');

// ── files dropped on the terminal: their paths typed, quoted, as Orca's desktop does ──────────
const dropFiles = (names) => page.evaluate((list) => {
  const target = document.querySelector('.fm-agent-view .fm-terminal-emulator[data-active] .xterm-screen');
  const data = new DataTransfer();
  for (const name of list) data.items.add(new File(['x'], name, { type: 'text/plain' }));
  for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
}, names);
await dropFiles(['notes.md']);
await page.waitForTimeout(400);
check('a drop where the app hands over no path types nothing and says Orca’s words',
  /couldn’t read a path for the dropped files/.test(await page.locator('.fm-agent-view .fm-terminal-error').first().textContent().catch(() => '')));
await shot('02a-drop-without-paths');
// The app's side, as the Windows and Linux app's preload gives it (webUtils.getPathForFile); the Mac app's is asked.
await page.evaluate(() => { window.fireShell = { version: 1, capabilities: [], send: async () => ({}),
  pathsForFiles: (files) => files.map((file) => `/tmp/drop/${file.name}`) }; });
await dropFiles(['my notes.md', 'a.md']);
const dropped = await waitText(/'\/tmp\/drop\/my notes\.md' \/tmp\/drop\/a\.md/, 5000);
check('a drop types each file’s path, quoted for the shell', /› '\/tmp\/drop\/my notes\.md' \/tmp\/drop\/a\.md/.test(dropped)
  && !(await page.locator('.fm-agent-view .fm-terminal-error').count()), dropped.split('\n').filter(Boolean).slice(-1).join(''));
await shot('02b-dropped-paths-typed');
await page.evaluate(() => { delete window.fireShell; });
await terminal.click();
await page.keyboard.press('Control+c');
await waitText(/Ctrl-C: the line is cleared/, 5000);

// ── Continue in chat: the same tab, the agent's own transcript ──────────────────────────────
await page.locator('[data-agent-view-switch]').click();
await page.waitForFunction(() => document.querySelector('.fm-agent-view')?.getAttribute('data-agent-view') === 'chat', null, { timeout: 5000 }).catch(() => {});
check('Continue in chat flips the tab in place', (await view()) === 'chat' && (await pane()) === paneId && await tab.count() === 1
  && !(await page.locator('.fm-agent-view [data-fire-terminal]').count()));
check('the chat view is the agent’s transcript, with the turn typed in the terminal',
  await waitTranscript(/Turn 2\. Alpha\./) && /Turn 1\. Paris/.test(await transcript()));
check('the title bar now offers Show terminal', (await switchLabel()) === 'Show terminal', await switchLabel());
await shot('03-chat-view-same-tab');

// ── voice and typing are the agent's (step 2) ──────────────────────────────────────────────
const voiceOn = async () => (await surface('view.read')).result?.voiceAndTyping?.chatId ?? null;
const voiceThere = await (async () => { for (let i = 0; i < 20; i += 1) { if ((await voiceOn()) === agentId) return true; await page.waitForTimeout(250); } return false; })();
check('voice and typing are on the terminal agent', voiceThere, `voice on ${await voiceOn()}`);
check('its chat view keeps Fire’s composer under it', await page.locator('.fm-agent-dock[data-agent-dock="chat"] .se-text-composer-widget textarea').isVisible());

// ── ⌘⇧J both ways, and Show terminal ───────────────────────────────────────────────────────
await page.locator('.fm-agent-view').locator('xpath=..').click({ position: { x: 60, y: 200 } });
await page.keyboard.press('Meta+Shift+J');
await page.waitForFunction(() => !!document.querySelector('.fm-agent-view [data-fire-terminal]'), null, { timeout: 8000 }).catch(() => {});
await ready();
check('⌘⇧J in the chat view shows its terminal', (await view()) === 'terminal' && /Turn 2\. Alpha\./.test(await waitText(/Turn 2\. Alpha\./)));
await terminal.click();
await page.keyboard.press('Meta+Shift+J');
await page.waitForFunction(() => document.querySelector('.fm-agent-view')?.getAttribute('data-agent-view') === 'chat', null, { timeout: 5000 }).catch(() => {});
check('⌘⇧J in its terminal shows the chat', (await view()) === 'chat');
await page.locator('[data-agent-view-switch]').click();
await page.waitForFunction(() => !!document.querySelector('.fm-agent-view [data-fire-terminal]'), null, { timeout: 8000 }).catch(() => {});
await ready();
check('Show terminal shows the same session again', (await view()) === 'terminal' && /Session: /.test(await waitText(/Session: /)));
await shot('04-back-to-terminal');

// ── a structured chat still has no terminal ─────────────────────────────────────────────────
await showRows(page, chatId);
await page.locator(`.fm-row[data-session-id="${chatId}"]`).first().click();
await page.waitForTimeout(800);
const toggled = await surface('terminal.toggleChat');
check('⌘⇧J on a structured chat says it has no terminal', !toggled.ok && /This chat has no terminal\./.test(JSON.stringify(toggled)),
  JSON.stringify(toggled).slice(0, 160));

// ── a reload keeps the tab and its view ─────────────────────────────────────────────────────
await showRows(page, agentId);
await row.first().click();
await page.locator('[data-agent-view-switch]').click();
await page.waitForTimeout(400);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.fm-main', { timeout: 30000 });
await page.waitForFunction(() => !!document.querySelector('.fm-agent-view'), null, { timeout: 20000 }).catch(() => {});
check('a reload keeps the tab and its view (chat)', await tab.count() === 1 && (await view()) === 'chat'
  && await waitTranscript(/Turn 2\. Alpha\./));

// ── iPad width ──────────────────────────────────────────────────────────────────────────────
await page.setViewportSize({ width: 1180, height: 820 });
await page.waitForTimeout(800);
await tab.first().click();
check('iPad width: the chat view and its switch', (await view()) === 'chat' && (await switchLabel()) === 'Show terminal'
  && await waitTranscript(/Turn 2\. Alpha\./));
await shot('05-ipad-chat-view');
await page.locator('[data-agent-view-switch]').click();
await page.waitForFunction(() => !!document.querySelector('.fm-agent-view [data-fire-terminal]'), null, { timeout: 8000 }).catch(() => {});
await ready();
check('iPad width: its terminal', (await view()) === 'terminal' && /Turn 2\. Alpha\./.test(await waitText(/Turn 2\. Alpha\./)));
await shot('06-ipad-terminal-view');

// ── step 2: under the terminal, its voice and its strip ────────────────────────────────────
await page.setViewportSize({ width: 1440, height: 900 });
await tab.first().click();
await page.locator('.fm-agent-dock[data-agent-dock="terminal"][data-placed]').waitFor({ timeout: 15000 }).catch(() => {});
await page.waitForTimeout(600);
const dock = () => page.evaluate(() => {
  const root = document.querySelector('.fm-agent-dock');
  const box = (el) => { const r = el?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; };
  const shown = (el) => !!el && !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  return {
    view: root?.getAttribute('data-agent-dock') ?? null, placed: root?.hasAttribute('data-placed') ?? false,
    textBox: shown(root?.querySelector('.se-composer-textarea')), send: shown(root?.querySelector('.se-composer-send')),
    voice: box(root?.querySelector('[data-widget="voice-controls"]')), orb: shown(root?.querySelector('.se-voice-orb')),
    screen: box(document.querySelector('.fm-agent-view [data-fire-terminal] .fm-terminal-split')),
    strip: box(root?.querySelector('.se-control-dock')),
    chips: [...(root?.querySelectorAll('.se-composer-control-row button') ?? [])].filter(shown).map((b) => b.getAttribute('aria-label') ?? ''),
    kept: localStorage.getItem('fire.terminal-voice.place'),
  };
});
const inside = (d) => !!d.voice && !!d.screen && d.voice.x >= d.screen.x - 1 && d.voice.y >= d.screen.y - 1
  && d.voice.x + d.voice.w <= d.screen.x + d.screen.w + 1 && d.voice.y + d.voice.h <= d.screen.y + d.screen.h + 1;
let d = await dock();
check('step 2: under the terminal there is no text box, no Send', d.view === 'terminal' && !d.textBox && !d.send, JSON.stringify(d));
check('step 2: the voice controls float over the terminal, at its top right', d.placed && d.orb && inside(d)
  && d.voice.x + d.voice.w > d.screen.x + d.screen.w - 40 && d.voice.y < d.screen.y + 40, JSON.stringify({ voice: d.voice, screen: d.screen }));
check('step 2: the strip below the terminal holds access, the model and the voice chip',
  !!d.strip && d.strip.y >= d.screen.y + d.screen.h - 1 && ['Permissions', 'Model', 'Voice:'].every((l) => d.chips.some((c) => c.startsWith(l))),
  JSON.stringify(d.chips));
await shot('07-terminal-voice-default');
await page.locator('.fm-agent-dock .se-composer-control-row button[aria-label^="Permissions"]').first().click();
await page.waitForTimeout(500);
const accessOptions = await page.evaluate(() => [...document.querySelectorAll('button, [role="radio"], [role="menuitemradio"], [role="option"]')]
  .filter((b) => /^(Ask|Auto|Full access)$/.test(b.textContent.trim()) && b.getClientRects().length && !b.closest('.se-composer-control-row'))
  .map((b) => ({ label: b.textContent.trim(), off: b.disabled || b.getAttribute('aria-disabled') === 'true' })));
check('step 2: access shows the CLI’s own, read-only', accessOptions.length > 0 && accessOptions.every((o) => o.off), JSON.stringify(accessOptions));
await shot('08-strip-access-read-only');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
// A drag, from the piece's own edge (not a control), to the terminal's lower left.
const from = { x: d.voice.x + 4, y: d.voice.y + d.voice.h - 6 };
await page.mouse.move(from.x, from.y);
await page.mouse.down();
await page.mouse.move(d.screen.x + 120, d.screen.y + d.screen.h - 80, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(400);
const dragged = await dock();
check('step 2: a drag moves the voice anywhere in the terminal, and this device keeps the place',
  inside(dragged) && dragged.voice.x < d.voice.x - 200 && dragged.voice.y > d.voice.y + 200 && !!dragged.kept, JSON.stringify({ voice: dragged.voice, kept: dragged.kept }));
// Pressed on the piece where it is now (its old place is bare terminal, where a press selects text).
await page.mouse.move(dragged.voice.x + 4, dragged.voice.y + dragged.voice.h - 6);
await page.mouse.down();
await page.mouse.move(-400, 2000, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(400);
const edge = await dock();
check('step 2: dragged past the pane’s edge, it stays inside the terminal', inside(edge) && edge.voice.y > dragged.voice.y,
  JSON.stringify({ voice: edge.voice, screen: edge.screen }));
await page.mouse.move(edge.voice.x + 4, edge.voice.y + edge.voice.h - 6);
await page.mouse.down();
await page.mouse.move(d.screen.x + 120, d.screen.y + d.screen.h - 80, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(400);
await shot('09-terminal-voice-dragged');
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.fm-main', { timeout: 30000 });
await showRows(page, agentId);
await row.first().click().catch(() => {});
await page.locator('.fm-agent-dock[data-agent-dock="terminal"][data-placed]').waitFor({ timeout: 20000 }).catch(() => {});
await page.waitForTimeout(800);
const reloaded = await dock();
check('step 2: a reload keeps its place', !!reloaded.voice && Math.abs(reloaded.voice.x - dragged.voice.x) < 3
  && Math.abs(reloaded.voice.y - dragged.voice.y) < 3, JSON.stringify({ before: dragged.voice, after: reloaded.voice }));
await page.setViewportSize({ width: 1180, height: 820 });
await page.waitForTimeout(800);
const ipad = await dock();
check('step 2, iPad width: the voice stays inside the terminal, the strip below it', inside(ipad) && !ipad.textBox
  && !!ipad.strip && ipad.strip.y >= ipad.screen.y + ipad.screen.h - 1, JSON.stringify({ voice: ipad.voice, screen: ipad.screen }));
await shot('10-ipad-terminal-voice-and-strip');
await page.setViewportSize({ width: 1440, height: 900 });
await page.evaluate(() => localStorage.removeItem('fire.terminal-voice.place'));
await page.waitForTimeout(400);

// ── step 2: the chat view's composer on the agent's PTY ─────────────────────────────────────
const toView = async (want) => {
  if ((await view()) !== want) await page.locator('[data-agent-view-switch]').click();
  await page.waitForFunction((v) => document.querySelector('.fm-agent-view')?.getAttribute('data-agent-view') === v, want, { timeout: 8000 }).catch(() => {});
  if (want === 'terminal') await ready();
};
const composer = page.locator('.fm-agent-dock[data-agent-dock="chat"] .se-text-composer-widget textarea');
const sendFromComposer = async (text) => {
  await toView('chat');
  await composer.first().waitFor({ timeout: 15000 }).catch(() => {});
  await composer.first().fill(text);
  await composer.first().press('Enter');
};
await sendFromComposer('say beta');
await toView('terminal');
check('step 2: a message from the composer goes into the PTY and the agent answers',
  /› say beta/.test(await waitText(/Turn \d+\. Beta\./)) && /Turn \d+\. Beta\./.test(await screenText()));
await typeKeys('count to ten');
await page.keyboard.press('Enter');
await waitText(/Turn \d+\. One, two/, 8000);
await sendFromComposer('say gamma');
await toView('terminal');
const during = await screenText();
check('step 2: while the agent works, the composer’s message waits', !/› say gamma/.test(during),
  during.split('\n').filter(Boolean).slice(-2).join(' | '));
const after = await waitText(/› say gamma[\s\S]*Turn \d+\. Gamma\./, 30000);
check('step 2: it goes in once the turn has ended, after the turn’s answer',
  /ten\.\s*\n[\s\S]*› say gamma[\s\S]*Turn \d+\. Gamma\./.test(after), after.split('\n').filter(Boolean).slice(-4).join(' | '));

// ── the "+" menu, Orca's way: an agent starts where "Open agents as" says (Terminal in this world) ──
const before = await page.evaluate(() => [...document.querySelectorAll('[data-tab-id^="agent:orca:"]')].map((el) => el.getAttribute('data-tab-id')));
await page.locator(`[data-tab-group-id="${paneId}"] [data-tab-new-button]`).first().click();
const plusRow = page.locator('.fm-tab-new-menu .fm-tab-new-item[title^="New Codex"]');
await plusRow.first().waitFor({ timeout: 8000 }).catch(() => {});
check('the "+" menu has no separate New Terminal Agent', await page.locator('.fm-tab-new-menu [data-terminal-agent]').count() === 0
  && !/New Terminal Agent/.test(await page.locator('.fm-tab-new-menu').first().textContent()));
check('its Codex row opens a terminal, as Orca’s "Open agents as" says', await plusRow.count() === 1
  && await plusRow.first().getAttribute('data-surface') === 'terminal', await plusRow.count() ? await plusRow.first().getAttribute('title') : 'none');
await shot('13-plus-menu-open-agents-as');
await page.locator('.fm-tab-new-menu [aria-label="Configure Codex"]').first().click();
const openIn = page.locator('.fm-newchat-open-in [role="radio"][aria-checked="true"]');
await openIn.first().waitFor({ timeout: 8000 }).catch(() => {});
check('its setup offers Open in, Terminal first chosen', await openIn.count() === 1 && /Terminal/.test(await openIn.first().textContent()));
await shot('13b-new-chat-open-in');
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
await page.locator(`[data-tab-group-id="${paneId}"] [data-tab-new-button]`).first().click();
await plusRow.first().waitFor({ timeout: 8000 }).catch(() => {});
await plusRow.first().click();
const opened2 = await page.waitForFunction((known) => [...document.querySelectorAll('[data-tab-id^="agent:orca:"]')]
  .map((el) => el.getAttribute('data-tab-id')).find((id) => !known.includes(id)), before, { timeout: 30000 }).then((h) => h.jsonValue()).catch(() => null);
await page.waitForFunction(() => !!document.querySelector('.fm-agent-view [data-fire-terminal]'), null, { timeout: 20000 }).catch(() => {});
check('the Codex row opens the agent in a terminal, as a tab in this pane', !!opened2 && (await view()) === 'terminal'
  && /Codex terminal ready\./.test(await waitText(/Codex terminal ready\./)),
  `${opened2 ?? 'none'} view=${await view()} active=${await page.evaluate(() => document.querySelector('[role="tab"][aria-selected="true"][data-tab-id^="agent:"]')?.getAttribute('data-tab-id'))} screen=${(await screenText()).split('\n').filter(Boolean).slice(-2).join(' | ')}`);
await shot('14-plus-row-opened-in-terminal');

// ── an agent typed by hand in a plain terminal (row 56): Orca's hooks detect it, its tab offers Continue in chat ──
const paneSel = `[data-tab-group-id="${paneId}"]`;
const plainText = () => page.evaluate((sel) => [...(document.querySelector(`${sel} .fm-terminal-emulator[data-active] .xterm-rows`)?.children ?? [])]
  .map((r) => r.textContent.replace(/ /g, ' ')).join('\n'), paneSel);
const waitPlain = async (pattern, timeout = 15000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (pattern.test(await plainText())) return true; await page.waitForTimeout(150); }
  return false;
};
const activeTab = () => page.evaluate((sel) => document.querySelector(`${sel} [role="tab"][aria-selected="true"]`)?.getAttribute('data-tab-id') ?? null, paneSel);
await page.locator(`${paneSel} [role="tab"][aria-selected="true"]`).first().click();
await page.keyboard.press('Meta+t');
const plainId = await page.waitForFunction((sel) => {
  const id = document.querySelector(`${sel} [role="tab"][aria-selected="true"]`)?.getAttribute('data-tab-id');
  return id?.startsWith('terminal:orca:') && document.querySelector(`${sel} .fm-terminal-emulator[data-active] .fm-terminal-grid`)
    ?.getAttribute('data-terminal-state') === 'ready' ? id : null;
}, paneSel, { timeout: 30000 }).then((h) => h.jsonValue()).catch(() => null);
check('typed by hand: a plain terminal opens with no chat switch', !!plainId && !(await page.locator(`${paneSel} [data-agent-view-switch]`).count()),
  String(plainId));
await page.locator(`${paneSel} .fm-terminal-emulator[data-active] .xterm-screen`).click();
await page.keyboard.type('codex', { delay: 5 });
await page.keyboard.press('Enter');
check('typed by hand: the agent starts in it', await waitPlain(/Codex terminal ready\./, 20000), (await plainText()).split('\n').filter(Boolean).slice(-2).join(' | '));
await page.keyboard.type('say alpha', { delay: 5 });
await page.keyboard.press('Enter');
check('typed by hand: it answers', await waitPlain(/Turn 1\. Alpha\./));
const offered = await page.waitForFunction((sel) => document.querySelector(`${sel} [data-agent-view-switch]`)?.getAttribute('aria-label') === 'Continue in chat',
  paneSel, { timeout: 20000 }).then(() => true).catch(() => false);
check('typed by hand: Orca detects the agent and the tab offers Continue in chat, as Orca’s does', offered);
await shot('15-typed-by-hand-continue-in-chat');
const handTyped = `agent:orca:${plainId?.split(':').slice(2).join(':')}`;
await page.locator(`${paneSel} [data-agent-view-switch]`).click();
await page.waitForFunction((sel) => document.querySelector(`${sel} .fm-agent-view`)?.getAttribute('data-agent-view') === 'chat', paneSel, { timeout: 8000 }).catch(() => {});
check('typed by hand: Continue in chat turns the tab into the agent’s chat in its place',
  (await activeTab()) === handTyped && !(await page.locator(`[data-tab-id="${plainId}"]`).count())
  && (await page.evaluate((sel) => document.querySelector(`${sel} .fm-agent-view`)?.getAttribute('data-agent-view'), paneSel)) === 'chat',
  `${await activeTab()} vs ${handTyped}`);
check('typed by hand: the chat is its transcript', await waitTranscript(/Turn 1\. Alpha\./), (await transcript()).slice(-200));
await shot('16-typed-by-hand-chat');
await page.locator(`${paneSel} [data-agent-view-switch]`).click();
await page.waitForFunction((sel) => document.querySelector(`${sel} .fm-agent-view`)?.getAttribute('data-agent-view') === 'terminal', paneSel, { timeout: 8000 }).catch(() => {});
check('typed by hand: Show terminal is the same shell and agent', /Turn 1\. Alpha\./.test(await waitText(/Turn 1\. Alpha\./)));

// ── Continue in terminal (row 57): a structured chat's conversation, forked into its CLI in a terminal by Orca ──
const paneOf = (id) => page.evaluate((tabId) => document.querySelector(`[data-tab-id="${CSS.escape(tabId)}"]`)
  ?.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id') ?? null, id);
const paneText = (group) => page.evaluate((g) => [...(document.querySelector(`[data-tab-group-id="${g}"] .fm-terminal-emulator[data-active] .xterm-rows`)?.children ?? [])]
  .map((r) => r.textContent.replace(/ /g, ' ')).join('\n'), group);
const waitPane = async (group, pattern, timeout = 20000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const text = await paneText(group); if (pattern.test(text)) return text; await page.waitForTimeout(150); }
  return paneText(group);
};
await showRows(page, chatId);
await page.locator(`.fm-row[data-session-id="${chatId}"]`).first().click();
await page.locator(`[data-tab-id="${chatId}"]`).first().waitFor({ timeout: 15000 }).catch(() => {});
const chatPane = await paneOf(chatId);
const forkButton = page.locator(`[data-tab-group-id="${chatPane}"] [data-continue-in-terminal]`);
check('a structured chat’s title bar offers Continue in terminal, as Orca’s does', await forkButton.count() === 1
  && (await forkButton.first().getAttribute('aria-label')) === 'Continue in terminal', `pane ${chatPane}`);
await shot('17-continue-in-terminal-offered');
const knownAgents = await page.evaluate(() => [...document.querySelectorAll('[data-tab-id^="agent:orca:"]')].map((el) => el.getAttribute('data-tab-id')));
await forkButton.first().click();
const forked = await page.waitForFunction(({ known, g }) => {
  const id = document.querySelector(`[data-tab-group-id="${g}"] [role="tab"][aria-selected="true"]`)?.getAttribute('data-tab-id');
  return id?.startsWith('agent:orca:') && !known.includes(id) ? id : null;
}, { known: knownAgents, g: chatPane }, { timeout: 60000 }).then((h) => h.jsonValue()).catch(() => null);
const forkedText = await waitPane(chatPane, /Codex terminal ready\./);
check('Continue in terminal opens the agent’s CLI in a new terminal tab in this pane', !!forked && /Codex terminal ready\./.test(forkedText),
  `${forked} | ${forkedText.split('\n').filter(Boolean).slice(-3).join(' | ')}`);
check('Orca forks the chat’s own conversation (its CLI’s fork of that session)', /\bfork\b/.test(forkedText), forkedText.split('\n').filter(Boolean).slice(0, 2).join(' | '));
await page.locator(`[data-tab-group-id="${chatPane}"] .fm-terminal-emulator[data-active] .xterm-screen`).click();
await page.keyboard.type('say beta', { delay: 5 });
await page.keyboard.press('Enter');
const beta = await waitPane(chatPane, /Turn (\d+)\. Beta\./);
const turn = Number(/Turn (\d+)\. Beta\./.exec(beta)?.[1] ?? 0);
check('the forked terminal carries the chat’s turns (its next answer counts on from them)', turn >= 2, `turn ${turn}`);
// Orca's card lists the fork once Orca reports its agent; the card is already open here, so this only waits.
for (const id of [chatId, forked]) await page.locator(`.fm-row[data-session-id="${id}"]`).first().waitFor({ state: 'attached', timeout: 20000 }).catch(() => {});
check('the chat itself stays as it was, listed', await page.locator(`.fm-row[data-session-id="${chatId}"]`).count() === 1
  && await page.locator(`.fm-row[data-session-id="${forked}"]`).count() === 1,
  `chat ${await page.locator(`.fm-row[data-session-id="${chatId}"]`).count()}, fork ${await page.locator(`.fm-row[data-session-id="${forked}"]`).count()}`);
await shot('18-continued-in-terminal');

// Copy Session ID: Orca's row when the pane's agent has reported its own session (its hooks' provider session).
const shownSession = /session ([0-9a-f-]{36})/.exec(await paneText(chatPane))?.[1] ?? null;
const menuOf = async () => {
  await page.locator(`[data-tab-group-id="${chatPane}"] .fm-terminal-emulator[data-active] .xterm-screen`).click({ button: 'right' });
  await page.waitForTimeout(300);
  return page.evaluate(() => [...document.querySelectorAll('[role="menu"][aria-label="Terminal actions"] [role="menuitem"]')].map((el) => el.textContent.trim()));
};
let rows = await menuOf();
for (let i = 0; i < 20 && !rows.includes('Copy Session ID'); i += 1) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  rows = await menuOf();
}
check('the agent’s terminal menu offers Copy Session ID, as Orca’s does', rows.includes('Copy Session ID')
  && rows.indexOf('Copy Session ID') < rows.indexOf('Copy Terminal ID'), JSON.stringify(rows));
if (chromium) {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await page.evaluate(() => navigator.clipboard.writeText(''));
}
await page.locator('[aria-label="Terminal actions"] [role="menuitem"]', { hasText: 'Copy Session ID' }).click().catch(() => {});
await page.waitForTimeout(300);
check('Copy Session ID says so in Orca’s words', /Session ID copied/.test(await page.locator(`[data-tab-group-id="${chatPane}"] .fm-terminal-status`).allTextContents().then((t) => t.join(' '))));
if (chromium) {
  const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  check('Copy Session ID copies the agent’s own session id', !!shownSession && copied === shownSession, `${copied} vs ${shownSession}`);
}

// ── Row 58: the agent rows of Orca's terminal menu (Add to chat, Hand off to agent, Fork Agent Session…, Copy Orca
// Session ID), on the agent in the forked terminal ──
const openForked = async () => {
  await page.locator(`[data-tab-id="${forked}"]`).first().click().catch(() => {});
  await page.waitForTimeout(300);
};
const menuRow = (label) => page.locator('[aria-label="Terminal actions"] [role="menuitem"]', { hasText: label }).first();
const statusOf = () => page.locator(`[data-tab-group-id="${chatPane}"] .fm-terminal-status`).allTextContents().then((t) => t.join(' '));
const composerHolding = (pattern) => page.waitForFunction((source) => [...document.querySelectorAll('textarea')]
  .some((el) => new RegExp(source).test(el.value)), pattern.source, { timeout: 30000 }).then(() => true).catch(() => false);
await page.keyboard.press('Escape');
await openForked();
rows = await menuOf();
for (let i = 0; i < 20 && !rows.includes('Copy Orca Session ID'); i += 1) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  rows = await menuOf();
}
const agentRows = ['Copy', 'Add to chat', 'Hand off to agent', 'Fork Agent Session…', 'Copy Session ID', 'Copy Orca Session ID', 'Copy Terminal ID'];
check('row 58: an agent’s terminal menu has Orca’s agent rows, in Orca’s order',
  agentRows.every((r, i) => rows.includes(r) && (i === 0 || rows.indexOf(agentRows[i - 1]) < rows.indexOf(r))), JSON.stringify(rows));
await shot('19-agent-menu-rows');

// Copy Orca Session ID: the pane host's `orca_session_id:<id>` (terminal.agentId), in Orca's words.
if (chromium) await page.evaluate(() => navigator.clipboard.writeText(''));
await menuRow('Copy Orca Session ID').click().catch(() => {});
await page.waitForTimeout(800);
check('row 58: Copy Orca Session ID says so in Orca’s words', /Orca session ID copied/.test(await statusOf()), await statusOf());
if (chromium) {
  const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  check('row 58: Copy Orca Session ID copies orca_session_id:<id>', /^orca_session_id:[0-9a-f-]{36}$/.test(copied), copied);
}

// Add to chat: the selection, quoted under the tab's title (formatNativeChatQuote of a fenced block), into the chosen
// chat's draft; the chat opens. Nothing is sent.
const chatTitle = await page.evaluate(async (id) => {
  const tree = await (await fetch('/api/tree')).json();
  for (const project of tree.projects ?? []) for (const place of project.workspaces ?? []) for (const chat of place.chats ?? []) {
    if (chat.sessionId === id) return chat.title ?? '';
  }
  return '';
}, chatId);
await openForked();
await menuOf();
await menuRow('Select All').click().catch(() => {});
await page.waitForTimeout(300);
rows = await menuOf();
const addEnabled = await menuRow('Add to chat').isEnabled().catch(() => false);
check('row 58: Add to chat is offered with a selection', addEnabled, JSON.stringify(rows));
await menuRow('Add to chat').click().catch(() => {});
const targets = page.locator('[role="menu"][aria-label="Add to chat"] [role="menuitem"]');
await targets.first().waitFor({ timeout: 10000 }).catch(() => {});
const targetLabels = await targets.allTextContents();
check('row 58: Add to chat lists the workspace’s chats and a new agent, as Orca’s submenu', targetLabels.some((l) => l.startsWith('New agent'))
  && !!chatTitle && targetLabels.some((l) => l.includes(chatTitle)), `${chatTitle} in ${JSON.stringify(targetLabels)}`);
const onTop = await page.evaluate(() => {
  const menu = document.querySelector('[role="menu"][aria-label="Add to chat"]');
  const first = menu?.querySelector('[role="menuitem"]');
  if (!first) return 'no menu';
  const r = first.getBoundingClientRect();
  // xterm's selection layer takes no pointer, so a hit test misses it: the menu's layer must top every terminal layer.
  const z = (el) => Number(getComputedStyle(el).zIndex) || 0;
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  if (!(menu.contains(hit) || hit === menu)) return `hit ${hit?.className}`;
  const layers = [...document.querySelectorAll('.fm-terminal-emulator[data-active] .xterm-screen, .fm-terminal-emulator[data-active] .xterm-screen > *')];
  const terminal = Math.max(0, ...layers.map(z));
  return layers.length && z(menu.closest('.fm-popup-menu') ?? menu) > terminal ? 'menu' : `menu z ${z(menu)} <= terminal z ${terminal} (${layers.length})`;
});
check('row 58: Add to chat’s list is drawn above the terminal', onTop === 'menu', onTop);
await shot('20-add-to-chat-targets');
await targets.filter({ hasText: chatTitle }).first().click().catch(() => {});
check('row 58: Add to chat puts the quote into the chat’s draft, under the tab’s title', await composerHolding(/^> .+\n> ```/m));
await page.waitForFunction((id) => document.querySelector(`[data-tab-id="${CSS.escape(id)}"][aria-selected="true"]`), chatId, { timeout: 10000 })
  .then(() => check('row 58: and the chat opens', true)).catch(() => check('row 58: and the chat opens', false));
await shot('21-added-to-chat');

// Fork Agent Session…: Orca's dialog; Create fork makes a top-level worktree "<name>-fork" and a new agent with the
// bounded transcript as an editable draft.
const workspacesBefore = await page.evaluate(async () => (await (await fetch('/api/tree')).json()).projects.flatMap((p) => p.workspaces.map((w) => w.id)));
await openForked();
await menuOf();
await menuRow('Fork Agent Session…').click().catch(() => {});
const forkDialog = page.locator('[role="dialog"]', { hasText: 'Fork Agent Session' });
await forkDialog.waitFor({ timeout: 10000 }).catch(() => {});
check('row 58: Fork Agent Session… opens Orca’s dialog', await forkDialog.count() === 1
  && await forkDialog.getByRole('button', { name: 'Copy context' }).count() === 1
  && await forkDialog.getByRole('button', { name: 'Create fork' }).count() === 1);
await shot('22-fork-dialog');
await forkDialog.getByRole('button', { name: 'Create fork' }).click().catch(() => {});
const treeUntil = async (find, arg, timeout = 120000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const tree = await page.evaluate(async () => (await fetch('/api/tree')).json()).catch(() => null);
    const found = tree ? find(tree, arg) : null;
    if (found) return found;
    await page.waitForTimeout(1000);
  }
  return null;
};
const forkPlace = await treeUntil((tree, before) => tree.projects.flatMap((p) => p.workspaces)
  .find((w) => !before.includes(w.id) && /main-fork(-\d+)?$/.test(w.id)), workspacesBefore);
check('row 58: Create fork makes a top-level worktree named <source>-fork', !!forkPlace, JSON.stringify(forkPlace?.id ?? null));
check('row 58: the fork’s agent gets the transcript as a draft, in Orca’s words',
  await composerHolding(/^This is a fork of an existing Orca agent session\./m));
await shot('23-forked');

// Hand off to agent: the hand-off dialog on the terminal's own session; Start opens a new session.
const chatsBefore = await page.evaluate(async () => (await (await fetch('/api/tree')).json()).projects
  .flatMap((p) => p.workspaces.flatMap((w) => (w.chats ?? []).map((c) => c.sessionId))));
await showRows(page, forked);
await page.locator(`.fm-row[data-session-id="${forked}"]`).first().click().catch(() => {});
await page.waitForTimeout(500);
await page.locator(`[data-tab-id="${forked}"]`).first().click().catch(() => {});
const handPane = await paneOf(forked);
await page.locator(`[data-tab-group-id="${handPane}"] .fm-terminal-emulator[data-active] .xterm-screen`).click({ button: 'right' });
await page.waitForTimeout(300);
await menuRow('Hand off to agent').click().catch(() => {});
const handDialog = page.locator('[role="dialog"]', { hasText: 'Hand Off to Another Agent' });
await handDialog.waitFor({ timeout: 15000 }).catch(() => {});
const start = handDialog.getByRole('button', { name: 'Start new session' });
await page.waitForFunction(() => {
  const button = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.includes('Start new session'));
  return button && !button.disabled;
}, null, { timeout: 30000 }).catch(() => {});
check('row 58: Hand off to agent opens the hand-off dialog, ready to start', await handDialog.count() === 1 && await start.isEnabled().catch(() => false));
await shot('24-hand-off-dialog');
await start.click().catch(() => {});
const handed = await treeUntil((tree, before) => tree.projects.flatMap((p) => p.workspaces.flatMap((w) => w.chats ?? []))
  .find((c) => !before.includes(c.sessionId))?.sessionId, chatsBefore);
check('row 58: Start new session starts a new session from the terminal’s', !!handed && await handDialog.count() === 0, String(handed));
await shot('25-handed-off');

check('no page error', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();

// ── step 2, voice (Chromium, a fake mic) ────────────────────────────────────────────────────
if (clip && chromium) {
  const voiceBrowser = await launchBrowser(playwright.chromium, { headless: true, args: ['--disable-audio-output',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    `--use-file-for-fake-audio-capture=${clip}`] });
  const voiceContext = await voiceBrowser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
  await voiceContext.addInitScript(() => {
    localStorage.setItem('fire.panel-open', 'open');
    localStorage.setItem('fire.home', 'orca');
    localStorage.setItem('fire.terminal.preferences', JSON.stringify({ gpu: 'off' }));
    localStorage.setItem('fire.terminal.device', JSON.stringify({ gpu: 'off' }));
  });
  const voicePage = await voiceContext.newPage();
  const frames = [];
  voicePage.on('websocket', (ws) => {
    if (!ws.url().includes('/api/ws') || ws.url().includes('voice-id-setup')) return;
    const chat = new URL(ws.url()).searchParams.get('conversation_id');
    ws.on('framereceived', (f) => { try { frames.push({ chat, dir: 'in', data: JSON.parse(f.payload) }); } catch {} });
    ws.on('framesent', (f) => { try { const data = JSON.parse(f.payload); if (data.event !== 'media') frames.push({ chat, dir: 'out', data }); } catch {} });
  });
  await voicePage.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await voicePage.waitForSelector('.fm-row[data-session-id], .fm-row--workspace', { timeout: 30000 });
  await showRows(voicePage, agentId);
  await voicePage.locator(`.fm-row[data-session-id="${agentId}"]`).first().click();
  await voicePage.waitForFunction(() => !!document.querySelector('.fm-agent-view [data-fire-terminal]'), null, { timeout: 20000 }).catch(() => {});
  const voiceText = () => voicePage.evaluate(() => [...(document.querySelector('.fm-agent-view .fm-terminal-emulator[data-active] .xterm-rows')?.children ?? [])]
    .map((r) => r.textContent.replace(/ /g, ' ')).join('\n'));
  const until = async (test, timeout) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { const value = await test(); if (value) return value; await voicePage.waitForTimeout(250); }
    return null;
  };
  await voicePage.locator('.fm-agent-dock').getByRole('button', { name: 'Start conversation', exact: true }).click();
  // The clip says "Count slowly from one to thirty"; the listener may write the numbers as digits and lose the first word.
  const heard = await until(async () => /› (count )?slowly from (one|1) to (thirty|30)/i.test(await voiceText()), 45000);
  check('step 2, voice: spoken words go into the agent’s PTY', heard, (await voiceText()).split('\n').filter(Boolean).slice(-3).join(' | '));
  await voicePage.screenshot({ path: `${out}/11-voice-spoken-into-pty.png` });
  const spoken = await until(() => frames.find((f) => f.chat === agentId && f.dir === 'in' && (f.data.event === 'media' || f.data.event === 'media_end')), 45000);
  check('step 2, voice: the reply is spoken, from the agent’s transcript', spoken);
  const listed = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(agentId)}/speech?after_sequence=0`)).json()).speech ?? [];
  check('step 2, voice: the speech log lists the spoken reply', listed.length > 0 && listed.every((e) => e.turnId?.startsWith('native:')),
    `${listed.length} phrase(s)`);
  const barged = await until(() => frames.find((f) => f.chat === agentId && f.dir === 'out' && f.data.event === 'stop'
    && f.data.target === 'playback' && f.data.source === 'barge'), 60000);
  check('step 2, voice: speaking over the reply barges in', barged);
  const esc = await until(async () => /Esc: the line is cleared|■ Interrupted/.test(await voiceText()), 10000);
  check('step 2, voice: the barge-in sends Esc to the PTY', esc, (await voiceText()).split('\n').filter(Boolean).slice(-3).join(' | '));
  await voicePage.screenshot({ path: `${out}/12-voice-barge-in-esc.png` });
  await voiceBrowser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
