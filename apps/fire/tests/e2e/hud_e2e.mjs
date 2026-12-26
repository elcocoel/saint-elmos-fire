import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Run against hud_engine.py on 8950. Only the native bridge and the chat provider are stand-ins.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { hudV1 } from './hud_v1_e2e.mjs';

const base = `http://127.0.0.1:${process.env.FIRE_HUD_E2E_PORT ?? '8950'}`;
const shots = process.argv[2] ?? '.gate/hud';
await fs.mkdir(shots, { recursive: true });
const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--disable-gpu'] });
const errors = [];
const surface = async (action, args = {}) => {
  const res = await fetch(base + '/api/surface', { method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'invoke', action, arguments: args }) });
  return res.json();
};
try {
  const pairContext = await browser.newContext();
  const main = await pairContext.newPage();
  await main.goto(base);
  await main.locator('[data-session-id="codex_hud_a"]').first().click();
  assert.equal((await surface('hud.show')).message, 'needs the Fire app');
  await main.evaluate(() => {
    window.calls = [];
    let visible = false;
    window.fireShell = { version: 1, capabilities: ['hud.show', 'hud.hide', 'hud.toggle', 'hud.readWindowBelow'],
      async send(message) {
        if (message.type === 'hud.readWindowBelow') return {platform:'darwin', frontmost:{app:'Fixture',title:''},window:null};
        window.calls.push(message);
        visible = message.type === 'hud.toggle' ? !visible : message.type === 'hud.show';
        return { visible };
      } };
  });
  for (const [type, args] of [['hud.show', { chat: 'Coordinator' }], ['hud.hide', {}], ['hud.toggle', {}]]) {
    const result = await surface(type, args);
    assert.equal(result.ok, true, JSON.stringify(result));
  }
  assert.deepEqual(await main.evaluate(() => window.calls), [
    { type: 'hud.show', chat: 'codex_hud_b' }, { type: 'hud.hide' }, { type: 'hud.toggle' },
  ]);
  assert.equal((await surface('view.read')).result.voiceAndTyping.chatId, 'codex_hud_b');
  assert.deepEqual((await surface('read_window_below')).result,
    {platform:'darwin',frontmost:{app:'Fixture',title:''},window:null});
  // Two same-origin WebViews share Fire's lane. Observe the unmodified engine
  // lease and the native cursor courier with both pages still mounted.
  const holder = async () => (await (await fetch(base + '/test-fixture/lease')).json()).tab;
  const mainOwner = await holder();
  assert.ok(mainOwner);
  const pair = await main.context().newPage();
  await pair.setViewportSize({ width: 380, height: 160 });
  await pair.addInitScript(() => {
    window.hits = []; window.material = []; window.moves = [];
    window.fireShell = { version: 1, capabilities: ['hud.bounds', 'hud.hitTest', 'hud.cursor', 'hud.ready', 'hud.context', 'hud.frost', 'hud.beginMove', 'hud.move', 'hud.endMove'],
      async send(m) {
        if (m.type === 'hud.hitTest') window.hits.push(m.ignore);
        if (m.type === 'hud.frost') window.material.push(m.engaged);
        if (['hud.beginMove','hud.move','hud.endMove','hud.bounds'].includes(m.type)) window.moves.push(m);
        return {visible:true};
      } };
  });
  await pair.goto(base + '/hud');
  await pair.locator('[data-chat="codex_hud_b"] textarea').waitFor();
  assert.notEqual(await holder(), mainOwner);
  await pair.evaluate(() => {
    window.dispatchEvent(new CustomEvent('fire:hud-cursor', {detail:{x:30,y:15}}));
    window.dispatchEvent(new CustomEvent('fire:hud-cursor', {detail:{x:30,y:150}}));
  });
  assert.deepEqual(await pair.evaluate(() => window.hits.slice(-2)), [false,true]);
  assert.ok((await pair.locator('textarea').boundingBox()).width > 0);
  await pair.evaluate(() => window.dispatchEvent(new CustomEvent('fire:hud-game', {detail:{active:true, app:'Fixture game'}})));
  await pair.locator('[data-hud-game][data-hud-held][data-hud-recent]').waitFor();
  await pair.evaluate(() => window.dispatchEvent(new CustomEvent('fire:hud-game', {detail:{active:false, app:''}})));
  await pair.waitForFunction(() => !document.querySelector('[data-hud-game]'));
  // A quick selection with more than eight pixels of travel cancels a grab.
  const editorBox = await pair.locator('textarea').boundingBox();
  const x = editorBox.x + 12, y = editorBox.y + editorBox.height / 2;
  await pair.mouse.move(x, y);
  await pair.mouse.down();
  await pair.mouse.move(x + 12, y);
  await pair.waitForTimeout(160);
  await pair.mouse.up();
  assert.equal(await pair.evaluate(() => window.moves.length), 0);
  await pair.mouse.move(x, y);
  await pair.mouse.down();
  await pair.waitForFunction(() => window.moves.some(m => m.type === 'hud.beginMove'));
  await pair.mouse.move(x + 18, y + 2);
  await pair.mouse.up();
  assert.deepEqual(await pair.evaluate(() => window.moves.map(m => m.type)), ['hud.beginMove','hud.move','hud.endMove']);
  await pair.locator('textarea').focus();
  const handle = await pair.locator('[data-hud-resize="se"]').boundingBox();
  await pair.mouse.move(handle.x + 4,handle.y + 4);
  await pair.mouse.down();
  await pair.mouse.move(handle.x + 12,handle.y + 8);
  await pair.mouse.up();
  assert.equal(await pair.evaluate(() => window.moves.at(-1).type), 'hud.bounds');
  const draft = 'Keep this unfinished draft';
  await pair.locator('textarea').fill(draft);
  await pair.evaluate(() => window.dispatchEvent(new Event('fire:hud-flush')));
  assert.equal(await pair.evaluate(() => JSON.parse(localStorage.getItem('fire.drafts.v1')).codex_hud_b.value), draft);
  await pair.reload();
  await pair.waitForFunction(text => document.querySelector('textarea')?.value === text, draft);
  // Put real rows in the band before engaging its full-window native material.
  await pair.locator('textarea').press('Enter');
  await pair.waitForFunction(() => document.querySelector('.hud-band')?.textContent.includes('Yes. The notes are ready for review.'));
  await pair.locator('textarea').focus();
  await pair.waitForFunction(() => window.material.at(-1) === true);
  await pair.evaluate(() => {
    const drawer = document.createElement('div');
    drawer.setAttribute('data-slot', 'composer-completion-drawer');
    document.querySelector('.hud-bar').append(drawer);
  });
  await pair.waitForFunction(() => window.material.at(-1) === false && !!document.querySelector('[data-hud-drawer]'));
  await pair.evaluate(() => document.querySelector('[data-slot="composer-completion-drawer"]').remove());
  await pair.waitForFunction(() => window.material.at(-1) === true);
  await pair.evaluate(() => document.activeElement.blur());
  await pair.waitForFunction(() => window.material.at(-1) === false);
  await pair.waitForFunction(() => !document.querySelector('[data-busy]'));
  await pair.close();
  await main.waitForFunction(async expected => (await (await fetch('/test-fixture/lease')).json()).tab === expected, mainOwner);
  await pairContext.close();

  // HUD v1: pick a chat, the reply heard in the HUD, the HUD held until it ends (hud_v1_e2e.mjs).
  await hudV1({ base, shots, chromium, webkit, launchBrowser });

  for (const [width, height] of [[620, 320], [380, 160]]) {
    for (const [theme, mode] of [['pitch', 'dark'], ['pitch', 'light'], ['meridian', 'dark'], ['meridian', 'light']]) {
      const cleared = await fetch(base + '/test-fixture/clear-history', {method: 'POST', headers: {Origin: base}});
      assert.equal((await cleared.json()).selected, 'codex_hud_b');
      const ctx = await browser.newContext({ viewport: { width, height } });
      await ctx.addInitScript(([theme, mode]) => {
        localStorage.setItem('constellation.appearance.themeId', theme);
        localStorage.setItem('constellation.appearance.mode', mode);
      }, [theme, mode]);
      const page = await ctx.newPage();
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(base + '/hud');
      const root = page.locator('[data-hud-shell][data-chat="codex_hud_b"]');
      await root.waitFor();
      const textarea = root.locator('textarea');
      await textarea.waitFor();
      assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.constellationTheme,
        document.documentElement.dataset.constellationMode, !!window.fireShell]), [theme, mode, false]);
      await page.getByRole('button', { name: 'Voice controls', exact: true }).click();
      await page.locator('.se-voice-orb').waitFor();
      if (width === 620 && theme === 'pitch' && mode === 'dark') {
        await page.getByRole('button',{name:'Voice and language',exact:true}).click();
        await page.locator('.fm-voice-picker').waitFor();
      }
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.activeElement.blur());
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.hud-band')).opacity === '0');
      const shot = stage => page.screenshot({ path: path.join(shots, `${theme}-${mode}-${width}-${stage}.png`), omitBackground: true });
      await shot('rest');
      const prompt = 'Are the notes ready?';
      const sentBefore = (await (await fetch(base + '/test-fixture/sent')).json()).length;
      await textarea.fill(prompt);
      await textarea.press('Enter');
      // The turn is under way: the HUD's own busy mark (Fire's hidden "Working" row it used to wait on is gone).
      await page.locator('[data-hud-shell][data-chat="codex_hud_b"][data-busy]').waitFor({ state: 'attached' });
      await page.waitForFunction(() => document.querySelector('.hud-band').textContent.includes('Yes. The notes are ready for review.'));
      await page.evaluate(() => document.activeElement.blur());
      assert.deepEqual((await (await fetch(base + '/test-fixture/sent')).json()).slice(sentBefore), [['codex_hud_b', prompt]]);
      const heightActual = await page.locator('.hud-band').evaluate(el => el.offsetHeight);
      assert.ok(heightActual > 0);
      assert.equal(heightActual, Math.round(height - await page.locator('.hud-bar').evaluate(el => el.getBoundingClientRect().height)));
      await shot('turn');
      // Measure real time from the busy falling edge. Pause the actual exit transition
      // halfway for a reproducible screenshot, then let the browser finish it.
      const timing = await page.evaluate(async () => {
        const hud = document.querySelector('[data-hud-shell]');
        const band = hud.querySelector('.hud-band');
        let ended = performance.now();
        return new Promise(resolve => {
          const observer = new MutationObserver(records => {
            if (records.some(r => r.attributeName === 'data-busy') && !hud.hasAttribute('data-busy')) ended = performance.now();
            if (hud.hasAttribute('data-hud-recent')) return;
            const elapsed = performance.now() - ended;
            observer.disconnect();
            requestAnimationFrame(() => {
              const fades = band.getAnimations();
              const fade = fades.find(a => a.transitionProperty === 'opacity');
              if (!fade) { resolve({ elapsed, duration: 0 }); return; }
              for (const a of fades) { a.pause(); a.currentTime = 90; }
              resolve({ elapsed, duration: fade.effect.getTiming().duration });
            });
          });
          observer.observe(hud, { attributes: true, attributeFilter: ['data-busy', 'data-hud-recent'] });
        });
      });
      assert.ok(timing.elapsed >= 1075 && timing.elapsed < 1350, JSON.stringify(timing));
      assert.equal(timing.duration, 180);
      await shot('receding');
      await page.locator('.hud-band').evaluate(el => el.getAnimations().forEach(a => a.play()));
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.hud-band')).opacity === '0');
      console.log(theme, mode, width, 'band height', heightActual, 'hold', Math.round(timing.elapsed), 'fade', timing.duration);
      await ctx.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log('All fixture assertions and screenshots completed.');
} finally { await browser.close(); }
console.log('HUD page, handoff, native bridge and screenshot checks passed.');
// Playwright may retain a protocol timeout after the last browser process exits.
process.exit(0);

