import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const browser = await launchTestBrowser(chromium, { headless: true });
let release;
const delayed = new Promise(resolve => { release = resolve; });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(process.argv[2]);
  // Once Fire is open, deferred assets must not leave Settings as empty category headings.
  await page.route('**/assets/*', async route => {
    await delayed;
    await route.continue();
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  await panel.getByRole('heading', { name: 'Daily use', level: 1, exact: true }).waitFor();
  await panel.getByRole('switch', { name: 'Deleting a workspace', exact: true }).waitFor({ timeout: 2000 });
  await panel.getByRole('switch', { name: 'Middle-click paste from selection', exact: true }).waitFor({ timeout: 2000 });
  await panel.getByRole('switch', { name: 'Auto save', exact: true }).waitFor({ timeout: 2000 });
  assert.ok(await panel.locator('.fm-settings-page-scroll .fr-row').count() > 10);
  release();
  const navigation = panel.getByRole('navigation', { name: 'Fire sections', exact: true });
  await navigation.getByRole('button', { name: 'Appearance', exact: true }).click();
  await panel.getByRole('spinbutton', { name: 'Text size', exact: true }).waitFor();
  await navigation.getByRole('button', { name: 'Privacy & permissions', exact: true }).click();
  await panel.getByRole('switch', { name: 'Search inside sessions', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Cold-open Settings keeps its real controls available while a section request is delayed.');
} finally {
  release();
  await browser.kill();
}
