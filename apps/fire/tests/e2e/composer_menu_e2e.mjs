// The list over the message box while the user types (packages/ui ComposerMenu.tsx): an app's "/" commands, and "@" files.
// Driven by test_composer_menu.py on the no-Orca fixture engine (no agent, no tokens); the lists, a chat's modes and
// Orca's own commands are made up here, or read from the recordings of the real apps (engine/tests/recordings).
//   node composer_menu_e2e.mjs <base> [<out dir for pictures>]      COMPOSER_MENU_BROWSER=webkit for the Mac shell's engine
// Checks, wide, in a narrow split pane and on a phone, light and dark, with 0, 1, 4 and 80 commands, a 40-character name,
// a 600-character description and none:
//   - the list has the message box's own left and right edge (in a narrow pane its left, and the model picker's width), stands above it, and never leaves the window;
//   - every row has one height and one line, and every description starts at one place; wide, every name is whole;
//   - the chosen row is always in view, and is the one a screen reader is told;
//   - Up, Down, Tab, Enter, Escape, a click, filtering, the space after a command that takes words, a name's colon and capitals, /plan and /default,
//     and Enter in an app whose prompts are sent at once;
//   - "@" draws the same list.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchTestBrowser } from './test_browser.mjs';

const playwright = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const engineName = process.env.COMPOSER_MENU_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const [base, out] = process.argv.slice(2);
if (out) mkdirSync(out, { recursive: true });
const CHAT = 'fx~fixture-history', MENU = '.fm-composer-menu', BOX = '.se-text-composer-widget', FIELD = 'textarea.se-composer-textarea';
const NAME40 = 'summarise-every-open-pull-request-by-age', LONG = 'Reads what changed and says it in plain words. '.repeat(13).slice(0, 600);
assert.equal(NAME40.length, 40);

const recorded = (name) => {
  let most = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (['availableCommands', 'commands'].includes(key) && Array.isArray(value) && value.length > most.length) most = value;
      walk(value);
    }
  };
  walk(JSON.parse(readFileSync(new URL(`../../../../engine/tests/recordings/${name}.json`, import.meta.url), 'utf8')));
  assert.ok(most.length, `${name} has no recorded commands`);
  return most.map(({ name: command, description }) => ({ name: command, kind: 'command', description }));
};
const command = (name, description) => ({ name, kind: 'command', description });
const FOUR = [command('review', 'Review the changes'), command(NAME40, LONG), command('init'), command('compact', 'Compact the conversation')];
const EIGHTY = [...FOUR, ...Array.from({ length: 76 }, (_, i) => ({ ...command(`task-${i + 1}`, i % 9 ? `Runs task ${i + 1}` : LONG), ...(i % 7 ? {} : { sourceTag: 'u' }) }))];
const LISTS = { one: FOUR.slice(0, 1), four: FOUR, eighty: EIGHTY, goose: recorded('acp/goose'), opencode: recorded('acp/opencode'), pi: recorded('pi') };

const browser = await launchTestBrowser(playwright[engineName], { headless: true });
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks += 1; };
const same = (a, b, message) => { assert.deepEqual(a, b, message); checks += 1; };
const near = (a, b) => Math.abs(a - b) <= 0.5;

