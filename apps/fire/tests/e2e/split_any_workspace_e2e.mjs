import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { launchBrowser } from '../../../../tools/test-browser.mjs';
// "Put this chat beside me" for a chat of any workspace, on the real page. Driven by test_group_move.py on its scratch
// Orca world (main, voice-lab, docs-refresh, each with a chat), as an agent does it (POST /api/surface, panes.split)
// and by hand (a press on a workspace's row).
//   node split_any_workspace_e2e.mjs <base> <shots>
// Checks:
//   - panes.split with a chat of another workspace opens it in a group of its own beside the asking pane's group (not at
//     the far end), focused on that chat; every group that was there keeps its tabs; undo closes the new group;
//   - a same-workspace panes.split still splits the pane, in its group;
//   - in a window too narrow for every group, a workspace opened beside (a press on its row) shows whole beside the
//     others, which stay on screen: it never fills the window alone (9a416fdde did);
//   - no page error.
const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');

const base = (process.argv[2] ?? 'http://127.0.0.1:8848/').replace(/\/$/, '');
const shots = process.argv[3] ?? '.gate/group-move-e2e/shots';
fs.mkdirSync(shots, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const act = async (action, args = {}) => (await fetch(`${base}/api/surface`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ operation: 'invoke', action, arguments: args }),
})).json();

const browser = await launchBrowser(chromium);
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`${base}/`);
  for (let i = 0; i < 150 && !((await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1); i++) await sleep(200);
  const chatsOf = {};
  const tree = await (await fetch(`${base}/api/tree`)).json();
  for (const project of tree.projects) for (const workspace of project.workspaces) chatsOf[workspace.name] = workspace.chats.map((chat) => chat.sessionId);
  const [main, voice, docs] = ['main', 'voice-lab', 'docs-refresh'].map((name) => chatsOf[name]?.[0]);
  check('the world has a chat in each workspace', main && voice && docs, JSON.stringify(Object.keys(chatsOf)));

  // Each group left to right: its name, its tabs, whether it is focused, and how much of it the window shows.
  const groups = () => page.evaluate(() => {
    const row = document.querySelector('.fm-window-groups');
    const view = row?.getBoundingClientRect();
    return [...document.querySelectorAll('[data-window-group]')].map((group) => {
      const box = group.getBoundingClientRect();
      const shown = view ? Math.max(0, Math.min(box.right, view.right) - Math.max(box.left, view.left)) : 0;
      return { name: group.querySelector('.fm-window-group-name')?.textContent ?? '', left: box.left, width: Math.round(box.width), shown: Math.round(shown),
        focused: group.hasAttribute('data-focused') || document.querySelectorAll('[data-window-group]').length === 1,
        tabs: [...group.querySelectorAll('[data-tab-id]')].map((tab) => tab.getAttribute('data-tab-id')) };
    }).sort((a, b) => a.left - b.left);
  });
  const names = (list) => list.map((group) => group.name + (group.focused ? '*' : '')).join(',');
  const settle = async (want) => {
    await page.waitForFunction((n) => document.querySelectorAll('[data-window-group]').length === n, want, { timeout: 15000 }).catch(() => {});
    await sleep(800);
  };

  // The asking chat: main's, alone in its group.
  await act('chats.open', { chat: main });
  await settle(1);
  let now = await groups();
  check('the window starts with main alone', names(now) === 'main*', names(now));

  // Another workspace's chat beside the asking pane.
  let answer = await act('panes.split', { chat: voice, pane: 1 });
  await settle(2);
  now = await groups();
  check('panes.split answers ok, in true words', answer.ok && /in a group of its own to the right \(voice-lab\); 2 groups now/.test(answer.result?.said ?? ''), answer.result?.said ?? answer.message);
  check('the chat of another workspace opens in a group beside, focused on it; main keeps its pane',
    names(now) === 'main,voice-lab*' && now[0].tabs.includes(main) && now[1].tabs.includes(voice), JSON.stringify(now.map((g) => [g.name, g.tabs.length])));

  // From main's pane again, a third workspace: beside main's group, between it and voice-lab, not at the far end.
  await page.locator('[data-window-group]').filter({ hasText: 'main' }).first().locator('[data-tab-id]').first().click();
  await sleep(600);
  answer = await act('panes.split', { chat: docs, pane: 1, side: 'right' });
  await settle(3);
  now = await groups();
  check('a third workspace opens beside the asking pane\'s group, the others as they were',
    names(now) === 'main,docs-refresh*,voice-lab' && now[0].tabs.includes(main) && now[2].tabs.includes(voice) && now[1].tabs.includes(docs), names(now));
  check('every group shows whole in a window with room for them', now.every((group) => group.shown >= group.width - 1), JSON.stringify(now.map((g) => [g.name, g.shown, g.width])));
  await page.mouse.move(800, 880);
  await page.screenshot({ path: path.join(shots, 'split-beside-other.png') });

  const undone = await act('undo');
  await settle(2);
  now = await groups();
  check('undo closes the group it opened; the others stay', undone.ok && names(now).replace('*', '') === 'main,voice-lab', names(now));

  // A same-workspace split is as before: a second pane in main's group.
  const second = chatsOf.main?.[1];
  if (second) {
    await page.locator('[data-window-group]').filter({ hasText: 'main' }).first().locator('[data-tab-id]').first().click();
    await sleep(600);
    answer = await act('panes.split', { chat: second, pane: 1 });
    await sleep(1000);
    now = await groups();
    check('a chat of the same workspace splits the pane, in its group', answer.ok && /panes now/.test(answer.result?.said ?? '') && names(now).replace('*', '') === 'main,voice-lab'
      && now[0].tabs.includes(second), answer.result?.said ?? answer.message);
  }

  // Too narrow for every group: a workspace opened beside by a press on its row shows beside the others, which stay.
  await page.setViewportSize({ width: 1100, height: 900 });
  await sleep(600);
  await page.locator('.fm-sidebody .fm-row--workspace').filter({ hasText: 'docs-refresh' }).first().click();
  await settle(3);
  now = await groups();
  const opened = now.find((group) => group.name === 'docs-refresh');
  check('a press opens docs-refresh beside, whole and focused', opened?.focused && opened.shown >= opened.width - 1, JSON.stringify(now.map((g) => [g.name, g.shown, g.width])));
  check('it never fills the window alone: the groups before it stay on screen', now.filter((group) => group.name !== 'docs-refresh').every((group) => group.shown > 0)
    && now.some((group) => group.name !== 'docs-refresh' && group.shown >= group.width - 1), JSON.stringify(now.map((g) => [g.name, g.shown, g.width])));
  await page.screenshot({ path: path.join(shots, 'split-beside-other-narrow.png') });

  check('no page error', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
} finally {
  await browser.close();
}
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
