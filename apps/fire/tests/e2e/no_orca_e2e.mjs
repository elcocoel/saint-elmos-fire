import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Fire without Orca: Fire's page on an engine where Orca isn't on this Mac, with the
// guide's toy app ("Echo") connected. Driven by test_no_orca.py.
//   node no_orca_e2e.mjs <base>
// Checks: no console error and no failed request from load to the end; no Orca on the rail, no "Open in Orca", the
// usage strip with the other app's own limit alone, no "Connect Orca" on the "+" card; Echo is the default pick; its chat opens from the panel; a typed turn comes
// back from Echo ("ok: <the words>"). A new chat in any folder: the panel head's "Add project" takes a typed
// folder, Echo's chat starts there and Echo's tree lists the new folder. A plain click on a file path in the reply opens
// the file in Fire's viewer, a file outside every workspace.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const CHAT = 'echo~hello';
const WORDS = 'hello from the no-Orca e2e';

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

const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output'] });
const errors = [];
const failed = [];
const dropDirs = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(base)) failed.push(`${r.status()} ${r.url().slice(base.length)}`); });
  await page.goto(`${base}/`);

  // The rail: Echo alone, picked by default; nothing of Orca's.
  const echo = page.locator('.fm-rail [data-home="echo"]');
  check('rail: the connected app is there', await echo.waitFor({ timeout: 20000 }).then(() => true, () => false));
  check('rail: the first connected app is the default pick',
    await waitFor(async () => (await echo.getAttribute('aria-pressed')) === 'true', 8000));
  check('rail: no Orca on a Mac without it', (await page.locator('.fm-rail [data-home="orca"]').count()) === 0);
  check('rail: no "Open in Orca"', (await page.locator('[aria-label="Open in Orca"]').count()) === 0);
  const strip = await page.locator('.fm-usage[data-usage-state="ok"]').innerText().catch(() => '');
  check('usage: the connected app\'s own limit, and no word of Orca', /20%/.test(strip) && !/orca/i.test(strip), strip);
  check('rail: no Connect action when there are no apps available to connect',
    (await page.getByRole('button', { name: 'Connect an agent' }).count()) === 0);

  // The panel and the composer on Echo's chat.
  const row = page.locator(`[data-session-id="${CHAT}"]`).first();
  check("panel: Echo's chat is listed", await row.waitFor({ timeout: 15000 }).then(() => true, () => false));
  await row.click();
  check('lane: the engine selected it', await waitFor(async () => (await api('/api/health')).selected === CHAT, 8000));
  const textarea = page.locator('textarea.se-composer-textarea').first();
  check('composer: shown on another app\'s chat', await textarea.waitFor({ timeout: 10000 }).then(() => true, () => false));
  await textarea.fill(WORDS);
  await textarea.press('Enter');
  check('composer: the typed turn comes back from the app',
    await waitFor(async () => (await page.getByText(`ok: ${WORDS}`).count()) > 0, 30000));

  // A plain click on a file path opens it in Fire's viewer: a real temp file, outside every
  // workspace, named by the app's reply (Echo says back what it is told). Nothing is opened on this machine's screen:
  // a plain click never reaches the engine's open, so no app is launched (⌘-click, the default app, is a unit test).
  // The file stays until the end: the open viewer polls it, and a vanished file is a 404 the run would count.
  const dropDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-e2e-view-')));
  dropDirs.push(dropDir);
  {
    const dropped = path.join(dropDir, 'plain-click.md');
    const token = `viewer-token-${Date.now()}`;
    fs.writeFileSync(dropped, `# Plain click\n\n${token}\n`);
    const before = failed.length;
    await textarea.fill(`see [the file](${dropped})`);
    await textarea.press('Enter');
    const link = page.locator(`a[data-native-chat-file-link="${dropped}"]`).first();
    check('file link: the app\'s reply links the path', await link.waitFor({ timeout: 30000 }).then(() => true, () => false));
    await link.click();
    const viewer = page.locator(`[data-file-viewer="${dropped}"]`).first();
    check('file link: a plain click opens the file in Fire\'s viewer', await viewer.waitFor({ timeout: 15000 }).then(() => true, () => false));
    check('file link: the viewer shows the file\'s words (read by the engine, outside any workspace)',
      await waitFor(async () => ((await viewer.textContent()) ?? '').includes(token), 10000));
    const raw = await api(`/api/files/stat?path=${encodeURIComponent(dropped)}`);
    check('file route: the door-neutral stat answers with no chat', raw.ok === true && raw.kind === 'markdown' && raw.inWorkspace === false, JSON.stringify(raw).slice(0, 160));
    check('file link: no failed request while it opened', failed.length === before, failed.slice(before).join(', '));
  }

  // A new chat in any folder: "Add project" in the panel head, a typed folder, then Start: Echo's chat starts there.
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-e2e-folder-')));
  try {
    await page.locator('[data-add-project-head]').click();
    const dialog = page.locator('.fm-newchat');
    check('add project: the panel head opens New chat on "Add a project"',
      await waitFor(async () => ((await dialog.locator('.fm-handoff-title').textContent()) ?? '').includes('Add a project'), 5000));
    await dialog.locator('input[data-add-path]').fill(folder);
    await dialog.locator('[data-add-action="path"]').click();
    check('add project: the dialog is in the typed folder',
      await waitFor(async () => ((await dialog.locator('.fm-newchat-where-text').textContent()) ?? '').includes(folder), 8000));
    await waitFor(async () => (await dialog.locator('.fm-handoff-agent').count()) > 0, 8000);
    await dialog.locator('.fm-handoff-button--primary').click();
    const listed = await waitFor(async () => {
      const tree = await api('/api/homes/echo/tree');
      return (tree.projects ?? []).some((p) => p.workspaces.some((w) => w.id === `echo~${folder}` && w.chats.length > 0));
    }, 15000);
    check("add project: Echo's chat started there and its tree lists the new folder", listed);
    check('add project: the dialog closed on the new chat', await waitFor(async () => (await dialog.count()) === 0, 5000));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  await sleep(3500); // a few more polls of the rail, the tree, the usage meter and the chat's reads

  check('no console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
  check('no failed requests', failed.length === 0, [...new Set(failed)].slice(0, 6).join(', '));
} finally {
  await browser.close();
  for (const dir of dropDirs) fs.rmSync(dir, { recursive: true, force: true });
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
for (const f of bad) console.log(`  failed: ${f.name}`);
process.exit(bad.length ? 1 : 0);
