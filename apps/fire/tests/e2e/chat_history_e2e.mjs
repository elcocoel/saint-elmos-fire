// Orca 1.4.309's chat history size and cleanup on the real page, in a scratch Orca (test_chat_history.py starts the
// engine). Three parts:
//  A. Settings › Orca › Agents: the row "Delete Orca chats when a workspace is deleted" with Orca's Recommended badge and
//     the history's size from Orca (formatBytes); turning it off writes at once, turning it on asks Orca's question
//     first; each press reaches Orca (read back). An agent's switch and an agent's call to the route are refused.
//  B. The large-history notice: Orca's sizes past its line are stood in on the page's two reads (page.route), keeping
//     Orca's real preview id when Orca has one; Orca's ten quiet minutes after launch pass on the page's clock. The
//     notice shows Orca's words; Free up space asks Orca's question; an agent's Free up space is refused; the user's
//     goes to Orca, and Orca's own answer becomes Orca's line (done, or `expired` for a stand-in id).
//  C. That line's setting action opens Settings at Orca › Agents, where the row is.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const { formatBytes, CHAT_HISTORY_COPY, chatHistoryNoticeWords, deleteOldChatsWords, deletionOutcome } = await import(
  new URL('../../../../packages/orca-chat/src/generated/chat.js', import.meta.url).href);
const [base, shots, restore] = process.argv.slice(2);
if (!base) {
  console.error('usage: node chat_history_e2e.mjs <base> [screenshot dir] [switch value to leave]');
  process.exit(2);
}
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs, stepMs = 250) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value || Date.now() > end) return value;
    await sleep(stepMs);
  }
}
const text = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
const post = (path, body, headers = {}) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body),
});
const act = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args }).then((r) => r.json());
const read = () => fetch(`${base}/api/orca/chat-history`).then((response) => response.json());
const GB = 1024 ** 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (shots) mkdirSync(shots, { recursive: true });

