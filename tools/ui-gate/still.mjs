// The UI gate's shared pieces (gate.mjs, walk.mjs): a window held still, a screenshot taken once it has settled, two
// screenshots compared pixel for pixel in headless Chrome's canvas, and the static report page.

/** The clock every held page reads (gate.mjs's scenarios.json may set its own). */
export const FIXED_TIME = 1794785437832;
/** No motion: transitions, animations, the caret and smooth scrolling off. */
export const STILL_CSS = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important;scroll-behavior:auto!important}';

/** Clock pinned, randomness seeded, motion frozen, caret hidden: on every page of this browser context. */
export async function holdStill(ctx, fixed = FIXED_TIME) {
  await ctx.addInitScript(([fixed, css]) => {
    const fixedNow = fixed; const RealDate = Date; let seed = 1;
    Math.random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    Date.now = () => fixedNow;
    globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(fixedNow); } static now() { return fixedNow; } };
    document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = css; document.head.append(s); });
  }, [fixed, STILL_CSS]);
}

/** Screenshots until three in a row are identical (at most `tries`): { png, settled }. `shot` options go to Playwright. */
export async function settle(page, { first = 1500, every = 400, tries = 14, shot = {} } = {}) {
  let prev = null; let same = 0; let png;
  for (let i = 0; i < tries && same < 2; i++) {
    await page.waitForTimeout(i ? every : first);
    png = await page.screenshot({ type: 'png', ...shot });
    if (prev && Buffer.compare(prev, png) === 0) same++; else same = 0;
    prev = png;
  }
  return { png, settled: same >= 2 };
}

// ---------------------------------------------------------------- comparing (in headless Chrome's canvas)
export async function compare(browser, pairs) {
  const page = await browser.newPage();
  const out = [];
  try {
    for (const p of pairs) {
      const a = `data:image/png;base64,${p.before.toString('base64')}`; const b = `data:image/png;base64,${p.after.toString('base64')}`;
      const r = await page.evaluate(async ([a, b, zones]) => {
        const load = (src) => new Promise((ok) => { const img = new Image(); img.onload = () => ok(img); img.src = src; });
        const [ia, ib] = await Promise.all([load(a), load(b)]);
        const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
        const read = (img) => { const c = new OffscreenCanvas(w, h); const x = c.getContext('2d', { colorSpace: 'srgb' }); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h).data; };
        const da = read(ia), db = read(ib);
        const inZone = new Uint8Array(w * h);
        for (const [zx, zy, zw, zh] of zones) for (let y = Math.max(0, zy); y < Math.min(h, zy + zh); y++) for (let x = Math.max(0, zx); x < Math.min(w, zx + zw); x++) inZone[y * w + x] = 1;
        const c = new OffscreenCanvas(w, h); const x2 = c.getContext('2d'); const img = x2.createImageData(w, h);
        const mask = new Uint8Array(w * h); let count = 0, outside = 0;
        for (let i = 0; i < w * h; i++) {
          const o = i * 4;
          if (da[o] !== db[o] || da[o + 1] !== db[o + 1] || da[o + 2] !== db[o + 2] || da[o + 3] !== db[o + 3]) {
            mask[i] = 1; count++; if (!inZone[i]) outside++;
            img.data.set([255, 0, 255, 255], o);
          } else { img.data[o] = da[o] * 0.35; img.data[o + 1] = da[o + 1] * 0.35; img.data[o + 2] = da[o + 2] * 0.35; img.data[o + 3] = 255; }
        }
        // regions: changed pixels grouped on an 8 px grid, cells joined when within 2 cells (16 px), exact bounds and counts per group
        const G = 8, gw = Math.ceil(w / G), gh = Math.ceil(h / G);
        const label = new Int32Array(gw * gh).fill(-1); const cellOf = (px, py) => ((py / G) | 0) * gw + ((px / G) | 0);
        const hit = new Uint8Array(gw * gh);
        for (let i = 0; i < w * h; i++) if (mask[i]) hit[cellOf(i % w, (i / w) | 0)] = 1;
        let n = 0;
        for (let s = 0; s < gw * gh; s++) {
          if (!hit[s] || label[s] >= 0) continue;
          const stack = [s]; label[s] = n;
          while (stack.length) {
            const cur = stack.pop(); const cx = cur % gw, cy = (cur / gw) | 0;
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
              const nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
              const k = ny * gw + nx; if (hit[k] && label[k] < 0) { label[k] = n; stack.push(k); }
            }
          }
          n++;
        }
        const regions = Array.from({ length: n }, () => ({ x0: w, y0: h, x1: -1, y1: -1, pixels: 0, outside: 0 }));
        for (let i = 0; i < w * h; i++) if (mask[i]) {
          const px = i % w, py = (i / w) | 0; const g = regions[label[cellOf(px, py)]];
          g.x0 = Math.min(g.x0, px); g.y0 = Math.min(g.y0, py); g.x1 = Math.max(g.x1, px); g.y1 = Math.max(g.y1, py); g.pixels++; if (!inZone[i]) g.outside++;
        }
        const toPng = async (cv) => { const blob = await cv.convertToBlob({ type: 'image/png' }); const buf = new Uint8Array(await blob.arrayBuffer()); let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(bin); };
        x2.putImageData(img, 0, 0);
        const half = new OffscreenCanvas(Math.round(ib.width / 2), Math.round(ib.height / 2)); const hx = half.getContext('2d'); hx.imageSmoothingQuality = 'high'; hx.drawImage(ib, 0, 0, half.width, half.height);
        return { size: [w, h], sizeDiffers: ia.width !== ib.width || ia.height !== ib.height, count, outside,
          regions: regions.sort((p, q) => q.pixels - p.pixels).map((g) => ({ bounds: [g.x0, g.y0, g.x1, g.y1], size: [g.x1 - g.x0 + 1, g.y1 - g.y0 + 1], pixels: g.pixels, outside: g.outside })),
          diff: await toPng(c), half: await toPng(half) };
      }, [a, b, p.zones]);
      out.push(r);
    }
  } finally { await page.close(); }
  return out;
}

