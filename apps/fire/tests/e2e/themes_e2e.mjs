// The themes the user makes, on Fire's page and another app's: the agent's window actions and themes driven as a
// connected agent drives them, POST /api/surface (AGENCY.md, THEMES.md). Driven by test_themes.py.
//   node themes_e2e.mjs <fire base> <other base> <shots folder>
// Calls that overlap in flight are one undo; separate completed requests stay separate.
import { createRequire } from 'node:module';
import { appendFileSync, mkdirSync, statSync } from 'node:fs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:8920';
const otherBase = process.argv[3] ?? 'http://127.0.0.1:8921';
const shots = process.argv[4] ?? '/tmp/themes-shots';
mkdirSync(shots, { recursive: true });

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  const line = `${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`;
  appendFileSync(`${shots}/checks.log`, `${line}\n`);
  console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs, stepMs = 200) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate().catch(() => null);
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}
async function surface(action, args = {}, door) {
  const body = action === 'discover' ? { operation: 'discover' } : { operation: 'invoke', action, arguments: args };
  if (door) body.door = door;
  const response = await fetch(`${base}/api/surface`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return response.json();
}
const api = async (path) => (await fetch(`${base}${path}`)).json();

const COKE = {
  name: 'Coca-Cola', base: 'pitch', from: 'the Coca-Cola brand: its red, white and a little black', defaultMode: 'dark',
  modes: {
    dark: { core: { background: '#1a0002', surfaceCard: '#2a0306', surfaceElevated: '#3a080c', surfaceMuted: '#33060a', accent: '#F40009', accentText: '#ff4d55',
      actionPrimary: '#F40009', actionPrimaryForeground: '#ffffff', accentForeground: '#ffffff', textPrimary: '#fff5f5', textSecondary: '#f0c8ca', textTertiary: '#c98e92',
      border: '#5a1a1e', borderSubtle: '#3d0d10' } },
    light: { core: { background: '#ffffff', surfaceCard: '#fff7f7', surfaceMuted: '#fbeeee', accent: '#F40009', accentText: '#F40009', actionPrimary: '#F40009',
      actionPrimaryForeground: '#ffffff', accentForeground: '#ffffff', textPrimary: '#1a0002', textSecondary: '#5c1a1e', textTertiary: '#8a4a4e' } },
  },
};
const METAL = {
  ...COKE,
  material: { textureBrushed: 0.14, textureSheen: 0.12, textureGrain: 0.06, materialEdgeLitOpacity: 0.3 },
  modes: { ...COKE.modes, dark: { core: { ...COKE.modes.dark.core, background: '#16181b', surfaceCard: '#23262b', surfaceElevated: '#3a3f46',
    surfaceMuted: '#2c3036', textSecondary: '#c9ced6', textTertiary: '#9aa1ab', border: '#4b5058', borderSubtle: '#33373d' } } },
};

const browser = await launchTestBrowser(chromium, { headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const errors = [];
const failed = [];
// Opening the shared Appearance menu probes phone availability. A door that isn't Fire's answers 404 by design.
const otherPhone = `${otherBase}/api/phone`;
const watch = (page, label) => {
  page.on('console', (m) => {
    const url = m.location()?.url ?? '';
    if (m.type() === 'error' && !(label === 'other' && url === otherPhone && m.text().includes('404'))) {
      errors.push(`${label}: ${m.text()} @ ${url}`);
    }
  });
  page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (label === 'other' && r.url() === otherPhone && r.request().method() === 'GET' && r.status() === 404) return;
    if (r.status() >= 400 && (r.url().startsWith(base) || r.url().startsWith(otherBase))) {
      failed.push(`${label} ${r.status()} ${r.url()}`);
    }
  });
};
try {
  await context.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }));
  const fire = await context.newPage();
  watch(fire, 'fire');
  await fire.goto(`${base}/`);
  const look = (page) => page.evaluate(() => ({
    theme: document.documentElement.dataset.constellationTheme,
    mode: document.documentElement.dataset.constellationMode,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    brushed: getComputedStyle(document.documentElement).getPropertyValue('--texture-brushed').trim(),
    layer: (() => { const el = document.querySelector('.me-material'); return el ? getComputedStyle(el).display : 'missing'; })(),
  }));
  const view = await waitFor(async () => {
    const answer = await surface('view.read');
    return answer.ok && answer.result.chats.some((c) => c.title === 'Say hello to Echo') ? answer.result : null;
  }, 20_000);
  check('Fire is open and lists Echo’s chat', !!view, view ? `${view.chats.length} chat(s)` : '');
  await surface('chats.open', { chat: 'Say hello to Echo' });

  // ── what the page offers ──
  const found = await surface('discover');
  const names = new Set((found.result?.actions ?? []).map((a) => a.name));
  const wanted = ['chats.start', 'panes.arrange', 'appearance.read', 'appearance.setTheme', 'appearance.setMode', 'themes.save', 'themes.remove', 'undo'];
  check('discover lists the window’s and the themes’ actions', wanted.every((n) => names.has(n)), wanted.filter((n) => !names.has(n)).join(', '));
  const read = await surface('appearance.read');
  // Twenty-five theme files ship built in (engine/fire_engine/themes/), so a fresh install lists them after the five.
  const shippedMade = ['Blood Guild', 'Guild Atlas', 'RaidGuild', 'Riso', 'Solarpunk', 'Vaporwave', 'Deep Sea', 'E-Ink', 'Ayu', 'Tokyo Night'];
  check('appearance.read: the roster’s five and the shipped theme files, none of them the user’s, Fire (pitch) on screen',
    read.ok && read.result.themes.length === 30 && read.result.themes.every((t) => !t.made) && shippedMade.every((name) => read.result.themes.some((t) => t.name === name))
      && read.result.themeId === 'pitch',
    JSON.stringify(read.result?.themes?.map((t) => t.name)));
  check('view.read says the appearance', view?.appearance?.themeId === 'pitch');

  // ── a shipped theme, and undo ──
  const switched = await surface('appearance.setTheme', { theme: 'Saint Elmo' });
  check('appearance.setTheme switches the window', switched.ok && (await look(fire)).theme === 'saint-elmo', switched.result?.said);
  const back = await surface('undo');
  check('undo puts the last theme back', back.ok && (await look(fire)).theme === 'pitch', back.result?.said);

  // ── "let's make a Coca-Cola theme" ──
  const made = await surface('themes.save', { theme: COKE, mode: 'dark' });
  const madeLook = await look(fire);
  check('themes.save makes it and shows it, dark', made.ok && madeLook.theme === 'coca-cola' && madeLook.mode === 'dark', made.result?.said);
  check('words stay readable: the red moved a step, white stays on it', madeLook.accent === '#ea0009' && (made.result?.nudged ?? []).some((n) => n.includes('accent')),
    `${madeLook.accent}; ${(made.result?.nudged ?? []).join(' | ')}`);
  check('no material on a colour-only theme', madeLook.layer === 'none', madeLook.layer);
  const listed = await api('/api/themes');
  const file = `${listed.folder}/coca-cola.json`;
  const mode = (() => { try { return (statSync(file).mode & 0o777).toString(8); } catch { return 'none'; } })();
  check('kept per user, one owner-only file', listed.themes.some((t) => t.id === 'coca-cola') && mode === '600', `${file} ${mode}`);
  await fire.screenshot({ path: `${shots}/1-coca-cola-dark.png` });
  await surface('appearance.setMode', { mode: 'light' });
  await fire.screenshot({ path: `${shots}/2-coca-cola-light.png` });
  check('the same theme in light', (await look(fire)).mode === 'light');

  // ── every door: the other app lists it ──
  const other = await context.newPage();
  watch(other, 'other');
  await other.goto(`${otherBase}/`);
  const inOther = await waitFor(() => other.evaluate(() => (document.getElementById('me-made-themes')?.textContent ?? '').includes("[data-constellation-theme='coca-cola']")), 20_000);
  check('the other app has the made theme', !!inOther);
  const menuOpened = await other.getByRole('button', { name: 'Appearance', exact: true })
    .click({ timeout: 10_000 }).then(() => true, () => false);
  const themes = other.getByRole('menu', { name: 'Appearance' }).locator('[data-theme-choice]');
  const item = themes.filter({ hasText: 'Coca-Cola' });
  const inMenu = menuOpened && await item.waitFor({ timeout: 5_000 }).then(() => true, () => false);
  check('the other app’s theme menu lists it after the shipped themes', inMenu && (await themes.last().textContent()).trim() === 'Coca-Cola');
  if (inMenu) {
    await item.click();
    check('a click there shows it in the other app', await waitFor(async () => (await look(other)).theme === 'coca-cola', 5_000));
    await other.keyboard.press('Escape');
  }
  await fire.bringToFront();

  // ── "make it metallic" ──
  const metal = await surface('themes.save', { theme: METAL, mode: 'dark' });
  const metalLook = await look(fire);
  check('the same theme, changed: the material layer is on', metal.ok && /changed/.test(metal.result?.said ?? '') && metalLook.layer === 'block' && metalLook.brushed === '0.14',
    `${metal.result?.said} · ${JSON.stringify(metalLook)}`);
  await sleep(300);
  await fire.screenshot({ path: `${shots}/3-coca-cola-metallic-dark.png` });
  const unmetal = await surface('undo');
  const after = await api('/api/themes/coca-cola');
  const unLook = await look(fire);
  check('undo puts the last version back (file and screen)', unmetal.ok && !after.theme?.material && !after.theme?.modes?.dark?.material && unLook.layer === 'none' && unLook.theme === 'coca-cola',
    `${unmetal.result?.said} · ${JSON.stringify(unLook)}`);

  // ── a reload draws it at once ──
  await fire.reload({ waitUntil: 'domcontentloaded' });
  const early = await look(fire);
  check('on a reload it is on screen from the first paint', early.theme === 'coca-cola', JSON.stringify(early));
  await waitFor(async () => (await surface('view.read')).ok, 15_000);

  // ── "open a hundred chats": one call, one undo ──
  let t = Date.now();
  const hundred = await surface('chats.start', { count: 100, beside: 'Say hello to Echo' });
  check('chats.start opens a hundred in one call', hundred.ok && hundred.result?.started?.length === 100, `${hundred.result?.said ?? hundred.message} (${Date.now() - t} ms)`);
  t = Date.now();
  const unstart = await surface('undo');
  const afterHundred = unstart.result?.view;
  // Echo's home tree does not project hidden chats yet. The Python test checks all 100 hide records in the engine
  // log; use explicit IDs for the next case so that projection gap cannot flood the panes. Fixture teardown removes
  // all scratch chats: Echo does not offer close/reopen.
  check('one undo hides all hundred (they stay in their app)', unstart.ok && afterHundred?.panes?.length === 1 && /100 chats.*hidden/.test(unstart.result?.said ?? ''),
    `${unstart.result?.said} (${Date.now() - t} ms)`);

  // ── "lay them out": a burst sent together, undone together ──
  const three = await surface('chats.start', { count: 3, beside: 'Say hello to Echo' });
  const ids = [view.chats.find((chat) => chat.title === 'Say hello to Echo').id, ...three.result.started.map((chat) => chat.id)];
  const [laid, focused] = await Promise.all([
    surface('panes.arrange', { chats: ids }),
    surface('panes.focus', { pane: 4 }),
  ]);
  const grid = laid.result?.view;
  check('four explicit chats in a 2 × 2 grid, columns first as in Orca, and focus sent together, run in order', three.ok && laid.ok && focused.ok && grid?.panes?.length === 4 && grid?.layout === '(1 / 2) | (3 / 4)',
    `${laid.result?.said ?? laid.message} · ${grid?.layout}`);
  await sleep(500);
  await fire.screenshot({ path: `${shots}/4-four-panes.png` });
  const ungrid = await surface('undo');
  check('one undo takes back the whole arrangement and focus burst', ungrid.ok && ungrid.result?.view?.panes?.length === 1,
    `${ungrid.result?.said} · ${ungrid.result?.view?.layout}`);
  await surface('undo'); // the separately completed start call is a separate undo

  await surface('appearance.setTheme', { theme: 'Coca-Cola' });

  // ── removed, everywhere ──
  const removed = await surface('themes.remove', { theme: 'Coca-Cola' });
  check('themes.remove: gone, and the window back on the default', removed.ok && (await look(fire)).theme === 'pitch', removed.result?.said);
  for (const theme of ['Saint Elmo', 'Gruvbox']) {
    const shipped = await surface('themes.remove', { theme });
    check(`a shipped theme stays: ${theme}`, !shipped.ok && shipped.code === 'theme_shipped', shipped.message);
  }
  await other.bringToFront();
  check('the other app drops it too, and falls back to the default', await waitFor(async () => (await look(other)).theme === 'pitch', 20_000));
} finally {
  check('no console error on either page', errors.length === 0, errors.slice(0, 5).join(' | '));
  check('no failed request on either page', failed.length === 0, failed.slice(0, 5).join(' | '));
  await context.close();
  await browser.kill();
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
process.exit(bad.length ? 1 : 0);
