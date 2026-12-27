// The one card an agent asks with (RequestCard.tsx), held to its rule in the windows where it is hardest
// (test_request_card_page.py): the question and the answers are in view together, and all that stands between them is
// reached by scrolling there, in one scroller, however long it is.
//
//   node request_card_e2e.mjs <plan.json>     {"base", "app", "cards": {name: the message that brings it}, "shots": <folder>|null}
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { newChat, open, act } = engine(() => plan.base);
if (plan.shots) mkdirSync(plan.shots, { recursive: true });
const phone = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const WINDOWS = {
  'low window': { viewport: { width: 1100, height: 640 } },
  phone: { viewport: { width: 390, height: 844 }, ...phone },
  'phone, keyboard up': { viewport: { width: 390, height: 500 }, ...phone },
  'split pane': { viewport: { width: 1000, height: 860 } },
};
/** The permissions with a line for the user's words and four choices. */
const FOUR_CHOICES = ['two long contents', 'a long name'];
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
  const step = el.querySelector('[aria-current="step"]'), steps = step?.parentElement;
  return {
    title: shows(title), answers: shows(el.querySelector('.fm-approval-actions')),
    content: content.clientHeight >= 32, scrolls: content.scrollHeight > content.clientHeight + 1, end,
    inner: inner.map((node) => node.className), wide: el.scrollWidth > el.clientWidth + 1,
    wraps: within(title) && title.scrollWidth <= title.clientWidth + 1, whole: title.scrollHeight <= title.clientHeight + 1,
    pressed: [...el.querySelectorAll('.fm-approval-actions button')].every((button) => within(button) && shows(button)),
    step: !step || (box(step).left >= box(steps).left - 0.5 && box(step).right <= box(steps).right + 0.5),
    line: !steps || steps.clientHeight < box(step).height * 2,
  };
};

const browser = await launchTestBrowser(chromium, { headless: true, args: ['--disable-audio-output'] });
try {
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
        const field = page.locator('textarea.se-composer-textarea').first();
        await waitFor(() => field.isEnabled(), 15000);
        await sleep(400);
        await field.fill(words);
        await field.press('Enter');
        sent = true;
      }
      if (window === 'split pane') await act('panes.split', { chat: beside, side: 'right' });
      const card = page.locator('.fm-approval-card').filter({ visible: true }).first();
      await card.waitFor();
      // No browser without a screen brings up a keyboard: its mark is set as keyboard.ts sets it.
      if (window.includes('keyboard')) await page.evaluate(() => { document.documentElement.dataset.keyboard = ''; });
      await sleep(700);
      const held = (seen, at) => {
        check(seen.title && seen.answers, `${at}: the question and the answers are in view together`);
        check(seen.content && seen.end, `${at}: what stands between them shows, and scrolls to its end`);
        check(!seen.inner.length, `${at}: one scroller ${seen.inner}`);
        check(!seen.wide && seen.step && seen.line, `${at}: nothing runs past the side, the open step shows, the steps are one line`);
      };
      if (plan.shots) await page.screenshot({ path: `${plan.shots}/${where.replace(/\W+/g, '-')}.png` });
      const seen = await card.evaluate(look);
      if (name === 'a long name') {
        check(seen.wraps && !seen.wide, `${where}: the question wraps in the card, and nothing is pushed sideways`);
        if (!window.includes('keyboard')) check(seen.whole && seen.pressed, `${where}: the question shows whole, and so does every button`);
      } else check(seen.scrolls, `${where}: it is long`);
      // A phone's keyboard comes up for a field; the permission's four choices then take what is left, and scroll with the card.
      if (!(window.includes('keyboard') && FOUR_CHOICES.includes(name))) held(seen, where);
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
} finally {
  await browser.kill();
}
console.log(failed.length ? `${failed.length} failed` : 'all held');
process.exit(failed.length ? 1 : 0);
