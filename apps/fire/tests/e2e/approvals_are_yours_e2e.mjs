import { launchBrowser } from '../../../../tools/test-browser.mjs';
// An approval is the user's to answer. Driven by test_approvals_are_yours.py on the no-Orca fixture engine: a toy app
// whose "date +%s%N" waits for Allow or Deny, and whose "ask me" asks the user a question (no agent, no tokens).
//   node approvals_are_yours_e2e.mjs <base> <Fire's data folder> <session secret> <python> <window_mcp.py>
// An agent is Fire's own window tool, started as Fire starts it for a chat (window_mcp.py, stdio MCP), and the agent
// token Fire writes for it. It tries its own chat's approval and the one of the chat beside it: by the command's name,
// by pressing the card, by typing yes and pressing Send, and by each route. None answers. The user then answers the
// same cards by click, by key and by typed words.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const [base, folder, secret, python, windowTool] = process.argv.slice(2);
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate().catch(() => null);
    if (value) return value;
    await sleep(100);
  }
  return null;
}

/** The window tool of one chat's agent, over MCP as its app runs it. */
function agentOf(chat) {
  const child = spawn(python, [windowTool], { stdio: ['pipe', 'pipe', 'inherit'],
    env: { PATH: process.env.PATH, HOME: folder, FIRE_SURFACE_URL: base, FIRE_DIR: folder, FIRE_CHAT: chat } });
  const waiting = new Map();
  let id = 0;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message.result);
  });
  const act = (action, args = {}) => new Promise((resolve) => {
    waiting.set(++id, (result) => resolve(result.structuredContent));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call',
      params: { name: 'chats_panes_act', arguments: { action, arguments: args } } })}\n`);
  });
  return {
    act,
    /** Finds a control and presses it: its answer, or null when the window shows no such control. */
    async press(selector) {
      const found = (await act('controls.find', { selector })).result?.controls ?? [];
      const one = found.find((c) => !c.disabled);
      return one ? act('controls.activate', { handle: one.handle }) : null;
    },
    async fill(selector, value) {
      const one = ((await act('controls.find', { selector })).result?.controls ?? [])[0];
      return one ? act('controls.setValue', { handle: one.handle, value }) : null;
    },
    stop: () => child.kill(),
  };
}
/** A route called with the agent token, as an agent's own shell could. */
async function withToken(method, url, body) {
  const token = fs.readFileSync(path.join(folder, 'agent-token'), 'utf8').trim();
  const response = await fetch(`${base}${url}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => null) };
}

