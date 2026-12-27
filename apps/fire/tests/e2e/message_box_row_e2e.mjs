// The message box's control row, as the page draws it, for every app Fire connects (test_message_box_row_page.py).
// The row is written down once, in engine/tests/message_box_row.json: attach at the far left, send at the far right, the
// settings between them equally spaced, the context ring with the model and its effort as one piece. At each moment of a
// chat, at each step of the ladder, for every app: what the engine gives the page is in its place, a place stays empty only
// where the app's features.json says why (the engine's test holds that file to it), and the pieces stand as written.
//
//   node message_box_row_e2e.mjs <plan.json>
//   {"phase": "chat" | "old", "base", "row": <the row's file>, "shots": <folder>, "out": <file>, "apps": [{"app", "name", "chat": <id>|null, "empty": {moment: [places]}}]}
//   "empty": what may be, for the reasons in the app's features.json
//
// "chat" plays a new chat, a turn and a running turn, and writes the chats' ids to `out`; "old" opens them again. Both write
// the rows of all apps under each other, `message-box-<moment>-<width>.png` in `shots` (and with names long enough to be cut).
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { audit, faults, readRow } from './composer_row.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const rule = JSON.parse(readFileSync(plan.row, 'utf8'));
const { get, newChat, open } = engine(() => plan.base);
mkdirSync(plan.shots, { recursive: true });

const WIDTHS = [1440, 1280, 1160, 1040, 920, 800, 720, 640, 560, 480, 400];
const PICTURED = { 'its own names': [1440, 1040], 'long names': [1040] }; // a wide window, a narrower one, and names that are cut
// Names as short and as long as a model and a voice have them, over the app's own.
const NAMES = { 'its own names': null, 'short names': { model: 'Pro', voice: 'Ada' }, 'long names': { model: 'Claude Opus 5.6 Preview Latest', voice: 'Alexandrina of the North' } };
let checks = 0;
const failed = [], pictures = {}, chats = {}, steps = new Set();
const check = (ok, words) => { checks += 1; if (!ok) { failed.push(words); console.log(`FAIL ${words}`); } };

