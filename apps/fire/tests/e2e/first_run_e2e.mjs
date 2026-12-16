// The first run on a fresh Fire, in Fire's
// page on the first-run test engine (first_run_engine.py: nothing connected, no box installed, downloads stubbed with
// the agreed shape, Echo found, a 16 GB Mac whose first language is Swedish). Driven by test_first_run.py.
//   node first_run_e2e.mjs <base>
// Checks: it opens by itself; page 1 shows the Mac, Swedish needed, medium use and the set the engine proposes.
// Downloads begin only after page one approval. Other languages and another level take the engine's
// new set and cancel what it no longer needs. Moving (the user's notes): the arrows, Return, the panel's edges (with their
// hover cue), Continue; Escape and a click outside close it and the rail's button opens it where it was; moving on from
// the apps connects Echo. Page 2 also keeps the theme and light or dark; model changes go back to page one for approval.
// Page 2's button connects Echo and setup stays open, its button now Done. After it no chat has been started, nothing was
// sent and the microphone is off; the person then opens a chat and types. The pick lands installed. Set up, a
// reload doesn't open it; the rail's button, ?first-run and Voice settings' "Run setup again" open it from the top,
// showing what's there. No console error and no failed request throughout.
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:8900';
const WORDS = 'hello from the first-run e2e';

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs, stepMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate().catch(() => null);
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}
const api = async (path) => (await fetch(`${base}${path}`)).json();
/** Resolves once the page's stream socket (/api/streams) has these streams open: the engine answered each. */
function streamsOpen(page, paths) {
  const waiting = new Set(paths);
  return new Promise((resolve) => {
    page.on('websocket', (ws) => {
      if (new URL(ws.url()).pathname !== '/api/streams') return;
      const named = new Map();
      ws.on('framesent', ({ payload }) => {
        try { const f = JSON.parse(payload); if (f.op === 'open') named.set(f.id, new URL(f.url, base).pathname); } catch {}
      });
      ws.on('framereceived', ({ payload }) => {
        try {
          const f = JSON.parse(payload);
          if (f.type === 'open' && waiting.delete(named.get(f.id)) && !waiting.size) resolve();
        } catch {}
      });
    });
  });
}
const downloading = async () => new Set((await api('/api/voice-boxes/downloads')).map((row) => row.id));

