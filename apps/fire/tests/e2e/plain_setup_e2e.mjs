// Alpha's one setup page in its states, on setup_preview.py's machines: two apps found (light and dark), one that needs
// a sign-in, none found, every app found, one connecting and then connected; and a Danish one with forty made-up themes
// (made_up_themes.py), for the language add-on, the theme list, the panel's sizes,
// the four areas that each scroll by themselves and the one line for the person's AI. Checks what the page says, that nothing is asked of the engine before an
// app's button, and leaves a picture of each state. Driven by test_plain_setup.py.
//   node plain_setup_e2e.mjs <two apps> <sign-in> <none> <every app> <danish, themed> <shots folder>
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

/** The line everyone gives their AI (packages/first-run/src/setup-line.ts), written out: a change there is meant. */
const LINE = 'Set up Fire on this computer using https://www.elementarycomplexity.com/fire/install.md';

const [two, signIn, none, many, danish, shots] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const browser = await launchTestBrowser(chromium, { headless: true });

/** Setup open on one machine, its sizes in; `asked` is every write the page has made since. */
async function setup(base, colorScheme = 'light', viewport = { width: 1440, height: 900 }, before = async () => {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const asked = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() !== 'GET' && /^\/api\/(homes|voice-boxes|first-run)/.test(path)) asked.push(path);
  });
  await before(page);
  await page.goto(`${base}/?first-run`);
  const panel = page.getByRole('dialog', { name: 'Set up Fire', exact: true });
  await panel.locator('[data-voice-choice]').nth(1).waitFor({ timeout: 45_000 });
  // The page compiles the made themes one at a time after it draws and lists them together, a second or more after opening.
  const made = (await (await fetch(`${base}/api/themes`)).json()).themes.map((theme) => theme.id);
  await page.waitForFunction((ids) => ids.every((id) => document.querySelector(`[data-theme-choice="${id}"]`)), made, { timeout: 30_000 });
  await page.waitForTimeout(800);
  const text = async () => (await panel.innerText()).replace(/\s+/g, ' ').trim();
  return { page, panel, asked, text, shot: (name) => page.screenshot({ path: `${shots}/${name}.png` }), close: () => context.close() };
}

/** One even grid: every app and both voices in tiles of one size, each with a fill of its own, on the same columns; the
 *  button or state ends inside its tile; nothing is wider than the window. */
async function grid(at, name, columns = 2) {
  const wrong = await at.panel.evaluate((panel, columns) => {
    const out = [];
    const tiles = [...panel.querySelectorAll('.fr-tile')].map((el) => ({ el, r: el.getBoundingClientRect() }));
    const near = (a, b) => Math.abs(a - b) < 1;
    for (const kind of ['[data-app]', '[data-voice-choice]']) {
      const those = tiles.filter(({ el }) => el.matches(kind));
      for (const { el, r } of those) {
        const id = el.dataset.app ?? el.dataset.voiceChoice;
        if (!near(r.width, tiles[0].r.width) || !near(r.height, those[0].r.height)) out.push(`${id}: ${r.width} x ${r.height}`);
        if (getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)') out.push(`${id}: no surface`);
        for (const inner of el.children) {
          const i = inner.getBoundingClientRect();
          if (i.right > r.right - 4 || i.left < r.left + 4 || i.top < r.top || i.bottom > r.bottom || inner.scrollWidth > inner.clientWidth + 1) out.push(`${id}: its ${inner.className} doesn’t fit`);
        }
      }
    }
    const lefts = new Set(tiles.map(({ r }) => Math.round(r.left)));
    if (lefts.size !== columns) out.push(`${lefts.size} columns`);
    const r = panel.getBoundingClientRect();
    if (r.left < 0 || r.right > innerWidth || [...panel.querySelectorAll('*')].some((n) => n.offsetParent && n.scrollWidth > n.clientWidth + 1 && !['visible', 'hidden'].includes(getComputedStyle(n).overflowX))) out.push('wider than its window');
    return out;
  }, columns);
  check(`${name}: one size of tile, on one grid`, wrong.length === 0, wrong.join(', '));
}
/** The order and the lines: title bar, the line for an AI, four areas two by two, bottom bar. Each hairline runs edge to
 *  edge and they meet; the four headings stand on the same lines and the same margin; the bars' buttons end on it. */
