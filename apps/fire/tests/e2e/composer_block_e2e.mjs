import { launchBrowserServer } from '../../../../tools/test-browser.mjs';
// The composer block: what must hold at every width. No pixel archive: the
// checks are behaviour, so a change that keeps them is free. Toy app, no voice, no tokens.
//  - nothing in the control row overlaps, and the text stays readable;
//  - beside the voice controls it collapses Full -> Trimmed -> Compact -> Folded as the width shrinks, every chip at
//    once, never mixed;
//  - the folded meter ends left of Send;
//  - STOP never covers the text;
//  - a refused choice is said on the line above the message box, and the control row stays as it was.
// With more arguments, chats of a live Orca (Fire's live connection on, test_composer_block.py's live engine): the same
// descent and fold run on the first chat's live composer, with long labels like a Claude chat's; then, with an
// attachment staged, the pane switches to the second chat, back, and to a third the page never opened: each time one
// composer, the live one, with its rung, its voice chip and its +, and the staged attachment still on its own chat.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { audit as auditOf } from './composer_row.mjs';

const base = process.argv[2];
const [liveChat, otherChat, newChat] = process.argv.slice(3);
const server = await launchBrowserServer(chromium, { headless: true, args: ['--disable-audio-output', '--disable-audio-output', '--js-flags=--max-old-space-size=512'] });
const browser = await chromium.connect(server.wsEndpoint());
let checks = 0;
const check = (ok, message) => { assert.ok(ok, message); checks++; };
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
await context.addInitScript(() => {
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = '*,*::before,*::after { transition: none !important; animation: none !important; }';
    document.head.append(style);
  });
});
await context.addInitScript(liveChat => localStorage.setItem('fire.home', liveChat ? 'orca' : 'fx'), liveChat);
const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));

const audit = () => auditOf(page);

