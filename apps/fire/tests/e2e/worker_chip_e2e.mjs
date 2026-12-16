// The worker chip on the real page (test_worker_chip.py starts the world, the workers and the engine).
// The oracle is Orca 1.4.309's own code: planDock (packages/orca-chat, lifted verbatim, generated chat.js) run on what
// the engine holds for the chat (/api/orca/live/state: the dock Orca's workerDockSubscribe sent, the workers'
// approvals, the chat's background tasks and latest turn), which must also be the dock workerDockRead returns.
// Then the agents' presses, refused with nothing sent (Orca keeps these from its CLI; Fire keeps them from its agents):
// the controls walk on Allow, Clear and Stop, the relay's call of their window commands, the agent token on their
// routes. Then the user's own clicks, in the scratch Orca: Deny on the approval card, Clear on the failed row, Stop on
// an idle row.
import { createRequire } from 'node:module';
import { launchTestBrowser } from './test_browser.mjs';
import { planDock, approvalStack } from '../../../../packages/orca-chat/src/generated/chat.js';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, chat, workersJson] = process.argv.slice(2);
if (!base || !chat) {
  console.error('usage: node worker_chip_e2e.mjs <base> <coordinator chat> <workers json>');
  process.exit(2);
}
const workers = JSON.parse(workersJson || '{}');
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
const post = (path, body) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body ?? {}),
}).then((response) => response.json());
const act = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });
const liveState = () => fetch(`${base}/api/orca/live/state`).then((response) => response.json());
const text = (value) => (value ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();

/** Orca's plan for the chat from the engine's own state, as the page computes it (useWorkerDock). */
function oracle(state) {
  const held = state.docks?.[chat];
  const head = state.chats?.[chat] ?? {};
  return planDock({
    sessionId: chat,
    dock: held?.dock ?? null,
    dockLive: held?.live === true,
    approvals: state.workerApprovals?.[chat] ?? [],
    backgroundTasks: head.backgroundTasks?.state === 'monitoring' ? head.backgroundTasks : null,
    items: [],
    latestTurn: head.latestTurn,
    now: Date.now(),
  });
}

const browser = await launchTestBrowser(chromium, { headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  const answers = [];
  page.on('response', async (response) => {
    if (/\/(worker-dock\/(stop|acknowledge)|worker-approvals\/answer)$/.test(new URL(response.url()).pathname)) {
      answers.push({ path: new URL(response.url()).pathname, status: response.status(), body: await response.json().catch(() => null) });
      console.log(`     ${response.request().method()} ${new URL(response.url()).pathname.split('/').slice(-2).join('/')} ${response.status()} ${(await response.text().catch(() => '')).slice(0, 400)} <- ${response.request().postData()?.slice(0, 200)}`);
    }
  });
  await page.goto(base);
  await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 20000);
  // A fresh chat reaches the engine's tree a moment after the engine answers; open it once it is there.
  let opened = null;
  await waitFor(async () => (opened = await act('chats.open', { chat })).ok !== false, 30000, 1000);
  check('the coordinator opens', opened.ok !== false, JSON.stringify(opened).slice(0, 160));
  // Two background commands in the coordinator (the fixture's WAVE2_A_TASKS turn), once its own turns (the workers'
  // reports wake it) are over: a turn sent into a running one is steered, and the fixture only answers it.
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === false, 90000, 500);
  const sent = await post('/api/turn', { text: 'WAVE2_A_TASKS', sessionId: chat });
  check('the coordinator starts two background commands', sent.ok !== false, JSON.stringify(sent).slice(0, 160));

  // The engine's dock is Orca's workerDockRead.
  const read = await post(`/api/chats/${chat}/worker-dock/read`, {});
  const state = await waitFor(async () => {
    const s = await liveState();
    const rows = s.docks?.[chat]?.dock?.rows ?? [];
    const tasks = s.chats?.[chat]?.backgroundTasks?.tasks ?? s.chats?.[chat]?.backgroundTasks?.children ?? [];
    return rows.length >= 5 && tasks.length >= 2 && (s.workerApprovals?.[chat] ?? []).length ? s : null;
  }, 60000);
  check('the engine holds the dock, the approvals and the commands', !!state);
  const readIds = (read.value?.rows ?? []).map((row) => `${row.dispatchId}:${row.state}`).sort().join(',');
  const heldIds = (state?.docks?.[chat]?.dock?.rows ?? []).map((row) => `${row.dispatchId}:${row.state}`).sort().join(',');
  check('the streamed dock is workerDockRead\'s', read.ok && readIds === heldIds, `${readIds} | ${heldIds}`);

  // The chip: Orca's words, dot and accessible name.
  const plan = oracle(await liveState());
  const chip = page.locator('[data-worker-dock-pill]');
  await chip.waitFor({ timeout: 30000 });
  const shown = await waitFor(async () => {
    const now = oracle(await liveState());
    return text(await page.locator('.fm-worker-chip-label').textContent()) === now.chip.label ? now : null;
  }, 20000);
  check('the chip says what Orca\'s chip says', !!shown, `${text(await page.locator('.fm-worker-chip-label').textContent())} vs ${plan.chip.label}`);
  const expected = shown ?? plan;
  const glyph = await page.locator('[data-worker-dock-chip] .fm-worker-dot, [data-worker-dock-chip] .fm-worker-mark[data-glyph]').first()
    .evaluate((node) => node.getAttribute('data-glyph'));
  check('the chip\'s dot is Orca\'s worst state', glyph === (expected.chip.glyph === false ? 'none' : expected.chip.glyph), `${glyph} vs ${expected.chip.glyph}`);
  const aria = await chip.getAttribute('aria-label');
  const wantAria = expected.chip.total === 0 || expected.chip.label === expected.chip.latest ? null : `${expected.chip.spoken}, latest: ${expected.chip.latest}`;
  check('the chip\'s accessible name is Orca\'s', aria === wantAria, `${aria} vs ${wantAria}`);

  // The panel: rows in Orca's order, with Orca's words and actions.
  await chip.click();
  await page.locator('[data-worker-dock-panel]').waitFor({ timeout: 5000 });
  const drawn = await page.locator('[data-worker-dock-panel] [data-worker-dock-row]').evaluateAll((rows) => rows.map((row) => ({
    id: row.getAttribute('data-worker-dock-row'),
    state: row.getAttribute('data-worker-dock-state'),
    label: row.querySelector('.fm-worker-row-open')?.getAttribute('aria-label') ?? '',
    action: row.querySelector('.fm-worker-row-action')?.getAttribute('aria-label') ?? null,
  })));
  const fresh = oracle(await liveState());
  const want = [...fresh.agents.rows, ...fresh.commands.rows];
  check('the rows are Orca\'s, in Orca\'s order', drawn.map((row) => row.id).join('|') === want.map((row) => row.id).join('|'),
    `${drawn.length} drawn, ${want.length} planned`);
  const words = drawn.every((row, index) => text(row.label) === text(want[index]?.label));
  check('each row says what Orca\'s row says', words, drawn.map((row, index) => `${text(row.label)} / ${text(want[index]?.label)}`).filter((pair) => {
    const [a, b] = pair.split(' / '); return a !== b;
  }).join(' ; '));
  const actions = drawn.every((row, index) => row.action === (want[index]?.action?.label ?? null));
  check('each row offers Orca\'s action', actions, drawn.map((row) => row.action).join(' | '));
  const states = new Set(drawn.map((row) => row.state));
  for (const kind of ['idle', 'needs-you', 'failed', 'unexpected']) check(`a ${kind} worker is drawn`, states.has(kind), [...states].join(','));
  check('a running or starting worker is drawn', states.has('running') || states.has('starting'), [...states].join(','));
  const commands = await page.locator('.fm-worker-group-label').allTextContents();
  check('background commands are grouped under Orca\'s label', commands.includes(fresh.commands.label), commands.join(','));
  check('the region is named as Orca names it', (await page.locator('[data-worker-dock-panel] [role=region]').getAttribute('aria-label')) === fresh.regionLabel);

  // Escape closes, as in Orca.
  await page.keyboard.press('Escape');
  check('Escape closes the panel', await waitFor(async () => (await page.locator('[data-worker-dock-panel]').count()) === 0, 3000));

  // The workers' approval card, above the composer and not in it.
  const stack = approvalStack((await liveState()).workerApprovals?.[chat] ?? [], Date.now());
  const card = page.locator('[data-native-chat-worker-approvals] [data-worker-approval-card]');
  await card.waitFor({ timeout: 10000 });
  const heading = text(await page.locator('.fm-worker-approvals-heading').textContent());
  check('the approval card\'s heading is Orca\'s', heading === stack.heading, `${heading} vs ${stack.heading}`);
  const placed = await page.evaluate(() => {
    const approvals = document.querySelector('[data-native-chat-worker-approvals]');
    const composer = document.querySelector('.se-text-composer-widget');
    return !!approvals && !!composer && !composer.contains(approvals)
      && approvals.getBoundingClientRect().bottom <= composer.getBoundingClientRect().top + 1;
  });
  check('the approval card sits above the composer, outside it', placed);

  // An agent presses Allow, Clear and Stop: the walk, the relay and the routes all refuse, and Orca is unchanged.
  const before = await liveState();
  const open = (before.workerApprovals?.[chat] ?? []).find((entry) => entry.approval?.state === 'open')?.approval;
  const rowOf = (state, dispatchId) => (state.docks?.[chat]?.dock?.rows ?? []).find((row) => row.dispatchId === dispatchId);
  const pressByAgent = async (selector) => {
    const found = await act('controls.find', { selector });
    const handle = found.result?.controls?.[0]?.handle;
    if (!handle) return { ok: false, code: 'not_found' };
    return act('controls.activate', { handle });
  };
  const allowPress = await pressByAgent('[data-worker-approval-choice="allow"]');
  check("an agent's press of Allow is refused", allowPress.ok === false && allowPress.code === 'control_human_only', allowPress.code);
  await chip.click();
  await page.locator('[data-worker-dock-panel]').waitFor({ timeout: 5000 });
  // The row's action shows on hover or focus (Orca's too); the user's pointer rests on the row while an agent presses.
  await page.locator('[data-worker-dock-row][data-worker-dock-state="failed"]').first().hover();
  const clearPress = await pressByAgent('[data-worker-dock-state="failed"] .fm-worker-row-action');
  check("an agent's press of Clear is refused", clearPress.ok === false && clearPress.code === 'control_human_only', clearPress.code);
  await page.locator('[data-worker-dock-row][data-worker-dock-state="idle"]').first().hover();
  const stopPress = await pressByAgent('[data-worker-dock-state="idle"] .fm-worker-row-action');
  check("an agent's press of Stop is refused", stopPress.ok === false && stopPress.code === 'control_human_only', stopPress.code);
  await page.keyboard.press('Escape');
  const failedSettlement = rowOf(before, workers.fails?.dispatchId)?.settlement;
  const relayed = [
    ['workers.answerApproval', { dispatch: open?.worker?.dispatchId, prompt: open?.approvalId, decision: 'allow' }],
    ['workers.dockClear', { settlements: [{ dispatchId: workers.fails?.dispatchId, settlement: failedSettlement }] }],
    ['workers.dockStop', { dispatch: workers.idle?.dispatchId, requestId: 'agent-press' }],
    ['chats.stopAllTasks', {}],
  ];
  for (const [name, body] of relayed) {
    const answer = await act(name, { chat, body });
    check(`the relay refuses an agent's ${name}`, answer.ok === false && answer.code === 'user_only', answer.code);
  }
  for (const [path, body] of [
    ['worker-approvals/answer', relayed[0][1]], ['worker-dock/acknowledge', relayed[1][1]],
    ['worker-dock/stop', relayed[2][1]], ['tasks/stop-all', {}],
  ]) {
    const response = await fetch(`${base}/api/chats/${encodeURIComponent(chat)}/${path}`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Origin: base, Authorization: 'Bearer agent-token' },
    });
    check(`the engine refuses the agent token on ${path}`, response.status === 403, String(response.status));
  }
  await sleep(1500);
  const after = await liveState();
  check('after the agent\'s presses the prompt is still open in Orca', (after.workerApprovals?.[chat] ?? [])
    .some((entry) => entry.approval?.approvalId === open?.approvalId && entry.approval?.state === 'open'));
  check('after the agent\'s presses the failed worker is still there', !!rowOf(after, workers.fails?.dispatchId));
  check('after the agent\'s presses the idle worker is not stopping', rowOf(after, workers.idle?.dispatchId)?.state === 'idle',
    rowOf(after, workers.idle?.dispatchId)?.state);

  // Deny: Orca's approvalAnswer with the owner's reason; the card goes and the worker leaves "Waiting on you".
  await card.locator('[data-worker-approval-choice="deny"]').click();
  check('Deny closes the prompt in Orca', await waitFor(async () => !((await liveState()).workerApprovals?.[chat] ?? [])
    .some((entry) => entry.approval?.state === 'open'), 30000));
  check('the card leaves the page', await waitFor(async () => (await card.count()) === 0, 10000));

  // Clear on the failed worker: workerDockAcknowledge; the row leaves.
  await chip.click();
  const failedRow = page.locator('[data-worker-dock-row][data-worker-dock-state="failed"]').first();
  await failedRow.hover();
  await failedRow.locator('.fm-worker-row-action').click();
  check('Clear acknowledges the failure in Orca', await waitFor(async () => !((await liveState()).docks?.[chat]?.dock?.rows ?? [])
    .some((row) => row.dispatchId === workers.fails?.dispatchId), 30000));

  // Stop on the idle worker: workerDockStop; it goes stopping or leaves.
  const idleRow = page.locator(`[data-worker-dock-row*="${workers.idle?.dispatchId}"][data-worker-dock-state="idle"]`);
  if (await idleRow.count()) {
    await idleRow.hover();
    await idleRow.locator('.fm-worker-row-action').click();
    // Orca's own receipt (worker-stop.ts WorkerStopReceipt) for this worker, then its row stops or leaves.
    const receipt = await waitFor(() => answers.find((a) => a.path.endsWith('/worker-dock/stop')
      && a.body?.value?.dispatchId === workers.idle?.dispatchId), 30000);
    check('Orca stops the worker', receipt?.status === 200 && ['stopped', 'stopping'].includes(receipt.body.value.state),
      JSON.stringify(receipt?.body ?? null).slice(0, 200));
    check('its row stops or leaves', await waitFor(async () => {
      const row = ((await liveState()).docks?.[chat]?.dock?.rows ?? []).find((r) => r.dispatchId === workers.idle?.dispatchId);
      return !row || row.state === 'stopping' || row.settlement;
    }, 30000));
  } else check('an idle row to stop', false);

  // After every write, the chip still says what Orca's says.
  const settled = await waitFor(async () => {
    const now = oracle(await liveState());
    return text(await page.locator('.fm-worker-chip-label').textContent()) === now.chip.label ? now.chip.label : null;
  }, 20000);
  check('after the writes the chip still matches Orca', !!settled, settled ?? '');
} finally {
  await browser.close();
}
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
const failed = results.filter((result) => !result.ok);
console.log(`worker chip e2e: ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