const browser = await launchTestBrowser(chromium, { headless: true });
const errors = [];
try {
  // ── A. the row ──────────────────────────────────────────────────────────────────────────────────────────────────
  const before = await read();
  check("the engine reads Orca's size and the row's three settings", before.supported === true && typeof before.usage?.bytes === 'number'
    && Object.keys(before.settings).every((key) => ['deleteOrcaChatsWithWorkspace', 'orcaChatHistoryNoticeEligible', 'perfNoticesOff'].includes(key)),
    JSON.stringify(before));
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}/?settings=${encodeURIComponent('Orca Agents')}`);
  const toggle = page.locator(`[role="switch"][aria-label="${CHAT_HISTORY_COPY.title}"]`);
  const shown = await waitFor(async () => (await toggle.count()) === 1 && await toggle.isEnabled(), 60000, 500);
  check("Settings › Orca › Agents holds Orca's row", shown);
  const row = page.locator('.fm-settings-row', { has: toggle });
  const badges = (await row.locator('.fm-settings-badge').allTextContents()).map(text);
  const size = before.usage.bytes > 0 ? `Chat history: ${formatBytes(before.usage.bytes)}` : null;
  check("its badges are Orca's Recommended and the history's size, as Orca words it",
    badges[0] === CHAT_HISTORY_COPY.recommended && (size ? badges[1] === size : badges.length === 1), JSON.stringify(badges));
  check("its line is Orca's", text(await row.locator('.fr-row-detail').textContent()) === CHAT_HISTORY_COPY.description);
  check('the switch shows what Orca holds', (await toggle.getAttribute('aria-checked')) === String(before.settings.deleteOrcaChatsWithWorkspace === true));
  if (shots) await row.screenshot({ path: `${shots}/chat-history-row.png` });

  // An agent's switch, and an agent's call to the route, are refused; nothing changes in Orca.
  const agentSwitch = await act('orcaChatHistory.switch', { on: !(before.settings.deleteOrcaChatsWithWorkspace === true) });
  check("an agent's switch is refused", agentSwitch.ok === false && agentSwitch.code === 'user_only', agentSwitch.code);
  const agentRoute = await post('/api/orca/chat-history/switch', { on: true }, { Authorization: 'Bearer agent' });
  check("an agent's call to the route is refused", agentRoute.status === 403, String(agentRoute.status));
  check('Orca holds the same value', (await read()).settings.deleteOrcaChatsWithWorkspace === before.settings.deleteOrcaChatsWithWorkspace);

  // Off writes at once; on asks Orca's question first, and Cancel leaves it off.
  if ((await toggle.getAttribute('aria-checked')) === 'true') await toggle.click();
  const off = await waitFor(async () => (await read()).settings.deleteOrcaChatsWithWorkspace === false, 15000);
  // the page follows its own answer, a moment after Orca holds it
  const shownOff = await waitFor(async () => (await toggle.getAttribute('aria-checked')) === 'false', 5000);
  check('turning it off reaches Orca at once', off && shownOff, `Orca ${off ? 'off' : 'on'}, the switch ${shownOff ? 'off' : 'on'}`);
  await toggle.click();
  const ask = page.locator('[role="alertdialog"]');
  await ask.waitFor({ timeout: 5000 }).catch(() => {});
  const asked = text(await ask.textContent().catch(() => ''));
  check("turning it on asks Orca's question first", asked.includes(CHAT_HISTORY_COPY.confirmTitle) && asked.includes(CHAT_HISTORY_COPY.confirmDescription)
    && asked.includes(CHAT_HISTORY_COPY.turnOn), asked.slice(0, 160));
  check('nothing reaches Orca before the answer', (await read()).settings.deleteOrcaChatsWithWorkspace === false);
  if (shots) await page.screenshot({ path: `${shots}/chat-history-confirm.png` });
  await ask.getByRole('button', { name: CHAT_HISTORY_COPY.turnOn }).click();
  const on = await waitFor(async () => (await read()).settings.deleteOrcaChatsWithWorkspace === true, 15000);
  check('Turn on reaches Orca', on && await waitFor(async () => (await toggle.getAttribute('aria-checked')) === 'true', 5000));
  await toggle.click();
  check('and off again', await waitFor(async () => (await read()).settings.deleteOrcaChatsWithWorkspace === false, 15000));
  await page.close();

  // ── B. the notice ───────────────────────────────────────────────────────────────────────────────────────────────
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const notice = await context.newPage();
  notice.on('pageerror', (error) => errors.push(error.message));
  let realPreview = null;
  const stood = { reads: 0, previews: 0 };
  // Orca's sizes past its 5 GB line, on the page's reads only; the settings say an older profile (eligible).
  await notice.route(/\/api\/orca\/chat-history(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    stood.reads += 1;
    await route.fulfill({ response, json: { ...body, usage: route.request().url().includes('size=0') ? null : { bytes: 6 * GB },
      settings: { ...body.settings, orcaChatHistoryNoticeEligible: true } } });
  });
  await notice.route(/\/api\/orca\/chat-history\/old$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    realPreview = body.preview;
    stood.previews += 1;
    const preview = body.preview
      ? { ...body.preview, bytes: 6 * GB }
      : { previewId: '00000000-0000-4000-8000-000000000000', chats: 3, bytes: 6 * GB, expiresAt: Date.now() + 10 * 60_000 };
    await route.fulfill({ response, json: { preview } });
  });
  // The page starts eleven minutes in the past, so passing Orca's launch quiet lands it on Orca's own clock (a preview
  // Orca gives expires ten minutes after it was made).
  await notice.clock.install({ time: Date.now() - 11 * 60_000 });
  await notice.goto(base);
  await notice.bringToFront();
  await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 20000);
  // Orca's ten quiet minutes after launch, then its first read a minute after the window is in use.
  await notice.clock.fastForward('10:00');
  // The clock is moved only until the page begins to read: the page gives Orca a minute to answer on the same clock, so
  // moving it further would use that minute up before a slow answer comes.
  for (let moved = 0; moved < 61_000 && stood.reads === 0; moved += 5_000) {
    await notice.clock.runFor(5_000);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  const line = notice.locator('.fm-chat-history-notice');
  const appeared = await waitFor(async () => (await line.count()) === 1, 60000, 500);
  const words = chatHistoryNoticeWords({ bytes: 6 * GB });
  const said = text(await line.textContent().catch(() => ''));
  check("the notice shows Orca's words", appeared && said.includes(words.title) && said.includes(words.description), said);
  check('it read the settings, the size and the preview through the engine', stood.reads >= 2 && stood.previews >= 1, JSON.stringify(stood));
  const ledger = await notice.evaluate(() => localStorage.getItem('orca.perfNotices.v1'));
  check("Orca's ledger records it shown (once only)", /orca-chat-history/.test(ledger ?? ''), ledger ?? 'none');
  if (shots) await notice.screenshot({ path: `${shots}/chat-history-notice.png` });

  const agentDelete = await act('orcaChatHistory.deleteOld', { previewId: realPreview?.previewId ?? '00000000-0000-4000-8000-000000000000' });
  check("an agent's Free up space is refused", agentDelete.ok === false && agentDelete.code === 'user_only', agentDelete.code);
  const agentDeleteRoute = await post('/api/orca/chat-history/delete', { previewId: '00000000-0000-4000-8000-000000000000' }, { Authorization: 'Bearer agent' });
  check("an agent's call to the delete route is refused", agentDeleteRoute.status === 403, String(agentDeleteRoute.status));

  await line.getByRole('button', { name: words.action }).click();
  const confirm = notice.locator('[role="alertdialog"]');
  await confirm.waitFor({ timeout: 5000 }).catch(() => {});
  const confirmWords = deleteOldChatsWords({ chats: realPreview?.chats ?? 3, bytes: 6 * GB });
  const question = text(await confirm.textContent().catch(() => ''));
  check("Free up space asks Orca's question", question.includes(confirmWords.title) && question.includes(confirmWords.description), question.slice(0, 200));
  await confirm.getByRole('button', { name: confirmWords.confirm }).click();
  const outcomeShown = await waitFor(async () => {
    const now = text(await line.textContent().catch(() => ''));
    return now && !now.includes(CHAT_HISTORY_COPY.deleting) && !now.includes(words.title) ? now : null;
  }, 120000, 500);
  const after = await read();
  // Orca's own answer: a real preview deletes and turns the switch on; a stand-in id is `expired`.
  const want = realPreview
    ? deletionOutcome({ status: 'done', deleted: realPreview.chats, bytes: 0, left: 0 })
    : deletionOutcome({ status: 'expired' });
  check("Orca's answer becomes Orca's line", !!outcomeShown && outcomeShown.includes(want.title), `${outcomeShown} | real preview: ${!!realPreview}`);
  check('Orca turned the switch on only when it deleted', after.settings.deleteOrcaChatsWithWorkspace === !!realPreview, JSON.stringify(after.settings));
  if (shots) await notice.screenshot({ path: `${shots}/chat-history-outcome.png` });

  // ── C. the line's setting action opens the row ──────────────────────────────────────────────────────────────────
  await line.getByRole('button', { name: want.action.label }).click();
  const opened = await waitFor(async () => (await notice.locator(`[role="switch"][aria-label="${CHAT_HISTORY_COPY.title}"]`).count()) === 1, 20000, 500);
  check(`${want.action.label} opens Settings at Orca › Agents`, opened);
  check('the line is gone', (await line.count()) === 0);
  await notice.unrouteAll({ behavior: 'ignoreErrors' });
  await context.close();
  if (restore === 'true' || restore === 'false') {
    const left = await post('/api/orca/chat-history/switch', { on: restore === 'true' }).then((r) => r.json());
    check('the scratch switch is left as it was', left.on === (restore === 'true'), JSON.stringify(left));
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
  check('preview ids are UUIDs', !realPreview || UUID.test(realPreview.previewId));
} finally {
  await browser.kill();
}
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
