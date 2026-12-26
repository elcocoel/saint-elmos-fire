import { launchBrowser } from '../../../../tools/test-browser.mjs';
// An agent operates Fire's open page through the engine's relay.
//   node agency_e2e.mjs <base> <main chat> <second chat> [<clips dir>]
// Opens Fire on <base> in headless bundled Chromium, then does what an agent does with tools/surface.mjs (POST /api/surface):
// discover; open both chats; hide one (it keeps running: still open in Orca, in the hidden fold); undo; split; undo;
// rename; the voice box; and a busy Stop and close: it asks on screen, the agent's click on the confirm is refused,
// Escape dismisses it, and the chat is still there. With <clips dir> (make_clips.py), the user then answers the same
// question by voice: the mic plays "Go ahead." and the busy chat is stopped and closed in Orca. Exit 0 when every
// check passes. A new chat in any folder: Orca's "Add project" from the panel head, "Open as Folder", a chat there.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const [base, main, second, clips] = process.argv.slice(2);
if (!base || !main || !second) {
  console.error('usage: node agency_e2e.mjs <base> <main chat> <second chat>');
  process.exit(2);
}
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs, stepMs = 200) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value || Date.now() > end) return value;
    await sleep(stepMs);
  }
}
async function surface(body) {
  const response = await fetch(`${base}/api/surface`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body),
  });
  return response.json();
}
const act = (action, args = {}) => surface({ operation: 'invoke', action, arguments: args });
const view = async () => (await act('view.read')).result;
const tabs = (v) => v.panes.flatMap((pane) => pane.tabs.map((tab) => tab.id));
async function startLongTurn() {
  await act('chats.open', { chat: main });
  const sent = await fetch(`${base}/api/turn`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ text: 'Write the numbers from one to one hundred and fifty in words, one per line, nothing else.' }),
  });
  return sent.ok && (await waitFor(async () => treeChat(await tree(), main)?.state === 'working', 20000));
}
async function tree() {
  return (await fetch(`${base}/api/tree`)).json();
}
function treeChat(t, id) {
  for (const project of t.projects) for (const workspace of project.workspaces) {
    for (const chat of workspace.chats) if (chat.sessionId === id) return { ...chat, fold: 'chats' };
    for (const chat of workspace.hidden ?? []) if (chat.sessionId === id) return { ...chat, fold: 'hidden' };
  }
  return null;
}

