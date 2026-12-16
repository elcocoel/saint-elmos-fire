import { launchBrowserServer } from '../../../../tools/test-browser.mjs';
// The composer block: what must hold at every width. No pixel archive: the
// checks are behaviour, so a change that keeps them is free. Toy app, no voice, no tokens.
//  - nothing in the control row overlaps, and the text stays readable;
//  - beside the voice controls it collapses Full -> Trimmed -> Compact -> Folded as the width shrinks, every chip at
//    once, never mixed;
//  - the folded meter ends left of Send;
//  - STOP never covers the text.
// With more arguments, chats of a live Orca (Fire's live connection on, test_composer_block.py's live engine): the same
// descent and fold run on the first chat's live composer, with long labels like a Claude chat's; then, with an
// attachment staged, the pane switches to the second chat, back, and to a third the page never opened: each time one
// composer, the live one, with its rung, its voice chip and its +, and the staged attachment still on its own chat.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.argv[2];
const [liveChat, otherChat, newChat] = process.argv.slice(3);
const server = await launchBrowserServer(chromium, { headless: true, args: ['--mute-audio', '--js-flags=--max-old-space-size=512'] });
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

// What the row looks like right now: overlaps, readability, the rung and whether its chips are mixed, the meter and Send,
// and whether text runs under STOP.
const audit = () => page.evaluate(() => {
  const dock = document.querySelector('.se-control-dock');
  const form = dock.querySelector('.se-text-composer-widget');
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const intersects = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5;
  const issues = [];
  const items = ['.fm-permission-trigger', '.fm-context-wheel', '.fm-model-trigger', '.fm-voice-chip', '.se-composer-send', '.se-composer-turn-stop', '.fm-composer-tab']
    .map(selector => [selector, form.querySelector(selector)]).filter(([, el]) => visible(el));
  for (let i = 0; i < items.length; i++) {
    const [name, el] = items[i];
    for (const [other, node] of items.slice(i + 1)) if (intersects(el.getBoundingClientRect(), node.getBoundingClientRect())) issues.push(`${name} overlaps ${other}`);
  }
  const text = form.querySelector('.se-composer-textarea'), tr = text.getBoundingClientRect(), style = getComputedStyle(text);
  if (tr.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) < parseFloat(style.lineHeight) - .5) issues.push('less than one readable text line');
  const level = Number(dock.dataset.fmSqueeze), folded = dock.dataset.fmFolded === 'true';
  if (![0, 1, 2, 3].includes(level) || folded !== (level === 3)) issues.push('not exactly Full, Trimmed, Compact or Folded');
  if (!folded) {
    const words = [form.querySelector('.fm-permission-trigger .fm-picker-trigger-label'), form.querySelector('.fm-voice-chip-code'),
      form.querySelector('.fm-model-label-full'), form.querySelector('.fm-model-trigger small')];
    const short = form.querySelector('.fm-model-label-short');
    if (level <= 1 && (!words.every(visible) || visible(short))) issues.push('Full is mixed with Compact');
    if (level === 2 && (words.some(visible) || !visible(short))) issues.push('Compact is mixed with Full');
  }
  const tab = form.querySelector('.fm-composer-tab'), send = form.querySelector('.se-composer-send');
  if (visible(tab) && visible(send) && tab.getBoundingClientRect().right > send.getBoundingClientRect().left + .01) issues.push('the folded meter runs under Send');
  const stop = form.querySelector('.se-composer-turn-stop');
  if (!folded && visible(stop)) {
    const gap = parseFloat(getComputedStyle(form.querySelector('.se-composer-control-row')).columnGap) || 0;
    if (tr.right - parseFloat(style.paddingRight) > stop.getBoundingClientRect().left - gap + .5) issues.push('text runs under STOP');
  }
  const voice = dock.querySelector('.se-voice-controls-widget');
  const stacked = visible(voice) && voice.getBoundingClientRect().top >= form.getBoundingClientRect().bottom - .5;
  return { issues, level, folded, stacked };
});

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

    check(errors.length === 0, `no page errors: ${errors.join('; ')}`);
    console.log(`composer-block: ${checks} checks passed`);
  }
} finally {
  await context.close();
  await server.kill();
}
