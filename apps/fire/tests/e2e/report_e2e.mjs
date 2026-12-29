// The report about Fire, on the no-Orca test engine with a stand-in inbox. Driven by test_report.py.
//   node report_e2e.mjs <base> <inbox> <worlds.json>
// In Chromium, light and dark, 1440, 760 and 390 wide: empty, and as an agent opens it; the report itself stands open
// under the person's words; no agent and no made-up press sends it; the person's Send sends exactly what stood there, once.
// A picture of each, and of three made-up computers (report_worlds.py), in .gate/report/.
// First in WebKit too (the iPhone, the iPad and the Mac app draw with it), on a phone, a tablet and a laptop: the window
// is as high as what it holds or as the screen, and a long report scrolls over its buttons.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const { chromium, webkit } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const [base, inbox, drawn] = process.argv.slice(2);
const worlds = JSON.parse(fs.readFileSync(drawn, 'utf8'));
const shots = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..'), '.gate/report');
fs.mkdirSync(shots, { recursive: true });

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const agent = async (action, args = {}) => (await fetch(`${base}/api/surface`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify({ operation: 'invoke', action, arguments: args }) })).json();
const arrived = async () => (await fetch(inbox)).json();
/** The words of a Markdown text, as a page draws them: a heading, a line's label and value, a table's cells. */
const words = (text) => text.split('\n').filter((line) => line && !/^\| -/.test(line)).flatMap((line) => line.startsWith('|')
  ? line.split('|').map((cell) => cell.trim()).filter(Boolean) : [line.replace(/^#+ |^- |\*\*|`/g, '').trim()]);
const plain = (text) => text.replace(/\s+/g, ' ');
const HAPPENED = 'After I stop talking it takes about ten seconds before my words show.';

async function open(browser, mode, width, height = 900) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: mode, reducedMotion: 'reduce', deviceScaleFactor: 2 });
  await context.addInitScript((mode) => localStorage.setItem('constellation.appearance.mode', mode), mode);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/settings/shared**', (route) => route.fulfill({ json: { ok: true, revision: 1, values: { 'constellation.appearance.mode': mode } } }));
  await page.goto(base);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().waitFor({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  return { context, page, errors };
}

async function help(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  await panel.waitFor();
  const wide = panel.getByRole('button', { name: 'Updates & help', exact: true });
  if (await wide.isVisible().catch(() => false)) await wide.click();
  else {
    await panel.getByRole('button', { name: 'Fire sections', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Updates & help', exact: true }).click();
  }
  const row = panel.locator('.fr-row', { hasText: 'Report a problem' });
  await row.waitFor();
  return row;
}
const dialogOf = (page) => page.getByRole('dialog', { name: 'Report a problem', exact: true });
const ready = (dialog) => heading(dialog, 'Fire report').waitFor();
const heading = (dialog, name) => dialog.getByRole('heading', { name, exact: true });
const inView = async (dialog, name) => {
  const box = await dialog.getByRole('button', { name, exact: true }).boundingBox();
  const view = dialog.page().viewportSize();
  return !!box && box.y >= 0 && box.y + box.height <= view.height && box.x >= 0 && box.x + box.width <= view.width;
};
/** What is wider than its place and has no scroll of its own. */
const spills = (dialog) => dialog.evaluate((element) => [...element.querySelectorAll('*')].filter((one) => one.scrollWidth > one.clientWidth + 1
  && getComputedStyle(one).overflowX === 'visible' && getComputedStyle(one).display !== 'inline' && one.clientWidth && !one.closest('table')).map((one) => one.className || one.tagName));

/** Which of these a person can't see whole: out of the window, or out of the screen. */
const unseenIn = async (dialog, parts) => {
  const view = dialog.page().viewportSize(), frame = await dialog.boundingBox();
  const within = (box, x, y, width, height) => box && box.height > 0 && box.x >= x - 1 && box.y >= y - 1 && box.x + box.width <= x + width + 1 && box.y + box.height <= y + height + 1;
  const out = within(frame, 0, 0, view.width, view.height) ? [] : ['the window'];
  for (const [name, part] of Object.entries(parts)) {
    const box = await part.boundingBox();
    if (!within(box, 0, 0, view.width, view.height) || !within(box, frame.x, frame.y, frame.width, frame.height)) out.push(name);
  }
  return out.length ? `${out.join(', ')}; the window is ${Math.round(frame.width)}x${Math.round(frame.height)}` : '';
};

for (const engine of [chromium, webkit]) {
  const browser = await launchBrowser(engine);
  try {
    for (const mode of ['light', 'dark']) for (const [width, height] of [[390, 844], [1024, 1366], [1280, 800]]) {
      const tag = `${engine.name()}-${mode}-${width}x${height}`;
      const { context, page, errors } = await open(browser, mode, width, height);
      // The longest of the made-up reports: more than any of these screens holds.
      await page.route('**/api/help/report', (route) => route.fulfill({ json: Object.values(worlds).sort((a, b) => b.report.length - a.report.length)[0] }));
      await (await help(page)).getByRole('button', { name: 'Open', exact: true }).click();
      const dialog = dialogOf(page);
      await heading(dialog, 'Fire report').waitFor({ state: 'attached' });
      await page.screenshot({ path: path.join(shots, `window-${tag}.png`) });
      const foot = { Send: dialog.getByRole('button', { name: 'Send', exact: true }), Download: dialog.getByRole('button', { name: 'Download', exact: true }) };
      const top = { title: heading(dialog, 'Report a problem'), Close: dialog.getByRole('button', { name: 'Close', exact: true }), ...foot };
      const missing = await unseenIn(dialog, { ...top, 'the text field': dialog.getByLabel('What happened?'), 'the report': heading(dialog, 'Fire report') });
      check(`${tag}: the title, the text field, the report and the buttons are in the window and on the screen`, !missing, missing);
      const scrolled = await dialog.locator('.fm-settings-page-content').evaluate((element) => { element.scrollTop = element.scrollHeight; return element.scrollTop; });
      const end = await unseenIn(dialog, { ...top, 'the report’s last line': dialog.locator('.fm-settings-page-content :is(li, p, td)').last() });
      check(`${tag}: a long report scrolls to its end, under the title and over the buttons`, scrolled > 0 && !end, end || `${scrolled}`);
      await page.screenshot({ path: path.join(shots, `window-${tag}-end.png`) });
      if (width === 390) { // the phone's keyboard takes its part of the screen
        await dialog.getByLabel('What happened?').click();
        await page.setViewportSize({ width, height: 500 });
        const typing = await unseenIn(dialog, { ...top, 'the text field': dialog.getByLabel('What happened?') });
        check(`${tag}: the title, the text field and the buttons stay in view with the keyboard up`, !typing, typing);
        await page.screenshot({ path: path.join(shots, `window-${tag}-keyboard.png`) });
      }
      check(`${tag}: no page error`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally { await browser.close(); }
}

const browser = await launchBrowser(chromium);
try {
  for (const mode of ['light', 'dark']) for (const width of [1440, 760, 390]) {
    const tag = `${mode}-${width}`;
    const { context, page, errors } = await open(browser, mode, width);
    const row = await help(page);
    await page.screenshot({ path: path.join(shots, `help-${tag}.png`) });
    await row.getByRole('button', { name: 'Open', exact: true }).click();
    const dialog = dialogOf(page);
    await ready(dialog);
    check(`${tag}: the report stands open, in no frame`, await heading(dialog, 'Hardware').isVisible() && await dialog.locator('details, pre, .fm-settings-page-card').count() === 0);
    check(`${tag}: empty, nothing to send yet`, await dialog.getByRole('button', { name: 'Send', exact: true }).isDisabled()
      && await dialog.getByRole('button', { name: 'Download', exact: true }).isEnabled());
    const box = await dialog.boundingBox();
    check(`${tag}: inside the window`, box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 900, JSON.stringify(box));
    const reach = await spills(dialog);
    check(`${tag}: nothing wider than its place`, reach.length === 0, reach.join(' '));
    await page.screenshot({ path: path.join(shots, `empty-${tag}.png`) });
    // An agent fills it in while it stands open and empty.
    const answer = await agent('help.report', { happened: HAPPENED });
    check(`${tag}: an agent fills it in`, answer.ok && await dialog.getByLabel('What happened?').inputValue() === HAPPENED, JSON.stringify(answer).slice(0, 200));
    await page.screenshot({ path: path.join(shots, `filled-${tag}.png`) });
    await heading(dialog, 'Errors').scrollIntoViewIfNeeded();
    check(`${tag}: Send and Download are in view at the report's end`, await inView(dialog, 'Send') && await inView(dialog, 'Download'));
    check(`${tag}: no page error`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  const { context, page, errors } = await open(browser, 'light', 1440);
  const opened = await agent('help.report', { happened: HAPPENED });
  const dialog = dialogOf(page);
  await ready(dialog);
  const shown = plain(await dialog.locator('.fm-settings-page-content').evaluate((element) => {
    // A cell, a line and a heading end where they are drawn to: a space between them.
    const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), out = [];
    while (walk.nextNode()) out.push(walk.currentNode.data);
    return out.join(' ');
  }));
  check('an agent opens it over the chat, and says who sends', opened.ok && /Only you can send it/.test(opened.result.said));
  check('its words stay once the person has some', (await agent('help.report', { happened: 'Other words' })).code === 'unavailable'
    && await dialog.getByLabel('What happened?').inputValue() === HAPPENED);
  const controls = (await agent('controls.inspect', {})).result?.controls ?? [];
  const hand = controls.filter((control) => /"Send"/.test(JSON.stringify(control)));
  const pressed = [];
  for (const { handle } of hand) pressed.push((await agent('controls.activate', { handle })).code);
  check('an agent’s hand on the window finds Send and can’t press it', hand.length === 1 && hand[0].humanOnly === true && pressed[0] === 'control_human_only', JSON.stringify({ hand, pressed }).slice(0, 400));
  await page.evaluate(() => [...document.querySelectorAll('dialog button')].find((button) => button.textContent === 'Send').click());
  await page.waitForTimeout(400);
  check('a made-up press sends nothing', (await arrived()).length === 0);
  await dialog.getByLabel('What happened?').fill(`${HAPPENED} Since the update.`);
  const answerTo = dialog.getByLabel('Email for an answer');
  check('no address unless the person gives one', await answerTo.inputValue() === '');
  await answerTo.fill('person@example.test');
  const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download', exact: true }).click()]);
  const kept = fs.readFileSync(await file.path(), 'utf8');
  check('the download has a normal name', file.suggestedFilename() === 'fire-report.md');
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await dialog.getByText('Sent', { exact: true }).waitFor();
  check('Sent, and nothing else to press', await dialog.getByRole('button').count() === 1);
  await page.screenshot({ path: path.join(shots, 'sent-light-1440.png') });
  const [first, ...more] = await arrived();
  check('one report arrived', first?.method === 'POST' && more.length === 0);
  const said = `${HAPPENED} Since the update.`, { message, answerTo: address, facts, ...other } = first.body;
  check('it holds the person’s words, their address and the text, nothing else', message.startsWith(`${said}\n\n# Fire report\n\n- **Made:** `)
    && address === 'person@example.test' && JSON.stringify(facts) === '{"format":3}' && Object.keys(other).length === 0, JSON.stringify({ facts, other }));
  const sent = message.slice(said.length + 2);
  const unseen = words(sent).filter((one) => !shown.includes(plain(one).replace(/:\s/, ': ')) && !plain(one).split(/:\s/).every((part) => shown.includes(part)));
  check('every word sent stood on the screen', unseen.length === 0, unseen.join(' | '));
  check('the download is the same report', kept === `${said}\n\nAnswer to: person@example.test\n\n${sent}`);
  fs.writeFileSync(path.join(shots, 'report.md'), kept);
  check('no page error', errors.length === 0, errors.join(' | '));
  await context.close();

  // Three made-up computers, on the same page.
  for (const [name, answer] of Object.entries(worlds)) for (const mode of ['light', 'dark']) for (const width of [1440, 390]) {
    const { context, page, errors } = await open(browser, mode, width);
    await page.route('**/api/help/report', (route) => route.fulfill({ json: answer }));
    await agent('help.report', { happened: HAPPENED });
    const dialog = dialogOf(page), tag = `${name}-${mode}-${width}`;
    await ready(dialog);
    await page.screenshot({ path: path.join(shots, `${tag}.png`) });
    const tones = await dialog.locator('li').first().evaluate((line) => [getComputedStyle(line).color, getComputedStyle(line.querySelector('strong')).color]);
    check(`${tag}: a label stands out from its value`, tones[0] !== tones[1], tones.join(' '));
    await heading(dialog, 'Voice').evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: path.join(shots, `${tag}-voice.png`) });
    if (await dialog.locator('table').count()) {
      await heading(dialog, 'Last sentences').evaluate((element) => element.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(shots, `${tag}-sentences.png`) });
    }
    const wide = await spills(dialog);
    check(`${tag}: Send in view, nothing wider than its place, no page error`, await inView(dialog, 'Send') && !wide.length && !errors.length, [...wide, ...errors].join(' '));
    await context.close();
  }
} finally { await browser.close(); }
process.exit(failed ? 1 : 0);