async function hairlines(at, name) {
  const wrong = await at.panel.evaluate((panel) => {
    const out = [];
    const box = (selector) => panel.querySelector(selector).getBoundingClientRect();
    const near = (a, b, what) => { if (Math.abs(a - b) > 1) out.push(`${what}: ${a} and ${b}`); };
    const all = panel.getBoundingClientRect();
    const [head, band, foot] = ['.fm-surface-head', '.fr-band', '.fr-foot'].map(box);
    const area = Object.fromEntries(['apps', 'appearance', 'voice', 'machine'].map((id) => [id, box(`[data-area="${id}"]`)]));
    const title = Object.fromEntries(Object.keys(area).map((id) => [id, box(`[data-area="${id}"] .fr-area-label`)]));
    for (const [what, r] of Object.entries({ head, band, foot })) { near(r.left, all.left + 1, `${what} left`); near(r.right, all.right - 1, `${what} right`); }
    near(head.bottom, band.top, 'title bar and band'); near(band.bottom, area.apps.top, 'band and apps'); near(band.bottom, area.appearance.top, 'band and appearance');
    near(area.apps.bottom, area.voice.top, 'apps and voice'); near(area.appearance.bottom, area.machine.top, 'appearance and machine'); near(area.voice.top, area.machine.top, 'the middle line');
    near(area.apps.right, area.appearance.left, 'the upright line, above'); near(area.voice.right, area.machine.left, 'the upright line, below'); near(area.appearance.left, area.machine.left, 'the upright line');
    near(area.voice.bottom, foot.top, 'voice and bottom bar'); near(area.machine.bottom, foot.top, 'machine and bottom bar'); near(area.machine.right, all.right - 1, 'machine right');
    near(title.apps.top, title.appearance.top, 'the upper headings'); near(title.voice.top, title.machine.top, 'the lower headings');
    for (const id of Object.keys(area)) near(title[id].left - area[id].left, 16 + (['appearance', 'machine'].includes(id) ? 1 : 0), `${id}: its margin`);
    near(box('.fr-foot button').right, box('.fr-band button').right, 'the bars’ buttons');
    for (const [selector, side] of [['.fm-surface-head', 'Bottom'], ['.fr-band', 'Bottom'], ['.fr-foot', 'Top'], ['[data-area="voice"]', 'Top'], ['[data-area="machine"]', 'Top'], ['[data-area="machine"]', 'Left'], ['[data-area="appearance"]', 'Left']]) {
      const style = getComputedStyle(panel.querySelector(selector));
      if (style[`border${side}Width`] !== '1px' || style[`border${side}Color`] !== getComputedStyle(panel.querySelector('.fm-surface-head')).borderBottomColor) out.push(`${selector}: no hairline`);
    }
    return out;
  });
  check(`${name}: the areas and bars meet on full hairlines, headings in line`, wrong.length === 0, wrong.join(', '));
}

/** Where everything that can scroll stands, and where the fixed parts are. */
const standing = (at) => at.page.evaluate(() => JSON.stringify({
  page: [scrollX, scrollY], parts: ['.fm-surface-head', '.fr-band', '.fr-foot', ...['apps', 'appearance', 'voice', 'machine'].map((id) => `[data-area="${id}"]`), ...['apps', 'appearance', 'voice', 'machine'].map((id) => `[data-area="${id}"] .fr-quad-head`)]
    .map((selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return [selector, r.top, r.left, r.height, r.width]; }),
  scrolled: [...document.querySelectorAll('*')].filter((el) => el.scrollTop || el.scrollLeft).map((el) => `${el.closest('[data-area]')?.dataset.area ?? el.className}`),
}));
const scrollerOf = (at, id) => at.panel.locator(`[data-area="${id}"] .fm-scroll`);

