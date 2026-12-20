// The desktop panels in the built Fire, with the fixture home's real chat and settings.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const base = process.argv[2];
const shots = process.env.FIRE_PANEL_SHOTS;
const results = [];
const browser = await launchBrowser(process.argv[3] === 'webkit' ? webkit : chromium, { headless: true });
const near = (a, b, label) => assert.ok(Math.abs(a - b) <= 1, label + ' ' + a + ' expected ' + b);
const clamp = (n, extent) => Math.max(8, Math.min(n, extent - 8));
const same = (actual, expected) => {
  for (const k of Object.keys(expected)) near(actual[k], expected[k], k);
};

async function check(viewport) {
  const { width, height } = viewport;
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('fire.home', 'fx'));
  await page.goto(base);
  await page.locator('.fm-rail [data-home="fx"]').click();
  await page.locator('[data-session-id="fx~fixture-history"]').first().click();
  await page.locator('.fm-voice-chip').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  const capture = async (name, panel) => {
    await panel.waitFor();
    await settle();
    const box = await panel.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
      name + ' outside ' + JSON.stringify(box));
    const layers = await panel.evaluate(el => {
      const rect = el.getBoundingClientRect();
      let layer = el;
      while (layer.parentElement !== document.body) layer = layer.parentElement;
      const style = getComputedStyle(layer);
      const above = Number(style.zIndex) > Number(style.getPropertyValue('--layer-line'));
      const hits = [0.05, 0.25, 0.5, 0.75, 0.95].every(x => [0.05, 0.5, 0.95].every(y =>
        el.contains(document.elementFromPoint(rect.x + rect.width * x, rect.y + rect.height * y))));
      return { above, hits, z: style.zIndex, layer: layer.className };
    });
    console.log(width, name, box, layers);
    assert.ok(layers.above && layers.hits, name + ' behind a pane or line');
    if (shots) await page.screenshot({ path: shots + '/' + width + '-' + name + '.png' });
    const row = { viewport, name, box, layers };
    results.push(row);
    return row;
  };
  for (const [name, button, selector, choice] of [
    ['appearance', '[data-appearance-trigger]', '.fm-appearance', '[data-mode-choice]'],
    ['model', '.fm-model-trigger', '.fm-popover--model', '.fm-model-item'],
    ['access', '.fm-permission-trigger', '.fm-popover--menu', '.fm-menu-radio'],
    ['voice', '.fm-voice-chip', '.fm-popover--voice', '.fm-voice-pick'],
  ]) {
    const trigger = page.locator(button).first();
    const panel = page.locator(selector);
    await trigger.click();
    await panel.waitFor();
    const option = panel.locator(choice + '[aria-checked="false"]').first();
    // A clean checkout can have no downloaded voices.
    if (name !== 'voice' || shots) await option.waitFor();
    await settle();
    const row = await capture(name, panel);
    const position = async () => {
      const b = await trigger.boundingBox();
      const p = await panel.boundingBox();
      if (name === 'appearance') {
        near(p.x, b.x + b.width + 4, name);
        near(p.y, clamp(b.y + (b.height - p.height) / 2, height - p.height), name);
      } else {
        near(p.x, clamp(b.x + (b.width - p.width) / 2, width - p.width), name);
        near(p.y + p.height, b.y - 4, name);
      }
      return b;
    };
    row.button = await position();
    if (await option.count()) {
      await option.click();
      await settle();
      await position();
      same(await panel.boundingBox(), { width: row.box.width, height: row.box.height });
    }
    if (name === 'voice') {
      const language = panel.locator('.fm-voice-language-trigger');
      await language.click();
      await settle();
      same(await panel.boundingBox(), { width: row.box.width, height: row.box.height });
      await language.click();
    }
    for (const close of [() => trigger.click(), () => page.keyboard.press('Escape'),
      () => panel.locator('.fm-close').first().click(), () => page.mouse.click(1, 1)]) {
      if (!await panel.isVisible()) await trigger.click();
      await panel.waitFor();
      await close();
      await panel.waitFor({ state: 'hidden' });
    }
  }
  async function drag(handle, dx, dy) {
    const r = await handle.boundingBox();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
    await settle();
  }
  for (const [name, button] of [
    ['handoff', '.fm-handoff-trigger[aria-label="Hand Off to Another Agent"]'],
    ['voice-settings', '.se-voice-settings-trigger'], ['setup', '[data-setup-trigger]'],
    ['settings', '.fm-rail [data-command="app.settings"]'],
  ]) {
    const trigger = page.locator(button).first();
    const panel = page.locator('.fm-desktop-window');
    const title = panel.locator('.se-interactive-surface__move');
    const target = name === 'voice-settings' || name === 'handoff' ? await page.locator('[data-tab-group-id][data-focused]').boundingBox()
      : { x: 0, y: 0, width, height };
    await trigger.click();
    const ready = name === 'setup' ? panel.locator('.fr-quad, [data-download-model]').first()
      : name === 'handoff' ? panel.getByRole('button', { name: /^Configure / }) : panel;
    await ready.waitFor({ timeout: 15000 });
    const row = await capture(name, panel);
    const home = row.box;
    if (name === 'handoff') {
      const gap = await panel.evaluate(el => {
        const fields = el.querySelector('.fm-handoff-body');
        return fields.getBoundingClientRect().bottom - fields.lastElementChild.getBoundingClientRect().bottom;
      });
      near(gap, 0, 'handoff fields fill the opening window');
    }
    near(home.x, Math.max(16, Math.min(width - home.width - 16, target.x + (target.width - home.width) / 2)), name);
    near(home.y, Math.max(16, Math.min(height - home.height - 16, target.y + (target.height - home.height) / 2)), name);
    await page.mouse.click(1, 1);
    await settle();
    assert.ok(await panel.isVisible(), 'outside closed ' + name);
    await drag(panel.locator('.se-interactive-surface__resize--south-east'), -52, -42);
    const smaller = await panel.boundingBox();
    assert.ok(smaller.width < home.width && smaller.height < home.height, 'resize ' + name);
    if (name === 'handoff') {
      await ready.click();
      await panel.getByRole('radio', { name: 'Fixture large' }).click();
      await settle();
      same(await panel.boundingBox(), smaller);
      const start = await panel.getByRole('button', { name: 'Start new session' }).boundingBox();
      assert.ok(start.y + start.height <= smaller.y + smaller.height, 'handoff actions outside the window');
    }
    await drag(title, 24, 18);
    const moved = await panel.boundingBox();
    assert.ok(moved.x > smaller.x && moved.y > smaller.y, 'move ' + name);
    await panel.locator('.se-floating-surface__header button[aria-label*="Close"]').first().click();
    await panel.waitFor({ state: 'hidden' });
    await trigger.click();
    await ready.waitFor({ timeout: 15000 });
    await settle();
    row.reopened = await panel.boundingBox();
    same(row.reopened, moved);
    await title.dblclick();
    await settle();
    row.reset = await panel.boundingBox();
    same(row.reset, home);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  if (shots) await mkdir(shots, { recursive: true });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 740, height: 640 }]) await check(viewport);
  if (shots) await writeFile(shots + '/measurements.json', JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