/** The page on the fixture chat, whose app lists `world.commands`. */
async function open({ width, height, colorScheme = 'light', touch = false }, world) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: touch, isMobile: touch && engineName === 'chromium', reducedMotion: 'reduce', deviceScaleFactor: out ? 2 : 1 });
  // The fixture app lists no commands: its chat says it has some, as an app's tree does (the page reads it from a stream).
  await context.addInitScript((chat) => {
    localStorage.setItem('fire.home', 'fx');
    const parse = JSON.parse;
    const mark = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.sessionId === chat && 'selectable' in node) node.composerPrompts = true;
      Object.values(node).forEach(mark);
    };
    JSON.parse = (words, reviver) => { const read = parse(words, reviver); if (typeof words === 'string' && words.includes('"selectable"')) mark(read); return read; };
  }, CHAT);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  world.errors = [];
  world.sent = [];
  page.on('pageerror', (error) => world.errors.push(error.message));
  await page.route(/\/api\/chats\/[^/]+\/commands$/, (route) => route.fulfill({ json: { commands: world.commands } }));
  await page.route('**/api/turn', (route) => { world.sent.push(route.request().postDataJSON()?.text); return route.fulfill({ json: { ok: true } }); });
  await page.goto(base);
  await page.waitForFunction(async () => (await (await fetch('/api/surface')).json()).doors?.fire >= 1);
  const act = (action, args) => fetch(`${base}/api/surface`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ operation: 'invoke', action, arguments: args }) }).then((response) => response.json());
  for (let tries = 0; (await act('chats.open', { chat: CHAT })).ok === false; tries += 1) { assert.ok(tries < 40, 'the chat did not open'); await page.waitForTimeout(500); }
  await page.locator(FIELD).first().waitFor();
  await page.waitForTimeout(500);
  return { page, act, context, field: page.locator(FIELD).first(), menu: page.locator(MENU) };
}

/** Types over what is there, as a user does. */
async function type(t, words) {
  await t.field.fill('');
  await t.field.focus();
  await t.page.keyboard.type(words);
}

/** Until these commands, and no list from before, are there. */
const listed = (t, commands) => t.page.waitForFunction(([MENU, names]) => {
  const rows = [...document.querySelectorAll(`${MENU} [role="option"] .fm-overlay-item-name`)].map((name) => name.textContent);
  return rows.length === names.length && rows.every((name, i) => name === `/${names[i]}`);
}, [MENU, commands.map((row) => row.name)]);

const look = (page) => page.evaluate(([MENU, BOX, FIELD]) => {
  const box = (node) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height }; };
  const menu = document.querySelector(MENU), list = menu.querySelector('[role="listbox"]'), field = document.querySelector(FIELD);
  const words = (node) => { const range = document.createRange(); range.selectNodeContents(node); const rects = [...range.getClientRects()]; return { left: Math.min(...rects.map((r) => r.left)), middle: (rects[0].top + rects[0].bottom) / 2, lines: new Set(rects.map((r) => Math.round(r.top))).size }; };
  const chosen = list.querySelector('[aria-selected="true"]');
  return {
    window: { width: innerWidth, height: innerHeight }, menu: box(menu), box: box(document.querySelector(BOX)), field: box(field), list: box(list),
    rows: [...list.querySelectorAll('[role="option"]')].map((row) => {
      const name = row.querySelector('.fm-overlay-item-name'), detail = row.querySelector('.fm-overlay-item-secondary');
      return { ...box(row), said: name.textContent, cut: name.scrollWidth > name.clientWidth, name: words(name), detail: detail && words(detail),
        inside: [name, detail].filter(Boolean).every((node) => box(node).top >= box(row).top + 2 && box(node).bottom <= box(row).bottom - 2),
        ends: detail && box(detail).right, fonts: [name, detail].filter(Boolean).map((node) => getComputedStyle(node).fontFamily) };
    }),
    chosen: chosen && { ...box(chosen), id: chosen.id, fill: getComputedStyle(chosen).backgroundColor }, plain: getComputedStyle(menu).backgroundColor, scrolls: list.scrollHeight > list.clientHeight + 1,
    field_: { controls: field.getAttribute('aria-controls'), active: field.getAttribute('aria-activedescendant'), kind: field.getAttribute('aria-haspopup') },
    list_: { id: list.id, label: list.getAttribute('aria-label') }, dialog: menu.closest('[role="dialog"]') !== null, focused: document.activeElement === field,
    font: getComputedStyle(document.body).fontFamily,
  };
}, [MENU, BOX, FIELD]);