const browser = await launchTestBrowser(chromium, { headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base);
  const ready = await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 15000);
  check('the page opens its surface socket', ready);

  // Fresh chats reach the page's list on its next tree read: act once the page lists both.
  const listed = await waitFor(async () => {
    const chats = (await view())?.chats ?? [];
    return chats.some((c) => c.id === main) && chats.some((c) => c.id === second);
  }, 30000, 500);
  check('the page lists both test chats', listed);

  const found = await surface({ operation: 'discover' });
  const names = new Set((found.result?.actions ?? []).map((a) => a.name));
  check('discover lists the named actions and the controls walk', ['view.read', 'chats.hide', 'panes.split', 'undo', 'voice.pickBox', 'controls.inspect'].every((n) => names.has(n)),
    `${names.size} actions`);

  const renamed = await act('chats.rename', { chat: main, title: 'Agency e2e main' });
  check('rename goes through Orca and the list shows it', renamed.ok && renamed.result?.said === 'Renamed to Agency e2e main.', renamed.message || renamed.result?.said);

  await act('chats.open', { chat: second });
  const opened = await act('chats.open', { chat: main });
  let v = opened.result?.view;
  check('both chats open in the pane; the voice is on the last one', opened.ok && v && tabs(v).includes(main) && tabs(v).includes(second) && v.voiceAndTyping.chatId === main,
    opened.result?.said);

  const hidden = await act('chats.hide', { chats: [second] });
  v = hidden.result?.view;
  const t1 = await tree();
  check('hide takes the chat out of the panes', hidden.ok && v && !tabs(v).includes(second), hidden.result?.said);
  check('the hidden chat is still open in Orca, in the hidden fold', treeChat(t1, second)?.fold === 'hidden');

  const undone = await act('undo');
  v = undone.result?.view;
  check('undo brings it back into the pane', undone.ok && v && tabs(v).includes(second) && v.hidden.length === 0, undone.result?.said);

  const split = await act('panes.split', { chat: second, side: 'right' });
  check('split puts it in a new pane beside', split.ok && split.result?.view.layout === '1 | 2', split.result?.said);
  const unsplit = await act('undo');
  check('undo puts the panes back', unsplit.ok && unsplit.result?.view.layout === '1', unsplit.result?.said);

  // Who runs whom: the engine reads Orca's records (here a fixture store: the main chat started the
  // second one). The view, the panel and the voice actions all say it, with its source.
  const crewView = await view();
  const mainRow = crewView.chats.find((c) => c.id === main);
  const secondRow = crewView.chats.find((c) => c.id === second);
  check('crew: Orca says the second chat works for the main one', secondRow?.role === 'worker' && secondRow.worksFor === 'Agency e2e main'
    && secondRow.roleSource === 'home' && secondRow.task === 'Agency e2e task', JSON.stringify(secondRow && { role: secondRow.role, worksFor: secondRow.worksFor, src: secondRow.roleSource }));
  check('crew: and the main chat is its manager (Orca\'s word for coordinator)', mainRow?.role === 'manager' && mainRow.workers?.includes(secondRow?.title));
  const shot = process.env.AGENCY_SHOT;
  if (shot) await page.screenshot({ path: shot });
  const workersOf = await act('chats.workersOf', { coordinator: 'Agency e2e main' });
  check('voice: "show me X\'s workers" lists them', workersOf.ok && workersOf.result.workers.some((w) => w.id === second) && /has 1 worker/.test(workersOf.result.said), workersOf.result?.said);
  await act('chats.open', { chat: second });
  const toLead = await act('chats.openCoordinator');
  check('voice: "talk to the coordinator" brings it to the front with the voice', toLead.ok && toLead.result.view.voiceAndTyping.chatId === main
    && /coordinator of/.test(toLead.result.said), toLead.result?.said || toLead.message);
  const only = await act('chats.showOnly', { keep: 'coordinators' });
  check('voice: "hide everything but the coordinators" hides the worker, the coordinator keeps the voice', only.ok
    && only.result.view.hidden.some((c) => c.id === second) && only.result.view.voiceAndTyping.chatId === main, only.result?.said);
  check('crew: the hidden worker is still open in Orca', treeChat(await tree(), second)?.fold === 'hidden');
  const shownAgain = await act('chats.workersOf', { coordinator: main });
  check('voice: asking for the workers brings a hidden one back', shownAgain.ok && /back/.test(shownAgain.result.said)
    && !shownAgain.result.view.hidden.some((c) => c.id === second), shownAgain.result?.said);
  const overruled = await act('roles.set', { chats: [second], role: 'coordinator' });
  const stillOrca = (await view()).chats.find((c) => c.id === second);
  check("crew: Orca's record wins over a named role", overruled.ok && stillOrca?.role === 'worker' && stillOrca.roleSource === 'home');
  await act('roles.forget', { chats: [second] });

  // Rename by hand (Orca's tab rename): a double-click on the tab's title opens it as a field with the name
  // selected; Enter keeps the new name, drawn at once, and Orca and the list take it. The panel row's menu has the same
  // "Change title"; it opens the row's own field, and Escape drops the edit.
  const tabOf = page.locator(`[data-testid="sortable-tab"][data-tab-id="${main}"]`);
  await tabOf.dblclick();
  const tabField = tabOf.locator('input[data-tab-rename-input="true"]');
  const selected = await waitFor(() => page.evaluate(() => {
    const field = document.activeElement;
    return field instanceof HTMLInputElement && field.dataset.tabRenameInput === 'true'
      && field.selectionStart === 0 && field.selectionEnd === field.value.length && field.value.length > 0 ? field.value : null;
  }), 3000);
  check('hand rename: a double-click on the tab opens its title as a field, the name selected', selected === 'Agency e2e main', String(selected));
  await tabField.fill('Renamed by hand');
  await tabField.press('Enter');
  check('hand rename: Enter closes the field and the tab shows the new name at once',
    (await tabField.count()) === 0 && (await tabOf.getAttribute('data-tab-title')) === 'Renamed by hand');
  check('hand rename: Orca and the list take it', await waitFor(async () => treeChat(await tree(), main)?.title === 'Renamed by hand', 10000, 300));
  await page.locator(`.fm-sidebar button[data-session-id="${main}"]`).first().click({ button: 'right' });
  const menuRow = page.locator('.fm-chat-menu [data-menu-key="rename"]');
  check('hand rename: the row menu has "Change title"', (await menuRow.textContent())?.trim() === 'Change title');
  await menuRow.click();
  const rowField = page.locator('.fm-sidebar input[data-row-rename-input="true"]');
  check("hand rename: it opens the row's own field", await waitFor(async () => (await rowField.count()) === 1, 3000)
    && (await rowField.inputValue()) === 'Renamed by hand' && (await tabOf.locator('input').count()) === 0);
  await rowField.press('Escape');
  await sleep(500);
  check('hand rename: Escape drops the edit', (await rowField.count()) === 0 && treeChat(await tree(), main)?.title === 'Renamed by hand');

  // The scratch launcher's TMPDIR can be inside this checkout. Use a folder outside Git so Orca offers Open as Folder.
  // A chat started there lists under the folder. Print its path so test_agency.py can remove the project afterwards.
  const scratch = fs.realpathSync(fs.mkdtempSync('/tmp/fire-e2e-project-'));
  console.log(`new-folder-project: ${scratch}`);
  await page.locator('[data-add-project-head]').click();
  const newChat = page.locator('.fm-newchat');
  const title = async () => ((await newChat.locator('.fm-handoff-title').textContent()) ?? '').trim();
  check('new folder: the panel head opens New chat on "Add a project"', await waitFor(async () => (await title()) === 'Add a project', 5000));
  await newChat.locator('input[data-add-path]').fill(scratch);
  await newChat.locator('[data-add-action="path"]').click();
  await newChat.getByRole('button', { name: 'Open as Folder' }).click();
  check('new folder: the yes adds it to Orca, and the dialog is in it',
    await waitFor(async () => ((await newChat.locator('.fm-newchat-where-text').textContent()) ?? '').includes(scratch), 15000));
  await waitFor(async () => (await newChat.locator('.fm-handoff-agent').count()) > 0 && await newChat.locator('.fm-handoff-button--primary').isEnabled(), 20000);
  await newChat.locator('.fm-handoff-button--primary').click();
  const started = await waitFor(async () => {
    for (const project of (await tree()).projects) {
      for (const workspace of project.workspaces) {
        if (workspace.id.endsWith(`::${scratch}`) && workspace.chats.length) return { project: project.name, chat: workspace.chats[0].sessionId };
      }
    }
    return null;
  }, 30000, 500);
  check('new folder: the chat started in it, listed under the new project', started?.project === path.basename(scratch),
    JSON.stringify(started));

  const ambiguous = await act('chats.open', { chat: 'zzz-no-such-chat' });
  check('a chat that is not there is said plainly', !ambiguous.ok && ambiguous.code === 'chat_unavailable');

  const boxes = await act('voice.openSettings');
  const inUse = boxes.result?.boxes?.find((b) => b.inUse);
  check('Voice settings open and list the boxes', boxes.ok && boxes.result.boxes.length > 0 && !!inUse, inUse?.name);
  await act('voice.closeSettings');
  if (inUse) {
    const picked = await act('voice.pickBox', { box: inUse.name });
    const after = await view();
    check('picking the box in use keeps it, and leaves Voice settings closed', picked.ok && !after.open.voiceSettings, picked.result?.said);
  }

  // A busy Stop and close: the main chat works on a short turn.
  check('the main chat is working on a turn', await startLongTurn());
  const asked = await act('chats.close', { chat: main });
  check('Stop and close on a working chat asks the user', asked.ok && asked.result?.asked === true && asked.result.view.open.stopAndCloseQuestion, asked.result?.said);
  const confirm = await act('controls.find', { selector: '.fm-close-confirm [data-confirm]' });
  const handle = confirm.result?.controls?.[0];
  check('the confirm button is listed as the user\'s own', handle?.humanOnly === true);
  const clicked = handle ? await act('controls.activate', { handle: handle.handle }) : { ok: true };
  check('the agent cannot click it', !clicked.ok && clicked.code === 'control_human_only');
  await act('controls.dismiss');
  const kept = await view();
  check('Escape dismisses the question; the chat is still listed', !kept.open.stopAndCloseQuestion && kept.chats.some((c) => c.id === main));
  await waitFor(async () => treeChat(await tree(), main)?.state !== 'working', 60000, 1000);
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await browser.kill();
}

