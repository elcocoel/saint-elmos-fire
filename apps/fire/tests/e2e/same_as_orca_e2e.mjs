// The same script in two chats of the same test Codex: one through Orca, one connected directly (test_same_as_orca.py).
// Each step writes down what the page shows; the two lists must be equal, and Orca's must hold what the step is about, so
// neither can pass by showing nothing. New in Orca's chats? Add a step: it fails until every app's chat has it.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [orcaBase, orcaChat, directBase, shots] = process.argv.slice(2);
if (!orcaBase || !orcaChat || !directBase) {
  console.error("usage: node same_as_orca_e2e.mjs <Orca's engine> <its chat> <the engine without Orca> [screenshot dir]");
  process.exit(2);
}
if (shots) mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value || Date.now() > end) return value;
    await sleep(stepMs);
  }
}
let base = directBase; // the engine the calls below go to: play() sets its own
const post = (path, body) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body),
}).then((response) => response.json());
const get = (path) => fetch(`${base}${path}`).then((response) => response.json());
const act = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });

/** A chat with Codex connected directly, started as New chat starts one. */
async function directChat() {
  const home = await waitFor(async () => (await get('/api/homes')).homes?.find((row) => row.id === 'codex' && row.state === 'connected'), 60000, 500);
  if (!home) throw new Error(`Codex did not connect: ${JSON.stringify(await get('/api/homes')).slice(0, 600)}`);
  const tree = await get('/api/homes/codex/tree');
  const place = tree.start?.worktreeId ?? tree.projects[0].workspaces[0].id;
  const made = await post('/api/workspaces/start', { worktree: place, agent: 'codex' });
  if (!made.sessionId) throw new Error(`no direct chat: ${JSON.stringify(made)}`);
  return made.sessionId;
}

const STEP_MS = 15000; // a card that isn't there by then is not coming: the step says so and the script goes on
const chats = { orca: [orcaBase, orcaChat], direct: [directBase, await directChat()] };
const browser = await launchTestBrowser(chromium, { headless: true });
const seen = {};
const errors = [];