/** Everything that holds for the list however it was opened. */
function whole(seen, at, wide) {
  ok(near(seen.menu.left, seen.box.left) && near(seen.menu.right - seen.menu.left, seen.box.right - seen.box.left < 396 && seen.window.width >= 412 ? 396 : seen.box.right - seen.box.left), `${at}: the list is ${seen.menu.left}–${seen.menu.right}, the message box ${seen.box.left}–${seen.box.right}`);
  ok(seen.menu.top >= 0 && seen.menu.left >= 0 && seen.menu.right <= seen.window.width, `${at}: the list leaves the window`);
  ok(seen.menu.bottom <= seen.box.top && seen.menu.bottom <= seen.field.top, `${at}: the list covers the message box`);
  same([...new Set(seen.rows.map((row) => Math.round(row.height * 10) / 10))].length, 1, `${at}: rows of several heights (${[...new Set(seen.rows.map((row) => row.height))]})`);
  const starts = seen.rows.filter((row) => row.detail).map((row) => row.detail.left);
  ok(starts.every((left) => near(left, starts[0])), `${at}: descriptions start at ${[...new Set(starts)]}`);
  ok(seen.rows.every((row) => near(row.name.left, seen.rows[0].name.left)), `${at}: names start at several places`);
  ok(seen.rows.every((row) => row.name.lines === 1 && (!row.detail || (row.detail.lines === 1 && row.ends <= row.right))), `${at}: a row takes more than its lines`);
  ok(seen.rows.every((row) => row.inside), `${at}: words touch their row's edge`);
  if (wide) ok(seen.rows.every((row) => !row.detail || Math.abs(row.name.middle - row.detail.middle) <= 1.5), `${at}: a name and its description are not on one line`);
  if (wide) ok(seen.rows.every((row) => !row.cut), `${at}: a name is cut: ${seen.rows.filter((row) => row.cut).map((row) => row.said)}`);
  ok(seen.rows.every((row) => row.fonts.every((font) => font === seen.rows[0].fonts[0] && !/mono/i.test(font.split(',')[0]))), `${at}: the type is not Fire's`);
  ok(seen.chosen && seen.chosen.top >= seen.list.top - 0.5 && seen.chosen.bottom <= seen.list.bottom + 0.5, `${at}: the chosen row is out of view`);
  ok(!/^(transparent|rgba\(.*, 0\))$/.test(seen.chosen.fill) && seen.chosen.fill !== seen.plain, `${at}: the chosen row looks like the others (${seen.chosen.fill})`);
  same(seen.field_, { controls: seen.list_.id, active: seen.chosen.id, kind: 'listbox' }, `${at}: what the field tells a screen reader`);
  ok(seen.list_.label && !seen.dialog && seen.focused, `${at}: a named list, no dialog, the keyboard still in the message box`);
}

