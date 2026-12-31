import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Runs only against the no-Orca fixture engine started by test_handoff_model_voice.py.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.argv[2];
const source = 'fx~fixture-history';
const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--disable-gpu'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const call = async (path, body) => {
    const response = body === undefined
      ? await page.request.get(base + path)
      : await page.request.post(base + path, { headers: { Origin: base }, data: body });
    assert.equal(response.status(), 200, await response.text());
    return response.json();
  };
  const speech = '/speech?pipeline=parakeet_unified_pvad';
  await page.goto(base);
  await page.locator('.fm-rail [data-home="fx"]').click();
  await page.locator(`[data-session-id="${source}"]`).first().click();
  const start = await call(`/api/chats/${source}${speech}`, { scope: 'chat', voice: 'af_bella' });
  assert.equal(start.own.voice, 'af_bella');
  let destination;
  try {
    await page.getByRole('button', { name: 'Hand Off to Another Agent', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Hand Off to Another Agent' });
    const model = dialog.getByRole('button', { name: /^Model / });
    await model.click();
    const picker = page.getByRole('dialog', { name: 'Model', exact: true });
    await picker.getByRole('radio', { name: 'Fixture Large' }).click();
    if (!await picker.isVisible()) await model.click();
    await picker.getByRole('combobox', { name: 'Effort' }).selectOption('high');
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'detached' });
    const launched = page.waitForResponse(r => r.url().endsWith(`/api/chats/${source}/handoff`) && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Start new session', exact: true }).click();
    const response = await launched;
    assert.equal(response.status(), 200, await response.text());
    destination = (await response.json()).sessionId;
    assert.ok(destination.startsWith('fx~me-'));
    const options = await call(`/api/chats/${destination}/options`);
    assert.deepEqual([options.model, options.effort], ['fixture-large', 'high']);
    const voice = await call(`/api/chats/${destination}${speech}`);
    assert.deepEqual([voice.own, voice.engine, voice.pipeline], [start.own, start.engine, start.pipeline]);
    console.log(`Handed off into ${options.model} at ${options.effort} effort with ${voice.own.voice} on ${voice.pipeline}.`);
  } finally {
    if (destination) {
      const closed = await call(`/api/chats/${destination}/close`, { stop: true });
      assert.equal(closed.ok, true);
      console.log('Closed the new fixture chat.');
    }
    await call(`/api/chats/${source}${speech}`, { scope: 'chat', voice: null });
  }
} finally {
  await browser.close();
}
