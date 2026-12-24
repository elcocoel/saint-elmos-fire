// The side strips hold one rule for every app, on the real page with every app made up
// (strips_world.py): node strips_e2e.mjs <base> <pages.json> [<pictures' folder>]
// For each app: its logo stands where it stands for every other app, whole, also in a low window; every page it declares
// is where it says it belongs, and opens from there, by its command and from Settings' search; narrow and as a phone every
// page is still reachable. One of the apps has forty pages and no line of code of its own. Every page beside the chats has one
// head (PanelHead.tsx): the same height, ground, line, name and place for its buttons, whatever kind of page it is.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const [base, file, shots] = process.argv.slice(2);
const apps = JSON.parse(readFileSync(file, 'utf8'));
const TREE = 'workspace-tree';
const place = section => section.placement ?? 'left';
const isPanel = section => section.view === TREE && !section.filter; // the logo opens it
const ordered = (pages, where) => {
  const here = pages.filter(section => !isPanel(section) && place(section) === where);
  return [...here.filter(section => !section.unavailable), ...here.filter(section => section.unavailable)].map(section => section.id);
};
const browser = await launchTestBrowser(chromium, { headless: true });
const problems = [];

async function open(viewport, more = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', ...more });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => problems.push(String(error)));
  await page.goto(base);
  await page.locator('.fm-rail-homes [data-home]').nth(Object.keys(apps).length - 1).waitFor({ state: 'attached', timeout: 30000 });
  await page.waitForTimeout(500);
  return page;
}
const ids = (page, strip) => page.locator(`${strip} [data-home-section]`).evaluateAll(nodes => nodes.map(node => node.dataset.homeSection));
const pick = async (page, app) => {
  await page.locator(`.fm-rail-homes [data-home="${app}"]`).click();
  await page.waitForFunction(id => document.querySelector(`.fm-rail-homes [data-home="${id}"]`)?.getAttribute('aria-pressed') === 'true', app);
  await page.waitForTimeout(150);
};
/** Each logo's place, and whether all of it shows. */
const logos = page => page.locator('.fm-rail-homes [data-home]').evaluateAll(nodes => {
  const box = nodes[0].parentElement.getBoundingClientRect();
  return nodes.map(node => { const at = node.getBoundingClientRect();
    return { app: node.dataset.home, top: at.top, whole: at.top >= box.top && at.bottom <= box.bottom && at.bottom <= innerHeight }; });
});
/** A page's button opens it (in the panel, beside the chats, or over them: a board), and pressed again puts it away. */
const opens = async (page, button, section, app) => {
  await button.click();
  const shown = page.locator(`[data-home-section-view="${section.id}"], .fm-section-detail:not(:empty)`).first();
  await shown.waitFor();
  assert.equal(await button.getAttribute('aria-pressed'), 'true', `${app} ${section.id}: its button is pressed`);
  if (section.unavailable) assert.ok((await shown.innerText()).includes(section.unavailable), `${app} ${section.id}: says why`);
};
/** How a page's head looks: the same for every page of every app. A board over the chats has none: it is not in a panel. */
const head = (page, id) => page.locator(`[data-home-section-view="${id}"]`).first().evaluate(view => {
  const box = view.getBoundingClientRect(), heads = view.querySelectorAll('.fm-panel-head, .fm-surface-head, .fm-explorer-head');
  const own = heads[0], at = own.getBoundingClientRect(), name = own.querySelector('h2'), text = name.getBoundingClientRect(), style = getComputedStyle(own);
  const from = at.left; // the panel's own edge line is before it
  return {
    heads: heads.length, part: own.className, top: at.top - box.top, width: Math.round(box.right - at.right), ground: style.backgroundColor,
    line: `${style.borderBottomWidth} ${style.borderBottomColor}`, name: [text.left - from, text.top - at.top, getComputedStyle(name).font, getComputedStyle(name).color],
    height: at.height - (own.querySelector('p') ? own.querySelector('p').getBoundingClientRect().bottom - text.bottom : 0),
    icons: name.querySelectorAll('svg').length,
    tools: [...own.querySelectorAll('button')].map(tool => { const spot = tool.getBoundingClientRect(); return { top: spot.top - at.top, height: spot.height }; }),
    end: own.querySelector('button') ? at.right - Math.max(...[...own.querySelectorAll('button')].map(tool => tool.getBoundingClientRect().right)) : null,
  };
});
let looks;
const sameHead = async (page, section, app) => {
  if (!await page.locator(`[data-home-section-view="${section.id}"]`).count()) return;
  await page.locator(`[data-home-section-view="${section.id}"] .fm-panel-head`).first().waitFor(); // some kinds of page load when first opened
  const { tools, end, ...drawn } = await head(page, section.id);
  looks ??= { drawn, app: `${app} ${section.id}` };
  assert.deepEqual(drawn, looks.drawn, `${app} ${section.id}: its head is not the one ${looks.app} has`);
  assert.ok(tools.every(tool => tool.top === 8 && tool.height === 18), `${app} ${section.id}: its buttons stand elsewhere ${JSON.stringify(tools)}`);
  assert.ok(end === null || end === 12, `${app} ${section.id}: its last button ends ${end} from the edge`);
};
const closes = async (page, button, section) => {
  await button.click();
  await page.waitForFunction(id => !document.querySelector(`[data-home-section-view="${id}"], .fm-section-detail:not(:empty)`), section.id);
};