const browser = await launchTestBrowser(chromium, { headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const errors = [];
const failed = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(base)) failed.push(`${r.status()} ${r.url().slice(base.length)}`); });
  await page.goto(`${base}/`);

  const overlay = page.locator('.fr-overlay');
  const primary = page.locator('.fr-button--primary');
  const setRow = page.locator('[data-row="set"]');
  const panel = page.locator('.fr-panel');
  const rail = page.locator('[data-setup-trigger]');
  const mode = () => page.evaluate(() => document.documentElement.getAttribute('data-constellation-mode'));
  const titled = (name) => waitFor(() => page.getByRole('dialog', { name, exact: true }).isVisible(), 5000);
  /** Where the engine says a choice lands: its set's name, its downloads and its box. */
  const chooser = (query) => api(`/api/first-run/chooser?${query}`);
  const named = (answer) => {
    const label = (id) => answer.options.find((o) => o.id === id)?.label ?? id;
    const list = (ids) => (ids.length <= 1 ? ids.map(label).join('') : `${ids.slice(0, -1).map(label).join(', ')} and ${label(ids[ids.length - 1])}`);
    return [list(answer.choice.ears), list(answer.choice.voices)].filter(Boolean).join(' + ');
  };
  const follows = async (answer) => {
    const ids = await downloading();
    const ready = new Set((await api('/api/voice-boxes/downloads')).filter((d) => d.state === 'ready').map((d) => d.id));
    return answer.choice.downloads.every((id) => ids.has(id)) && [...ids].every((id) => answer.picked.includes(id) || ready.has(id));
  };
  /** A click on the panel's own edge, outside its controls. */
  const edgeClick = async (side) => {
    const box = await panel.boundingBox();
    await page.mouse.click(side === 'next' ? box.x + box.width - 12 : box.x + 12, box.y + 40);
  };
  const later = page.locator('[data-later]');
  const theme = () => page.evaluate(() => document.documentElement.getAttribute('data-constellation-theme'));
  // Voice settings' box: the one stored, else the default (Unified + Kitten), which setup leaves unstored.
  const pipeline = async () => (await page.evaluate(() => window.localStorage.getItem('switchboard:speech-pipeline')))
    ?? (await api('/api/speech-pipelines')).default;

  // ── 1 · settle everything, and the downloads start at once ──
  check('it opens by itself on a fresh Fire', await overlay.waitFor({ timeout: 20000 }).then(() => true, () => false));
  check('page 1: the welcome', await titled('Welcome to Fire'));
  let pageOneGeometry;
  const seeControls = async (step) => {
    await page.evaluate(() => document.fonts.ready);
    const geometry = { panel: await panel.boundingBox(), primary: await primary.boundingBox(), foot: await panel.locator('.fr-foot').boundingBox(), later: await panel.locator('[data-later]').boundingBox() };
    if (step === 1) pageOneGeometry = geometry;
    check(`page ${step}: same panel and action position as page one`, !!pageOneGeometry &&
      ['x', 'y', 'width', 'height'].every((key) => Math.abs(geometry.panel[key] - pageOneGeometry.panel[key]) < 1) &&
      ['x', 'y', 'width', 'height'].every((key) => Math.abs(geometry.primary[key] - pageOneGeometry.primary[key]) < 1) &&
      Math.abs(geometry.foot.y - pageOneGeometry.foot.y) < 1 &&
      ['x', 'y'].every((key) => Math.abs(geometry.later[key] - pageOneGeometry.later[key]) < 1), JSON.stringify(geometry));

    await page.screenshot({ path: `/tmp/mini-fixed-stage-e2e-page-${step}.png` });
    check(`page ${step}: visible actions`, (await primary.boundingBox())?.height >= 48 && await panel.locator('[data-later]').isVisible());
  };
  check('page 1: the machine sensed', await waitFor(async () => /Apple M4.*16 GBmemory/.test((await page.locator('[data-row="mac"]').textContent()) ?? ''), 8000));
  check("page 1: the machine’s own language is needed", await waitFor(async () => (await page.locator('[data-language="SV"]').getAttribute('data-want')) === 'need', 8000));
  check('page 1: all 24 languages are shown, with no Change button', (await page.locator('[data-language]').count()) === 24
    && (await page.locator('[data-language="SV"]').textContent()) === 'Svenska' && (await page.locator('[data-change="languages"]').count()) === 0);
  check('language selection leads and memory is automatic', await page.locator('.fr-settle > section').first().getAttribute('aria-label') === 'Your languages'
    && (await page.locator('[data-level]').count()) === 0);
  let answer = await chooser('need=SV&nice=&level=medium');
  check("page 1: the engine's set for Swedish on 16 GB", await waitFor(async () => ((await page.locator('.fr-download-models').textContent()) ?? '').includes('Hears Svenska'), 8000), named(answer));
  check('page 1: reviewing the initial plan starts no downloads', (await downloading()).size === 0, answer.choice.downloads.join(' '));
  check("page 1: on a fresh install the set is Voice settings' box", await waitFor(async () => (await pipeline()) === answer.choice.pipeline, 5000),
    `${await pipeline()} / ${answer.choice.pipeline}`);

  // Switch from Swedish to English. The machine supplies the allowance.
  await page.evaluate(() => document.fonts.ready);
  const pickerPositions = () => page.locator('[data-language], .fr-search input, .fr-bulk').evaluateAll((controls) =>
    controls.map((control) => { const r = control.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
  const positionsBefore = await pickerPositions();
  await page.locator('[data-language="EN"]').click(); // more → needed
  await page.locator('[data-language="SV"]').click(); // deselect
  answer = await chooser('need=EN&nice=&level=medium');
  check('Tiles: English selected, Swedish removed', await waitFor(async () =>
    (await page.locator('[data-language="EN"]').getAttribute('data-want')) === 'need'
    && (await page.locator('[data-language="SV"]').getAttribute('data-want')) === 'none', 5000));
  // Setup never writes what the chats speak: the system's (Swedish here), and no control for it.
  check('ticking languages leaves the chats speaking the system language', await waitFor(async () =>
    (await api('/api/first-run')).speechLanguage === 'sv', 5000));
  check('setup has no control for the chats’ language', (await page.locator('[data-chat-language]').count()) === 0);
  check("Tiles: the engine's set for them, and what it no longer needs cancelled",
    await waitFor(async () => (await pipeline()) === answer.choice.pipeline && (await downloading()).size === 0, 8000), named(answer));
  check('the displayed downloads follow the new budget and requested languages', await waitFor(async () => {
    const displayed = await page.locator('[data-download-model]').evaluateAll((items) => items.map((el) => el.dataset.downloadModel));
    const expected = new Set([...answer.choice.ears, ...answer.choice.voices]);
    return displayed.length === expected.size && displayed.every((id) => expected.has(id));
  }, 5000));
  check('the picker stays under the pointer as the download plan changes',
    JSON.stringify(await pickerPositions()) === JSON.stringify(positionsBefore));
  check("the set is Voice settings' box", await waitFor(async () => (await pipeline()) === answer.choice.pipeline, 5000));
  const slider = page.getByRole('slider', { name: 'RAM allowance' });
  await slider.focus();
  await slider.press('Home');
  // The allowance is advice, never a lock (first_run.py): the page says the excess, and its button stays open.
  check('a zero allowance preserves English and shows the excess', await waitFor(async () =>
    (await chooser('')).explicitBudgetGb === 0 && !(await primary.isDisabled())
      && (await page.locator('#fr-peak').innerText()).includes('over')
      && await page.locator('[data-language="EN"]').getAttribute('data-want') === 'need', 5000),
    JSON.stringify([(await chooser('')).explicitBudgetGb, await primary.isDisabled(), await page.locator('#fr-peak').innerText(), await page.locator('[data-language="EN"]').getAttribute('data-want')]));
  await slider.press('End');
  await slider.press('ArrowLeft');
  check('an arbitrary allowance is saved in GB', await waitFor(async () => (await chooser('')).explicitBudgetGb === 15.5, 5000));
  await page.reload();
  check('the slider reopens at the saved allowance', await waitFor(async () => (await slider.inputValue()) === '15.5', 8000));
  answer = await chooser('need=EN&nice=&mode=standard'); // what the page shows: a fresh install opens on Medium
  check('changing the allowance and reopening setup queued nothing', (await downloading()).size === 0);
  check('the installation summary lists the pending models', await setRow.locator('li').count() >= answer.choice.downloads.length);
  await seeControls(1);
  // This fixture may find files cached locally even though its simulated models aren't installed yet.
  const needsDownload = !answer.installation || answer.installation.bytes > 0 || answer.installation.runtimes.length > 0;
  check('page 1: the button names what will happen before you press it',
    (await primary.textContent()) === (needsDownload ? 'Download and continue' : 'Install and continue'));
  await primary.click();
  check('agreement starts the selected downloads', await waitFor(() => follows(answer), 8000));
  check('installation continues in the background', await titled('Your agent'));
  await seeControls(2);
  await page.keyboard.press('ArrowLeft');
  check('the left arrow moves back', await titled('Welcome to Fire'));
  await primary.click();
  check('continuing again joins the selected downloads', await titled('Your agent'));

  // ── 2 · apps and appearance: Echo found and ticked; moving on connects it ──
  const echoRow = page.locator('.fr-body [data-app="echo"]');
  check('page 2: Echo is found on this computer, already ticked', await waitFor(async () => echoRow.locator('input[type="checkbox"]').isChecked(), 8000));
  check('page 2: one button moves on', (await primary.textContent()) === 'Continue');
  const box = await panel.boundingBox();
  await page.mouse.move(box.x + box.width - 12, box.y + 40);
  check('the right edge shows its quiet cue on hover', await waitFor(async () => (await panel.getAttribute('data-edge')) === 'next'
    && Number(await page.locator('.fr-edge[data-side="next"]').evaluate((el) => getComputedStyle(el).opacity)) > 0.5, 3000));
  check('nothing connects before moving on', (await api('/api/homes')).homes.find((h) => h.id === 'echo')?.state !== 'connected');

  check('accepted downloads remain visible in their own progress window',
    await page.getByLabel('Downloads', { exact: true }).count() === 1);
  await page.getByLabel('Downloads', { exact: true }).locator('summary').click();
  check('the progress window lists the actual installation jobs', await page.locator('.fr-background-detail li').count() > 0);
  await page.getByLabel('Downloads', { exact: true }).locator('summary').click();
  await page.locator('[data-theme-choice="saint-elmo"]').click();
  check('the theme updates the window and its preview immediately', await waitFor(async () =>
    (await theme()) === 'saint-elmo' && await page.locator('.fr-appearance-preview').getAttribute('data-constellation-theme') === 'saint-elmo', 3000));
  await page.locator('[data-mode-choice="dark"]').click();
  check('dark mode is kept', await waitFor(async () => (await mode()) === 'dark', 3000));

  await page.keyboard.press('Escape');
  check('Escape closes setup', await waitFor(async () => (await overlay.count()) === 0, 3000));
  await rail.click();
  check('setup reopens on apps and appearance', await titled('Your agent'));
  await page.mouse.click(20, 980);
  check('a click outside closes setup', await waitFor(async () => (await overlay.count()) === 0, 3000));
  await rail.click();
  check('setup reopens on apps and appearance again', await titled('Your agent'));
  await edgeClick('back');
  check('the left edge goes back to page one', await titled('Welcome to Fire'));
  answer = await chooser('need=EN&nice=&level=medium');
  const spare = page.locator('[data-model-option]').filter({ has: page.locator('input:not(:checked):not(:disabled)') }).first();
  const spareId = await spare.getAttribute('data-model-option').catch(() => null);
  if (spareId) {
    const before = await downloading();
    await spare.locator('input').click();
    check('changing a model waits for page one approval', await waitFor(async () =>
      await page.locator('.fr-presets [aria-pressed="true"]').count() === 0, 5000) &&
      JSON.stringify([...(await downloading())]) === JSON.stringify([...before]));
    answer = await chooser(`need=EN&nice=&level=medium&mode=mine&picked=${[...answer.picked, spareId].join(',')}`);
    await primary.click();
    check(`page one approval starts ${spareId}`, await waitFor(async () => (await downloading()).has(spareId), 8000));
  } else await primary.click();
  check('page one approval returns to apps and appearance, downloads already started', await titled('Your agent'));
  const chats = new Set((await api('/api/chats')).chats.map((c) => c.sessionId));
  await sleep(850); // a deliberate new press after the page-one installation button
  const agentLine = panel.locator('.fr-agent-state > span:last-child');
  check('page 2: the agent is the main line', /^Echo/.test((await agentLine.textContent()) ?? ''), (await agentLine.textContent().catch(() => '')) ?? '');
  await page.keyboard.press('Enter');
  await edgeClick('next');
  await sleep(300);
  check('page 2: Return and the right edge connect nothing', await titled('Your agent')
    && (await api('/api/homes')).homes.find((h) => h.id === 'echo')?.state !== 'connected');
  await primary.click();
  check('Continue connects the ticked Echo', await waitFor(async () => (await api('/api/homes')).homes.find((h) => h.id === 'echo')?.state === 'connected', 90000));
  const done = panel.locator('[data-done]');
  check('setup stays open: Echo says Connected, and the button is Done', await waitFor(async () =>
    /Connected/.test((await echoRow.textContent()) ?? '') && await done.isVisible() && await later.count() === 0, 8000));
  await done.click();
  check('Done closes setup into the window', await waitFor(async () => (await overlay.count()) === 0, 5000));

  // ── nothing has begun by itself: no chat, no message, no microphone ──
  await sleep(4000);
  const own = (await api('/api/chats')).chats.map((c) => c.sessionId);
  check('no chat was started: only the sample chat Echo comes with', own.every((id) => id === 'echo~hello' || chats.has(id)), own.join(' '));
  check('no chat is open, and the microphone is off', !(await api('/api/health')).selected
    && await page.locator('.se-voice-orb:not([aria-label="Start conversation"])').count() === 0);

  // ── the person opens a chat themselves ──
  const chat = 'echo~hello';
  await page.getByText('Say hello to Echo', { exact: true }).first().click();
  check('the chat they pick opens', await waitFor(async () => (await api('/api/health')).selected === chat, 15000));
  check('opening it leaves the microphone off', (await page.locator('.se-voice-orb').first().getAttribute('aria-label')) === 'Start conversation');
  const speech = await api(`/api/chats/${encodeURIComponent(chat)}/speech?pipeline=${encodeURIComponent((await pipeline()) ?? '')}`);
  check("setup never set the chats' language: they speak the system's", speech?.default?.language === 'sv', JSON.stringify(speech?.default ?? {}));
  const textarea = page.locator('textarea.se-composer-textarea');
  check('one composer in the window', await page.locator('textarea.se-composer-textarea').count() === 1);
  await textarea.fill(WORDS);
  await textarea.press('Enter');
  check('a typed turn comes back from the agent\'s app, in the window', await waitFor(async () => (await page.getByText(`ok: ${WORDS}`).count()) > 0, 30000));
  check('the rail shows Echo too', await waitFor(async () => (await page.locator('.fm-rail [data-home="echo"]').count()) > 0, 10000));
  check('the downloads finish: the pick is installed', await waitFor(async () => {
    const installed = new Set((await api('/api/voice-boxes')).boxes.filter((b) => b.installed).map((b) => b.id));
    return answer.picked.filter((id) => answer.options.find((o) => o.id === id)?.built).every((id) => installed.has(id));
  }, 30000), answer.picked.join(' '));

  // ── set up: it never opens by itself, and opens on asking, from the top, showing what's there ──
  await page.reload();
  await page.locator('.fm-rail [data-home="echo"]').waitFor({ timeout: 15000 });
  await sleep(2500);
  check('set up: a reload does not open it', (await overlay.count()) === 0);
  check('the theme and the mode were kept', (await theme()) === 'saint-elmo' && (await mode()) === 'dark');
  await rail.click();
  check("the rail's button opens it, from the top after Done", await titled('Welcome to Fire'));
  check('on an install with things: what was chosen is remembered, the set shown installed, nothing downloads',
    await waitFor(async () => (await page.locator('[data-language="EN"]').getAttribute('data-want')) === 'need'
      && (await page.locator('[data-language="SV"]').getAttribute('data-want')) === 'none'
      && ((await setRow.textContent()) ?? '').includes('No new downloads'), 8000), (await setRow.textContent().catch(() => '')) ?? '');
  await page.keyboard.press('ArrowRight');
  check('on an install with things: Echo says Connected, with nothing to tick',
    await waitFor(async () => /Connected/.test((await echoRow.textContent()) ?? '') && (await echoRow.locator('input').count()) === 0, 8000));
  await sleep(900); // page two ignores a press carried over from page one (ARRIVAL_GUARD_MS)
  await done.click();
  check('Done closes it', await waitFor(async () => (await overlay.count()) === 0, 3000));

  await page.goto(`${base}/?first-run`);
  check('?first-run opens it', await overlay.waitFor({ timeout: 15000 }).then(() => true, () => false));
  await later.waitFor({ timeout: 8000 });
  await later.click();
  check('?first-run: answered, it leaves the address', await waitFor(async () => !page.url().includes('first-run') && (await overlay.count()) === 0, 3000), page.url());

  await page.locator('.se-voice-settings-trigger').first().click();
  const again = page.locator('[data-run-setup]');
  check('Voice settings: "Run setup again" is there', await again.waitFor({ timeout: 8000 }).then(() => true, () => false));
  await again.click();
  check('Voice settings: it opens the setup', await overlay.waitFor({ timeout: 8000 }).then(() => true, () => false));
  await later.waitFor({ timeout: 8000 });
  await later.click();

  // ── Voice settings' "Download · <size>" works: Ears the first run didn't take download from their row ──
  const notHere = (await api('/api/voice-boxes')).boxes.find((b) => b.kind === 'ears' && !b.installed && !b.locked);
  check('Voice settings: a set of ears the first run left out is there to download', !!notHere, notHere?.id ?? 'none');
  if (notHere) {
    // Voice settings is still open behind the setup it opened; open it only if it closed.
    if (!(await page.locator('.fm-voice-boxes-host .fm-voice-box').first().isVisible().catch(() => false))) {
      await page.locator('.se-voice-settings-trigger').first().click({ timeout: 5000 }).catch(() => {});
    }
    // by its name (a line may name another box)
    const named = new RegExp(`^${notHere.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    const row = page.locator('.fm-voice-boxes-host .fm-voice-box').filter({ has: page.locator('.fm-voice-box-name', { hasText: named }) });
    const button = row.locator('.fm-voice-box-download');
    check(`Voice settings: ${notHere.label}, not downloaded, offers "Download · ${notHere.size}"`,
      await waitFor(async () => (await button.count()) > 0 && (await button.textContent()) === `Download · ${notHere.size}`, 8000),
      (await button.textContent().catch(() => '')) ?? '');
    await button.click();
    check('Voice settings: the row shows the download in place, and its button cancels', await waitFor(async () => {
      const line = (await row.locator('.fm-voice-box-line').textContent()) ?? '';
      return /Waiting|Downloading, \d+ of \d+ MB \(\d+%\)|Checking|Setting up/.test(line) && (await button.textContent()) === 'Cancel';
    }, 5000), (await row.locator('.fm-voice-box-line').textContent().catch(() => '')) ?? '');
    check('Voice settings: the engine has the download', await waitFor(async () => (await downloading()).has(notHere.id), 5000));
    check('Voice settings: once it lands the row is installed, with nothing to download', await waitFor(async () =>
      (await row.getAttribute('data-installed')) === 'true' && (await button.count()) === 0, 20000));
    // what the row makes with the box the page has now: its ears, the voice kept
    const before = await pipeline();
    const wanted = (await api(`/api/voice-boxes?pipeline=${encodeURIComponent(before ?? '')}`)).boxes.find((b) => b.id === notHere.id)?.select;
    await row.locator('.fm-voice-box-pick').click();
    check('Voice settings: picked, its ears are the box\'s, the voice kept', !!wanted && await waitFor(async () => (await pipeline()) === wanted, 5000),
      `${before} -> ${(await pipeline()) ?? ''} (wanted ${wanted})`);
    await page.keyboard.press('Escape');
  }
  await sleep(2000); // a few more polls of the rail, the homes and the chat's reads

  // Two ordinary Fire tabs, each with its lease and chat streams open (on its stream socket, /api/streams).
  const second = await page.context().newPage();
  const setupTab = await page.context().newPage();
  try {
    await Promise.all([
      streamsOpen(second, ['/api/events', '/api/lease']),
      second.goto(base, { waitUntil: 'domcontentloaded' }),
    ]);
    await setupTab.goto(`${base}/?first-run`, { waitUntil: 'domcontentloaded' });
    await setupTab.locator('[data-download-model]').first().waitFor({ timeout: 8000 });
    check('setup with two workspaces open shows all languages and their actual models',
      await setupTab.locator('[data-language]').count() === 24);
    const search = setupTab.getByRole('searchbox', { name: 'Find a language' });
    await search.fill('portuguese');
    check('English search finds both native Portuguese names and preserves the current selection',
      await setupTab.locator('[data-language]').count() === 2 && (await chooser('')).need.join() === 'EN');
    await search.press('Escape');
    check('Escape clears a search in place', await setupTab.locator('[data-language]').count() === 24);
    const grid = setupTab.getByRole('group', { name: 'Languages', exact: true });
    const bounds = await grid.boundingBox();
    const startX = bounds.x + 2, startY = bounds.y + 2;
    await setupTab.mouse.move(startX, startY);
    await setupTab.mouse.down();
    await setupTab.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 4 });
    const marquee = grid.locator('.fr-selection-box');
    const wide = await marquee.boundingBox();
    check('dragging from a gap draws a box and shows its pending change', wide?.width > 20
      && /^Add \d+$/.test(await marquee.innerText()) && await grid.locator('[data-preview="add"]').count() > 0);
    await setupTab.mouse.move(startX + 10, startY + 10);
    check('pulling the mouse back shrinks the box', (await marquee.boundingBox()).width < wide.width);
    await setupTab.mouse.move(bounds.x + bounds.width + 30, startY + 35);
    check('dragging out over surrounding text never selects page text', await setupTab.evaluate(() => !window.getSelection()?.toString()));
    await setupTab.keyboard.press('Escape');
    await setupTab.mouse.up();
    check('Escape cancels the drag without closing setup or changing the languages', await marquee.count() === 0
      && await grid.count() === 1 && (await chooser('')).need.join() === 'EN');
    const presets = setupTab.getByRole('group', { name: 'Speech setup presets' });
    const beforePresets = await downloading();
    for (const [label, mode] of [['Small', 'light'], ['All', 'all'], ['Large', 'premium'], ['Medium', 'standard']]) {
      const button = presets.getByRole('button', { name: label, exact: true });
      const proposed = await chooser(`need=EN&nice=&mode=${mode}`);
      await button.click();
      check(`${label} previews its model selection within the RAM allowance`, await waitFor(async () => {
        const selected = await setupTab.locator('[data-model-option]:has(input:checked)').evaluateAll((items) => items.map((el) => el.dataset.modelOption).sort());
        return await button.getAttribute('aria-pressed') === 'true' && proposed.choice.fits && selected.join() === [...proposed.picked].sort().join();
      }, 5000));
    }
    check('presets wait for page one approval', JSON.stringify([...(await downloading())]) === JSON.stringify([...beforePresets]));
    const plan = await chooser('need=EN&nice=&mode=standard');
    for (const [kind, ids] of [['Transcription', plan.choice.ears], ['Voice generation', plan.choice.voices]]) {
      const stage = setupTab.locator('.fr-stage').filter({ has: setupTab.getByRole('heading', { name: kind === 'Transcription' ? 'Speech to text' : 'Text to speech', exact: true }) });
      const shown = await stage.locator('[data-download-model]').evaluateAll((rows) => rows.map((r) => r.dataset.downloadModel));
      check(`${kind}: every built option and its local state are visible`,
        ids.every((id) => shown.includes(id)) && await stage.locator('[data-model-option]').count() ===
          plan.options.filter((o) => o.built && o.kind === (kind === 'Transcription' ? 'ears' : 'voice')).length
        && await stage.locator('[data-model-option]').last().isVisible());
    }
    await setupTab.setViewportSize({ width: 1024, height: 680 });
    await setupTab.locator('[data-model-option]').last().scrollIntoViewIfNeeded();
    const boundsOfSlider = await setupTab.locator('#fr-ram').boundingBox();
    check('allowance remains accessible beside the last option', boundsOfSlider.y >= 0 && boundsOfSlider.y < 680);
  } finally {
    await setupTab.close();
    await second.close();
  }
  check('no console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
  check('no failed requests', failed.length === 0, [...new Set(failed)].slice(0, 6).join(', '));
} finally {
  await browser.kill();
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
for (const f of bad) console.log(`  failed: ${f.name}`);
process.exit(bad.length ? 1 : 0);
