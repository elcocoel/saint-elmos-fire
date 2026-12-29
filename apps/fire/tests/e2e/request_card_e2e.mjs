// The one card an agent asks with (RequestCard.tsx), held to its rule in the windows where it is hardest
// (test_request_card_page.py): the question and the answers are in view together, and all that stands between them is
// reached by scrolling there, in one scroller, however long it is.
//
// With "presses" in place of "cards": a double-click and a double tap answer what they began on, once, in Chromium and WebKit.
// With "workers": the same for the workers' prompts over the message box, made up (request_card_fixture.tsx), with no engine.
//
//   node request_card_e2e.mjs <plan.json>     {"base", "app", "cards" or "presses": {name: the message that brings it}, or "workers": true,
//                                              "answers": <the file of what the app heard>, "shots": <folder>|null}
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const { chromium, webkit } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { newChat, open, act } = engine(() => plan.base);
if (plan.shots) mkdirSync(plan.shots, { recursive: true });
const phone = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const WINDOWS = {
  'low window': { viewport: { width: 1100, height: 640 } },
  phone: { viewport: { width: 390, height: 844 }, ...phone },
  'small phone': { viewport: { width: 375, height: 667 }, ...phone },
  'phone, keyboard up': { viewport: { width: 390, height: 500 }, ...phone },
  'split pane': { viewport: { width: 1000, height: 860 } },
};
const failed = [];
const check = (ok, words) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${words}`); if (!ok) failed.push(words); };

/** What of a card shows: its parts, held against the card's own box and what clips it. */
const look = (el) => {
  const box = (node) => node.getBoundingClientRect();
  const clips = [box(el), { top: 0, bottom: innerHeight }];
  for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflowY !== 'visible') clips.push(box(up));
  const top = Math.max(...clips.map((clip) => clip.top)) - 0.5, bottom = Math.min(...clips.map((clip) => clip.bottom)) + 0.5;
  const shows = (node) => box(node).top >= top && box(node).bottom <= bottom;
  const content = el.querySelector('.fm-approval-content');
  content.scrollTop = content.scrollHeight;
  const end = box(content.lastElementChild).bottom <= box(content).bottom + 0.5;
  content.scrollTop = 0;
  const inner = [...content.querySelectorAll('*')].filter((node) => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1);
  const title = el.querySelector('.fm-approval-title'), within = (node) => box(node).left >= box(el).left && box(node).right <= box(el).right;
  // a question longer than its room scrolls: two of its lines show, and its last one comes into view
  const line = parseFloat(getComputedStyle(title).lineHeight), words = document.createRange();
  words.selectNodeContents(title);
  title.scrollTop = title.scrollHeight;
  const last = words.getBoundingClientRect().bottom <= box(title).bottom + 0.5;
  title.scrollTop = 0;
  const step = el.querySelector('[aria-current="step"]'), steps = step?.parentElement;
  return {
    title: shows(title), answers: shows(el.querySelector('.fm-approval-actions')),
    content: content.clientHeight >= 32, scrolls: content.scrollHeight > content.clientHeight + 1, end,
    inner: inner.map((node) => node.className), wide: el.scrollWidth > el.clientWidth + 1,
    wraps: within(title) && title.scrollWidth <= title.clientWidth + 1, whole: title.scrollHeight <= title.clientHeight + 1,
    read: shows(title) && last && title.clientHeight >= Math.min(title.scrollHeight, line * 2) - 1,
    pressed: [...el.querySelectorAll('.fm-approval-actions button')].every((button) => within(button) && shows(button)),
    step: !step || (box(step).left >= box(steps).left - 0.5 && box(step).right <= box(steps).right + 0.5),
    line: !steps || steps.clientHeight < box(step).height * 2,
  };
};

const heard = () => readFileSync(plan.answers, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
async function send(page, words) {
  const field = page.locator('textarea.se-composer-textarea').first();
  await waitFor(() => field.isEnabled(), 15000);
  await sleep(400);
  await field.fill(words);
  await field.press('Enter');
}

/** Two presses at one place, whatever stands there by the second; how often the page's browser says each click was. */
async function twice(page, finger, target, gap) {
  const box = await target.boundingBox(), x = box.x + Math.min(40, box.width / 2), y = box.y + box.height / 2;
  await page.evaluate(() => {
    window.clicks = [];
    window.counts ??= addEventListener('click', (event) => window.clicks.push([event.detail, event.target.closest('button')?.textContent]), true) ?? true;
  });
  for (const count of [1, 2]) {
    if (finger) await page.touchscreen.tap(x, y);
    else {
      await page.mouse.move(x, y);
      await page.mouse.down({ clickCount: count });
      await page.mouse.up({ clickCount: count });
    }
    if (count === 1) await sleep(gap);
  }
  await sleep(1200);
  return page.evaluate(() => window.clicks);
}

async function presses(type) {
  const browser = await launchTestBrowser(type, { headless: true });
  try {
    for (const finger of [false, true]) {
      const page = await (await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce', hasTouch: finger })).newPage();
      page.setDefaultTimeout(20000);
      const chat = await newChat(plan.app);
      await page.goto(plan.base);
      await open(chat);
      const card = page.locator('.fm-approval-card').filter({ visible: true });
      const choice = (label) => card.locator('.fm-question-option', { hasText: label });
      const allow = card.locator('[data-consent-choice="allow"]');
      const press = (target) => (finger ? target.tap() : target.click());
      for (const gap of [100, 250, 400]) for (const [name, words] of Object.entries(plan.presses)) {
        const at = `${type.name()}, ${finger ? 'finger' : 'mouse'}, ${gap} ms, ${name}`, before = heard().length;
        const answers = () => heard().slice(before).map(({ given, answer }) => answer?.updatedInput?.answers ?? [given.command, answer?.behavior]);
        const said = async (wanted, what) => {
          await waitFor(() => answers().length >= wanted.length, 5000);
          check(JSON.stringify(answers()) === JSON.stringify(wanted), `${at}: ${what} ${JSON.stringify(answers())}`);
        };
        await send(page, words);
        const first = name === 'two permissions' ? allow : choice('Tea');
        await first.waitFor();
        await sleep(700);
        const clicks = await twice(page, finger, first, gap);
        if (!finger) check(clicks.length === 1 || clicks[1][0] === 2, `${at}: the browser counts the second click as 2 ${JSON.stringify(clicks)}`);
        if (name === 'one question') await said([{ 'Drink?': 'Tea' }], 'one answer');
        if (name === 'two questions') {
          await said([], 'nothing is sent yet');
          check(await choice('Soup').getAttribute('aria-pressed') === 'false' && await choice('Bread').getAttribute('aria-pressed') === 'false', `${at}: the second question waits, unanswered`);
          await press(card.locator('.fm-question-steps button').first());
          await sleep(700);
          await press(choice('Tea'));
          await sleep(700);
          check(await choice('Tea').getAttribute('aria-pressed') === 'false', `${at}: a later press takes the pick back`);
          await press(choice('Coffee'));
          await choice('Bread').waitFor();
          await sleep(700);
          await press(choice('Bread'));
          await said([{ 'Drink?': 'Coffee', 'Food?': 'Bread' }], 'then each is answered by its own press');
        }
        if (name === 'two permissions') {
          await said([['touch one', 'allow']], 'only the first is allowed');
          check((await card.innerText()).includes('touch two'), `${at}: the second waits`);
          await twice(page, finger, allow, gap);
          await said([['touch one', 'allow'], ['touch two', 'allow']], 'a double-click allows it once');
        }
        await waitFor(async () => !(await card.count()), 5000);
        await sleep(600);
      }
      await page.context().close();
    }
  } finally {
    await browser.kill();
  }
}

if (plan.presses) for (const type of [chromium, webkit]) await presses(type).catch((error) => check(false, `${type.name()}: ${error.stack}`));
/** Each control that brings another prompt to its own place: a double-click on it reaches the first one only. What waits
 *  (`#` of the fixture), the control, what is sent, which prompt shows then. */
