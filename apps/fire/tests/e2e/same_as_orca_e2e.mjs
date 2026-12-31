// The same script in a chat of each app, one through Orca (the reference) and the others connected on their own
// (test_same_as_orca.py). Each step writes down what the page shows; an app's list must equal Orca's for every behaviour its
// features.json calls `yes`, and Orca's must hold what the step is about, so none can pass by showing nothing. New in Orca's
// chats? Add a step: it fails until every app that offers it has it.
//
//   node same_as_orca_e2e.mjs <plan.json>
//   {"phase": "chat" | "old", "out": <file>, "shots": <folder>|null, "work": <the chats' folder>,
//    "targets": [{"name", "base", "home": <app id>|null, "chat": <id>|null, "yes": [behaviours]|null, "without": [keys],
//                 "behind": {key: why}}]}   (a gap that is known, in words; it fails once the page shows it, so the line goes)
//
// "chat" plays the script and writes what it saw, and each chat's id, to `out`; "old" reads those chats again, after the
// apps were started afresh, and compares them with what Orca's chat showed when it was opened again.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { targets, out, shots } = plan;
if (shots) mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
let base = targets[0].base; // the engine the calls below go to: play() sets its own
const { post, newChat, open: openChat } = engine(() => base);

const STEP_MS = 15000; // a card that isn't there by then is not coming: the step says so and the script goes on
const COMMAND = 'rm -rf ./gone'; // there is no such folder; every app here asks before it runs this one
const browser = await launchTestBrowser(chromium, { headless: true });
const seen = {};
const errors = [];

/** The chat of one target, open in its engine's page, and what the steps need to read it. */
async function opened({ name, base: engine, home }, chat) {
  base = engine;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(STEP_MS);
  page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
  const pane = page.locator('.fm-transcript-viewport').first();
  const box = page.locator('textarea.se-composer-textarea').first();
  const t = {
    page, pane, box, home,
    shot: (step) => (shots ? page.screenshot({ path: `${shots}/${name}-${step}.png` }) : null),
    async open({ toRead = false } = {}) {
      await page.goto(base);
      await openChat(chat);
      await (toRead ? pane : box).waitFor({ timeout: 20000 });
      await sleep(500);
    },
    async say(words, key = 'Enter') {
      await waitFor(async () => box.isEnabled(), STEP_MS);
      await box.fill(words);
      await box.press(key);
    },
    there: (locator, ms = STEP_MS) => waitFor(async () => (await locator.count()) > 0, ms),
    textsOf: async (locator) => (await locator.allTextContents()).map((text) => text.trim()),
    approval: page.locator('[data-widget-body="consent-approval"]').first(),
    /** The user allows it, once. */
    async allow() {
      await t.approval.locator('.fm-approval-button[data-primary="true"]').click();
    },
    /** The highlighted button is for this one time, never for the session or for good. */
    highlightsOnce: async () => !/session|always|don.t ask/i.test(await t.approval.locator('.fm-approval-button[data-primary="true"]').textContent()),
    /** The words a step ends with; without them the turn is stopped, so the next step starts clean. `allowing`: an app that
     *  asks before a change (Codex here doesn't) is told yes on the way. */
    async ends(words, { allowing = false } = {}) {
      const done = await waitFor(async () => {
        if (allowing && await t.approval.count()) { await t.allow().catch(() => null); await sleep(300); }
        return (await pane.getByText(words, { exact: true }).count()) > 0;
      }, STEP_MS);
      if (!done) { await post('/api/cancel', { conversationId: chat, turnId: '' }).catch(() => null); await sleep(1500); }
      return !!done;
    },
  };
  return t;
}

