// The report about Fire, on the no-Orca test engine with a stand-in inbox. Driven by test_report.py.
//   node report_e2e.mjs <base> <inbox>
// In Chromium, light and dark, 1440, 760 and 390 wide: empty, and as an agent opens it; every fact that is sent stands in the
// text; no agent and no made-up press sends it; the person's Send sends exactly what stood there, once.
// A picture of each (.gate/report/).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const [base, inbox] = process.argv.slice(2);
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
const leaves = (value) => value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [String(value)];
const HAPPENED = 'After I stop talking it takes about ten seconds before my words show.';

async function open(browser, mode, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: mode, reducedMotion: 'reduce', deviceScaleFactor: 2 });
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
const read = async (dialog) => { await dialog.locator('pre').waitFor(); return dialog.locator('pre').innerText(); };

const browser = await launchBrowser(chromium);
try {
  for (const mode of ['light', 'dark']) for (const width of [1440, 760, 390]) {
    const tag = `${mode}-${width}`;
    const { context, page, errors } = await open(browser, mode, width);
    const row = await help(page);
    await page.screenshot({ path: path.join(shots, `help-${tag}.png`) });
    await row.getByRole('button', { name: 'Open', exact: true }).click();
    const dialog = dialogOf(page);
    await read(dialog);
    check(`${tag}: empty, nothing to send yet`, await dialog.getByRole('button', { name: 'Send', exact: true }).isDisabled()
      && await dialog.getByRole('button', { name: 'Download', exact: true }).isEnabled());
    const box = await dialog.boundingBox();
    check(`${tag}: inside the window`, box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 900, JSON.stringify(box));
    const reach = await dialog.evaluate((element) => [...element.querySelectorAll('*')].filter((one) => one.scrollWidth > one.clientWidth + 1
      && getComputedStyle(one).overflowX === 'visible' && one.clientWidth).map((one) => one.className || one.tagName));
    check(`${tag}: nothing wider than its place`, reach.length === 0, reach.join(' '));
    await page.screenshot({ path: path.join(shots, `empty-${tag}.png`) });
    // An agent fills it in while it stands open and empty.
    const answer = await agent('help.report', { happened: HAPPENED });
    check(`${tag}: an agent fills it in`, answer.ok && await dialog.getByLabel('What happened?').inputValue() === HAPPENED, JSON.stringify(answer).slice(0, 200));
    await page.screenshot({ path: path.join(shots, `filled-${tag}.png`) });
    await dialog.getByRole('button', { name: 'Send', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, `filled-end-${tag}.png`) });
    check(`${tag}: no page error`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  const { context, page, errors } = await open(browser, 'light', 1440);
  const opened = await agent('help.report', { happened: HAPPENED });
  const dialog = dialogOf(page);
  const shown = await read(dialog);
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
  const kept = JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await dialog.getByText('Sent', { exact: true }).waitFor();
  check('Sent, and nothing else to press', await dialog.getByRole('button').count() === 1);
  await page.screenshot({ path: path.join(shots, 'sent-light-1440.png') });
  const [first, ...more] = await arrived();
  check('one report arrived', first?.method === 'POST' && more.length === 0);
  check('it holds the person’s words, their address and the facts, nothing else', Object.keys(first.body).sort().join() === 'answerTo,facts,message'
    && first.body.message === `${HAPPENED} Since the update.` && first.body.answerTo === 'person@example.test');
  const unseen = leaves(first.body.facts).filter((leaf) => !shown.includes(leaf));
  check('every fact sent stood in the text', unseen.length === 0, unseen.join(' | '));
  check('the download is the same report', JSON.stringify(kept) === JSON.stringify(first.body));
  fs.writeFileSync(path.join(shots, 'report.json'), JSON.stringify(first.body, null, 2) + '\n');
  fs.writeFileSync(path.join(shots, 'report.txt'), shown + '\n');
  check('no page error', errors.length === 0, errors.join(' | '));
  await context.close();
} finally { await browser.close(); }
process.exit(failed ? 1 : 0);
