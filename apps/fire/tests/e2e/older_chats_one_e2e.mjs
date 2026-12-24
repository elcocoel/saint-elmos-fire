// A chat from far down an app's 100,000, on the real page (test_older_chats_page.py): once the user has it, it is a chat like
// any other. Opened by its words, it takes a message, Find goes through it, a reply nobody heard marks it, and with
// its tab closed the filter finds it again, with what was said in it.
//
//   node older_chats_one_e2e.mjs <base> <app> <shots folder>
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const [base, app, shots] = process.argv.slice(2);
const { get, post, newChat, open } = engine(() => base);
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
// Pi's own chats are read-only in Fire (its bridge): no message goes in, and no reply can wait there.
const readOnly = app === 'pi';
const TITLE = 'Oldchat000007000', WORDS = 'The gate is green again', UNSEEN = 'Said out of view';
mkdirSync(shots, { recursive: true });
const failed = [];
const check = (ok, words) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${words}`); if (!ok) failed.push(words); };

const browser = await launchTestBrowser(chromium, { headless: true });
let page;
try {
  page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })).newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => check(false, `a page error: ${error.message}`));
  const shot = (name) => page.screenshot({ path: `${shots}/old-chat-${name}.png` });
  const selected = async () => (await get('/api/health')).selected;
  const field = page.getByPlaceholder('Filter chats').first();
  const pane = page.locator('.fm-transcript-viewport').first(), box = page.locator('textarea.se-composer-textarea').first();
  /** Its words in the filter, and a press on the row that comes. */
  const openByWords = async () => {
    await field.fill(TITLE);
    await page.locator('.fm-row', { hasText: TITLE }).first().click();
    const at = await waitFor(async () => { const chat = await selected(); return chat !== other && chat; }, 10000);
    await field.fill('');
    await waitFor(() => box.isEnabled(), 10000);
    return at;
  };
  const find = async (words) => {
    await box.press(`${MOD}+f`);
    const bar = page.getByRole('search').filter({ has: page.getByLabel('Find in chat') });
    await bar.getByLabel('Find in chat').fill(words);
    const hits = await waitFor(async () => /\/[1-9]/.test(await bar.locator('span').textContent()), 8000);
    await bar.getByLabel('Find in chat').press('Enter');
    const row = page.locator('[data-chat-find-active]');
    const there = hits && await waitFor(async () => (await row.count()) === 1 && (await row.textContent()).includes(words), 8000);
    await bar.getByLabel('Find in chat').press('Escape');
    return !!there;
  };
  const talk = (chat) => page.evaluate((id) => new Promise((resolve, reject) => {
    window.talking?.close();
    const socket = window.talking = new WebSocket(`${location.origin.replace('http', 'ws')}/api/ws?instance=${encodeURIComponent(id)}&conversation_id=${encodeURIComponent(id)}&speech_pipeline=nemotron_pvad_candidate`);
    socket.onmessage = () => resolve();
    socket.onclose = (event) => reject(new Error(`the voice's socket closed: ${event.reason}`));
  }), chat);

  const other = await newChat(app);
  await page.goto(base);
  await open(other);
  check(!!await waitFor(() => page.locator(`[data-session-id="${other}"]`).count(), 8000), 'a new chat is in the list');

  const old = await openByWords();
  check(!!old && old !== other, `one from far down opens (${old})`);
  if (!readOnly) {
    await box.fill(WORDS);
    await box.press('Enter');
    check(!!await waitFor(async () => (await box.inputValue()) === '' && (await pane.getByText(WORDS).count()) > 0 && !(await page.locator('.se-composer-turn-stop').count()), 15000), 'it takes a message');
    await sleep(500);
  }
  const inIt = readOnly ? TITLE : WORDS;
  check(await find(inIt), 'Find goes to the words in it');
  await shot('find');

  // The voice is on in the other chat, the one in view, while the old one's reply ends.
  await open(other);
  await waitFor(async () => (await selected()) === other, 8000);
  await talk(other);
  const row = page.locator(`[data-session-id="${old}"]`), tab = page.locator(`[data-tab-id="${old}"]`);
  const dot = (place) => place.locator('.fm-unheard[aria-label="Audio queued"]');
  check(!(await dot(tab).count()), 'no dot before the reply');
  if (readOnly) console.log('     its own chats are read-only here: no reply to wait for');
  else {
    await post('/test-fixture/turn', { chat: old, text: UNSEEN });
    check(!!await waitFor(() => dot(tab).count(), 6000), 'an unheard reply marks its tab');
    check(!!await waitFor(() => dot(row).count(), 3000), 'and its row in the list');
  }
  await shot('unheard');

  // Its tab closed: the filter finds it again, the mark with it, and what was said is in it.
  await tab.hover();
  await tab.getByRole('button', { name: /^(Hide tab|Close tab)/ }).first().click();
  check(!!await waitFor(async () => !(await tab.count()), 5000), 'its tab closes');
  const again = await openByWords();
  check(again === old, `found again, the same chat (${again})`);
  check(!!await waitFor(async () => (await pane.getByText(readOnly ? TITLE : UNSEEN).count()) > 0, 10000), 'with what was said in it');
  check(await find(inIt), 'and Find still goes to the earlier words');
  await talk(old);
  check(!!await waitFor(async () => !(await dot(tab).count()) && !(await dot(row).count()), 6000), 'opened, it has no mark any more');
  await shot('again');

  const before = await selected();
  const made = await newChat(app);
  await open(made);
  check(before === old && !!await waitFor(async () => (await selected()) === made, 8000), 'a new chat after it');
  check((await tab.count()) === 1, 'and the old one keeps its tab');
  await shot('new');
} catch (error) {
  await page?.screenshot({ path: `${shots}/old-chat-failed.png` }).catch(() => null);
  check(false, String(error?.stack ?? error).slice(0, 800));
}
process.exit(failed.length ? 1 : 0); // the browser goes with this process