// ---------------------------------------------------------------- the report page
export function page(results, meta) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cards = results.map((r) => `
<section id="${r.id}" class="${r.pass ? 'ok' : 'bad'}" data-theme="${r.theme}" data-mode="${r.mode}" data-width="${r.width}" data-scene="${r.scene}">
  <h2>${esc(r.id)} <span>${r.pass ? 'pass' : 'FAIL'}</span></h2>
  <p>${r.changed ? `${r.changed.toLocaleString()} px changed${r.outside ? `, <b>${r.outside.toLocaleString()} outside the allowed zones</b>` : ''}` : 'pixel-identical'}${r.expect ? ` · expected: ${esc(r.expect)}` : ''}${r.problem ? ` · <b>${esc(r.problem)}</b>` : ''}</p>
  ${r.regions.length ? `<ul>${r.regions.slice(0, 8).map((g) => `<li>[${g.bounds.join(', ')}] ${g.size.join('×')} · ${g.pixels.toLocaleString()} px${g.outside ? ` · ${g.outside.toLocaleString()} outside` : ''}</li>`).join('')}${r.regions.length > 8 ? `<li>… ${r.regions.length - 8} more in regions.json</li>` : ''}</ul>` : ''}
  <div class="trio">
    <figure><figcaption>before</figcaption><img loading="lazy" src="shots/before/${r.id}.png"></figure>
    <figure><figcaption>after</figcaption><img loading="lazy" src="shots/after/${r.id}.png"></figure>
    <figure><figcaption>diff (magenta = changed)</figcaption><img loading="lazy" src="shots/diff/${r.id}.png"></figure>
    <figure class="far"><figcaption>after, from a distance (half size)</figcaption><img loading="lazy" src="distance/${r.id}.png"></figure>
  </div>
</section>`).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>UI gate</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1a1a1a;--line:#d6d6d6;--ok:#1b7a3a;--bad:#b3261e;--card:#f6f6f6}
@media (prefers-color-scheme:dark){:root{--bg:#131313;--fg:#ececec;--line:#333;--ok:#59c47b;--bad:#ff6b61;--card:#1c1c1c}}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif}
h1{font-size:20px}header p{max-width:70ch}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0;position:sticky;top:0;background:var(--bg);padding:8px 0;z-index:2}
nav select,nav button{font:inherit;padding:4px 8px;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:6px}
section{border:1px solid var(--line);border-left:4px solid var(--ok);border-radius:8px;padding:8px 12px;margin:12px 0;background:var(--card)}
section.bad{border-left-color:var(--bad)}
h2{font-size:15px;margin:4px 0}h2 span{font-weight:600;color:var(--ok)}section.bad h2 span{color:var(--bad)}
ul{margin:4px 0;padding-left:18px;font:12px ui-monospace,monospace}
.trio{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px}
figure{margin:0}figcaption{font-size:12px;opacity:.7}img{width:100%;height:auto;border:1px solid var(--line);display:block}
.far img{max-width:50%}
</style></head><body><header><h1>UI gate: ${esc(meta.title)}</h1>
<p>${esc(meta.summary)}</p></header>
<nav><select id="f-scene"><option value="">all scenes</option>${[...new Set(results.map((r) => r.scene))].map((s) => `<option>${esc(s)}</option>`).join('')}</select>
<select id="f-width"><option value="">all widths</option>${[...new Set(results.map((r) => r.width))].map((s) => `<option>${s}</option>`).join('')}</select>
<select id="f-theme"><option value="">all themes</option>${[...new Set(results.map((r) => r.theme))].map((s) => `<option>${esc(s)}</option>`).join('')}</select>
<select id="f-mode"><option value="">light and dark</option><option>light</option><option>dark</option></select>
<button id="f-bad">only failures</button></nav>
${cards}
<script>
const sel=(id)=>document.getElementById(id);let onlyBad=false;
function apply(){for(const s of document.querySelectorAll('section')){const d=s.dataset;
 s.hidden=(sel('f-scene').value&&d.scene!==sel('f-scene').value)||(sel('f-width').value&&d.width!==sel('f-width').value)||(sel('f-theme').value&&d.theme!==sel('f-theme').value)||(sel('f-mode').value&&d.mode!==sel('f-mode').value)||(onlyBad&&!s.classList.contains('bad'));}}
for(const id of ['f-scene','f-width','f-theme','f-mode'])sel(id).onchange=apply;
sel('f-bad').onclick=()=>{onlyBad=!onlyBad;apply()};
</script></body></html>`;
}