async function play(name, [engine, chat]) {
  base = engine;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(STEP_MS);
  page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
  const facts = seen[name] = {};
  const shot = (step) => (shots ? page.screenshot({ path: `${shots}/${name}-${step}.png` }) : null);
  const pane = page.locator('.fm-transcript-viewport').first();
  const open = async () => {
    await page.goto(base);
    await waitFor(async () => (await get('/api/surface')).doors?.fire >= 1, 20000);
    let opened;
    await waitFor(async () => (opened = await act('chats.open', { chat })).ok !== false, 20000, 500);
    if (opened.ok === false) throw new Error(`${name}: the chat did not open: ${JSON.stringify(opened).slice(0, 300)}`);
    await page.waitForSelector('textarea.se-composer-textarea', { timeout: 20000 });
    await sleep(500);
  };
  const say = async (words) => {
    const box = page.locator('textarea.se-composer-textarea').first();
    await waitFor(async () => box.isEnabled(), STEP_MS);
    await box.fill(words);
    await box.press('Enter');
  };
  const there = (locator) => waitFor(async () => (await locator.count()) > 0, STEP_MS);
  const textsOf = async (locator) => (await locator.allTextContents()).map((text) => text.trim());
  /** The words Codex ends a step with; without them the turn is stopped, so the next step starts clean. */
  const ends = async (words) => {
    const done = await waitFor(async () => (await pane.getByText(words, { exact: true }).count()) > 0, STEP_MS);
    if (!done) { await post('/api/cancel', { conversationId: chat, turnId: '' }).catch(() => null); await sleep(1500); }
    return !!done;
  };
  await open();

  // A question of two parts: picked, then typed; still there after a reload.
  const question = page.locator('.fm-question-card').first();
  await say('WAVE2_A_QUESTION');
  facts.question = await there(question);
  await open();
  facts.questionAfterReload = await there(question);
  await shot('question');
  if (facts.questionAfterReload) {
    // Orca shows Codex's parts one card after the other, a direct chat as steps of one card: the same questions, in order.
    const title = question.locator('.fm-approval-title');
    facts.questionTitle = await title.textContent();
    facts.questionOptions = await textsOf(question.locator('.fm-question-option'));
    facts.questionTyped = (await question.getByLabel('Type your answer').count()) > 0;
    await question.locator('.fm-question-option').first().click();
    const typed = question.getByLabel('Type your answer');
    await waitFor(async () => (await title.textContent().catch(() => null)) !== facts.questionTitle, STEP_MS);
    facts.questionTwo = await title.textContent();
    await typed.fill('Meeting notes');
    await question.getByRole('button', { name: 'Submit' }).click();
  }
  facts.questionAnswered = await ends('Both answers received.');
  facts.questionGone = (await question.count()) === 0;

  // A file change: its row, its diff, the card under the reply.
  await say('WAVE2_A_FILE_CHANGE');
  await ends('Added a line to notes.md.');
  const files = pane.locator('.fm-turn-diffs').first();
  facts.changedFiles = (await there(files)) ? (await files.locator('.fm-turn-diffs-head').textContent()).trim() : null;
  if (facts.changedFiles) {
    await files.locator('.fm-turn-diffs-row').first().click();
    facts.changedLine = await there(files.getByText('A line the agent added.'));
  }
  await shot('file-change');

  // An approval, answered on its card.
  await say('Run `touch /tmp/fire-same-as-orca`');
  const approval = page.locator('[data-widget-body="consent-approval"]').first();
  facts.approval = await there(approval);
  if (facts.approval) {
    facts.approvalSaysWhat = (await approval.textContent()).includes('touch /tmp/fire-same-as-orca');
    await shot('approval');
    await approval.locator('.fm-approval-button[data-primary="true"]').click();
  }
  facts.approvalDone = await ends('Done.');
  facts.approvalGone = (await approval.count()) === 0;

  // What a command printed, opened from its row.
  await say('WAVE2_A_COMMAND_OUTPUT');
  await ends('Three notes.');
  const row = pane.locator('.fm-tool-line-button', { hasText: 'ls notes' }).last();
  await unfold(pane, row);
  facts.commandRow = (await row.count()) > 0;
  facts.commandOpens = facts.commandRow && (await row.getAttribute('aria-expanded')) !== null;
  if (facts.commandOpens) {
    if ((await row.getAttribute('aria-expanded')) === 'false') await row.click();
    const line = pane.locator('.fm-tool-line').last();
    const more = line.getByRole('button', { name: 'Show full output' });
    if (await waitFor(async () => (await more.count()) > 0, 2000)) await more.click();
    facts.commandOutput = await waitFor(async () => (await textsOf(line.locator('.fm-tool-output')))[0], 5000) ?? null;
  }
  await shot('command-output');

  // How full the context is, on the wheel by the message box.
  const wheel = page.locator('button.fm-context-wheel').first();
  facts.context = (await there(wheel)) ? await waitFor(async () => {
    const label = await wheel.getAttribute('aria-label');
    return label?.match(/\d+(?:\.\d+)?\s*%/) ? label : null;
  }, STEP_MS) : null;

  // Stopped: said once, in words.
  await say('Count from one to thirty');
  await waitFor(async () => (await pane.getByText(/One, two, three/).count()) > 0, STEP_MS);
  await page.getByRole('button', { name: 'Stop current turn' }).first().click();
  await sleep(3000);
  const lines = await textsOf(pane.locator('[role="status"][aria-live="polite"] > div'));
  facts.stopLines = lines.length;
  facts.stopCodeName = lines.some((line) => line.includes('cancel-turn'));
  await shot('stopped');
  await page.close();
}

/** Open the folded work above a finished reply until `row` shows. */
async function unfold(pane, row) {
  for (let turn = 0; turn < 4 && !(await row.count()); turn += 1) {
    const folded = pane.locator('button[aria-expanded="false"]:not(.fm-tool-line-button):not(.fm-turn-diffs-row)');
    const count = await folded.count();
    if (!count) break;
    await folded.nth(count - 1).click();
    await sleep(300);
  }
}

try {
  // One after the other: a chat is opened in the door's one page.
  for (const [name, chat] of Object.entries(chats)) {
    try { await play(name, chat); } catch (error) {
      check(`the script plays to its end: ${name}`, false, String(error).slice(0, 400));
      if (shots) await browser.contexts().at(-1)?.pages()[0]?.screenshot({ path: `${shots}/${name}-broke.png` });
    }
  }
} finally {
  await browser.close();
}
const { orca, direct } = seen;
for (const key of ['question', 'questionAfterReload', 'questionAnswered', 'changedFiles', 'changedLine', 'approval', 'approvalSaysWhat',
  'approvalDone', 'commandRow', 'commandOutput', 'context']) {
  check(`through Orca the page shows it: ${key}`, orca[key], JSON.stringify(orca[key]));
}
for (const key of new Set([...Object.keys(orca), ...Object.keys(direct)])) {
  const [a, b] = [JSON.stringify(orca[key]), JSON.stringify(direct[key])];
  check(`the same connected directly: ${key}`, a === b, a === b ? a : `Orca ${a}, direct ${b}`);
}
check('one stop line, without the code name', direct.stopLines === 1 && !direct.stopCodeName && orca.stopLines === 1 && !orca.stopCodeName);
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 400));
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