if (clips) {
  // The user answers the question by voice: "Go ahead." on the mic stops and closes the busy chat.
  const voice = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${clips}/approve.wav`] });
  try {
    const page = await voice.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(base);
    await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 15000);
    check('voice: the main chat is working on a turn', await startLongTurn());
    const asked = await act('chats.close', { chat: main });
    check('voice: Stop and close asks, and says the user can answer by voice', asked.ok && asked.result?.asked && /say yes/.test(asked.result.said), asked.result?.said);
    const registered = await (await fetch(`${base}/api/close-ask`)).json();
    check('voice: the engine knows which chat is asked about', registered.pending?.sessionId === main);
    // The mic opens now (a keyboard-style activation: a pointer press anywhere else is a click away, which cancels the
    // question, as it always has); "Go ahead." follows the clip’s lead silence.
    await page.getByRole('button', { name: 'Start conversation' }).dispatchEvent('click');
    const closed = await waitFor(async () => !treeChat(await tree(), main), 45000, 500);
    check('voice: "Go ahead." stopped and closed the chat in Orca', closed);
    const gone = await waitFor(async () => (await page.locator('.fm-close-confirm').count()) === 0, 5000);
    check('voice: the question went away', gone);
    const after = await (await fetch(`${base}/api/close-ask`)).json();
    check('voice: the engine recorded the spoken answer', after.answered?.sessionId === main || after.pending === null, JSON.stringify(after));
  } finally {
    await Promise.race([voice.close().catch(() => {}), sleep(10000)]);
  }
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} agency checks passed`);
process.exit(failed ? 1 : 0);