try {
  if (liveChat) {
    // A full row: Full access, a long model name, the wheel, an effort and a voice, all on a live Orca chat.
    await page.route(/\/api\/chats\/[^/]+\/options$/, async route => {
      const response = await route.fetch(), options = await response.json();
      options.models = (options.models.length ? options.models : [{ id: options.model }]).map((model, i) => ({ ...model, label: i ? 'Claude Sonnet 5' : 'Claude Opus 5' }));
      options.model ||= options.models[0].id;
      options.effort = 'high';
      options.context = { usedTokens: 40000, windowTokens: 200000, percentage: 20 };
      if (options.permission?.choices) options.permission.choices = options.permission.choices.map(choice => ({ ...choice, label: choice.value === options.permission.value ? 'Full access' : choice.label }));
      await route.fulfill({ response, json: options });
    });
    await page.goto(base);
    const row = page.locator(`[data-session-id="${liveChat}"]`).first();
    await row.waitFor({ state: 'attached', timeout: 30000 });
    await row.evaluate(el => el.click());
    await page.locator('.fm-model-trigger').waitFor();
    // The live journal arrives after the first paint and brings the live composer in (LiveComposer).
    await page.waitForTimeout(2000);
  } else {
    await page.goto(base);
    await page.locator('.fm-rail [data-home="fx"]').click({ timeout: 30000 });
    await page.locator('[data-session-id="fx~fixture-history"]').first().click({ timeout: 30000 });
    await page.locator('.fm-model-trigger').waitFor();
  }
  if (await page.getByRole('button', { name: 'Hide panel', exact: true }).count()) await page.getByRole('button', { name: 'Hide panel', exact: true }).click();

  // The descent: every width is clean, and while the voice controls sit beside the card the rung only steps down as the
  // window narrows (once they stack under it, the card has the width again and may step back up: ledger 3).
  const rungs = new Set();
  let previous = 0;
  for (let width = 1440; width >= 360; width -= 40) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(60);
    const a = await audit();
    check(a.issues.length === 0, `${width}px: ${a.issues.join('; ')}`);
    if (!a.stacked) check(a.level >= previous, `${width}px: the rung went back up (${previous} -> ${a.level})`);
    previous = a.stacked ? 0 : a.level; rungs.add(a.level);
  }
  check((rungs.has(0) || rungs.has(1)) && rungs.has(2) && rungs.has(3),
    `the descent took the labeled controls through Compact to Folded (${[...rungs]})`);

  // Folded by hand at full width: the meter still ends left of Send.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(60);
  const handle = page.locator('.se-control-dock-resize-handle');
  await handle.focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  const foldedByHand = await audit();
  check(foldedByHand.folded && foldedByHand.issues.length === 0, `folded at 1440px: ${foldedByHand.issues.join('; ')}`);
  await page.locator('.fm-composer-tab').click();
  if (liveChat) {
    // One composer in the pane after every chat switch, and it is the one the ladder, the voice chip and the + are on.
    const pane = () => page.evaluate(() => {
      const docks = [...document.querySelectorAll('.se-control-dock')].filter(dock => dock.getClientRects().length);
      const dock = docks[0];
      return { docks: docks.length, rung: dock?.dataset.fmSqueeze ?? null, voice: !!dock?.querySelector('.fm-voice-chip'),
        plus: !!dock?.querySelector('.fm-attach-plus-host button'), staged: !!dock?.querySelector('.fm-attach-strip-host .fm-attach-strip') };
    });
    const open = async (chat) => {
      const row = page.locator(`[data-session-id="${chat}"]`).first();
      await row.waitFor({ state: 'attached', timeout: 30000 });
      await row.evaluate(el => el.click());
      await page.waitForTimeout(2000);
    };
    const one = async (label, staged) => {
      const p = await pane();
      check(p.docks === 1, `${label}: ${p.docks} composers in the pane`);
      check(['0', '1', '2', '3'].includes(p.rung), `${label}: the composer has no rung`);
      check(p.voice && p.plus, `${label}: the voice chip (${p.voice}) and the + (${p.plus}) are not on the composer`);
      if (staged !== undefined) check(p.staged === staged, `${label}: the staged attachment is ${p.staged ? 'shown' : 'missing'}`);
      for (const width of [1440, 900, 640, 480]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.waitForTimeout(60);
        const a = await audit();
        check(a.issues.length === 0, `${label}, ${width}px: ${a.issues.join('; ')}`);
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
    };
    await page.locator('.fm-attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('a staged file') });
    await page.locator('.fm-attach-strip-host .fm-attach-strip').waitFor({ timeout: 15000 });
    await one('first chat, an attachment staged', true);
    if (otherChat) { await open(otherChat); await one('switched to another chat', false); }
    if (otherChat) { await open(liveChat); await one('switched back', true); }
    if (newChat) { await open(newChat); await one('a chat the page never opened', false); }
    check(errors.length === 0, `no page errors: ${errors.join('; ')}`);
    console.log(`composer-block (live Orca): ${checks} checks passed`);
  } else {
    // A choice the app refuses: its words are on the line above the message box, and nothing in the box changes.
    const box = () => page.evaluate(() => {
      const form = document.querySelector('.se-text-composer-widget'), row = form.querySelector('.se-composer-control-row');
      return JSON.stringify({ words: form.innerText, places: [...row.querySelectorAll('*')].map(el => el.getBoundingClientRect()).map(r => [r.x, r.width, r.height]) });
    });
    const refused = 'The app says no';
    await page.route('**/api/commands', route => route.request().postData()?.includes('chats.setOption')
      ? route.fulfill({ status: 409, json: { ok: false, message: refused } }) : route.continue());
    const before = await box();
    await page.locator('.fm-permission-trigger').click();
    await page.locator('.fm-popover').getByText('Auto', { exact: true }).click();
    const said = page.locator('.fm-attention-line', { hasText: refused });
    await said.waitFor({ timeout: 10000 });
    check(await said.evaluate(el => !el.closest('.se-control-dock')), 'the refusal is above the message box');
    check(await box() === before, 'a refused choice leaves the message box as it was');
    await page.unroute('**/api/commands');
    await said.getByRole('button', { name: 'Close' }).click();
    await said.waitFor({ state: 'detached' });
    if (await page.locator('.fm-permission-trigger[aria-expanded="true"]').count()) await page.keyboard.press('Escape');
    await page.mouse.move(0, 0);

    // A working turn: STOP is there, and long text never runs under it.
    await page.locator('.se-composer-textarea').fill('ask me');
    await page.locator('.se-composer-send').click();
    const stop = page.locator('.se-composer-turn-stop'); await stop.waitFor();
    await page.locator('.se-composer-textarea').fill('Long text keeps clear of STOP on every line. '.repeat(8));
    for (const width of [1440, 1024, 768, 600]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(60);
      const a = await audit();
      check(a.issues.length === 0, `${width}px with STOP: ${a.issues.join('; ')}`);
    }
    await page.locator('.se-composer-textarea').fill('');
    await stop.click();

    // A file's tile sits over the card's top edge, clear of the words; and at the same place in a browser without anchor
    // positioning (WebKit before 26, macOS 15's first), played here by taking anchors away from this one.
    const tile = async (label) => {
      await page.locator('.fm-attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('a staged file') });
      await page.locator('.fm-attach-strip .fm-chip-thumb').first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(300);
      const place = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const card = box('.se-text-composer-widget'), thumb = box('.fm-attach-strip .fm-chip-thumb'), words = box('.se-composer-textarea');
        return { left: thumb.left - card.left, middle: thumb.top + thumb.height / 2 - card.top, clear: words.top - thumb.bottom };
      });
      check(place.clear >= 0, `${label}: the tile lies ${-place.clear}px over the words`);
      return place;
    };
    await page.setViewportSize({ width: 1440, height: 1000 });
    const anchored = await tile('with anchors');
    await page.locator('.fm-attach-strip button').last().click();
    await page.locator('.fm-attach-strip').waitFor({ state: 'detached' });
    await page.evaluate(() => {
      const supports = CSS.supports.bind(CSS);
      CSS.supports = (...query) => !query.join(':').includes('anchor') && supports(...query);
      const style = document.createElement('style');
      style.textContent = '.se-text-composer-widget { anchor-name: none !important; }';
      document.head.append(style);
    });
    const placed = await tile('without anchors');
    for (const side of ['left', 'middle']) check(Math.abs(anchored[side] - placed[side]) < 1, `without anchors the tile's ${side} is ${placed[side]}, not ${anchored[side]}`);
    await page.locator('.fm-attach-strip button').last().click();
    await page.locator('.fm-attach-strip').waitFor({ state: 'detached' });

    // With motion on, the fold's glide lets go of the card when it ends: WebKit on macOS 15.4 keeps drawing a card with a
    // finished, held animation as it stood in the glide (its lower row cut off) until something else is laid out.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    const glides = () => page.evaluate(() => document.querySelector('.se-text-composer-widget').getAnimations()
      .filter(animation => animation instanceof Animation && animation.effect.getKeyframes().some(frame => '--fm-glide' in frame)).length);
    await handle.focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(600);
    await page.locator('.fm-composer-tab').click();
    check(await glides() === 1, 'unfolding glides');
    await page.waitForFunction(() => !('fmGlide' in document.querySelector('.se-text-composer-widget').dataset));
    check(await glides() === 0, 'the glide is over and nothing of it stays on the card');
    const unfolded = await audit();
    check(!unfolded.folded && unfolded.issues.length === 0, `unfolded: ${unfolded.issues.join('; ')}`);

    check(errors.length === 0, `no page errors: ${errors.join('; ')}`);
    console.log(`composer-block: ${checks} checks passed`);
  }
} finally {
  await context.close();
  await server.kill();
}