const wide = await open({ width: 1440, height: 900 });
let stand;
for (const [app, pages] of Object.entries(apps)) {
  await pick(wide, app);
  const at = await logos(wide);
  stand ??= at;
  assert.deepEqual(at, stand, `${app}: picking it moves the app logos`);
  assert.ok(at.every(logo => logo.whole), `${app}: a logo is cut off`);
  assert.deepEqual(await ids(wide, '.fm-rail'), ordered(pages, 'left'), `${app}: the left strip`);
  assert.deepEqual(await ids(wide, '.fm-context-rail'), ordered(pages, 'right'), `${app}: the right strip`);
  // every button opens its page, and again puts it away
  for (const [strip, where] of [['.fm-rail', 'left'], ['.fm-context-rail', 'right']]) for (const id of ordered(pages, where)) {
    const section = pages.find(row => row.id === id);
    if (section.view === TREE) continue; // the list the panel shows already
    const button = wide.locator(`${strip} [data-home-section="${id}"]`);
    await opens(wide, button, section, app);
    await sameHead(wide, section, app);
    await closes(wide, button, section);
  }
  if (shots) await wide.screenshot({ path: `${shots}/${app}-strips.png` });
}

// ── Settings: each app's own list holds its set-once pages, each opens, and search finds it ─────────────────────
const settings = wide.locator('.fm-connected-settings');
for (const [app, pages] of Object.entries(apps)) {
  const kept = ordered(pages, 'settings');
  if (!kept.length) continue;
  await pick(wide, app);
  await wide.locator('.fm-rail [data-command="app.settings"]').click();
  await settings.waitFor();
  const name = await wide.locator(`.fm-rail-homes [data-home="${app}"]`).getAttribute('aria-label').then(label => label.replace(/'s chats.*/, ''));
  await settings.locator('.fm-settings-owner button').first().click();
  await wide.getByText(`${name} Settings`, { exact: true }).last().click();
  const links = settings.locator('.fm-settings-page-sidebar > .fm-settings-page-links').last().locator('button');
  await links.first().waitFor();
  await wide.waitForTimeout(300);
  const names = await links.allInnerTexts();
  assert.equal(new Set(names).size, names.length, `${app}: two settings pages of one name: ${names}`);
  for (const id of kept) {
    const section = pages.find(row => row.id === id);
    if (id === 'settings') continue; // the app's own pages
    assert.ok(names.includes(section.label), `${app}: ${section.label} is in its Settings (${names})`);
    await links.filter({ hasText: new RegExp(`^${section.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).click();
    await wide.waitForTimeout(250);
    const said = (await settings.locator('.fm-settings-page-layout > :not(aside)').first().innerText()).trim();
    assert.ok(said.length > 2, `${app} ${id}: its page draws something`);
    // a page of its own (Nod's empty galleries) shows itself; without one the app's line says why
    if (section.unavailable && !await settings.locator('.fm-section-page').count()) assert.ok(said.includes(section.unavailable), `${app} ${id}: says why (${said})`);
    const over = await settings.evaluate(node => { const inner = node.querySelector('.fm-settings-page-layout > :not(aside)'); return inner.scrollWidth - inner.clientWidth; });
    assert.ok(over <= 1, `${app} ${id}: wider than its page by ${over}`);
    if (shots) await wide.screenshot({ path: `${shots}/${app}-settings-${id}.png` });
  }
  if (shots) { await links.first().click(); await wide.waitForTimeout(250); await wide.screenshot({ path: `${shots}/${app}-settings.png` }); }
  const last = pages.find(row => row.id === kept.findLast(id => id !== 'settings'));
  if (last) {
    await settings.locator('.fm-window-settings-search input').fill(last.label);
    const found = settings.locator('.fm-window-settings-search li button').filter({ hasText: `${name} Settings` }).filter({ hasText: last.label }).first();
    await found.click();
    assert.equal(await links.filter({ has: wide.locator('xpath=self::*[@aria-current="page"]') }).innerText(), last.label, `${app}: search opens ${last.label}`);
  }
  await wide.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
}

// ── A low window: the logos keep their places and stay whole; the app's pages scroll under them ──────────────────
const low = await open({ width: 1280, height: 480 });
let lowStand;
for (const [app, pages] of Object.entries(apps)) {
  await pick(low, app);
  const at = await logos(low);
  lowStand ??= at;
  assert.deepEqual(at, lowStand, `${app}, low: picking it moves the app logos`);
  assert.ok(at.every(logo => logo.whole), `${app}, low: a logo is cut off ${JSON.stringify(at)}`);
  const foot = await low.locator('.fm-rail [data-appearance-trigger]').boundingBox();
  assert.ok(foot.y + foot.height <= 480, `${app}, low: the strip's foot is cut off`);
  for (const [strip, where] of [['.fm-rail', 'left'], ['.fm-context-rail', 'right']]) for (const id of ordered(pages, where).slice(-1)) {
    const button = low.locator(`${strip} [data-home-section="${id}"]`);
    await button.click({ trial: true });
  }
  if (shots) await low.screenshot({ path: `${shots}/${app}-low.png` });
}

// ── A narrow window and a phone: every page is still there ──────────────────────────────────────────────────────
for (const [name, viewport, more] of [['narrow', { width: 700, height: 900 }, {}], ['phone', { width: 390, height: 844 }, { hasTouch: true, isMobile: true }]]) {
  const page = await open(viewport, more);
  const phone = name === 'phone';
  for (const [app, pages] of Object.entries(apps)) {
    if (phone && !await page.locator('.fm-shell[data-sheet="open"]').count()) await page.locator('.fm-phone-sheet-button').click();
    await page.waitForTimeout(phone ? 350 : 0);
    await pick(page, app);
    const shown = [...await ids(page, '.fm-rail'), ...await ids(page, '.fm-context-rail')];
    assert.deepEqual(shown, [...ordered(pages, 'left'), ...ordered(pages, 'right')], `${app}, ${name}: every page on a strip`);
    if (shots) await page.screenshot({ path: `${shots}/${app}-${name}.png` });
    for (const id of shown) {
      const section = pages.find(row => row.id === id);
      if (section.view === TREE) continue;
      if (phone && !await page.locator('.fm-shell[data-sheet="open"]').count()) { await page.locator('.fm-phone-sheet-button').click(); await page.waitForTimeout(350); }
      const button = page.locator(`[data-home-section="${id}"]`).first();
      await opens(page, button, section, app);
      if (await button.isVisible()) await button.click();
    }
  }
}
assert.deepEqual(problems, []);
console.log(`strips: ${Object.keys(apps).length} apps, ${Object.values(apps).flat().length} pages`);
process.exit(0);
