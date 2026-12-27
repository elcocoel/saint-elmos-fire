// An app's own pages on Fire's real page (test_app_pages_page.py): every section it brings, opened by its button, with the
// rows the app answered. A page that is empty, or says it could not load, is written down with its picture.
//
//   node app_pages_e2e.mjs <plan.json>
//   {"base", "shots", "out", "apps": [{"app", "name", "real", "writes", "sections": [{"id", "label", "placement", "form": <its description>, "rows": [a word that must stand in it]}]}]}
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { get, post, newChat, open } = engine(() => plan.base);
mkdirSync(plan.shots, { recursive: true });
const browser = await launchTestBrowser(chromium, { headless: true });
const found = {};

for (const target of plan.apps) {
  const wrong = [], context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', (error) => wrong.push(`a page error: ${error.message}`));
  page.on('response', async (response) => {
    if (!response.url().endsWith('/api/commands') || response.status() < 400) return;
    wrong.push(`${response.request().postData()} → ${response.status()} ${await response.text().catch(() => '')}`);
  });
  const shot = (name) => page.screenshot({ path: `${plan.shots}/${target.app}-page-${name}.png` });
  try {
    const chat = await newChat(target.app);
    await page.goto(plan.base);
    await open(chat);
    const box = page.locator('textarea.se-composer-textarea').first();
    await waitFor(() => box.isEnabled(), 15000);
    await box.fill('Hello');
    await box.press('Enter');
    await sleep(500);
    await waitFor(async () => !(await page.locator('.se-composer-turn-stop').count()), 30000);
    if (!(await page.getByText(target.name.toUpperCase(), { exact: true }).count())) wrong.push(`chat: the reply is not under ${target.name}`);
    await shot('chat');
    for (const { id, label, placement, form, rows } of target.sections) {
      const kept = placement === 'settings', settings = page.locator('.fm-connected-settings');  // set once: in Settings, under the app
      if (kept) {
        await page.locator('.fm-rail [data-command="app.settings"]').click();
        await settings.waitFor();
        await settings.locator('.fm-settings-owner button').first().click();
        await page.getByText(`${target.name} Settings`, { exact: true }).last().click();
      }
      const links = settings.locator('.fm-settings-page-sidebar > .fm-settings-page-links').last().locator('button');
      const button = (kept ? links.filter({ hasText: new RegExp(`^${id === 'settings' ? form.groups[0].label : label}$`) }) : page.locator(`[data-home-section="${id}"]`)).first(), view = page.locator(`[data-home-section-view="${id}"]`);
      if (!(await waitFor(async () => (await button.count()) > 0, 10000))) { wrong.push(`${id}: no button`); await shot(`${id}-broke`); continue; }
      await button.click();
      const text = async () => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
      const stands = (words) => waitFor(async () => { const now = await text(); return words.every((word) => now.includes(word)); }, 15000);
      if (await stands(rows.slice(0, 1)) && form.kind === 'list-with-details') await page.getByText(rows[0], { exact: true }).first().click({ timeout: 5000 }).catch(() => wrong.push(`${id}: ${rows[0]} can't be picked`));
      if (kept) {  // each page once: an app's settings hold those of the program that is here, and no other's
        const names = (await links.allInnerTexts()).map((name) => name.trim()), twice = names.filter((name, at) => names.indexOf(name) !== at);
        if (twice.length) wrong.push(`${id}: twice in the list: ${twice.join(', ')}`);
      }
      if (!(await stands(rows))) wrong.push(`${id}: ${JSON.stringify(rows)} is not in ${JSON.stringify((await text()).slice(0, 600))}`);
      await sleep(600);
      await shot(id);
      for (const action of target.real ? [...form.actions ?? []].reverse() : []) {  // each press, with the real app: off, and on again
        const press = page.getByRole('button', { name: action.label, exact: true }).first();
        if (!(await waitFor(() => press.isVisible().catch(() => false), 8000))) { wrong.push(`${id}: no ${action.label}`); continue; }
        await press.click();
        await sleep(1200);
        await shot(`${id}-${action.id}`);
      }
      // its settings: each switch on every one of its pages pressed, and pressed back
      for (const group of (target.real || target.writes) && form.commit ? form.groups : []) {
        await links.filter({ hasText: new RegExp(`^${group.label}(?: settings)?$`) }).last().click();
        const switches = settings.getByRole('switch');
        await stands([group.fields[0].label]);
        for (let at = 0; at < await switches.count(); at += 1) {
          const toggle = switches.nth(at), was = await toggle.getAttribute('aria-checked'), other = String(was !== 'true');
          if (await toggle.isDisabled()) continue;
          for (const on of [other, was]) {
            await toggle.click();
            if (!(await waitFor(async () => (await toggle.getAttribute('aria-checked')) === on && await toggle.isEnabled(), 8000))) wrong.push(`${id}: switch ${at + 1} of ${group.label} is not ${on}`);
            if (!at) { await sleep(600); await shot(`${id}-${group.id}-${on}`); }
          }
        }
      }
      if (kept) { await page.keyboard.press('Escape'); await settings.waitFor({ state: 'detached' }); continue; }
      await button.click();
      await waitFor(async () => !(await view.count()), 3000);
    }
  } catch (error) {
    wrong.push(`stopped: ${error.message}`);
    await shot('stopped').catch(() => null);
  }
  await page.close();  // the next app's chat opens in the page that is there
  found[target.app] = wrong;
}
await browser.kill(); // never closed: closing one can hang for minutes (test_browser.mjs)
writeFileSync(plan.out, JSON.stringify(found, null, 1));
console.log(JSON.stringify(found, null, 1));
process.exit(0);
