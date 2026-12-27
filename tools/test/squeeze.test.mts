// The squeezed-text detector (tools/squeeze.mjs) on the case it was made for, the memory note inside "Better" in Voice
// settings, and on one small layout for each other kind of squeeze; each beside a repaired one it must leave alone.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
// @ts-expect-error plain .mjs module
import { launchBrowser } from '../test-browser.mjs';
// @ts-expect-error plain .mjs module
import { findSqueezes, LONG, NUMBERS, stretch, unstretch } from '../squeeze.mjs';

type Find = { kind: string; text: string; at: string; chars: number; lines: number };
const NOTE = 'Chatterbox uses 5-6 GB of memory while it speaks. This Mac has 8 GB in all.';
const STYLE = `<style>
  body { margin: 0; font: 13px/17px sans-serif } p, h2 { margin: 0 }
  .panel { width: 460px } .pair { display: grid; grid-template-columns: 1.3fr 1fr 1fr; gap: 4px }
  .choice { display: flex; min-width: 0; align-items: center } .pick { display: grid; flex: 1; min-width: 0; padding: 4px 8px; border: 0; font: inherit; text-align: left }
  .load { flex: none } .wide { grid-column: 1 / -1; overflow-wrap: anywhere }
</style>`;
const row = (inside: string, under: string) => `${STYLE}<div class="panel"><div class="pair"><span>Quality</span>
  <div class="choice"><button class="pick"><span>Light</span></button><button class="load">Download</button></div>
  <div class="choice"><button class="pick"><span>Better</span>${inside}</button><button class="load">Download</button></div>${under}</div></div>`;
const KNOWN = row(`<span class="note">${NOTE}</span>`, '');
const REPAIRED = row('', `<p class="wide note">${NOTE}</p>`);

let browser: any, page: any;
before(async () => { browser = await launchBrowser(chromium, { args: ['--disable-audio-output'] }); page = await browser.newPage({ viewport: { width: 700, height: 500 } }); });
after(() => browser.close());

const look = async (html: string): Promise<Find[]> => { await page.setContent(html); return page.evaluate(findSqueezes, NUMBERS); };
const under = async (html: string, mode: string): Promise<Find[]> => {
  await page.setContent(html);
  await page.evaluate(stretch, { mode, long: LONG });
  return page.evaluate(findSqueezes, NUMBERS);
};
const kinds = (finds: Find[]) => [...new Set(finds.map((f) => f.kind))];

test('the note inside "Better" is squeezed; the same note on a line of its own is not', async () => {
  const known = await look(KNOWN);
  assert.equal(known[0]?.kind, 'squeezed', JSON.stringify(known));
  assert.ok(known.every((f) => f.text === NOTE), JSON.stringify(known));
  assert.ok(known[0].chars < NUMBERS.narrow && known[0].lines >= 6, JSON.stringify(known[0]));
  assert.match(known[0].at, /\.note$/);
  assert.deepEqual(await look(REPAIRED), []);
});

test('the repaired row holds with longer text, and the page gets its own words back', async () => {
  for (const mode of ['twice', 'word', 'real']) {
    assert.deepEqual(await under(REPAIRED, mode), [], mode);
    assert.notEqual(await page.locator('.note').textContent(), NOTE);
    await page.evaluate(unstretch);
    assert.equal(await page.locator('.note').textContent(), NOTE);
  }
});

test('a row that is right only while its line is short is found by the longer text', async () => {
  const html = `${STYLE}<div style="display: flex; width: 300px"><span style="flex: 1; min-width: 0">Open in</span><span class="value" style="flex: none; white-space: nowrap">Finder and one more</span></div>`;
  assert.deepEqual(await look(html), []);
  assert.ok((await under(html, 'real')).some((f) => f.text === 'Open in'), 'its name has no room left');
});

test('Fire\u2019s own whole sentence gets no long word or path; what is data does', async () => {
  await page.setContent(`${STYLE}<p class="own">Speak when you are ready</p><p class="data">Reading the workspace now</p>`);
  for (const mode of ['word', 'real']) {
    await page.evaluate(stretch, { mode, long: LONG, fixed: ['Speak when you are ready'] });
    assert.equal(await page.locator('.own').textContent(), 'Speak when you are ready');
    assert.notEqual(await page.locator('.data').textContent(), 'Reading the workspace now');
    await page.evaluate(unstretch);
  }
});

for (const [kind, bad, good] of [
  ['broken-word', '<p style="width: 60px; overflow-wrap: anywhere">Transcription</p>', '<p style="width: 160px; overflow-wrap: anywhere">Transcription</p>'],
  ['cut', '<div style="height: 20px; overflow: hidden; width: 200px"><p>The download failed for want of space on this disk, free some and try again.</p></div>',
    '<div style="height: 20px; overflow: auto; width: 200px"><p>The download failed for want of space on this disk, free some and try again.</p></div>'],
  ['overflow', '<div style="width: 80px"><p style="white-space: nowrap">Sign in to connect this account</p></div>', '<div style="width: 80px"><p>Sign in now</p></div>'],
  ['overflow', '<div style="height: 24px; width: 90px; border-bottom: 1px solid"><p>Sign in to connect this account</p></div>', '<div style="min-height: 24px; width: 90px; border-bottom: 1px solid"><p>Sign in to connect this account</p></div>'],
  ['over-neighbour', '<div style="display: flex; width: 90px"><span style="width: 20px; white-space: nowrap">Standard</span><span>Download</span></div>',
    '<div style="display: flex; width: 190px; gap: 8px"><span>Standard</span><span>Download</span></div>'],
  ['nothing-left', '<p style="width: 24px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis">Detached head</p>',
    '<p style="width: 70px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis">Detached head</p>'],
  ['nothing-left', '<div style="display: flex; width: 120px"><span style="min-width: 0; overflow: hidden">Server</span><span style="flex: none; width: 120px">Reconnect now</span></div>',
    '<div style="display: flex; width: 220px"><span style="min-width: 0; overflow: hidden">Server</span><span style="flex: none; width: 120px">Reconnect now</span></div>'],
]) test(`${kind}: found, and the same text with room is not`, async () => {
  const found = kinds(await look(STYLE + bad));
  assert.ok(found.includes(kind), `found: ${found.join(', ') || 'nothing'}`);
  assert.deepEqual(await look(STYLE + good), []);
});

test('watched, a suite that shows a squeeze ends with 1, whatever it says itself; a clean one, and one not watched, do not', () => {
  const run = (html: string, mode = 'fail') => spawnSync('node', ['--input-type=module', '-e', `
    import { chromium } from 'playwright-core';
    import { launchTestBrowser } from './apps/fire/tests/e2e/test_browser.mjs';
    const browser = await launchTestBrowser(chromium, {});
    const page = await browser.newPage({ viewport: { width: 700, height: 500 } });
    await page.setContent(${JSON.stringify(html)});
    await page.waitForTimeout(1800);
    await browser.kill();
    process.exit(0);`], { encoding: 'utf8', env: { ...process.env, FIRE_SQUEEZE_WATCH: mode } });
  const bad = run(KNOWN);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /squeezed text[\s\S]*Chatterbox uses/);
  for (const good of [run(REPAIRED), run(KNOWN, '')]) assert.equal(good.status, 0, good.stdout + good.stderr);
});
