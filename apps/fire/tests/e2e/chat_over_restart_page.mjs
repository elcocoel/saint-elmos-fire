// Fire's window for engine/tests/test_chat_over_restart_engine.py: a headless page whose storage outlives it, as the
// app's does. `open [words]` starts a chat, says the words and waits for the answer; `back` only looks at what the
// window restored. Either way it ends with one JSON line: the box to write in, and the transcript's words.
//   node chat_over_restart_page.mjs <base> <session secret> <storage file> open|back [words]
import { createRequire } from 'node:module';
import { launchTestBrowser } from './test_browser.mjs';
const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const [base, secret, storage, what, words] = process.argv.slice(2);
const browser = await launchTestBrowser(chromium, { headless: true });
const context = await browser.newContext({ viewport: { width: 1300, height: 850 }, ...(what === 'back' ? { storageState: storage } : {}) });
await context.addCookies([{ name: 'fire_session', value: secret, url: base }]);
const page = await context.newPage();
const box = page.getByPlaceholder(/^Write a message/).first();
await page.goto(`${base}/`);
if (what === 'open') {
  await page.getByRole('button', { name: 'New chat' }).first().click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Start chat' }).click({ timeout: 10_000 });
  await box.waitFor({ timeout: 30_000 });
  if (words) {
    await box.fill(words);
    await box.press('Enter');
    await page.getByText(`ok: ${words}`).first().waitFor({ timeout: 30_000 });
  }
  await page.waitForTimeout(3000); // the window keeps its tabs a moment after they change
}
const there = await box.waitFor({ timeout: 25_000 }).then(() => true, () => false);
if (there && what === 'back') await box.fill('and now?');
process.stdout.write(`${JSON.stringify({ box: there, wrote: there ? await box.inputValue().catch(() => box.innerText()) : null,
  words: await page.evaluate(() => (document.querySelector('.fm-panes') ?? document.body).innerText.replace(/\s+/g, ' ')) })}\n`);
await context.storageState({ path: storage });
await browser.kill();
process.exit(0);
