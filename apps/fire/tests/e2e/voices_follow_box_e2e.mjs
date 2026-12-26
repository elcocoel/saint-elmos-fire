import { launchBrowser } from '../../../../tools/test-browser.mjs';
// The voice chip follows the box, on a fresh install (test_voices_follow_box.py
// starts the engine): Fish installed with no voice, VoxCPM2 still downloading, Kitten (the light voice) here.
// For each, the chip's popover lists no voice row and none of another engine's voices; one line says the box's reason and
// names the voice speaking meanwhile; the chip names that voice. On Kitten's own box: Kitten's voices and no line.
// VOICES_SHOTS=<folder>: a capture of each state (the popover open, at 1×).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const base = process.argv[2];
const shots = process.env.VOICES_SHOTS;
const theme = process.env.VOICES_THEME || 'pitch';
const mode = process.env.VOICES_MODE || 'dark';
const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--js-flags=--max-old-space-size=512'] });
let checks = 0;
const check = (ok, message) => { assert.ok(ok, message); checks++; console.log(`ok ${checks} - ${message}`); };
const errors = [];

async function chipOn(pipeline) {
  // The box, theme and mode are Fire's own settings, the same on every device (engine/fire_engine/fire_settings.py): a
  // page takes the engine's, so this browser's are set there too.
  await fetch(`${base}/api/settings/shared`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ values: { 'switchboard:speech-pipeline': pipeline, 'constellation.appearance.themeId': theme,
      'constellation.appearance.mode': mode } }) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addInitScript(([pipe, themeId, themeMode]) => {
    localStorage.setItem('fire.home', 'fx');
    localStorage.setItem('switchboard:speech-pipeline', pipe);
    localStorage.setItem('constellation.appearance.themeId', themeId);
    localStorage.setItem('constellation.appearance.mode', themeMode);
  }, [pipeline, theme, mode]);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${pipeline}: ${e.message}`));
  await page.goto(base);
  await page.locator('.fm-rail [data-home="fx"]').click({ timeout: 30000 });
  await page.locator('[data-session-id="fx~fixture-history"]').first().click({ timeout: 30000 });
  const chip = page.locator('.fm-voice-chip');
  await chip.waitFor({ timeout: 30000 });
  await chip.click();
  const pop = page.locator('.fm-popover--voice');
  await pop.waitFor();
  await page.waitForTimeout(250);
  const seen = await page.evaluate(() => {
    const pop = document.querySelector('.fm-popover--voice');
    const rows = [...pop.querySelectorAll('.fm-voice-list .fm-voice-pick')].map((el) => el.textContent.trim());
    const line = pop.querySelector('.fm-voice-waiting');
    const box = line?.getBoundingClientRect();
    return {
      rows,
      line: line ? line.textContent.trim() : null,
      role: line?.getAttribute('role') ?? null,
      lineVisible: !!box && box.width > 0 && box.height > 0,
      chip: document.querySelector('.fm-voice-chip .fm-picker-trigger-label')?.textContent.trim() ?? null,
      accented: [...pop.querySelectorAll('.fm-overlay-label')].some((el) => el.textContent.trim() === 'Spoken with an accent'),
    };
  });
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/${pipeline}-${theme}-${mode}.png` });
    const panel = await pop.boundingBox();
    if (panel) {
      await page.screenshot({ path: `${shots}/${pipeline}-${theme}-${mode}-popover.png`,
        clip: { x: Math.max(0, panel.x - 24), y: Math.max(0, panel.y - 24), width: panel.width + 48, height: panel.height + 90 } });
    }
  }
  await context.close();
  return seen;
}

try {
  const fish = await chipOn('fish_unified_pvad');
  check(fish.rows.length === 0, `Fish with no voice: no voice row, none of another engine's (${fish.rows.length}: ${fish.rows.slice(0, 4).join(', ')})`);
  check(fish.lineVisible && fish.role === 'status', 'Fish with no voice: the line is there, a status');
  check(/^Fish Audio Drama 3 has no voice yet/.test(fish.line || ''), `Fish's own reason: ${fish.line}`);
  check(/ · Meanwhile: Ada .*\(KittenTTS 2 mini\)$/.test(fish.line || ''), `the speaking voice and engine named: ${fish.line}`);
  check(/^Ada\b/.test(fish.chip ?? ''), `the chip names the voice speaking: ${fish.chip}`);

  const vox = await chipOn('voxcpm2_unified_pvad');
  check(vox.rows.length === 0, `VoxCPM2 downloading: no voice row (${vox.rows.length})`);
  check(/^VoxCPM2 · downloading 912 of 2280 MB \(40%\) · Meanwhile: Ada .*\(KittenTTS 2 mini\)$/.test(vox.line || ''),
    `VoxCPM2's download and the speaking voice: ${vox.line}`);
  check(/^Ada\b/.test(vox.chip ?? ''), `the chip names the voice speaking: ${vox.chip}`);

  const kitten = await chipOn('kitten_unified_pvad');
  check(kitten.line === null, 'Kitten\'s own box speaks: no line');
  check(kitten.rows.length > 0 && kitten.rows.some((row) => row.includes('Ada')), `Kitten's voices listed (${kitten.rows.length})`);
  check(errors.length === 0, `no page error: ${errors.join(' | ')}`);
  console.log(`voices follow the box: ${checks} checks passed`);
} finally {
  await browser.close();
}
