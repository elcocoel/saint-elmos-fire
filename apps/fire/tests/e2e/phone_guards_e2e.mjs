// Run against a scratch Fire with Orca connected and its Mobile button on.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base] = process.argv.slice(2);
assert.ok(base, 'Provide the scratch Fire URL.');

async function act(action, args = {}) {
  const response = await fetch(`${base}/api/surface`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ operation: 'invoke', action, arguments: args }),
  });
  return response.json();
}

async function find(selector, label) {
  const reply = await act('controls.find', { selector });
  assert.ok(reply.ok, JSON.stringify(reply));
  const controls = reply.result.controls.filter(control => label === undefined || control.label === label);
  assert.equal(controls.length, 1, `${selector} ${label ?? ''}: ${JSON.stringify(reply.result.controls)}`);
  return controls[0];
}

async function refused(page, selector, { label, action = 'activate', ...args } = {}) {
  await page.locator(selector).first().waitFor();
  const control = await find(selector, label);
  assert.equal(control.humanOnly, true, selector);
  const reply = await act(`controls.${action}`, { handle: control.handle, ...args });
  assert.equal(reply.code, 'control_human_only', `${selector}: ${JSON.stringify(reply)}`);
}

const browser = await launchBrowser(chromium);
async function checkWindow(page, trigger, name) {
  let pairs = 0;
  let closes = 0;
  // All device reads agree with the pairing receipt, without opening a network listener.
  const devices = [{ id: 'scratch', name: 'Scratch Phone' }];
  await page.route('**/api/phone', route => route.fulfill({ json: { available: true, on: pairs > 0, devices: pairs ? devices : [] } }));
  await page.route('**/api/phone/pair', async route => {
    pairs++;
    await route.fulfill({ json: { ok: true, svg: '<svg/>', expires_at: Date.now() / 1000 + 300,
      devices } });
  });
  await page.route('**/api/phone/close', async route => {
    closes++;
    await route.fulfill({ json: { ok: true } });
  });
  await refused(page, trigger);
  assert.equal(pairs, 0, name);
  await page.locator(trigger).click();
  const dialog = page.locator('.fm-phone-window');
  await dialog.locator('.fm-phone-qr[data-ready="true"]').waitFor();
  assert.equal(pairs, 1, name);
  // The mocked pairing route does not emit the engine's phone-view change.
  await page.evaluate(() => window.dispatchEvent(new Event('fire:phone-changed')));
  await refused(page, '.fm-phone-window .fm-close');
  await refused(page, '.fm-phone-window .fm-phone-device button', { label: 'Remove' });
  assert.equal((await act('controls.dismiss')).code, 'control_human_only');
  assert.equal(closes, 0, name);
  const closed = page.waitForResponse('**/api/phone/close');
  await page.keyboard.press('Escape');
  await closed;
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(closes, 1, name);
  await page.unroute('**/api/phone');
  await page.unroute('**/api/phone/pair');
  await page.unroute('**/api/phone/close');
  console.log(`ok ${name} and portaled controls`);
}

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(base);
  const rail = 'button.fm-icon[data-phone-trigger]';
  await checkWindow(page, rail, 'rail');
  await page.keyboard.press('Meta+,');
  const navigation = page.getByRole('navigation', { name: 'Fire sections', exact: true });
  await navigation.getByRole('button', { name: 'Network & devices', exact: true }).waitFor();
  const phone = await find('.fm-settings-root nav[aria-label="Fire sections"] button', 'Network & devices');
  assert.equal(phone.humanOnly, undefined);
  assert.ok((await act('controls.activate', { handle: phone.handle })).ok);
  await page.getByRole('heading', { level: 2, name: 'Phone', exact: true }).waitFor();

  // The shipped phone door picks its own address, relay and name: the page offers none of those.
  for (const selector of ['#fm-phone-machine-name', '[aria-labelledby="fm-phone-route"]', '#fm-phone-address-choice',
    'button[aria-label="Refresh network interfaces"]', '[aria-labelledby="fm-show-mobile"]']) {
    assert.equal(await page.locator(selector).count(), 0, selector);
  }
  await checkWindow(page, '[data-setting="pair-phone"] button', 'Phone settings');
  await page.close();

  const fallback = await browser.newPage();
  await fallback.route('**/api/homes', route => route.fulfill({ json: { homes: [], setup: null } }));
  await fallback.goto(base);
  await fallback.getByRole('button', { name: 'Appearance', exact: true }).click();
  await checkWindow(fallback, '.fm-phone-row[data-phone-trigger]', 'Appearance menu');
} finally {
  await browser.close();
}