const ALLOW = '[data-worker-approval-choice="allow"]';
const WORKERS = {
  'Allow, the only prompt': ['1', ALLOW, ['allow ask-1'], null],
  'Allow, as a new prompt arrives': ['2/arrives', ALLOW, ['allow ask-2'], 'ask-101'],
  'Allow, five waiting': ['5', ALLOW, ['allow ask-5'], 'ask-4'],
  'Not now': ['3', '[data-worker-approval-card] .fm-worker-head-action', [], 'ask-2'],
  Show: ['3', '[data-native-chat-worker-question-summary] button', [], 'ask-2'],
};
async function workers() {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const server = await createServer({ root, configFile: `${root}/vite.config.ts`, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  await server.listen();
  try {
    const html = await server.transformIndexHtml('/workers', '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/e2e/request_card_fixture.tsx"></script></body></html>');
    for (const type of [chromium, webkit]) {
      const browser = await launchTestBrowser(type, { headless: true });
      try {
        for (const finger of [false, true]) {
          const context = await browser.newContext({ viewport: finger ? { width: 390, height: 844 } : { width: 1100, height: 800 }, reducedMotion: 'reduce', hasTouch: finger });
          await context.route('**/workers', (route) => route.fulfill({ contentType: 'text/html', body: html }));
          for (const gap of [100, 250, 400]) for (const [name, [waiting, control, sent, then]] of Object.entries(WORKERS)) {
            const at = `${type.name()}, ${finger ? 'finger' : 'mouse'}, ${gap} ms, ${name}`, page = await context.newPage();
            await page.goto(`${server.resolvedUrls.local[0]}workers#${waiting}`);
            const target = page.locator(control).first();
            await target.waitFor({ timeout: 40000 });
            await target.scrollIntoViewIfNeeded();
            await twice(page, finger, target, gap);
            const card = page.locator('[data-native-chat-worker-approval]');
            const shown = await card.count() ? await card.getAttribute('data-native-chat-worker-approval') : null;
            const answered = () => page.evaluate(() => window.answered);
            check(JSON.stringify([await answered(), shown]) === JSON.stringify([sent, then]), `${at}: only the first ${JSON.stringify([await answered(), shown])}`);
            if (then) {
              const allow = page.locator(ALLOW).first();
              await (finger ? allow.tap({ timeout: 5000 }) : allow.click({ timeout: 5000 }));
              await sleep(100);
              check(JSON.stringify(await answered()) === JSON.stringify([...sent, `allow ${then}`]), `${at}: a click of its own answers the next`);
            }
            await page.close();
          }
          await context.close();
        }
      } finally { await browser.kill(); }
    }
  } finally { await server.close(); }
}

if (plan.workers) await workers().catch((error) => check(false, error.stack));
const browser = plan.cards && await launchTestBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--use-fake-device-for-media-stream'] });
if (browser) try {
  const beside = await newChat(plan.app);
  for (const [name, words] of Object.entries(plan.cards)) {
    const chat = await newChat(plan.app);
    let sent = false;
    for (const [window, facts] of Object.entries(WINDOWS)) {
      const context = await browser.newContext({ reducedMotion: 'reduce', ...facts });
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const where = `${name}, ${window}`;
      page.on('pageerror', (error) => check(false, `${where}: a page error: ${error.message}`));
      await page.goto(plan.base);
      await open(chat);
      if (!sent) {
        await send(page, words);
        sent = true;
      }
      if (window === 'split pane') await act('panes.split', { chat: beside, side: 'right' });
      const card = page.locator('.fm-approval-card').filter({ visible: true }).first();
      await card.waitFor();
      // No browser without a screen brings up a keyboard: its mark is set as keyboard.ts sets it.
      if (window.includes('keyboard')) await page.evaluate(() => { document.documentElement.dataset.keyboard = ''; });
      await sleep(700);
      const held = (seen, at) => {
        check(seen.title && seen.answers && seen.pressed, `${at}: the question and every answer are in view together`);
        check(seen.content && seen.end, `${at}: what stands between them shows, and scrolls to its end`);
        check(!seen.inner.length, `${at}: one scroller ${seen.inner}`);
        check(!seen.wide && seen.step && seen.line, `${at}: nothing runs past the side, the open step shows, the steps are one line`);
      };
      if (plan.shots) await page.screenshot({ path: `${plan.shots}/${where.replace(/\W+/g, '-')}.png` });
      const seen = await card.evaluate(look);
      if (name === 'a long name') {
        check(seen.wraps && !seen.wide, `${where}: the question wraps in the card, and nothing is pushed sideways`);
        if (window.includes('keyboard') || window === 'small phone') check(seen.read, `${where}: the question can be read to its end`);
        else check(seen.whole, `${where}: the question shows whole`);
      } else check(seen.scrolls, `${where}: it is long`);
      held(seen, where);
      if (name === 'a form') {
        await card.locator('.fm-question-steps button').last().evaluate((button) => button.click());
        await sleep(200);
        held(await card.evaluate(look), `${where}, last step`);
      }
      if (name === 'a plan' && window === 'low window') {
        // A worker's request stands over the message box, in a part of the window (WorkerApprovals.tsx); only Orca sends one.
        await card.evaluate((el) => {
          const stack = document.createElement('div'), own = document.createElement('div');
          stack.className = 'fm-worker-approvals';
          own.setAttribute('data-native-chat-worker-approval', '');
          own.append(el.cloneNode(true));
          stack.append(own);
          document.querySelector('[data-widget="control-dock"]').before(stack);
        });
        held(await page.locator('.fm-worker-approvals .fm-approval-card').evaluate(look), `${where}, over the message box`);
      }
      await context.close();
    }
  }
} catch (error) {
  check(false, error.stack);
}
await browser?.kill();
console.log(failed.length ? `${failed.length} failed` : 'all held');
process.exit(failed.length ? 1 : 0);
