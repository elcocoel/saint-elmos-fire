import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Serve each build's static files to the same fixture page. All API and websocket
// traffic goes to the isolated engine on 8950, including while examining the live bundle.
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
const [live, candidate, out] = process.argv.slice(2);
const types = { '.js':'text/javascript', '.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml',
  '.woff2':'font/woff2', '.png':'image/png', '.json':'application/json' };
const browser = await launchBrowser(chromium, { headless:true,
  args:['--disable-audio-output','--disable-gpu','--disable-partial-raster','--force-color-profile=srgb','--disable-lcd-text'] });
try {
  await fs.mkdir(out, {recursive:true});
  for (const width of [1440,1024]) {
    const pictures = [];
    for (const [name, dir] of [['live',live],['candidate',candidate]]) {
      const page = await browser.newPage({viewport:{ width, height: 900 }, reducedMotion:'reduce'});
      await page.clock.setFixedTime(new Date('2026-11-20T18:00:00Z'));
      await page.route('**/*', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname.startsWith('/api/')) return route.continue();
        try {
          const file = path.join(dir, pathname === '/' ? 'index.html' : pathname);
          const body = await fs.readFile(file);
          return route.fulfill({body,contentType:types[path.extname(file)]});
        } catch { return route.fulfill({status:404,body:''}); }
      });
      await page.goto(`http://127.0.0.1:${process.env.FIRE_HUD_E2E_PORT ?? '8950'}`);
      await page.locator('[data-session-id="codex_hud_a"]').first().click();
      await page.locator('.fm-model-trigger').waitFor({state:'attached'});
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(0,0);
      await page.waitForTimeout(1000);
      pictures.push((await page.screenshot({path:path.join(out,`${name}-${width}.png`),animations:'disabled'})).toString('base64'));
      await page.close();
    }
    const canvas = await browser.newPage();
    const result = await canvas.evaluate(async ({data, width}) => {
      const pixels = await Promise.all(data.map(async b64 => {
        const image = new Image(); image.src = 'data:image/png;base64,' + b64; await image.decode();
        const c = document.createElement('canvas'); c.width=image.width; c.height=image.height;
        const ctx = c.getContext('2d'); ctx.drawImage(image,0,0);
        return new Uint32Array(ctx.getImageData(0,0,c.width,c.height).data.buffer);
      }));
      const mask = document.createElement('canvas');
      mask.width = width; mask.height = pixels[0].length / width;
      const ctx = mask.getContext('2d');
      const layer = ctx.createImageData(mask.width, mask.height);
      let count = 0, left = width, top = mask.height, right = -1, bottom = -1;
      for (let i = 0; i < pixels[0].length; i++) {
        if (pixels[0][i] === pixels[1][i]) continue;
        const x = i % width, y = Math.floor(i / width);
        left = Math.min(left,x); right = Math.max(right,x);
        top = Math.min(top,y); bottom = Math.max(bottom,y);
        layer.data.set([255,0,255,255],4*i);
        count++;
      }
      ctx.putImageData(layer,0,0);
      return {count, bounds: count ? [left,top,right-left+1,bottom-top+1] : null,
        mask: mask.toDataURL().split(',')[1]};
    },{data:pictures,width});
    await fs.writeFile(path.join(out,`diff-${width}.png`),Buffer.from(result.mask,'base64'));
    console.log(`${width}x900: ${result.count} changed pixels` + (result.bounds ? ` (x,y,w,h: ${result.bounds.join(',')})` : ''));
    if (result.count) process.exitCode=1;
    await canvas.close();
  }
} finally { await browser.close(); }
// The captures and the browser close have both settled. Preserve the diff result.
process.exit(process.exitCode ?? 0);
