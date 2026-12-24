// An app with 100,000 old chats, on the real page (test_older_chats_page.py): the newest are in the panel, a scroll to the end
// of the list brings older ones, words typed in the filter find one from far down, and none of it holds a new chat up.
//
//   node older_chats_e2e.mjs <base> <app> <shots folder>
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const [base, app, shots] = process.argv.slice(2);
const { get, newChat, open } = engine(() => base);
mkdirSync(shots, { recursive: true });
const failed = [];
const check = (ok, words) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${words}`); if (!ok) failed.push(words); };

const browser = await launchTestBrowser(chromium, { headless: true });
let page;
try {
  page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })).newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => check(false, `a page error: ${error.message}`));
  const asked = [];
  page.on('request', (request) => { if (request.url().includes('/api/chats/older')) asked.push(request.url()); });
  const chat = await newChat(app);
  await page.goto(base);
  await open(chat);
  const row = '.fm-row', number = /Oldchat(\d{9})/;
  const old = () => page.locator(row, { hasText: number }).evaluateAll((rows) => rows.flatMap((one) => { const at = /Oldchat(\d{9})/.exec(one.textContent); return at ? [Number(at[1])] : []; }));
  const deepestDrawn = async () => Math.max(-1, ...await old());
  const scroll = (end) => page.locator(row, { hasText: number }).first().evaluate((one, toEnd) => {
    let body = one.parentElement;
    while (body && !(body.scrollHeight > body.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(body).overflowY))) body = body.parentElement;
    if (body) body.scrollTop = toEnd ? body.scrollHeight : 0;
  }, end);
  const fold = page.locator('[data-older-fold]').first();
  await sleep(1500);
  check(asked.length === 0, 'nothing older is read by itself');
  // A workspace that wasn't used for long is folded, and so are chats that are done, under "n earlier".
  if (!(await old()).length && !await fold.count()) await page.locator('.fm-row--workspace', { hasText: /\d{3}\s*$/ }).first().click();
  if (await waitFor(async () => await fold.count(), 1000)) await fold.click();
  const first = await waitFor(async () => { const rows = await old(); return rows.length >= 10 && rows; }, 10000) || await old();
  const start = first[0]; // a stand-in that plays a recording renames the chats on screen (their context is read)
  check(first.length >= 10 && start < 30 && first.every((n, at) => n === start + at), `the newest first (${first.length} rows, ${first.slice(0, 3)})`);
  await page.screenshot({ path: `${shots}/older-chats-first.png` });
  await scroll(true);
  let deepest = await waitFor(async () => { const at = await deepestDrawn(); return at >= 190 && at; }, 5000) || await deepestDrawn();
  for (let turn = 0; turn < 4; turn += 1) {
    await scroll(false);
    await sleep(200);
    const now = await waitFor(async () => { await scroll(true); await sleep(200); const at = await deepestDrawn(); return at > deepest && at; }, 8000);
    check(!!now, `scrolled to the end, older ones come (${deepest} -> ${now || 'nothing'})`);
    deepest = now || deepest;
  }
  await page.screenshot({ path: `${shots}/older-chats-scrolled.png` });
  const field = page.getByPlaceholder('Filter chats').first();
  await field.fill('Oldchat000007000');
  check(!!await waitFor(async () => (await old()).includes(7000), 12000), 'one from far down is found by its words');
  await page.screenshot({ path: `${shots}/older-chats-found.png` });
  await page.locator('.fm-row', { hasText: 'Oldchat000007000' }).first().click();
  const tab = () => page.getByText('Oldchat000007000 about the garden').evaluateAll((all) => all.some((one) => !one.closest('.fm-row') && one.checkVisibility()));
  check(!!await waitFor(tab, 10000), 'and opens');
  await page.screenshot({ path: `${shots}/older-chats-opened.png` });
  await field.fill('');
  await sleep(1500);
  check(await tab(), 'it stays open');
  const at = Date.now();
  await newChat(app);
  check(Date.now() - at < 5000, `a new chat in ${Date.now() - at} ms`);
  console.log(`${(await get(`/api/homes/${app}/tree`)).projects.length} projects; asked ${asked.length} times`);
} catch (error) {
  await page?.screenshot({ path: `${shots}/older-chats-failed.png` }).catch(() => null);
  check(false, String(error?.stack ?? error).slice(0, 600));
}
process.exit(failed.length ? 1 : 0); // the browser goes with this process