/** What the page draws after the user's `words`, with the folded work open: text, tool rows and reasoning, in order. */
async function drawnAfter({ page }, words, phrases) {
  const read = (unfold) => page.evaluate(([mine, texts, open]) => {
    const viewport = document.querySelector('.fm-transcript-viewport');
    const all = [...viewport.querySelectorAll('*')];
    const holds = (el, text) => el.textContent.trim() === text && ![...el.children].some((child) => child.textContent.trim() === text);
    const start = all.findLastIndex((el) => holds(el, mine));
    const next = all.findIndex((el, at) => at > start && !el.children.length && /^(WAVE2_|Count from |Run$)/.test(el.textContent.trim()));
    const rest = start < 0 ? [] : all.slice(start + 1, next < 0 ? undefined : next); // up to the user's next message
    if (open) {
      const folded = rest.filter((el) => el.matches('button[aria-expanded="false"]:not(.fm-tool-line-button):not(.fm-turn-diffs-row):not(.fm-reasoning-head)'));
      folded.forEach((el) => el.click());
      return folded.length;
    }
    return rest.flatMap((el) => (el.matches('.fm-tool-line-button') ? [`tool: ${el.textContent.includes('ls notes') ? 'ls notes' : el.textContent}`]
      : el.matches('.fm-reasoning') ? ['reasoning'] : texts.filter((text) => holds(el, text))));
  }, [words, phrases, unfold]);
  for (let round = 0; round < 3 && await read(true); round += 1) await sleep(300);
  return read(false);
}

/** What a chat still shows of its earlier turns: its words, the changed file with its lines, a command with its output. */
async function look(t) {
  const { pane, there, textsOf } = t;
  const facts = {};
  // A long chat draws only the turns near the ones in view: its first ones are read at the top, the last at its foot.
  const scroll = (top) => pane.evaluate((el, at) => { el.scrollTop = at ? 0 : el.scrollHeight; }, top).then(() => sleep(300));
  const first = pane.getByText('WAVE2_A_FILE_CHANGE', { exact: true });
  await waitFor(async () => { await scroll(true); return (await first.count()) > 0; }, STEP_MS);
  const phrases = ['WAVE2_A_FILE_CHANGE', 'Added a line to notes.md.', 'WAVE2_A_COMMAND_OUTPUT', 'Three notes.', 'And three notes it is.'];
  const found = new Set();
  for (const top of [false, true]) {
    await scroll(top);
    for (const words of phrases) if (await pane.getByText(words, { exact: true }).count()) found.add(words);
  }
  facts.words = phrases.filter((words) => found.has(words));
  const files = pane.locator('.fm-turn-diffs').first();
  facts.changedFiles = (await there(files, 3000)) ? (await files.locator('.fm-turn-diffs-head').textContent()).trim() : null;
  if (facts.changedFiles) {
    await files.locator('.fm-turn-diffs-row').first().click();
    facts.changedLine = await there(files.getByText('A line the agent added.'));
  }
  const ordered = pane.getByText('WAVE2_AN_ORDER', { exact: true });
  if (!(await ordered.count())) await scroll(false);
  facts.order = (await drawnAfter(t, 'WAVE2_AN_ORDER', ORDERED)).filter((row) => row !== 'reasoning');
  const row = pane.locator('.fm-tool-line-button', { hasText: 'ls notes' }).last();
  await unfold(pane, row);
  facts.command = await output(t, row);
  await textsOf(row);
  return facts;
}

const ORDERED = ['Let me look first.', 'And three notes it is.'];

/** What a command printed, opened from its row; null when there is no row, or it doesn't open. */
async function output({ textsOf }, row) {
  if (!(await row.count()) || (await row.getAttribute('aria-expanded')) === null) return null;
  if ((await row.getAttribute('aria-expanded')) === 'false') await row.click();
  const line = row.locator('xpath=ancestor::div[contains(concat(" ", @class, " "), " fm-tool-line ")][1]');
  const more = line.getByRole('button', { name: 'Show full output' });
  if (await waitFor(async () => (await more.count()) > 0, 2000)) await more.click();
  const said = await waitFor(async () => (await textsOf(line.locator('.fm-tool-line-command')))[0], 5000);
  // `ls` prints columns in an app that runs it in a terminal, and Copilot's journal has the command above what it printed.
  return said ? said.replace(/^ls notes\s+/, '').split(/\s+/) : null;
}