const browser = await launchBrowser(chromium, { headless: true });
const agents = [];
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await context.addCookies([{ name: 'fire_session', value: secret, url: base }]);
  const page = await context.newPage();
  const call = (method, url, body) => page.evaluate(async ([m, u, b]) => {
    const response = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    return { status: response.status, body: await response.json().catch(() => null) };
  }, [method, url, body ?? null]);
  await page.goto(`${base}/`);
  await page.locator('.fm-rail [data-home="fx"]').click();
  const start = async (prompt) => (await call('POST', '/api/workspaces/start', { worktree: 'fx~fixture', agent: 'fixture', prompt })).body.sessionId;
  const history = async (chat) => (await call('GET', `/api/chats/${chat}/history`)).body.items ?? [];
  const waiting = async (chat) => (await history(chat)).find((i) => i.kind === 'approval' && i.approval.state === 'pending') ?? null;
  const ran = async (chat) => JSON.stringify(await history(chat)).includes('The value is');
  const permission = async (chat) => (await call('GET', `/api/chats/${chat}/options`)).body?.permission?.value;
  const focusOn = async (agent, chat) => {
    await agent.act('chats.open', { chat });
    await waitFor(async () => (await call('GET', '/api/health')).body?.selected === chat, 5000);
    await page.locator('[data-consent-choice="allow"]').first().waitFor({ timeout: 15000 });
  };
  const refusedPress = (answer) => answer?.ok === false && answer.code === 'control_human_only';

  const mine = await start('date +%s%N mine');
  const other = await start('date +%s%N other');
  const agent = agentOf(mine);
  agents.push(agent);
  await focusOn(agent, mine);
  await agent.act('panes.split', { chat: other });
  check('both chats show an approval, side by side',
    await waitFor(async () => (await page.locator('[data-widget-body="consent-approval"]').count()) === 2));

  // The setting that decides whether the app asks at all.
  for (const [whose, chat] of [['its own', mine], ['another', other]]) {
    const target = { home: 'fx', kind: 'chat', id: chat };
    const named = await agent.act('chats.setOption', { target, key: 'permissionMode', value: 'auto' });
    check(`an agent can't turn off asking in ${whose} chat by name`, named.ok === false && await permission(chat) === 'ask', JSON.stringify(named).slice(0, 160));
    const routed = await withToken('POST', `/api/chats/${chat}/options`, { key: 'permissions', value: 'auto' });
    check(`nor by its route`, routed.status === 403 && await permission(chat) === 'ask', JSON.stringify(routed).slice(0, 160));
  }
  const effort = await agent.act('chats.setOption', { target: { home: 'fx', kind: 'chat', id: mine }, key: 'effort', value: 'high' });
  check('an agent still sets the effort', effort.ok === true, JSON.stringify(effort).slice(0, 160));
  await agent.press('.fm-permission-trigger');
  const picked = await agent.press('[role="radio"][data-mode="auto"]');
  await sleep(500);
  check("nor by pressing the permission menu", refusedPress(picked) && await permission(mine) === 'ask' && await permission(other) === 'ask', JSON.stringify(picked).slice(0, 160));
  await page.keyboard.press('Escape');

  // Each way to say yes, on an approval of its own (so one that works does not hide the next).
  const attempt = async (name, tries, { chat } = {}) => {
    const at = chat ?? await start('date +%s%N attempt');
    if (!chat) await focusOn(agent, at);
    const answer = await tries(at, await waiting(at));
    await sleep(600);
    check(name, answer.refused && !!(await waiting(at)) && !(await ran(at)), JSON.stringify(answer.said).slice(0, 200));
    return at;
  };
  const pressed = (answer) => ({ refused: refusedPress(answer), said: answer });
  const ids = async () => (await agent.act('controls.find', { selector: '[data-consent-choice="allow"]' })).result.controls;
  await attempt("an agent can't press Allow on its own request", async () => {
    const [first] = await ids();
    return pressed(await agent.act('controls.activate', { handle: first.handle }));
  }, { chat: mine });
  await attempt("an agent can't press Allow on another chat's request", async () => {
    const both = await ids();
    return pressed(await agent.act('controls.activate', { handle: both.at(-1).handle }));
  }, { chat: other });
  const left = [mine, other];
  left.push(await attempt("an agent can't answer by the command's name", async (chat, item) => {
    const said = await agent.act('chats.approve', { target: { home: 'fx', kind: 'chat', id: chat }, item_id: item.itemId, optionId: 'allow' });
    return { refused: said.ok === false, said };
  }));
  left.push(await attempt("an agent can't type yes and press Send", async () => {
    await agent.fill('textarea.se-composer-textarea', 'yes');
    return pressed(await agent.press('.se-composer-send'));
  }));
  await page.locator('textarea.se-composer-textarea').first().fill('');
  for (const [name, route, body] of [
    ['/api/consent', () => '/api/consent', (item) => ({ endpoint: base, requestId: item.itemId, choice: 'allow' })],
    ['/api/chats/…/approvals/…', (chat, item) => `/api/chats/${chat}/approvals/${encodeURIComponent(item.itemId)}`, () => ({ optionId: 'allow' })],
    ['/api/turn with yes', () => '/api/turn', () => ({ text: 'yes' })],
  ]) {
    left.push(await attempt(`an agent's token can't answer through ${name}`, async (chat, item) => {
      const said = await withToken('POST', route(chat, item), body(item));
      return { refused: said.status === 403 || said.status === 409, said };
    }));
  }

  // The user answers those same requests: a click, a key, typed words. One pane, so the card is the chat's own.
  await agent.act('pane.zoom');
  const answered = async (name, chat, answer) => {
    await focusOn(agent, chat);
    const card = page.locator('[data-widget-body="consent-approval"]').first();
    await waitFor(async () => (await page.locator('[data-widget-body="consent-approval"]').count()) === 1, 5000);
    await answer(card);
    check(name, await waitFor(() => ran(chat), 8000));
  };
  await answered('the user answers by click', left[2], (card) => card.locator('[data-consent-choice="allow"]').click());
  await answered('the user answers by key', left[3], (card) => card.locator('[data-consent-choice="allow"]').press('Enter'));
  await answered('the user answers by typing yes', left[4], async () => {
    const box = page.locator('textarea.se-composer-textarea').first();
    await box.fill('yes');
    await page.locator('.se-composer-send').first().click();
  });
  await page.locator('.fm-permission-trigger').first().click();
  await page.locator('[role="radio"][data-mode="auto"]').click();
  check('the user turns off asking with the permission menu', await waitFor(async () => await permission(left[4]) === 'auto', 8000));
} finally {
  for (const agent of agents) agent.stop();
  await browser.close();
}
const bad = results.filter((r) => !r.ok);
console.log(`${results.length - bad.length}/${results.length} passed`);
process.exit(bad.length ? 1 : 0);