const browser = await launchTestBrowser(chromium, { headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(15000);
page.on('pageerror', (error) => check(false, `a page error: ${error.message}`));
// Other names for the model and the voice, put into whatever tells the page of them.
let named = null;
function renamed(value) {
  if (Array.isArray(value)) return value.map(renamed);
  if (!value || typeof value !== 'object') return value;
  const out = Object.fromEntries(Object.entries(value).map(([key, one]) => [key, renamed(one)]));
  if (Array.isArray(out.models) && 'model' in out) {
    out.models = (out.models.length ? out.models : [{ id: out.model, efforts: [] }]).map((row) => ({ ...row, label: named.model }));
  }
  return out;
}
const again = (text) => { try { return named ? JSON.stringify(renamed(JSON.parse(text))) : text; } catch { return text; } };
await page.route(/\/api\/(companion-projection|chats\/[^/]+\/options)(\?|$)/, async (route) => {
  const response = await route.fetch();
  return route.fulfill({ response, body: again(await response.text()) });
});
await page.route(/\/api\/chats\/[^/]+\/speech(\?|$)/, async (route) => {
  const response = await route.fetch(), body = await response.json();
  return route.fulfill({ response, json: named ? { ...body, voice: 'named', voices: [{ ...(body.voices ?? [])[0], id: 'named', name: named.voice, language: body.language }] } : body });
});
await page.routeWebSocket(/\/api\/companion-projection/, (socket) => {
  const server = socket.connectToServer();
  server.onMessage((message) => socket.send(typeof message === 'string' ? again(message) : message));
});
const pane = page.locator('.fm-transcript-viewport').first(), box = page.locator('textarea.se-composer-textarea').first();

async function show(chat) {
  await page.goto(plan.base);
  await open(chat);
  await page.locator('.fm-model-trigger').first().waitFor({ state: 'attached', timeout: 20000 });
  const panel = page.getByRole('button', { name: 'Hide panel', exact: true });
  if (await panel.count()) await panel.click();
  await sleep(600);
}

/** The row at every width, held to the rule and to what the engine gives the page for this chat now. */
async function hold(target, moment, chat, names) {
  const { name } = target;
  const options = await get(`/api/chats/${encodeURIComponent(chat)}/options`);
  const modelName = named?.model ?? options.models?.find((one) => one.id === options.model)?.label ?? options.model ?? '';
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 1000 });
    await sleep(80);
    const said = `${name}, ${moment}, ${names}, ${width}px`;
    let seen = await readRow(page, rule);
    const { issues } = await audit(page);
    check(issues.length === 0, `${said}: ${issues.join('; ')}`);
    steps.add(seen.step);
    if (seen.step === 'Folded') { // the row is behind the tab
      await page.locator('.fm-composer-tab').click();
      await sleep(80);
      seen = await readRow(page, rule);
      check(seen.revealed, `${said}: the tab shows the row`);
    }
    for (const fault of faults(seen, rule)) check(false, `${said} (${seen.step}): ${fault}`);
    for (const piece of rule.pieces) if (!piece.place && !seen.pieces.some((one) => one.name === piece.name)) check(false, `${said} (${seen.step}): no ${piece.name}`);
    for (const [place, { option, notAt = [], notIn = {} }] of Object.entries(rule.places)) {
      if (notAt.includes(seen.step)) continue;
      if (option === 'effort' && options.effort === 'default' && /\bdefault\b/i.test(modelName)) { // the model's name says it already
        check(!seen.places[place], `${said} (${seen.step}): the default ${place} is said twice`);
        continue;
      }
      check(seen.places[place] || moment in notIn || target.empty[moment].includes(place), `${said} (${seen.step}): ${place} is empty, and the app's features.json doesn't say why`);
      check(!!options[option] === seen.places[place], `${said} (${seen.step}): ${place} is ${seen.places[place] ? 'drawn, and the engine has none' : 'missing, and the engine gives it'}`);
    }
    if (seen.revealed) { await page.keyboard.press('Escape'); await page.locator('.fm-transcript-viewport').first().click({ position: { x: 4, y: 4 } }).catch(() => null); }
    if (named && !seen.revealed && seen.step !== 'Compact') {
      const words = seen.labels.map(({ text }) => text);
      check(words.includes(named.model) && words.includes(named.voice), `${said}: the names under test are drawn (${words})`);
    }
    if (PICTURED[names]?.includes(width)) {
      (pictures[`${moment}-${width}${names === 'its own names' ? '' : `-${names.replace(' ', '-')}`}`] ??= []).push([name, (await page.locator('.se-control-dock').first().screenshot()).toString('base64')]);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
}

async function say(words) {
  await waitFor(() => box.isEnabled(), 15000);
  await box.fill(words);
  await box.press('Enter');
}

for (const target of plan.apps) {
  const before = failed.length;
  try {
    if (plan.phase === 'old') {
      await show(target.chat);
      await hold(target, 'old', target.chat, 'its own names');
    } else {
      const chat = chats[target.app] = await newChat(target.app);
      await show(chat);
      await hold(target, 'new', chat, 'its own names');
      await say('WAVE2_A_COMMAND_OUTPUT');
      const allow = page.locator('[data-widget-body="consent-approval"] .fm-approval-button[data-primary="true"]').first();
      const done = await waitFor(async () => {
        if (await allow.count()) await allow.click().catch(() => null);
        return (await pane.getByText('Three notes.').count()) > 0 && !(await page.locator('.se-composer-turn-stop').count());
      }, 30000);
      check(done, `${target.name}: its first turn ends`);
      await sleep(500);
      for (const [names, given] of Object.entries(NAMES)) {
        named = given;
        if (given) await show(chat);
        await hold(target, 'after', chat, names);
      }
      named = null;
      await show(chat);
      await say('Count from one to thirty');
      check(await waitFor(async () => (await pane.getByText(/One, two/).count()) > 0, 15000), `${target.name}: its second turn runs`);
      await hold(target, 'during', chat, 'its own names');
      await page.getByRole('button', { name: 'Stop current turn' }).first().click();
      await waitFor(async () => !(await page.locator('.se-composer-turn-stop').count()), 15000);
    }
  } catch (error) {
    check(false, `${target.name} stopped: ${String(error).slice(0, 400)}`);
    await page.screenshot({ path: `${plan.shots}/${target.app}-broke.png` }).catch(() => null);
  }
  console.log(`${failed.length === before ? 'ok  ' : 'FAIL'} ${target.name}`);
}
if (plan.phase === 'chat') for (const step of rule.steps.slice(1)) check(steps.has(step), `the widths reach ${step}`);

// Every app's row under the one before it: the same chat at the same width.
const sheet = await browser.newPage({ deviceScaleFactor: 1 });
for (const [name, rows] of Object.entries(pictures)) {
  await sheet.setViewportSize({ width: 1180, height: 200 });
  await sheet.setContent(`<body style="margin:0;padding:16px;background:#fff;font:13px system-ui;color:#333">${rows.map(([app, png]) =>
    `<div style="margin:12px 0 4px">${app}</div><img style="display:block;max-width:100%" src="data:image/png;base64,${png}">`).join('')}`);
  await sheet.screenshot({ path: `${plan.shots}/message-box-${name}.png`, fullPage: true });
}
if (plan.out) writeFileSync(plan.out, JSON.stringify(chats));
console.log(`message box row (${plan.phase}): ${checks - failed.length}/${checks} checks passed, at ${[...steps]}; pictures in ${plan.shots}`);
process.exit(failed.length ? 1 : 0); // the browser goes with this process