async function play(target, chat) {
  const { name } = target;
  const facts = seen[name].facts;
  const t = await opened(target, chat);
  const { page, pane, shot, open, say, there, textsOf, ends, approval } = t;
  await open();

  // A question of two parts: picked, then typed; still there after a reload.
  const question = page.locator('.fm-question-card').first();
  if (offers(target, 'questions')) {
    await say('WAVE2_A_QUESTION');
    facts.question = await there(question);
    await open();
    facts.questionAfterReload = await there(question);
    await shot('question');
    if (facts.questionAfterReload) {
      // Orca shows Codex's parts one card after the other, a direct chat as steps of one card: the same questions, in order.
      const title = question.locator('.fm-approval-title');
      const asked = async () => (await title.textContent()).trim().split('\n').at(-1); // above it, words an app says about both
      facts.questionTitle = await asked();
      // The label; a line of description under it is the app's to send. So is a typed answer beside the choices.
      facts.questionOptions = (await textsOf(question.locator('.fm-question-option'))).map((text) => text.replace(/Send the .*/, '').replace(' (Recommended)', ''));  // Hermes marks the first
      const typed = question.getByLabel('Type your answer');
      if (facts.questionOptions.length) await question.locator('.fm-question-option').first().click();
      else { await typed.fill('Summary'); await question.getByRole('button', { name: 'Submit' }).click(); }
      await waitFor(async () => (await asked().catch(() => null)) !== facts.questionTitle, STEP_MS);
      facts.questionTwo = await asked();
      await typed.fill('Meeting notes');
      await question.getByRole('button', { name: 'Submit' }).click();
    }
    facts.questionAnswered = await ends('Both answers received.');
    facts.questionGone = (await question.count()) === 0;
  }

  // A file change: its row, its diff, the card under the reply.
  await say('WAVE2_A_FILE_CHANGE');
  await ends('Added a line to notes.md.', { allowing: true });
  const files = pane.locator('.fm-turn-diffs').first();
  facts.changedFiles = (await there(files)) ? (await files.locator('.fm-turn-diffs-head').textContent()).trim() : null;
  if (facts.changedFiles) {
    await files.locator('.fm-turn-diffs-row').first().click();
    facts.changedLine = await there(files.getByText('A line the agent added.'));
  }
  await shot('file-change');

  // A change the app asks about first: its lines are on the card.
  await say('WAVE2_A_FILE_APPROVAL');
  facts.fileApproval = await there(approval);
  if (facts.fileApproval) {
    facts.fileApprovalLine = await there(approval.getByText('A line the agent asked about.'));
    facts.fileApprovalOnce = await t.highlightsOnce();
    await shot('file-approval');
    await t.allow();
  }
  facts.fileApprovalDone = await ends('Done.');

  // An approval of a command, answered on its card.
  await say(`Run \`${COMMAND}\``);
  facts.approval = await there(approval);
  if (facts.approval) {
    facts.approvalSaysWhat = (await approval.textContent()).includes(COMMAND);
    facts.approvalOnce = await t.highlightsOnce();
    await shot('approval');
    await t.allow();
  }
  facts.approvalDone = !!(await waitFor(async () => (await pane.getByText('Done.', { exact: true }).count()) > 1, STEP_MS));
  facts.approvalGone = (await approval.count()) === 0;

  // What a command printed, opened from its row.
  await say('WAVE2_A_COMMAND_OUTPUT');
  await ends('Three notes.', { allowing: true });
  const row = pane.locator('.fm-tool-line-button', { hasText: 'ls notes' }).last();
  await unfold(pane, row);
  facts.commandRow = (await row.count()) > 0;
  facts.commandOpens = facts.commandRow && (await row.getAttribute('aria-expanded')) !== null;
  facts.commandOutput = await output(t, row);
  await shot('command-output');

  // How full the context is, on the wheel by the message box.
  const wheel = page.locator('button.fm-context-wheel').first();
  facts.context = (await there(wheel)) ? await waitFor(async () => {
    const label = await wheel.getAttribute('aria-label');
    return label?.match(/\d+(?:\.\d+)?\s*%/) ? label.replace(/[\d.,]+[kM]?/g, 'N') : null; // each app's own numbers, one form
  }, STEP_MS) : null;

  // Words, a tool, words: in the order they came, with the reasoning before them.
  await say('WAVE2_AN_ORDER');
  await ends('And three notes it is.', { allowing: true });
  const order = await drawnAfter(t, 'WAVE2_AN_ORDER', ORDERED);
  facts.order = order.filter((row) => row !== 'reasoning');
  facts.reasoning = order[0] === 'reasoning';
  await shot('order');

  // Words into the turn that is running (Orca's Cmd+Enter): the user's own line in it, answered in the same turn.
  if (offers(target, 'steer')) {
    await say('WAVE2_A_STEER');
    await there(pane.getByText(/Working on it/));
    await say('ADDED_WORDS for you', 'Meta+Enter');
    facts.steerIsMine = await there(pane.getByText('ADDED_WORDS for you', { exact: true }));
    facts.steerAnswered = await ends('The added words arrived.');
    facts.steer = await drawnAfter(t, 'WAVE2_A_STEER', ['ADDED_WORDS for you', 'The added words arrived.']).then((rows) => rows.filter((row) => row !== 'reasoning'));
    if (facts.steerIsMine) await pane.getByText('ADDED_WORDS for you', { exact: true }).last().scrollIntoViewIfNeeded().catch(() => null);
    await shot('steer');
  }

  // The app's own commands behind "/", and the level it thinks at, where the user finds Orca's.
  await t.box.fill('/');
  const commands = page.getByRole('listbox', { name: 'Slash commands' }).first();
  facts.commands = (await there(commands, 5000)) && (await waitFor(async () => (await commands.getByRole('option').count()) > 0, 5000));
  await shot('commands');
  await t.box.fill('');
  await page.locator('button[aria-label^="Model and reasoning effort"]').first().click();
  facts.effort = await there(page.getByLabel('Effort', { exact: true }), 5000);
  await shot('effort');
  await page.keyboard.press('Escape');

  // Stopped: said once, in words.
  await say('Count from one to thirty');
  await waitFor(async () => (await pane.getByText(/One, two/).count()) > 0, STEP_MS);
  await page.getByRole('button', { name: 'Stop current turn' }).first().click();
  await sleep(3000);
  const lines = await textsOf(pane.locator('[role="status"][aria-live="polite"] > div'));
  facts.stopLines = lines.length;
  facts.stopCodeName = lines.some((line) => line.includes('cancel-turn'));
  await shot('stopped');

  // Opened again.
  await open();
  facts.again = await look(t);
  await shot('again');
  seen[name].title = await page.locator('[data-testid="sortable-tab"][data-active="true"]').first().getAttribute('data-tab-title').catch(() => null);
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

/** Which behaviour of features.json each fact belongs to. */
const OF = {
  questions: ['question', 'questionAfterReload', 'questionTitle', 'questionOptions', 'questionTwo', 'questionAnswered', 'questionGone'],
  changes: ['changedFiles', 'changedLine'],
  approvals: ['fileApproval', 'fileApprovalLine', 'fileApprovalOnce', 'fileApprovalDone', 'approval', 'approvalSaysWhat', 'approvalOnce', 'approvalDone', 'approvalGone'],
  toolOutput: ['commandRow', 'commandOpens', 'commandOutput'],
  usage: ['context'],
  order: ['order'],
  reasoning: ['reasoning'],
  steer: ['steer', 'steerIsMine', 'steerAnswered'],
  commands: ['commands'],
  effort: ['effort'],
  stop: ['stopLines', 'stopCodeName'],
  toolsInOldChats: ['again'],
};
const offers = (target, behaviour) => !target.yes || target.yes.includes(behaviour);

function compare(target, facts, reference, behaviours) {
  for (const [behaviour, keys] of Object.entries(behaviours)) {
    if (!offers(target, behaviour)) { console.log(`     ${target.name} does not offer ${behaviour} (its features.json)`); continue; }
    for (const key of keys) {
      if (target.without?.includes(key)) { console.log(`     ${target.name} has none of its own: ${key} (test_same_as_orca.py)`); continue; }
      const [a, b] = [JSON.stringify(reference[key]), JSON.stringify(facts[key])];
      if (target.behind?.[key]) { check(`${target.name} is still behind: ${key}`, a !== b, target.behind[key]); continue; }
      check(`${target.name} shows what Orca shows: ${key}`, a === b, a === b ? a : `Orca ${a}, ${target.name} ${b}`);
    }
  }
}

const [first, ...others] = targets;
if (plan.phase === 'old') {
  const before = JSON.parse(readFileSync(out, 'utf8'));
  try {
    for (const target of others) {
      try {
        const t = await opened(target, target.chat);
        await t.open({ toRead: true });
        const facts = await look(t);
        await t.shot('old-chat');
        await t.page.close();
        const reference = { ...before[first.name].facts.again };
        for (const key of target.without ?? []) delete reference[key];
        compare(target, Object.fromEntries(Object.entries(facts).filter(([key]) => key in reference)), reference,
          { toolsInOldChats: Object.keys(reference) });
      } catch (error) { check(`${target.name}'s old chat opens`, false, String(error).slice(0, 400)); }
    }
  } finally { await browser.close(); }
} else {
  try {
    // One after the other: a chat is opened in the door's one page.
    for (const target of targets) {
      base = target.base;
      for (const file of ['notes.md', 'asked.md']) if (plan.work) rmSync(`${plan.work}/${file}`, { force: true }); // each app's own to write
      seen[target.name] = { facts: {} };
      try {
        const chat = seen[target.name].chat = target.chat ?? await newChat(target.home);
        await play(target, chat);
      } catch (error) {
        check(`the script plays to its end: ${target.name}`, false, String(error).slice(0, 400));
        if (shots) await browser.contexts().at(-1)?.pages()[0]?.screenshot({ path: `${shots}/${target.name}-broke.png` });
      }
    }
  } finally {
    await browser.close();
  }
  writeFileSync(out, JSON.stringify(seen, null, 1));
  const reference = seen[first.name].facts;
  for (const key of ['question', 'questionAfterReload', 'questionAnswered', 'changedFiles', 'changedLine', 'fileApproval', 'fileApprovalLine',
    'approval', 'approvalSaysWhat', 'approvalOnce', 'approvalDone', 'commandRow', 'commandOutput', 'context', 'steerAnswered', 'commands', 'effort', 'again']) {
    check(`through Orca the page shows it: ${key}`, reference[key], JSON.stringify(reference[key]));
  }
  check('Orca keeps the order', JSON.stringify(reference.order) === JSON.stringify([ORDERED[0], 'tool: ls notes', ORDERED[1]]), JSON.stringify(reference.order));
  for (const target of others) {
    const { facts, title } = seen[target.name];
    compare(target, facts, reference, OF);
    if (offers(target, 'titles')) check(`${target.name}'s chat has the app's title`, title && title !== 'New chat', title);
  }
  for (const target of targets) {
    const { stopLines, stopCodeName } = seen[target.name].facts;
    check(`one stop line, without the code name: ${target.name}`, stopLines === 1 && !stopCodeName);
  }
}
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 400));
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