try {
  {
    // A short window: each area scrolls by itself, with the wheel and with the keys, also once it is at its end.
    const at = await setup(danish, 'light', { width: 1440, height: 560 });
    await at.panel.locator('.fr-install-summary > summary').click();
    await at.page.waitForTimeout(300);
    for (const id of ['apps', 'appearance', 'voice', 'machine']) {
      await at.panel.evaluate((panel) => panel.querySelectorAll('.fm-scroll').forEach((el) => { el.scrollTop = 0; })); // the chosen theme was in view
      await at.page.waitForTimeout(150);
      const scroller = scrollerOf(at, id);
      const before = JSON.parse(await standing(at));
      const signs = () => scroller.evaluate((el) => [el.hasAttribute('data-more-above'), el.hasAttribute('data-more-below'), getComputedStyle(el).maskImage !== 'none'].join());
      check(`${id}: it has more, and shows it`, await scroller.evaluate((el) => el.scrollHeight > el.clientHeight + 1) && await signs() === 'false,true,true', await signs());
      const only = async (how) => {
        const now = JSON.parse(await standing(at));
        const top = await scroller.evaluate((el) => el.scrollTop);
        check(`${id}: ${how} moves this area alone`, top > 0 && now.scrolled.join() === id && JSON.stringify(now.parts) === JSON.stringify(before.parts) && now.page.join() === '0,0', `${top} ${now.scrolled}`);
        return top;
      };
      await scroller.hover();
      await at.page.mouse.wheel(0, 30); await at.page.waitForTimeout(250);
      await only('the wheel');
      for (let i = 0; i < 8; i += 1) await at.page.mouse.wheel(0, 900);
      await at.page.waitForTimeout(300);
      const end = await only('the wheel past its end');
      check(`${id}: at its end, the sign is gone below`, Math.abs(end - await scroller.evaluate((el) => el.scrollHeight - el.clientHeight)) <= 1 && await signs() === 'true,false,true', await signs());
      await scroller.evaluate((el) => { el.scrollTop = 0; });
      if (id === 'appearance') { // its arrows choose a theme, and the list follows (below); the page keys scroll
        await scroller.locator('[aria-checked="true"]').focus();
      } else await scroller.locator('button, summary, input').first().focus();
      await at.page.waitForTimeout(150);
      for (let i = 0; i < 12; i += 1) await at.page.keyboard.press('PageDown');
      await at.page.waitForTimeout(500);
      await only('the keyboard, past its end too,');
      await at.page.mouse.move(4, 4);
      if (id === 'apps') await at.shot('j-short-apps-scrolled');
      await scroller.evaluate((el) => { el.scrollTop = 0; });
    }
    check('scrolling asks nothing of the engine', at.asked.length === 0, at.asked.join(' '));
    await at.close();
  }
  {
    // One line, the same whatever is chosen; whole on the page at every width; nothing asked of the engine.
    const at = await setup(danish);
    const band = at.panel.locator('.fr-band');
    const copied = async () => {
      await at.page.evaluate(() => navigator.clipboard.writeText(''));
      await band.getByRole('button').click();
      await band.getByRole('button', { name: 'Copied' }).waitFor({ timeout: 3_000 });
      return at.page.evaluate(() => navigator.clipboard.readText());
    };
    const button = band.getByRole('button');
    const beforeCopy = await button.boundingBox();
    const seen = [await copied()];
    const afterCopy = await button.boundingBox();
    check('Copy and Copied keep the same button width', beforeCopy.width === afterCopy.width);
    for (const voice of ['light', 'better']) {
      await at.panel.locator(`[data-voice-choice="${voice}"]`).click(); seen.push(await copied());
      await at.panel.locator('[data-language-add-on]').click(); seen.push(await copied());
    }
    await at.panel.locator('[data-theme-choice="meridian"]').click(); await at.panel.locator('[data-mode-choice="dark"]').click(); seen.push(await copied());
    check('the copied line is the constant, whatever is chosen', seen.every((line) => line === LINE), [...new Set(seen)].join(' / '));
    await at.panel.locator('[data-theme-choice="pitch"]').click(); await at.panel.locator('[data-mode-choice="system"]').click();
    const primary = await at.panel.locator('.fm-overlay-control--primary').allInnerTexts();
    check('Copy is the page’s one primary button', primary.length === 1, primary.join());
    for (const width of [1440, 800, 390]) {
      await at.page.setViewportSize({ width, height: 900 }); await at.page.waitForTimeout(250);
      check(`the line is whole at ${width} px, at the text’s usual size`, await band.locator('.fr-band-line').evaluate((el, line) => el.textContent === line && el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth
        && getComputedStyle(el).fontSize === '14px' && getComputedStyle(el).textOverflow !== 'ellipsis', LINE));
    }
    check('a tick, a voice and a copy write nothing', at.asked.length === 0, at.asked.join(' '));
    await at.close();
  }
  for (const scheme of ['light', 'dark']) {
    const at = await setup(two, scheme);
    const text = await at.text();
    check(`two apps (${scheme}): each has its name and Connect`, /Claude Code Connect Codex Connect/.test(text), text);
    const apps = await at.panel.locator('[data-app]').evaluateAll((tiles) => tiles.map((tile) => tile.innerText.replace(/\s+/g, ' ').trim()));
    check(`two apps (${scheme}): then every other app the public Fire offers, with Get, and no other`,
      apps.join(' | ') === 'Claude Code Connect | Codex Connect | Grok Build 329 MB Get | OpenCode 235 MB Get | Orca 714 MB Get', apps.join(' | '));
    check(`two apps (${scheme}): both voices with their sizes, one picked`, /Light .*(MB|GB) download .*Better .*(MB|GB) download/.test(text)
      && await at.panel.locator('[data-voice-choice][aria-checked="true"]').count() === 1);
    check(`two apps (${scheme}): the line and the button`, /^Set up Fire Already use an AI\? Paste this and it sets up Fire for you\. .*Or connect an app here Connecting adds Fire to that app’s settings and downloads the voice\. Claude Code .*Set up later$/i.test(text), text);
    const memory = async () => (await at.panel.locator('.fr-budget-label').innerText()).replace(/\s+/g, ' ');
    const languages = await at.panel.locator('[data-voice-languages]').innerText();
    check(`two apps (${scheme}): the 10 languages, as text`, languages.split(': ')[1].split(', ').sort().join()
      === 'Dutch,English,Finnish,French,German,Italian,Portuguese,Russian,Spanish,Swedish' && languages.startsWith('10 languages'), languages);
    const better = await memory();
    await at.panel.locator('[data-voice-choice="light"]').click();
    const light = await memory();
    check(`two apps (${scheme}): the machine, and the memory the voice uses, which follows the choice`, /Apple M4 .*16 GB/.test(text) && better !== light, `${better} / ${light}`);
    await at.panel.locator('[data-voice-choice="better"]').click();
    await at.page.mouse.move(4, 4);
    await at.page.waitForTimeout(300);
    check(`two apps (${scheme}): the downloads are closed`, !(await at.panel.locator('.fr-receipt-line').first().isVisible()));
    const panel = await at.panel.evaluate((el) => ({ scrolls: [...el.querySelectorAll('*')].some((n) => !n.matches('.fm-themes-scroll') && n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) }));
    check(`two apps (${scheme}): the page fits, and only the themes scroll`, !panel.scrolls);
    await hairlines(at, `two apps (${scheme})`);
    await grid(at, `two apps (${scheme})`);
    await at.shot(`a-new-mac-${scheme}`);
    check(`two apps (${scheme}): nothing is written before a press`, at.asked.length === 0, at.asked.join(' '));
    if (scheme === 'light') {
      // The receipt: plain names, and rows that add up to the tile's total, for either voice.
      const parts = async () => JSON.stringify(JSON.parse(await standing(at)).parts);
      const closed = await parts();
      await at.panel.locator('.fr-install-summary > summary').click();
      await at.page.waitForTimeout(300);
      check('the downloads open in their own area; nothing else moves', await parts() === closed && await scrollerOf(at, 'machine').evaluate((el) => el.scrollHeight > el.clientHeight + 1));
      const bytes = (words) => { const [, n, unit] = words.match(/([\d.]+) (GB|MB|KB)/) ?? []; return Number(n) * { GB: 1e9, MB: 1e6, KB: 1e3 }[unit]; };
      for (const voice of ['light', 'better']) {
        await at.panel.locator(`[data-voice-choice="${voice}"]`).click();
        const tile = await at.panel.locator(`[data-voice-choice="${voice}"]`).innerText();
        const total = await at.panel.locator('.fr-install-summary > summary strong').innerText();
        const rows = await at.panel.locator('.fr-receipt-line').evaluateAll((lines) => lines.map((line) => [...line.children].map((cell) => cell.innerText)));
        const sum = rows.reduce((all, [, size]) => all + bytes(size), 0);
        check(`the downloads (${voice}): by plain name, adding up to the tile's total`, tile.includes(`${total} download`) && Math.abs(sum - bytes(total)) <= 1e8
          && rows.map(([label]) => label).join() === (voice === 'light' ? 'Listening,Light voice,Software' : 'Listening,Light voice,Better voice,Software'), `${total}: ${JSON.stringify(rows)}`);
      }
      await at.page.mouse.move(4, 4);
      await at.page.waitForTimeout(300);
      await grid(at, 'the downloads open');
      await hairlines(at, 'the downloads open');
      await at.shot('b-downloads-open');
    }
    await at.close();
  }
  {
    // The colours: the public edition's themes, each seen at once, as light and dark are.
    const at = await setup(two);
    const ground = () => at.page.evaluate(() => getComputedStyle(document.querySelector('.fr-panel')).backgroundColor);
    const themes = await at.panel.locator('[data-theme-choice]').evaluateAll((all) => all.map((el) => el.dataset.themeChoice));
    check('the themes are the public edition’s', themes.length === 30 && ['pitch', 'saint-elmo', 'constellation', 'meridian', 'brush-legacy', 'raidguild', 'riso', 'gruvbox'].every((id) => themes.includes(id)), themes.join());
    const own = await at.panel.locator('[data-theme-choice][aria-checked="true"]').getAttribute('data-theme-choice');
    const light = await ground();
    await at.panel.locator('[data-mode-choice="dark"]').click();
    await at.page.waitForTimeout(400);
    const dark = await ground();
    await at.panel.locator('[data-theme-choice="meridian"]').click();
    await at.page.waitForTimeout(400);
    check('a theme and dark are seen at once', new Set([light, dark, await ground()]).size === 3);
    for (const theme of themes) {
      for (const mode of ['light', 'dark']) {
        await at.panel.locator(`[data-theme-choice="${theme}"]`).click();
        await at.panel.locator(`[data-mode-choice="${mode}"]`).click();
        await at.page.waitForTimeout(150);
        const flat = await at.panel.evaluate((panel) => {
          const rgb = (c) => { const m = c.match(/[\d.]+/g).map(Number); return c.startsWith('color(srgb') ? [m[0] * 255, m[1] * 255, m[2] * 255, m[3] ?? 1] : [m[0], m[1], m[2], m[3] ?? 1]; };
          const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));
          const base = rgb(getComputedStyle(panel.querySelector('.fr-panel')).backgroundColor);
          const tile = over(rgb(getComputedStyle(panel.querySelector('.fr-tile[data-app]')).backgroundColor), base);
          const chosen = over(rgb(getComputedStyle(panel).getPropertyValue('--accent-subtle').trim()), tile);
          const apart = (a, b) => Math.max(...a.slice(0, 3).map((v, i) => Math.abs(v - b[i])));
          return [apart(tile, base), apart(chosen, tile)].map(Math.round);
        });
        check(`${theme} ${mode}: a tile shows on the panel, the chosen voice apart from it`, flat[0] >= 8 && flat[1] >= 5, flat.join(' / '));
      }
    }
    await at.panel.locator(`[data-theme-choice="${own}"]`).click(); // the engine keeps it for the next page
    await at.panel.locator('[data-mode-choice="system"]').click();
    await at.page.waitForTimeout(300);
    check('every theme’s name is whole', await at.panel.locator('.fm-theme-face-name').evaluateAll((all) => all.every((el) => el.scrollWidth <= el.clientWidth)));
    await at.close();
  }
  {
    const at = await setup(signIn);
    const text = await at.text();
    check('sign-in: the row says so, with one button', await at.panel.locator('[data-app="claude-code"] button').count() === 1 && /Claude Code Signed out Sign in/.test(text), text);
    await grid(at, 'sign-in');
    await at.shot('g-sign-in');
    await at.close();
  }
  {
    const at = await setup(none);
    const text = await at.text();
    check('none found: it says so, and lists the apps to get ', /No apps found/.test(text)
      && /Claude Code 370 MB Get Codex 450 MB Get Grok Build 329 MB Get OpenCode 235 MB Get Orca 714 MB Get/.test(text), text);
    await grid(at, 'none found');
    await at.shot('e-none-found');
    await at.close();
  }
  {
    const at = await setup(many);
    check('every app: all six are listed, nothing else', await at.panel.locator('[data-app]').count() === 6, await at.text());
    await grid(at, 'every app');
    await at.shot('h-every-app');
    await at.close();
  }
  for (const [base, name] of [[two, 'f-narrow'], [many, 'i-narrow-every-app']]) {
    const at = await setup(base, 'light', { width: 600, height: 900 });
    await grid(at, name, 2);
    await at.shot(name);
    await at.close();
  }
  for (const width of [1024, 800, 390]) {
    const at = await setup(many, 'light', { width, height: 900 });
    await grid(at, `every app at ${width} px`, { 1024: 2, 800: 3, 390: 1 }[width]);
    await at.close();
  }
  { // a connected app whose settings didn't take Fire's window tools (connection_setup.py, rows)
    const note = 'Fire couldn’t add fire_window to Codex’s settings, so only chats started in Fire can use Fire’s window.';
    const short = 'Window control is off';
    const at = await setup(many, 'light', undefined, async (page) => {
      const told = await (await fetch(`${many}/api/homes`)).json();
      // The others without a line of their own: the tiles share one height, and a neighbour's reason may take a third line.
      const homes = told.homes.map((home) => (home.id !== 'codex' ? { ...home, reason: '' }
        : { ...home, state: 'connected', action: undefined, reason: '', note, noteShort: short, details: 'codex: said no' }));
      await page.route('**/api/homes', (route) => route.fulfill({ json: { ...told, homes } }));
      await page.route('**/api/homes/events*', (route) => route.abort());
    });
    const codex = at.panel.locator('[data-app="codex"]');
    for (const width of [1440, 960, 900, 768, 600, 390]) {
      await at.page.setViewportSize({ width, height: 900 }); await at.page.waitForTimeout(250);
      const saw = await codex.evaluate((tile) => [tile.getBoundingClientRect().height, tile.querySelector('.fm-notice-line-text').textContent]);
      check(`a connected app’s note at ${width} px: its short words, and no tile grows`, Math.round(saw[0]) === 68 && saw[1] === short, saw.join(' · '));
    }
    await codex.getByRole('button', { name: 'Copy error' }).click();
    const copied = await at.page.evaluate(() => navigator.clipboard.readText());
    check('its Copy takes the whole sentence and what the app said', copied === `${note}\n\ncodex: said no`, copied);
    await at.close();
  }
  {
    const at = await setup(two);
    await at.panel.getByRole('button', { name: 'Connect Claude Code' }).click();
    await at.panel.locator('[data-app="claude-code"] [data-state="busy"]').waitFor({ timeout: 10_000 });
    await at.page.waitForTimeout(700);
    check('connecting: the row says so; the app and the voice were asked for', /Claude Code Connecting/.test(await at.text())
      && at.asked.includes('/api/first-run/start'), at.asked.join(' '));
    await at.shot('d-connecting');
    await at.panel.locator('[data-app="claude-code"] [data-state="connected"]').waitFor({ timeout: 30_000 });
    await at.page.waitForTimeout(700);
    const text = await at.text();
    check('connected: the row says so, setup stays open for Codex, and the button is Done', /Claude Code Connected Codex Connect /.test(text) && /Done/.test(text)
      && !/Set up later/.test(text), text);
    await at.shot('c-connected');
    await at.panel.getByRole('button', { name: 'Connect Codex' }).click();
    await at.panel.locator('[data-app="codex"] [data-state="connected"]').waitFor({ timeout: 30_000 });
    check('a second app connects from the same page', /Claude Code Connected Codex Connected/.test(await at.text()));
    await at.panel.getByRole('button', { name: 'Done', exact: true }).click();
    check('Done closes setup', await at.panel.waitFor({ state: 'hidden', timeout: 5_000 }).then(() => true, () => false));
    await at.close();
  }
  {
    // The panel is the person's to size, from any edge, with the pointer or the arrow keys. It stays in the window, and
    // its size is there the next time. What it gives: width more columns of apps and themes, height more room in the
    // areas. The title bar, the line and the bottom bar always show; a narrow one stands the areas under each other.
    const at = await setup(danish);
    const box = () => at.panel.boundingBox();
    const foot = async () => { const f = await at.panel.locator('.fr-foot button').first().boundingBox(); const p = await box(); return !!f && f.y + f.height <= p.y + p.height; };
    const themes = async () => (await at.panel.locator('.fm-themes').boundingBox()).height;
    const inside = async () => { const p = await box(); const w = at.page.viewportSize(); return p.x >= 0 && p.y >= 0 && p.x + p.width <= w.width && p.y + p.height <= w.height; };
    const drag = async (edge, x, y) => {
      const r = await at.panel.locator(`.se-interactive-surface__resize--${edge}`).boundingBox();
      const [fx, fy] = [r.x + r.width / 2, r.y + r.height / 2];
      await at.page.mouse.move(fx, fy); await at.page.mouse.down(); await at.page.mouse.move(fx + x / 2, fy + y / 2, { steps: 4 });
      await at.page.mouse.move(fx + x, fy + y, { steps: 4 }); await at.page.mouse.up(); await at.page.waitForTimeout(450);
    };
    const usual = await box();
    const columns = (selector) => at.panel.locator(selector).first().evaluate((row) => getComputedStyle(row).gridTemplateColumns.split(' ').length);
    const had = [await columns('.fr-tiles'), await columns('.fm-themes-row'), await themes()];
    check('usual size', Math.round(usual.width) === 1000 && Math.round(usual.height) === 736, JSON.stringify(usual));
    await at.page.setViewportSize({ width: 1800, height: 1000 });
    const title = at.panel.locator('.se-interactive-surface__move');
    await title.dblclick();
    await drag('south-east', 370, 60);
    const wide = await box();
    check('a corner drags the panel larger, the pointer on it', Math.abs(wide.width - 1370) <= 4 && Math.abs(wide.height - 796) <= 4, JSON.stringify(wide));
    const has = [await columns('.fr-tiles'), await columns('.fm-themes-row'), await themes()];
    // the themes are the Appearance menu's own list: two columns at any width
    check('width gives columns of apps, the themes keep two, height gives the themes room', had.slice(0, 2).join() === '2,2' && has.slice(0, 2).join() === '3,2' && has[2] > had[2] + 40, `${had} then ${has}`);
    await at.page.reload();
    await at.panel.locator('[data-voice-choice]').nth(1).waitFor({ timeout: 45_000 });
    await at.page.waitForTimeout(500);
    check('opened again, it is the size it was left', Math.round((await box()).width) === Math.round(wide.width) && Math.round((await box()).height) === Math.round(wide.height), JSON.stringify(await box()));
    await drag('east', 900, 0); await drag('south', 0, 900);
    check('it stays inside the window', await inside(), JSON.stringify(await box()));
    await at.page.setViewportSize({ width: 2200, height: 1300 }); await at.page.waitForTimeout(300);
    await drag('south-east', 900, 900);
    const most = await box();
    check('it has a largest size', Math.round(most.width) === 1400 && Math.round(most.height) === 812, JSON.stringify(most));
    await at.page.setViewportSize({ width: 1440, height: 900 }); await at.page.waitForTimeout(300);
    await drag('west', 1200, 0); await drag('north', 0, 900);
    const least = await box();
    check('it has a smallest size, with its bottom row', Math.round(least.width) === 360 && Math.round(least.height) === 560 && await foot(), JSON.stringify(least));
    const order = await at.panel.locator('[data-area]').evaluateAll((all) => [...all].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((el) => el.dataset.area).join());
    check('narrow: the areas stand under each other, hairlines between', order === 'apps,voice,machine,appearance' && await at.panel.locator('[data-area]').evaluateAll((all) => all.slice(1).every((el) => getComputedStyle(el).borderTopWidth === '1px' && getComputedStyle(el).borderLeftWidth === '0px')), order);
    const fixed = () => at.panel.evaluate((panel) => JSON.stringify(['.fm-surface-head', '.fr-band', '.fr-foot'].map((selector) => panel.querySelector(selector).getBoundingClientRect())));
    const [bars, middle] = [await fixed(), at.panel.locator('.fr-middle')];
    await middle.hover();
    for (let i = 0; i < 12; i += 1) await at.page.mouse.wheel(0, 900);
    await at.page.waitForTimeout(400);
    check('narrow: only the middle scrolls, to its end; the bars and the line stay', await fixed() === bars && await middle.evaluate((el) => el.scrollTop > 300 && Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1)
      && await at.page.evaluate(() => [...document.querySelectorAll('*')].filter((el) => el.scrollTop).every((el) => el.matches('.fr-middle')) && !scrollY));
    check('narrow: nothing is wider', await at.panel.evaluate((panel) => ![...panel.querySelectorAll('.fr-body, .fr-content, .fm-scroll')].some((n) => n.scrollWidth > n.clientWidth + 1)));
    const last = at.panel.locator('[data-theme-choice]').last();
    const chosen = await at.panel.locator('[data-theme-choice][aria-checked="true"]').getAttribute('data-theme-choice');
    await at.panel.locator('[data-theme-choice][aria-checked="true"]').focus(); await at.page.keyboard.press('End'); await at.page.waitForTimeout(400);
    check('narrow: the keys bring the theme they choose into view', await last.getAttribute('aria-checked') === 'true' && await last.evaluate((el) => { const a = el.getBoundingClientRect(); const b = el.closest('.fr-middle').getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom; }) && await fixed() === bars);
    await at.panel.locator(`[data-theme-choice="${chosen}"]`).click();
    const corner = at.panel.locator('.se-interactive-surface__resize--north-west');
    await corner.focus(); await at.page.keyboard.press('ArrowLeft'); await at.page.keyboard.press('ArrowUp'); await at.page.waitForTimeout(450);
    check('the arrow keys size it too', (await box()).width > least.width && (await box()).height > least.height, JSON.stringify(await box()));
    await title.dblclick(); await at.page.waitForTimeout(450);
    check('two clicks on the title bar: the usual size', Math.round((await box()).width) === 1000 && Math.round((await box()).height) === 736);
    await at.page.setViewportSize({ width: 700, height: 600 }); await at.page.waitForTimeout(300);
    check('a smaller window: inside it, the bottom row in sight', await inside() && await foot());
    check('sizing asks nothing of the engine', at.asked.length === 0, at.asked.join(' '));
    await at.close();
  }
  {
    // Forty made-up themes in five groups: the list scrolls in its own space, the panel doesn't grow, the chosen one shows.
    const at = await setup(danish);
    const panel = JSON.stringify(await at.panel.boundingBox());
    const list = at.panel.locator('.fm-themes-scroll');
    const seen = () => list.evaluate((el) => { const a = el.getBoundingClientRect(); const c = el.querySelector('[aria-checked="true"]').getBoundingClientRect(); return c.top >= a.top - 1 && c.bottom <= a.bottom + 1; });
    const groups = await list.locator('.fm-themes-label').allInnerTexts();
    check('the groups by name, the app’s own first', groups.join() === 'Fire,Classics,Morning,Forest,Harbour,Evening,Market' && await list.locator('[data-theme-choice]').count() === 70, groups.join());
    check('it scrolls in its own space, the panel its usual size, and fades where there is more', await list.evaluate((el) => el.scrollHeight > el.clientHeight * 2)
      && Math.round(JSON.parse(panel).height) === 736 && await at.panel.locator('.fm-themes-scroll[data-more-below]').count() === 1 && await seen());
    const own = await list.locator('[aria-checked="true"]').getAttribute('data-theme-choice');
    await list.locator('[aria-checked="true"]').focus();
    for (let i = 0; i < 9; i += 1) await at.page.keyboard.press('ArrowDown');
    await at.page.waitForTimeout(250);
    const went = await list.locator('[aria-checked="true"]').getAttribute('data-theme-choice');
    check('the arrow keys choose, and the chosen one scrolls into view', went !== own && await seen()
      && await at.page.evaluate(() => document.documentElement.dataset.constellationTheme) === went && await at.panel.locator('.fm-themes-scroll[data-more-above]').count() === 1, went);
    // Closed and opened again in this window. (A reload: theme_choice_e2e.mjs.)
    await at.panel.getByRole('button', { name: 'Set up later' }).click();
    await at.page.getByRole('button', { name: /set ?up/i }).first().click();
    await at.panel.locator('[data-voice-choice]').nth(1).waitFor({ timeout: 45_000 });
    await at.page.waitForTimeout(500);
    check('opened again: the chosen one shows without scrolling', await list.locator('[aria-checked="true"]').getAttribute('data-theme-choice') === went && await seen(), await list.locator('[aria-checked="true"]').getAttribute('data-theme-choice'));
    const before = JSON.stringify(JSON.parse(await standing(at)).parts);
    await at.panel.locator('.fr-install-summary > summary').click(); await at.page.waitForTimeout(300);
    check('the downloads take no room from the themes, nor from the panel', JSON.stringify(JSON.parse(await standing(at)).parts) === before && await seen());
    await at.panel.locator(`[data-theme-choice="${own}"]`).click();
    // Chosen here, chosen in Settings' Appearance, which draws the same list.
    await at.panel.getByRole('button', { name: 'Set up later' }).click();
    await at.page.locator('[data-command="app.settings"]').click();
    await at.page.getByRole('navigation', { name: 'Fire sections', exact: true }).getByRole('button', { name: 'Appearance', exact: true }).click();
    const settings = at.page.locator('.fm-settings-root .fm-themes');
    await settings.locator('[data-theme-choice]').first().waitFor();
    check('Settings, Appearance: the same list, the same one chosen', await settings.locator('[data-theme-choice]').count() === 70
      && await settings.locator('[aria-checked="true"]').getAttribute('data-theme-choice') === own, `${await settings.locator('[data-theme-choice]').count()} ${await settings.locator('[aria-checked="true"]').getAttribute('data-theme-choice')} ${own}`);
    await settings.locator('[data-theme-choice="saint-elmo"]').click();
    check('a theme chosen there is the window’s', await at.page.evaluate(() => document.documentElement.dataset.constellationTheme) === 'saint-elmo');
    await settings.locator(`[data-theme-choice="${own}"]`).click(); await at.page.waitForTimeout(300);
    await at.close();
  }
  {
    // A machine with Danish among its languages, though not first: the add-on is ticked by itself, and the sizes say so.
    const at = await setup(danish);
    const box = at.panel.locator('[data-language-add-on] input');
    const sizes = async () => [await at.panel.locator('[data-voice-choice="better"]').innerText(), await at.panel.locator('.fr-install-summary > summary strong').innerText(), await at.panel.locator('.fr-budget-label').innerText()].join(' ').replace(/\s+/g, ' ');
    check('the add-on is ticked by itself', await box.isChecked() && /Language add-on: Danish, Hindi, Turkish, Swahili/.test(await at.text()));
    await at.panel.locator('.fr-install-summary > summary').click();
    const rows = () => at.panel.locator('.fr-receipt-line').allInnerTexts();
    const withIt = await sizes();
    check('its download is a row of its own', (await rows()).some((row) => /^Language add-on/.test(row)), (await rows()).join(' | '));
    await at.panel.locator('[data-language-add-on]').click(); await at.page.waitForTimeout(400);
    check('unticked: the total, the rows and the memory follow', !(await box.isChecked()) && await sizes() !== withIt && !(await rows()).some((row) => /^Language add-on/.test(row)), `${withIt} / ${await sizes()}`);
    check('a tick writes nothing', at.asked.length === 0, at.asked.join(' '));
    await at.panel.getByRole('button', { name: 'Set up later' }).click(); await at.page.waitForTimeout(800);
    await at.page.goto(`${danish}/?first-run`); await box.waitFor({ state: 'attached', timeout: 45_000 }); await at.page.waitForTimeout(600);
    check('the person’s untick stays', !(await box.isChecked()));
    await at.close();
  }
} finally {
  await browser.kill();
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