const VIEWS = {
  desktop: { width: 1440, height: 900 }, 'desktop-dark': { width: 1440, height: 900, colorScheme: 'dark' },
  phone: { width: 390, height: 844, touch: true }, 'phone-dark': { width: 390, height: 844, touch: true, colorScheme: 'dark' },
  pane: { width: 1100, height: 900, split: true }, 'pane-dark': { width: 1100, height: 900, split: true, colorScheme: 'dark' }, low: { width: 1440, height: 420 },
};
const measured = [];
let server;
try {
  for (const [view, size] of Object.entries(VIEWS)) {
    const world = { commands: [] }, t = await open(size, world);
    if (size.split) {
      const split = await t.act('panes.split', { chat: CHAT, side: 'right' });
      if (split.ok === false) {
        const other = await (await fetch(`${base}/api/workspaces/start`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ worktree: 'fx~fixture', agent: 'fixture', prompt: 'Beside' }) })).json();
        for (let tries = 0; (await t.act('panes.split', { chat: other.sessionId, side: 'right' })).ok === false; tries += 1) { assert.ok(tries < 40, 'no split'); await t.page.waitForTimeout(500); }
        await t.act('chats.open', { chat: CHAT });
      }
      await t.page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 2);
      await t.page.waitForTimeout(600);
    }
    await type(t, '/');
    await t.page.waitForTimeout(400);
    same(await t.menu.count(), 0, `${view}: no commands, no list`);
    for (const [name, commands] of Object.entries(LISTS)) {
      const at = `${view}, ${name}`;
      await t.field.fill('');
      world.commands = commands;
      await type(t, '/');
      await listed(t, commands);
      const seen = await look(t.page);
      same(seen.rows.length, commands.length, `${at}: every command has its row`);
      whole(seen, at, view.startsWith('desktop'));
      if (name === 'eighty') ok(seen.scrolls, `${at}: a long list scrolls`);
      measured.push({ at, box: [seen.box.left, seen.box.right], menu: [seen.menu.left, seen.menu.right], row: seen.rows[0].height, descriptions: seen.rows.find((row) => row.detail)?.detail.left });
      if (out) await t.page.screenshot({ path: `${out}/${view}-${name}.png` });
    }
    // The keys, down past the last row and back over the first: the chosen row is always seen.
    world.commands = EIGHTY;
    await type(t, '/');
    await listed(t, EIGHTY);
    for (const [key, times] of [['ArrowDown', 30], ['ArrowUp', 31], ['ArrowUp', 5], ['ArrowDown', 6]]) {
      for (let i = 0; i < times; i += 1) await t.page.keyboard.press(key);
      whole(await look(t.page), `${view}, ${key} ${times}`, false);
      if (out && key === 'ArrowDown' && times === 30) await t.page.screenshot({ path: `${out}/${view}-scrolled.png` });
    }
    same(await t.menu.locator('[aria-selected="true"] .fm-overlay-item-name').textContent(), '/review', `${view}: round to the first again`);
    same(world.errors, [], view);
    await t.context.close();
  }

  // What the keys do, in an app whose prompts are sent at once (every connected app).
  const said = (page) => page.locator(`${MENU} [aria-selected="true"] .fm-overlay-item-name`);
  const names = (t) => t.menu.locator('.fm-overlay-item-name').allTextContents();
  const value = (t) => t.field.inputValue();
  const chosen = async (t, name, message) => { await said(t.page).filter({ hasText: new RegExp(`^${name}$`) }).waitFor({ timeout: 5000 }).then(() => { checks += 1; }, async () => assert.fail(`${message ?? name}: the list has ${await names(t)}`)); };
  const opened = async (t, words, first) => { await type(t, words); await chosen(t, first); };
  const gone = (t, message) => t.menu.waitFor({ state: 'detached', timeout: 3000 }).then(() => { checks += 1; }, () => assert.fail(message));
  const holds = async (read, wanted, message) => { let last; for (const end = Date.now() + 5000; Date.now() < end;) { last = await read(); if (JSON.stringify(last) === JSON.stringify(wanted)) break; await new Promise((resolve) => setTimeout(resolve, 50)); } same(last, wanted, message); };
  const world = { commands: [...FOUR, ...LISTS.goose.filter((row) => row.name !== 'compact')] }, t = await open(VIEWS.desktop, world);
  await opened(t, '/', '/review');
  for (let i = 0; i < 4; i += 1) await t.page.keyboard.press('ArrowDown');
  await t.page.keyboard.type('re');
  await chosen(t, '/review', 'typing on chooses the best match, not the row that was chosen before');
  await t.page.keyboard.press('Tab');
  await holds(() => value(t), '/review ', 'Tab writes the command, and a space for what follows it');
  await gone(t, 'Tab leaves the list open');
  await opened(t, '/comp', '/compact');
  await t.page.keyboard.press('Escape');
  await gone(t, 'Escape leaves the list open');
  same(await value(t), '/comp', 'Escape keeps the words');
  await t.page.keyboard.type('a');
  await t.menu.locator('[role="option"]', { hasText: '/compact' }).click();
  await holds(() => value(t), '/compact ', 'a click writes the command');
  ok(await t.field.evaluate((field) => document.activeElement === field), 'the keyboard stays in the message box after a click');
  await gone(t, 'a click leaves the list open');
  await opened(t, '/init', '/init');
  await t.page.keyboard.press('Enter');
  await holds(() => world.sent.map((words) => words?.trim()), ['/init'], 'Enter in an app of prompts takes the command and sends it');
  world.commands = [command('plugin:Skill-one', 'One'), command('plugin:Skill', 'The other'), command('init'), command('memory'), command('memory show', 'Show the memory')];
  await opened(t, '/plugin:', '/plugin:Skill-one');
  await t.page.keyboard.type('sKill');
  await chosen(t, '/plugin:Skill', 'a colon and other capitals keep the list, the whole name first');
  await t.page.keyboard.press('Enter');
  await holds(() => world.sent.map((words) => words?.trim()), ['/init', '/plugin:Skill'], 'Enter sends the name with its own capitals');
  await opened(t, '/show', '/memory show');
  await t.page.keyboard.press('Tab');
  await holds(() => value(t), '/memory show ', 'Tab writes a name of several words whole');
  await opened(t, '/mshow', '/memory show');
  await t.page.keyboard.press('Enter');
  await holds(() => world.sent.at(-1)?.trim(), '/memory show', 'and Enter sends it whole');
  await opened(t, '/memory', '/memory');
  same(await names(t), ['/memory', '/memory show'], 'the name typed whole first');
  await t.page.keyboard.type(' ');
  await gone(t, 'a space leaves the list open');
  await type(t, 'and/or');
  await t.page.waitForTimeout(300);
  same(await t.menu.count(), 0, 'a slash inside words opens nothing');

  // "@": the same list.
  await t.page.route(/\/api\/chats\/[^/]+\/files\/(list|search)/, (route) => route.fulfill({ json: { items: Array.from({ length: 30 }, (_, i) => ({ name: `${i % 2 ? 'a-much-longer-name-' : 'note-'}${i}.md`, path: `docs/${'deep/'.repeat(i % 9)}${i % 2 ? 'a-much-longer-name-' : 'note-'}${i}.md` })) } }));
  await type(t, '@no');
  await t.menu.locator('[role="option"]').nth(29).waitFor({ state: 'attached' });
  const files = await look(t.page);
  whole(files, 'files', true);
  same(files.list_.label, 'Files', 'the list says what it holds');
  if (out) await t.page.screenshot({ path: `${out}/desktop-files.png` });
  await t.page.keyboard.press('ArrowDown');
  await t.page.keyboard.press('Enter');
  await holds(() => value(t), '@docs/deep/a-much-longer-name-1.md ', 'Enter writes the chosen file');
  same(world.errors, [], 'no page errors');

  // An Orca chat's: its modes, Orca's own commands before the app's, the space a command that takes words gets.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  server = await createServer({ root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  await server.listen();
  const html = await server.transformIndexHtml('/orca-chat', '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/tests/e2e/composer_menu_fixture.tsx"></script></body></html>');
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } }), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/orca-chat', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(new URL('orca-chat', server.resolvedUrls.local[0]).href);
  const orca = { page, field: page.locator(FIELD), menu: page.locator(MENU) };
  await orca.field.waitFor({ timeout: 60000 });
  const asked = () => page.evaluate(() => window.asked.map(({ path, body }) => [path.split('/').at(-1), body.key ?? body.command ?? body.change?.kind, body.value ?? body.change?.objective ?? null]));
  const sent = () => page.evaluate(() => window.sent);
  await opened(orca, '/', '/plan');
  same(await names(orca), ['/plan', '/default', '/clear', '/compact', '/goal', '/review', '/notes', '/tidy:Notes-all', '/tidy:Notes', '/Ship.it/v2', '/skill:draw', '/memory show'], 'the modes, then Orca\'s own, then the app\'s, each name once');
  same(await orca.menu.locator('.fm-overlay-item-secondary').nth(6).textContent(), '[project] Write the notes', 'where a command comes from stands before what it says');
  whole(await look(page), 'an Orca chat', true);
  if (out) await page.screenshot({ path: `${out}/orca-chat.png` });
  await opened(orca, '/pla', '/plan');
  await page.keyboard.press('Enter');
  await holds(() => value(orca), '', 'a mode leaves the message box empty');
  await opened(orca, '/def', '/default');
  await orca.menu.locator('[role="option"]').first().click();
  await holds(asked, [['options', 'interactionMode', 'plan'], ['options', 'interactionMode', 'default']], '/plan and /default set the mode');
  same(await sent(), [], 'and send nothing');
  await opened(orca, '/rev', '/review');
  await page.keyboard.press('Enter');
  await holds(() => value(orca), '/review ', 'a command that takes words gets its space');
  same(await sent(), [], 'and waits for them');
  await opened(orca, '/no', '/notes');
  await page.keyboard.press('Tab');
  await holds(() => value(orca), '/notes', 'one that takes none gets no space');
  await gone(orca, 'a picked command leaves the list open');
  await page.keyboard.press('Enter');
  await holds(sent, ['/notes'], 'and the next Enter sends it');
  // A name's colon, dots, slashes and capitals: the list stays, whatever the case typed; Enter writes the name as it is.
  await opened(orca, '/tidy', '/tidy:Notes-all');
  for (const [key, first] of [[':', '/tidy:Notes-all'], ['n', '/tidy:Notes-all'], ['OTES', '/tidy:Notes']]) { await page.keyboard.type(key); await chosen(orca, first, `"${key}" typed on`); }
  same(await names(orca), ['/tidy:Notes', '/tidy:Notes-all'], 'the name typed whole comes first');
  await page.keyboard.press('Enter');
  await holds(() => value(orca), '/tidy:Notes', 'Enter writes the name with its own capitals');
  same(await sent(), ['/notes'], 'and does not send it yet');
  await opened(orca, '/ship.IT/v', '/Ship.it/v2');
  await opened(orca, '/PLA', '/plan');
  // The one matching rule, as in a connected app: the start of a name, then the middle, then the letters scattered.
  await type(orca, '/no');
  await chosen(orca, '/notes');
  same(await names(orca), ['/notes', '/tidy:Notes-all', '/tidy:Notes'], 'a name that starts so stands before one that has it in the middle');
  await opened(orca, '/mshow', '/memory show');
  await page.keyboard.press('Enter');
  await holds(() => value(orca), '/memory show', 'a name of several words is written whole');
  same(await sent(), ['/notes'], 'and not sent yet');
  await type(orca, '/memory');
  await chosen(orca, '/memory show');
  await page.keyboard.type(' ');
  await gone(orca, 'a space leaves the list open');
  await opened(orca, '/skill', '/skill:draw');
  await page.keyboard.type(':');
  await gone(orca, '"/skill:" is the skills list\'s: two lists open');
  await type(orca, '/tidy:notes now');
  await gone(orca, 'words after the name leave the list open');
  await opened(orca, '/goa', '/goal');
  await page.keyboard.press('Tab');
  await page.keyboard.type('ship it');
  await page.keyboard.press('Enter');
  await holds(async () => (await asked()).at(-1), ['goal', 'set', 'ship it'], '/goal sets the goal');
  await opened(orca, '/comp', '/compact');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await holds(async () => (await asked()).at(-1), ['conversation-command', 'compact', null], '/compact is Orca\'s');
  await type(orca, '/clear');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: 'Clear conversation?' }).waitFor({ timeout: 5000 });
  same((await sent()).length, 1, 'none of these is sent as a message');
  same(errors, [], 'no page errors');
  for (const row of measured) console.log(JSON.stringify(row));
  console.log(`composer-menu (${engineName}): ${checks} checks passed`);
} finally {
  await browser.kill();
  await server?.close();
}
