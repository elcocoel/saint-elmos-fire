// What the page puts over Fire for iPhone's own message box can be seen and pressed: a question's answers, a permission, a
// worker's prompt, the lines (test_app_box_stands.py). The app is played beside the page (app_box_app.mjs), its box of glass:
// the chat runs on under the box, and never over what stands between them.
//
//   node --import tsx app_box_stands_e2e.mjs <plan.json>   {"base", "app", "answers": <the file of what the app heard>, "asks": {name: words}, "shots": <folder>|null}
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { App } from './app_box_app.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const { chromium, webkit } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { newChat, open } = engine(() => plan.base);
if (plan.shots) mkdirSync(plan.shots, { recursive: true });
const failed = [];
const check = (ok, words) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${words}`); if (!ok) failed.push(words); };
const heard = () => readFileSync(plan.answers, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).answer?.updatedInput?.answers ?? JSON.parse(line).answer?.behavior);

/** What lies on top at five places of each part, where it isn't the part itself; and what is there of the parts. */
const covered = (root, parts) => [root, ...root.querySelectorAll(parts)].filter((part) => part.getClientRects().length).flatMap((part) => {
  const { left, top, right, bottom } = part.getBoundingClientRect(), box = document.querySelector('.fm-app-box').getBoundingClientRect();
  const places = [[left + 12, top + 12], [right - 12, top + 12], [left + 12, bottom - 8], [right - 12, bottom - 8], [(left + right) / 2, (top + bottom) / 2]];
  const wrong = places.map(([x, y]) => document.elementFromPoint(x, y)).filter((on) => !on || (!part.contains(on) && !on.contains(part)));
  return [...wrong.map((on) => `${part.className}: ${on?.className ?? 'nothing'}`), ...(bottom > box.top ? [`${part.className}: under the box`] : [])];
});
const PARTS = '.fm-approval-title, .fm-question-option, .fm-approval-button, .fm-transcript-action, .fm-notice-line-text';

async function look(type, pad) {
  const browser = await launchTestBrowser(type, { headless: true, ...(type === chromium ? { args: ['--disable-audio-output', '--use-fake-device-for-media-stream', '--deny-permission-prompts'] } : {}) });
  try {
    const context = await browser.newContext({ viewport: pad ? { width: 834, height: 1112 } : { width: 402, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const app = new App(page, { pad });
    await app.install();
    const at = (words) => `${type.name()}, ${pad ? 'iPad' : 'iPhone'}, ${words}`;
    const chat = await newChat(plan.app);
    await page.goto(plan.base);
    await open(chat);
    await waitFor(() => app.shown && app.doc?.chat === chat, 15000);
    const near = () => app.log.findLast((word) => word.word === 'covered')?.near;
    const ask = async (words) => { await app.quiet(); app.becomes(words, words.length); await app.send(); await app.quiet(); };
    const seen = async (root, name) => {
      await root.waitFor();
      await sleep(900);
      await app.quiet();
      if (plan.shots) await page.screenshot({ path: `${plan.shots}/${at(name).replace(/\W+/g, '-')}.png` });
      const wrong = await root.evaluate(covered, PARTS);
      check(!wrong.length, at(`${name}: all of it is on top, over the box ${[...new Set(wrong)].join('; ')}`));
      const { gap, words } = await root.evaluate((el) => {
        const rows = document.querySelector('.fm-transcript-viewport');
        rows.scrollTop = rows.scrollHeight;
        return { gap: document.querySelector('.fm-app-box').getBoundingClientRect().top - el.getBoundingClientRect().bottom,
          words: rows.contains(el) ? 0 : el.getBoundingClientRect().top - rows.lastElementChild.getBoundingClientRect().bottom };
      });
      check(gap >= 8 && words >= -1, at(`${name}: clear of the app's fade, and the newest words rest over it (${gap}, ${words})`));
      if (!(await root.evaluate((el) => !!el.closest('.fm-transcript-viewport')))) check(near() === true, at(`${name}: the app is told that something stands there`));
    };
    const card = page.locator('.fm-approval-card').filter({ visible: true }).first();
    const option = (label) => card.locator('.fm-question-option', { hasText: label });
    const tap = (target) => target.tap({ timeout: 4000 }).then(() => true, () => false);
    const told = async (before, wanted, words) => {
      await waitFor(() => heard().length > before, 5000);
      check(JSON.stringify(heard().slice(before)) === JSON.stringify([wanted]), at(`${words}: the answer arrives ${JSON.stringify(heard().slice(before))}`));
      await waitFor(async () => !(await card.count()), 5000);
      await waitFor(() => near() === false, 3000);
      check(near() === false, at(`${words}: gone, the room is the chat's again`));
    };

    await ask('Say hello.');
    await waitFor(() => near() === false, 5000);
    let before = heard().length;
    await ask(plan.asks['one question']);
    await seen(card, 'a question');
    // A worker's prompt stands in the same place; only Orca sends one.
    await card.evaluate((el) => {
      const stack = document.createElement('div'), own = document.createElement('div');
      stack.className = 'fm-worker-approvals';
      own.setAttribute('data-native-chat-worker-approval', '');
      own.append(el.cloneNode(true));
      stack.append(own);
      document.querySelector('.fm-main [data-widget="control-dock"]').before(stack);
    });
    await seen(page.locator('.fm-worker-approvals .fm-approval-card'), "a worker's prompt");
    await page.evaluate(() => document.querySelector('.fm-worker-approvals').remove());
    // As low as a keyboard leaves it: the card gives way inside, its question and its way to answer both in view.
    const size = page.viewportSize();
    await page.setViewportSize({ width: size.width, height: 360 });
    await sleep(500);
    const low = await card.evaluate((el) => { const box = (node) => node.getBoundingClientRect(); return {
      title: box(el.querySelector('.fm-approval-title')).top - box(document.querySelector('.fm-main [data-tab-group-body-id]')).top,
      answers: box(document.querySelector('.fm-app-box')).top - box(el.querySelector('.fm-approval-actions')).bottom, scrolls: el.querySelector('.fm-approval-content').scrollHeight > el.querySelector('.fm-approval-content').clientHeight }; });
    check(low.title >= 0 && low.answers >= 8 && low.scrolls, at(`a question in a low window: it gives way inside ${JSON.stringify(low)}`));
    await page.setViewportSize(size);
    await sleep(500);
    check(await tap(option('Coffee')), at('a question: a finger reaches its answer'));
    await told(before, { 'Drink?': 'Coffee' }, 'a question');

    before = heard().length;
    await ask(plan.asks['two questions']);
    await seen(card, 'two questions');
    await tap(option('Tea'));
    await option('Bread').waitFor({ timeout: 4000 }).catch(() => {});
    await seen(card, 'two questions, the second');
    await tap(option('Bread'));
    await told(before, { 'Drink?': 'Tea', 'Food?': 'Bread' }, 'two questions');

    before = heard().length;
    await ask(plan.asks['a permission']);
    await seen(card, 'a permission');
    check(await tap(card.locator('[data-consent-choice="allow"]')), at('a permission: a finger reaches Allow'));
    await told(before, 'allow', 'a permission');

    // Chromium alone, whose microphone is a made-up one and refused. WebKit has no made-up one and leaves a page that asks
    // without an answer.
    if (type !== chromium) return;
    await app.press({ word: 'orb' });
    const line = page.locator('.fm-attention-line');
    await seen(line, 'the microphone refused');
    check(await tap(line.getByRole('button', { name: 'Close' })), at('the microphone refused: a finger reaches its ×'));
    await waitFor(async () => !(await line.count()), 3000);
    check(!(await line.count()), at('the microphone refused: it closes'));
    await context.close();
  } finally {
    await browser.kill();
  }
}

for (const type of [chromium, webkit]) for (const pad of [false, true]) await look(type, pad).catch((error) => check(false, `${type.name()}, ${pad ? 'iPad' : 'iPhone'}: ${error.stack}`));
console.log(failed.length ? `${failed.length} failed` : 'all held');
process.exit(failed.length ? 1 : 0);
