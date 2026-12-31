import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Every layer for any app, on an engine with no Orca: two apps, the toy "Echo"
// (the core only) and the contract's fixture home "Fixture" (every layer passed Fire's check). Driven by
// test_no_orca.py.
//   node layers_e2e.mjs <base> <the fixture's folder>
// The page: Fixture's controls show (the workspace "+", Stop and close, attach) where Echo's don't. Then each layer
// through the page's own origin: a new chat with its first message, close (the closed fold) and reopen, a hand-off,
// rename, the chat's own settings (the permission chip, in the app's words), a file of the chat's folder read
// through the app, an attachment into the app's store and read back, and the
// usage meter. No console error and no failed request from load to the end.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const folder = process.argv[3];
const HISTORY = 'fx~fixture-history';
const WORKSPACE = 'fx~fixture';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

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

const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output'] });
const errors = [];
const failed = [];
const expected = []; // requests whose 4xx is the protocol (a close of a working chat asks first)
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(base)) failed.push(`${r.status()} ${r.url().slice(base.length)}`); });
  // The page's own fetch: same origin, so a POST carries this door's Origin as the page's own do.
  const call = (method, url, body) => page.evaluate(async ([m, u, b]) => {
    const response = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    return { status: response.status, body: await response.json().catch(() => null) };
  }, [method, url, body ?? null]);
  await page.goto(`${base}/`);

  // ── the controls show what each app offers ──
  const fixture = page.locator('.fm-rail [data-home="fx"]');
  check('rail: the second app is there', await fixture.waitFor({ timeout: 20000 }).then(() => true, () => false));
  await page.locator('.fm-rail [data-home="echo"]').click();
  const echoRow = page.locator('[data-session-id="echo~hello"]').first();
  await echoRow.waitFor({ timeout: 15000 });
  // A new chat is core, so even the toy (the core only) offers its workspace's +
  check("Echo (the core): a new-chat + on its workspace", (await page.locator('button[aria-label^="New chat in"]').count()) > 0);
  await echoRow.click({ button: 'right' });
  const echoMenu = await page.locator('[role="menuitem"]').allInnerTexts();
  check('Echo: its chat menu has Hide and no Stop and close', echoMenu.some((t) => t.includes('Hide')) && !echoMenu.some((t) => t.includes('Stop and close')),
    echoMenu.join(' | '));
  await page.keyboard.press('Escape');
  await echoRow.click();
  check('Echo: no attach + in the composer', await waitFor(async () => (await page.locator('textarea.se-composer-textarea').count()) > 0
    && (await page.locator('button[aria-label="Attach file"]').count()) === 0, 8000));

  await fixture.click();
  const row = page.locator(`[data-session-id="${HISTORY}"]`).first();
  check("Fixture: its chat is listed", await row.waitFor({ timeout: 15000 }).then(() => true, () => false));
  check('Fixture: the new-chat + on its workspace', await waitFor(async () => (await page.locator('button[aria-label^="New chat in"]').count()) > 0, 8000));
  await row.click({ button: 'right' });
  const menu = await page.locator('[role="menuitem"]').allInnerTexts();
  check('Fixture: its chat menu has Stop and close', menu.some((t) => t.includes('Stop and close')), menu.join(' | '));
  await page.keyboard.press('Escape');
  await row.click();
  check('Fixture: the attach + in the composer', await waitFor(async () => (await page.locator('button[aria-label="Attach file"]').count()) > 0, 8000));

  // ── the chat's own settings: Orca's permission chip, in the app's words, a pick written back through the app ──
  const chip = page.locator('button.fm-permission-trigger');
  const chipSays = async () => (await chip.locator('.fm-picker-trigger-label').innerText()).trim();
  check("settings: the permission chip, in the app's own words", await waitFor(async () => (await chip.count()) > 0
    && (await chipSays()) === 'Ask', 10000));
  await chip.click();
  const pick = (mode) => page.locator(`[role="radio"][data-mode="${mode}"]`).click();
  await pick('auto');
  check('settings: a pick goes back through the app', await waitFor(async () =>
    (await call('GET', `/api/chats/${HISTORY}/options`)).body?.permission?.value === 'auto' && (await chipSays()) === 'Auto', 8000));
  await pick('ask');
  check('settings: and back', await waitFor(async () => (await chipSays()) === 'Ask', 8000));
  await page.keyboard.press('Escape');

  // ── each layer, through the app ──
  const started = await call('POST', '/api/workspaces/start', { worktree: WORKSPACE, agent: 'fixture', prompt: 'hello from the layers e2e' });
  const fresh = started.body?.sessionId;
  check('start: a new chat in the app', started.status === 200 && started.body?.ok && String(fresh).startsWith('fx~'), JSON.stringify(started.body));
  const treeHas = async (id, where = 'chats') => {
    const tree = (await call('GET', '/api/homes/fx/tree')).body;
    return (tree?.projects ?? []).some((p) => p.workspaces.some((w) => (w[where] ?? []).some((c) => c.sessionId === id)));
  };
  check('start: it is in the panel tree', await waitFor(() => treeHas(fresh), 8000));
  // The new chat may still be answering its first message: a close then asks first (409 needsConfirm), as Orca's does.
  let closed = await call('POST', `/api/chats/${encodeURIComponent(fresh)}/close`, {});
  if (closed.status === 409) {
    check('close: a working chat asks first (needsConfirm)', closed.body?.needsConfirm === true, JSON.stringify(closed.body));
    expected.push(`/api/chats/${encodeURIComponent(fresh)}/close`); // the ask itself, as the page's own close flow meets it
    closed = await call('POST', `/api/chats/${encodeURIComponent(fresh)}/close`, { stop: true });
  }
  check('close: through the app', closed.status === 200 && closed.body?.ok, JSON.stringify(closed.body));
  check('close: in its workspace\'s closed fold', await waitFor(() => treeHas(fresh, 'closed'), 8000));
  const reopened = await call('POST', `/api/chats/${encodeURIComponent(fresh)}/reopen`);
  check('reopen: back with the open chats', reopened.status === 200 && await waitFor(() => treeHas(fresh), 8000));
  const handoff = await call('GET', `/api/chats/${HISTORY}/handoff`);
  check('hand-off: the context reads', handoff.status === 200 && handoff.body?.status === 'current' && handoff.body?.worktreeId === WORKSPACE,
    JSON.stringify(handoff.body).slice(0, 200));
  const handed = await call('POST', `/api/chats/${HISTORY}/handoff`, { agent: 'fixture', prompt: 'Carry on from the e2e.' });
  check('hand-off: a new chat takes over', handed.status === 200 && handed.body?.ok && handed.body?.sessionId !== HISTORY);
  const renamed = await call('POST', `/api/chats/${encodeURIComponent(fresh)}/rename`, { title: 'Renamed in the e2e' });
  check('rename: through the app', renamed.status === 200 && await waitFor(async () => {
    const tree = (await call('GET', '/api/homes/fx/tree')).body;
    return (tree?.projects ?? []).some((p) => p.workspaces.some((w) => w.chats.some((c) => c.sessionId === fresh && c.title === 'Renamed in the e2e')));
  }, 8000));
  const note = path.join(fs.realpathSync(folder), 'layers-note.md'); // the folder as the app reports it
  const words = '# Layers\nread through the app\n';
  fs.writeFileSync(note, words);
  const stat = await call('GET', `/api/chats/${HISTORY}/files/stat?path=${encodeURIComponent(note)}`);
  check('files: a file of the chat\'s folder, read through the app', stat.status === 200 && stat.body?.size === Buffer.byteLength(words) && stat.body?.kind === 'markdown',
    JSON.stringify(stat.body).slice(0, 200));
  const up = await call('POST', `/api/chats/${HISTORY}/attachments/start`, { name: 'dot.png', byteLength: PNG.length });
  const appended = up.body?.ok && await call('POST', `/api/chats/${HISTORY}/attachments/append`,
    { uploadId: up.body.uploadId, offset: 0, contentBase64: PNG.toString('base64') });
  const committed = appended && await call('POST', `/api/chats/${HISTORY}/attachments/commit`, { uploadId: up.body.uploadId });
  const image = committed?.body?.path && await page.evaluate(async (u) => (await fetch(u)).status,
    `/api/chats/${HISTORY}/image?path=${encodeURIComponent(committed.body.path)}`);
  check('attachments: into the app\'s store and read back', image === 200, JSON.stringify(committed?.body ?? up.body).slice(0, 200));
  const usage = await call('GET', '/api/usage');
  check('usage: the app\'s meter, with no Orca', usage.status === 200 && 'fixture' in (usage.body?.rateLimits ?? {}) && usage.body?.orcaOff === true);
  // ── read-only chats carry on here: a send into one continues it in a live copy (x-saint-elmo/continue) ──
  const READONLY = 'fx~fixture-readonly';
  const readonlyRow = page.locator(`[data-session-id="${READONLY}"]`).first();
  check('carry on: the read-only chat is listed', await readonlyRow.waitFor({ timeout: 10000 }).then(() => true, () => false));
  await readonlyRow.click();
  check('carry on: the engine selected it', await waitFor(async () => (await call('GET', '/api/health')).body?.selected === READONLY, 8000));
  const sourceTurns = async () => ((await call('GET', `/api/chats/${READONLY}/outline`)).body?.entries ?? []).length;
  const before = await sourceTurns();
  const box = page.locator('textarea.se-composer-textarea').first();
  await box.fill('carry this on from the e2e');
  await box.press('Enter');
  const copy = await waitFor(async () => {
    const selected = (await call('GET', '/api/health')).body?.selected;
    return typeof selected === 'string' && selected.startsWith('fx~cont-') ? selected : null;
  }, 10000);
  check('carry on: the voice and typing moved to a live copy', !!copy, String(copy));
  check('carry on: the copy opened in the pane', await waitFor(async () => (await page.locator(`[data-session-id="${copy}"]`).count()) > 0
    && (await call('GET', '/api/health')).body?.selected === copy, 8000));
  check('carry on: one line says so', await waitFor(async () => (await page.getByText('Carried on in a live copy').count()) > 0, 8000));
  check('carry on: the words went into the copy', await waitFor(async () => ((await call('GET', `/api/chats/${encodeURIComponent(copy)}/outline`)).body?.entries ?? [])
    .some((e) => String(e.preview).includes('carry this on from the e2e')), 10000));
  check("carry on: the app's own chat is untouched", (await sourceTurns()) === before);

  await sleep(3500); // a few more polls of the rail, the trees and the meter

  // An older answer names a file no_orca_e2e.mjs has deleted since: the engine says it is gone, and the answer has no card.
  const unexpected = (line) => !expected.some((url) => line.includes(`409`) && line.includes(url)) && !(line.includes('404') && /\/files\/stat\?path=\S*plain-click\.md/.test(line));
  const errorsLeft = errors.filter(unexpected);
  const failedLeft = failed.filter(unexpected);
  check('no console errors', errorsLeft.length === 0, errorsLeft.slice(0, 4).join(' | '));
  check('no failed requests', failedLeft.length === 0, [...new Set(failedLeft)].slice(0, 6).join(', '));
} finally {
  await browser.close();
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
for (const f of bad) console.log(`  failed: ${f.name}`);
process.exit(bad.length ? 1 : 0);
