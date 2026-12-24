// Orca's five screens in Fire (Tasks, Artifacts, Skills, Automations, Agent dashboard) on made-up data
// (orca_screens_engine.py): each opens from Orca's place, does what it offers, and is left each way.
//
//   node orca_screens_e2e.mjs <base url> [<folder for pictures>]
//
// A write is checked twice: on the page, and in what the made-up Orca was asked (/test-fixture/orca-writes).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, shots] = process.argv.slice(2);
if (shots) mkdirSync(shots, { recursive: true });
const SCREENS = ['Tasks', 'Artifacts', 'Skills', 'Automations', 'Agent dashboard'];
const CHAT = 'Build feature A', WORKSPACE = 'feat-a';
const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` (${detail})` : ''}`);
};
const browser = await launchTestBrowser(chromium, { headless: true });
const errors = [];

async function open(viewport, options = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', ...options });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.locator('[data-home-section="automations"]').first().waitFor({ state: 'attached', timeout: 60000 });
  return page;
}
const writes = async () => (await (await fetch(base + '/test-fixture/orca-writes')).json()).writes;
const lastWrite = async () => (await writes()).at(-1);
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
/** Every control of a form ends where its card's rows end, however little the form asks. */
const inCard = form => form.locator('.fm-settings-page-card').evaluate(card => {
  const inner = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingInlineEnd);
  return [...card.querySelectorAll('button, input, textarea')].every(item => item.getBoundingClientRect().right <= inner + 1);
});
const step = async (name, run) => {
  if (only && !name.startsWith(only)) return;
  try { await run(); } catch (error) {
    check(name, false, error.message.split('\n').slice(0, 4).join(' '));
    await shot(page, 'failed-' + name.replace(/\W+/g, '-'));
    await page.reload(); // the next step starts on the chats
    await entry('Automations').waitFor({ timeout: 60000 });
  }
};

const only = process.env.ORCA_SCREENS_ONLY; // one step by its name, while working on it
const page = await open({ width: 1728, height: 1117 });
const section = page.locator('.fm-section-page');
const entry = (name, on = page) => on.getByRole('button', { name, exact: name !== 'Agent dashboard' }).first();
const gone = (on = page) => on.locator('.fm-section-page').waitFor({ state: 'detached' }).then(() => true, () => false);
const show = async (name, on = page) => {
  await entry(name, on).click();
  await on.locator('.fm-section-page').getByRole('heading', { level: 1 }).waitFor();
};
const chatShown = () => page.getByRole('tab', { name: new RegExp(CHAT) }).isVisible();
const field = (form, name) => form.getByLabel(name, { exact: true });
const pick = async (form, name, choice) => {
  await form.getByRole('button', { name: new RegExp('^' + name) }).first().click();
  await page.getByRole('menuitemradio', { name: choice, exact: true }).click();
};

// a chat to come back to
await page.locator('.fm-row--workspace', { hasText: WORKSPACE }).click();
await page.getByRole('tab', { name: new RegExp(CHAT) }).waitFor();

check('the list has Search alone above the projects', (await page.locator('[data-orca-nav-item]').allTextContents()).join() === 'Search');
for (const name of SCREENS) await step(`${name}: ways in and out`, async () => {
  await show(name);
  check(`${name} opens as a page`, await section.count() === 1);
  check(`${name}: the side panel stays usable`, await page.getByPlaceholder('Filter chats').isVisible());
  check(`${name}: its button says it is open`, await entry(name).getAttribute('aria-pressed') === 'true');
  await page.keyboard.press('Escape');
  check(`${name}: Escape returns to the chat`, await gone() && await chatShown());
  await show(name);
  await entry(name).click();
  check(`${name}: the same button returns to the chat`, await gone() && await chatShown());
  await show(name);
  await section.getByRole('button', { name: /^Close/ }).click();
  check(`${name}: × returns to the chat`, await gone() && await chatShown());
  await show(name);
  await page.locator('.fm-row--workspace', { hasText: WORKSPACE }).click();
  check(`${name}: choosing a chat returns to it`, await gone() && await chatShown());
});
await step('one page at a time', async () => {
  await show('Tasks');
  await show('Skills');
  check('one page replaces another', await section.count() === 1 && await section.getByRole('heading', { name: 'Skills' }).isVisible());
  await page.keyboard.press('Escape');
  check('and one Escape leaves it', await gone() && await chatShown());
});

await step('automations: create', async () => {
  await show('Automations');
  await section.getByRole('button', { name: 'New automation' }).click();
  const form = page.getByRole('dialog', { name: 'New automation' });
  const create = form.getByRole('button', { name: 'Create' });
  check('the form’s controls stay inside its card', await inCard(form));
  check('Create waits for what is required', await create.isDisabled());
  await field(form, 'Name').fill('Evening tidy');
  await field(form, 'Prompt').fill('Close what is done.');
  await pick(form, 'Agent', 'Codex');
  await pick(form, 'Project', 'alpha');
  await pick(form, 'Runs in', 'New worktree every run');
  await pick(form, 'Repeats', 'Every day');
  await form.getByLabel('Hours (0–23)').fill('18');
  await form.getByLabel('Minutes (0–59)').fill('30');
  await shot(page, 'automations-new');
  await page.keyboard.press('Escape');
  check('Escape with words in the form asks first', await page.getByRole('alertdialog', { name: 'Discard changes' }).isVisible());
  await page.keyboard.press('Escape');
  check('and the words stay', await field(form, 'Name').inputValue() === 'Evening tidy');
  await create.click();
  await form.waitFor({ state: 'detached' });
  await section.getByText('Evening tidy').first().waitFor();
  const { method, params } = await lastWrite();
  check('Orca was asked to create it', method === 'automation.create' && params.name === 'Evening tidy' && params.agentId === 'codex'
    && params.workspaceMode === 'new_per_run' && /30 18/.test(params.rrule), JSON.stringify(params));
});
await step('automations: edit, pause, run, runs, delete', async () => {
  check('the active ones first, the paused under them', (await section.locator('.fm-world-band').allInnerTexts()).map(text => text.split(/\s/)[0]).join() === 'Active,Paused');
  await section.getByText('Evening tidy').first().click();
  await section.getByRole('heading', { name: 'Evening tidy' }).waitFor();
  await section.getByRole('button', { name: 'Edit' }).click();
  const form = page.getByRole('dialog', { name: 'Edit automation' });
  const save = form.getByRole('button', { name: 'Save' });
  check('Save waits for a change', await save.isDisabled());
  await field(form, 'Name').fill('Night tidy');
  await field(form, 'Prompt').fill('Close what is done, then stop.');
  await pick(form, 'Agent', 'Claude');
  await page.waitForTimeout(300);
  await form.getByRole('button', { name: /^Model/ }).click();
  await page.getByRole('menuitemradio').nth(1).click();
  await pick(form, 'Repeats', 'Every week');
  await pick(form, 'Project', 'beta');
  await save.click();
  await form.waitFor({ state: 'detached' });
  await section.getByRole('heading', { name: 'Night tidy' }).waitFor();
  const edit = (await lastWrite()).params.updates;
  check('the edit reached Orca, whole', edit.name === 'Night tidy' && edit.prompt.endsWith('then stop.') && edit.agentId === 'claude'
    && !!edit.launchSetupPatch?.choices?.model && !!edit.rrule && /beta/.test(edit.repo ?? ''), JSON.stringify(edit));
  await shot(page, 'automations-detail');

  const active = section.getByRole('switch', { name: /Active/ });
  await active.click();
  await page.waitForFunction(() => document.querySelector('.fm-section-page [role=switch]')?.getAttribute('aria-checked') === 'false');
  check('pause reached Orca', (await lastWrite()).params.updates.enabled === false);
  await active.click();
  await page.waitForFunction(() => document.querySelector('.fm-section-page [role=switch]')?.getAttribute('aria-checked') === 'true');
  check('and so did resume', (await lastWrite()).params.updates.enabled === true);

  await section.getByRole('button', { name: 'Run now' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Run now' }).click();
  const run = section.getByRole('button', { name: /Night tidy run 1/ });
  await run.waitFor();
  check('the run reached Orca and shows', (await lastWrite()).method === 'automation.runNow');
  await run.click();
  await section.getByText('Output', { exact: true }).waitFor();
  check('a run says how it went', await section.getByText('two things need an answer').isVisible());
  await shot(page, 'automations-run');
  await page.keyboard.press('Escape');
  check('Escape steps back to the automation', await section.getByRole('heading', { name: 'Night tidy' }).isVisible()
    && await section.getByRole('button', { name: 'Delete' }).isVisible());
  await section.getByRole('button', { name: 'Delete' }).click();
  const ask = page.getByRole('alertdialog');
  await ask.waitFor();
  const before = (await writes()).length;
  await page.keyboard.press('Escape');
  check('Delete asks, and Escape keeps it', (await writes()).length === before && await section.getByRole('heading', { name: 'Night tidy' }).isVisible());
  await section.getByRole('button', { name: 'Delete' }).click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await section.getByRole('heading', { name: 'Automations' }).waitFor();
  check('Delete reached Orca and the list is back', (await lastWrite()).method === 'automation.delete' && await section.getByText('Night tidy').count() === 0);
  await section.getByRole('radio', { name: 'Runs' }).click();
  await section.locator('.fm-list-row', { hasText: 'Done' }).last().locator('.fm-list-row-button').click();
  await section.getByRole('button', { name: 'Open chat' }).click();
  check('a run’s Open chat opens its chat', await gone() && await chatShown());
});
await step('automations: a refusal', async () => {
  await show('Automations');
  await section.getByRole('button', { name: 'New automation' }).click();
  const form = page.getByRole('dialog', { name: 'New automation' });
  await field(form, 'Name').fill('Every so often');
  await field(form, 'Prompt').fill('Look.');
  await pick(form, 'Project', 'alpha');
  await pick(form, 'Runs in', 'New worktree every run');
  await pick(form, 'Repeats', 'Cron expression');
  await field(form, 'Cron expression').fill('not a schedule');
  await form.getByRole('button', { name: 'Create' }).click();
  await form.getByRole('alert').waitFor();
  check('Orca’s refusal stands in the form', (await form.getByRole('alert').innerText()).length > 10 && await field(form, 'Name').inputValue() === 'Every so often');
  await form.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
  await form.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await gone();
});

await step('skills', async () => {
  await show('Skills');
  await section.getByRole('radio', { name: 'Home' }).click();
  check('a source shows its skills', await section.locator('.fm-list-row').count() === 1);
  await section.getByRole('radio', { name: 'All' }).click();
  await section.getByText('orca-cli').click();
  check('a skill that comes with Orca cannot be deleted', await section.getByRole('button', { name: 'Delete' }).isDisabled());
  await page.keyboard.press('Escape');
  await section.getByText('tidy-notes').click();
  await section.getByRole('button', { name: 'Copy' }).click();
  check('its folder can be copied', (await page.evaluate(() => navigator.clipboard.readText())).endsWith('/tidy-notes'));
  await section.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await section.getByRole('heading', { name: 'Skills' }).waitFor();
  check('Delete reached Orca and the skill is gone', (await lastWrite()).method === 'skills.delete' && await section.getByText('tidy-notes').count() === 0);
  await page.keyboard.press('Escape');
  await gone();
});
await step('artifacts', async () => {
  await show('Artifacts');
  await section.getByText('Latency report').click();
  await section.getByRole('button', { name: 'Copy link' }).click();
  check('its link can be copied', (await page.evaluate(() => navigator.clipboard.readText())).startsWith('https://share.example/'));
  check('and opened', (await section.getByRole('link', { name: 'Open in browser' }).getAttribute('href')).startsWith('https://share.example/'));
  await section.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await section.getByRole('heading', { name: 'Artifacts' }).waitFor();
  check('Delete reached Orca and the artifact is gone', (await lastWrite()).method === 'artifacts.delete' && await section.getByText('Latency report').count() === 0);
  for (const [status, words] of [['reconnect-required', /^Sign in to your Orca account/], ['unconfigured', /account service is not set up/]]) {
    await fetch(`${base}/test-fixture/orca-artifacts/${status}`, { method: 'POST', headers: { origin: base } });
    await section.getByRole('button', { name: 'Refresh' }).click();
    await section.getByText(words).waitFor();
    await shot(page, 'artifacts-' + status);
    check(`${status}: it says so`, await section.locator('.fm-list-row').count() === 0);
  }
  await fetch(`${base}/test-fixture/orca-artifacts/ok`, { method: 'POST', headers: { origin: base } });
  await section.getByRole('button', { name: 'Refresh' }).click();
  await section.getByText('Release notes').waitFor();
  await page.keyboard.press('Escape');
  await gone();
});
await step('tasks', async () => {
  await show('Tasks');
  await section.getByText('Export a report as CSV').waitFor();
  const kind = async (from, to) => { await section.getByRole('button', { name: from }).click(); await page.getByRole('menuitemradio', { name: to }).click(); };
  await kind(/All kinds/, 'Pull requests');
  check('pull requests stand apart from issues', (await section.locator('.fm-list-row-title').allInnerTexts()).join() === 'Keep the column order');
  await kind(/Pull requests/, 'All kinds');
  await section.getByRole('searchbox').fill('slow');
  check('search narrows the list', await section.locator('.fm-list-row').count() === 1);
  await page.keyboard.press('Escape');
  check('Escape leaves the search first', await section.count() === 1);
  await section.getByRole('searchbox').fill('');
  await section.getByRole('button', { name: 'New issue' }).click();
  const form = page.getByRole('dialog', { name: 'New issue' });
  check('every control stays inside the card', await inCard(form));
  check('Create waits for a title', await form.getByRole('button', { name: 'Create' }).isDisabled());
  await field(form, 'Title').fill('Remember the zoom');
  await field(form, 'Description').fill('It starts over each time.');
  await pick(form, 'Project', 'alpha');
  await shot(page, 'tasks-new');
  await pick(form, 'Provider', 'GitLab');
  await form.getByRole('button', { name: 'Create' }).click();
  await form.getByRole('alert').waitFor();
  check('a provider’s refusal keeps the words', await field(form, 'Title').inputValue() === 'Remember the zoom');
  await pick(form, 'Provider', 'GitHub');
  await form.getByRole('button', { name: 'Create' }).click();
  await section.getByText('Remember the zoom').waitFor();
  const made = (await writes()).filter(row => row.method === 'github.createIssue');
  check('one issue reached the provider, whole', made.length === 1 && made[0].params.repo.startsWith('id:') && made[0].params.body === 'It starts over each time.');
  await section.getByText('Slow first load').click();
  await section.getByText('The first page takes four seconds.').waitFor();
  await section.getByRole('textbox', { name: /comment/i }).fill('Looking at it.');
  await section.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button').first().click();
  await section.getByText('Looking at it.').waitFor();
  check('a comment reached the provider', (await writes()).some(row => row.method === 'github.addIssueComment'));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  if (await section.count()) await page.keyboard.press('Escape');
  await gone();
});
await step('agent dashboard', async () => {
  await show('Agent dashboard');
  await section.getByRole('button', { name: /Plan beta/ }).first().click();
  check('an agent opens its chat', await gone() && await page.getByRole('tab', { name: /Plan beta/ }).isVisible());
});
await step('reload', async () => {
  await show('Automations');
  await page.reload();
  await entry('Automations').waitFor({ timeout: 60000 });
  await page.waitForTimeout(500);
  check('a reload returns to the chat', await section.count() === 0);
  for (const name of SCREENS) check(`${name} is still offered`, await entry(name).isVisible());
});

const ITEMS = { Tasks: 'Slow first load', Artifacts: 'Release notes', Skills: 'review-migration', Automations: 'Morning triage' };
/** What reaches past the window's edge inside a part of the page (it is cut there, so nothing scrolls to tell). */
const outside = (small, part) => small.locator(part).last().evaluate(node => [...node.querySelectorAll('*')]
  .filter(child => child.checkVisibility() && child.getBoundingClientRect().right > innerWidth + 1).map(child => child.className || child.tagName).slice(0, 4));

for (const [size, viewport, options] of [['narrow', { width: 700, height: 1000 }, {}], ['phone', { width: 390, height: 844 }, { hasTouch: true, isMobile: true }]]) {
  await step(size, async () => {
    const small = await open(viewport, options);
    const sheet = async () => {
      if (size !== 'phone') return;
      await small.locator('.fm-phone-sheet-button').click();
      await small.waitForTimeout(500);
    };
    for (const name of SCREENS) {
      await sheet();
      await show(name, small);
      const box = await small.locator('.fm-section-page').boundingBox();
      check(`${size}: ${name} takes the window`, box.width >= viewport.width * .6 && box.x + box.width <= viewport.width + 1, JSON.stringify(box));
      const wide = await small.locator('.fm-section-page').evaluate(node => node.scrollWidth - node.clientWidth);
      check(`${size}: ${name} never scrolls sideways`, wide <= 1, String(wide));
      await shot(small, `${name.toLowerCase().replace(' ', '-')}-${size}`);
      if (ITEMS[name]) {
        await small.locator('.fm-section-page').getByText(ITEMS[name]).first().click();
        await small.locator('.fm-section-page-detail').getByRole('heading', { name: ITEMS[name] }).waitFor();
        check(`${size}: one of ${name} stays inside the window`, !(await outside(small, '.fm-section-page-detail')).length,
          (await outside(small, '.fm-section-page-detail')).join(', '));
        await shot(small, `${name.toLowerCase()}-detail-${size}`);
      }
      await small.locator('.fm-section-page').getByRole('button', { name: /^Close/ }).click();
      check(`${size}: ${name} is left by its ×`, await gone(small));
    }
    await sheet();
    await show('Automations', small);
    await small.locator('.fm-section-page').getByRole('button', { name: 'New automation' }).click();
    const form = small.getByRole('dialog', { name: 'New automation' });
    check(`${size}: the form stays inside the window`, !(await outside(small, 'dialog.fm-list-form')).length,
      (await outside(small, 'dialog.fm-list-form')).join(', '));
    const [label, box] = await Promise.all([form.getByText('Prompt', { exact: true }).boundingBox(), form.getByRole('textbox', { name: 'Prompt' }).boundingBox()]);
    check(`${size}: Prompt stands right above its field`, box.y - label.y - label.height < 24, String(box.y - label.y - label.height));
    await shot(small, `automations-new-${size}`);
    await small.keyboard.press('Escape');
    await form.waitFor({ state: 'detached' });
    await small.keyboard.press('Escape');
    check(`${size}: and by Escape`, await gone(small));
    await small.context().close();
  });
}

check('no page errors', !errors.length, errors.join(' | '));
await browser.kill();
const failed = results.filter(ok => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
