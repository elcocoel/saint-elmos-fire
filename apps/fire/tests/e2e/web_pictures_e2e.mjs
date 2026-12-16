import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Fire never loads a picture from the web in a chat: it is an ordinary link. Driven by test_web_pictures.py on the no-Orca
// fixture engine (toy apps that stream back what they are told: no agent, no tokens).
//   node web_pictures_e2e.mjs <base> <the fixture app's project folder>
// In Chromium and WebKit (Fire's Mac window is a WKWebView), and on a phone's page, one message holds every way a message
// could make the page ask an address: Markdown and reference pictures, raw HTML, CSS, formulas, links. Every request the
// page makes is recorded and none leaves this machine: not while the reply streams, not once it is whole, not after a
// reload. Each web picture is drawn as the message's other links are, and a click opens it as theirs does. The page also
// tells the browser not to look up the names its links carry. A picture saved in the project folder and named in a reply
// shows; an SVG there that names web addresses shows too, in the chat and in the viewer, and asks for none of them.
// In a window, a Markdown file opened in the file viewer holds every form too, and asks no site either; its own pictures show.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium, webkit } = require('playwright-core');

const base = process.argv[2] ?? 'http://127.0.0.1:8872';
const project = fs.realpathSync(process.argv[3]);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-e2e-pictures-')));
const served = []; // what this machine's own server is asked: an SVG's addresses point here too, so the server itself would see them
const here = http.createServer((req, res) => { served.push(req.url); res.setHeader('content-type', 'image/png'); res.end(PNG); });
await new Promise((done) => here.listen(0, '127.0.0.1', done));
const local = `http://127.0.0.1:${here.address().port}/here.png`;

/** Every form, each on a site of its own (.invalid: no such name exists). `run` tells one message from the next. */
const words = (run) => {
  const at = (form, rest = 'p.png?chat=secret-words') => `https://${form}.${run}.invalid/${rest}`;
  return [
    `Pictures ${run}. ![markdown](${at('markdown')}) and ![](${at('untitled')}) in a line.`,
    `[![linked](${at('linked')})](${at('link-around', '')}) and [a link](${at('anchor', '')}) and ${at('bare', '')} too.`,
    `![reference][ref-${run}] ![collapsed-${run}][] ![shortcut-${run}]`,
    `![no scheme](//no-scheme.${run}.invalid/p.png) ![user](http://127.0.0.1@user-part.${run}.invalid/p.png) ![share](file://share.${run}.invalid/a/p.png)`,
    `| a | b |\n|---|---|\n| ![cell](${at('cell')}) | x |`,
    `- ![item](${at('item')})\n\n> ![quote](${at('quote')})`,
    `<img src="${at('img')}">`,
    `<img srcset="${at('srcset')} 2x" src="x">`,
    `<picture><source srcset="${at('source')}"><img src="${at('picture')}"></picture>`,
    `<video src="${at('video')}" poster="${at('poster')}" autoplay></video><audio src="${at('audio')}" autoplay></audio>`,
    `<iframe src="${at('iframe')}"></iframe><object data="${at('object')}"></object><embed src="${at('embed')}">`,
    `<svg><image href="${at('svg')}"/><use href="${at('svg-use')}#a"/></svg>`,
    `<style>@import url(${at('css-import')}); body{background:url(${at('css')})}</style>`,
    `<div style="background:url(${at('css-inline')})">x</div><link rel="stylesheet" href="${at('stylesheet')}"><script src="${at('script')}"></script>`,
    `Inline <img src="${at('inline-html')}"> html.`,
    `$\\includegraphics{${at('formula')}}$ and $$\\htmlStyle{background:url(${at('formula-style')})}{x}$$`,
    '```html\n<img src="' + at('code') + '">\n```',
    `[ref-${run}]: ${at('reference')}\n[collapsed-${run}]: ${at('collapsed')}\n[shortcut-${run}]: ${at('shortcut')}`,
    `On this machine: ![a file](${scratch}/file.png) ![a server](${local}?${run}) done-${run}.`,
  ].join('\n\n');
};
/** The web pictures above, each with its link's words; a picture inside a link is that link's words. */
const links = (run) => [
  ['markdown', 'markdown'], ['untitled', `untitled.${run}.invalid`], ['link-around', 'linked'], ['reference', 'reference'],
  ['collapsed', `collapsed-${run}`], ['shortcut', `shortcut-${run}`], ['no-scheme', 'no scheme'], ['user-part', 'user'],
  ['share', 'share'], ['cell', 'cell'], ['item', 'item'], ['quote', 'quote'],
];
fs.writeFileSync(path.join(scratch, 'file.png'), PNG);
fs.writeFileSync(path.join(project, 'saved.png'), PNG);
/** An SVG with every way it can name another address, on the web and on this machine's own server. */
const svg = (at) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="80" height="60" onload="fetch('${at}/fetch')">
<style>@import url(${at}/import.css); @font-face{font-family:f;src:url(${at}/font.woff2)} text{font-family:f} rect{fill:url(${at}/fill.svg#a)}</style>
<image href="${at}/image.png" width="9" height="9"/><image xlink:href="${at}/xlink.png" width="9" height="9"/><use href="${at}/use.svg#a"/>
<filter id="f"><feImage href="${at}/fe.png"/></filter><rect width="80" height="60" filter="url(#f)"/><text y="20">words</text>
<foreignObject width="9" height="9"><img xmlns="http://www.w3.org/1999/xhtml" src="${at}/foreign.png"/></foreignObject><script href="${at}/script.js"/></svg>`;
fs.writeFileSync(path.join(project, 'web.svg'), svg('https://svg.invalid'));
fs.writeFileSync(path.join(project, 'here.svg'), svg(`http://127.0.0.1:${here.address().port}/from-svg`));

/** A page whose every request is written down; the ones off this machine are answered here, so none goes out. */
async function open(browser, options) {
  const context = await browser.newContext({ deviceScaleFactor: 1, reducedMotion: 'reduce', ...options });
  const asked = { away: [], all: [] };
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
  const page = await context.newPage();
  page.on('request', (request) => {
    const url = request.url();
    asked.all.push(url);
    if (/^https?:/.test(url) && new URL(url).hostname !== '127.0.0.1') asked.away.push(url);
  });
  page.on('websocket', (socket) => { if (new URL(socket.url()).hostname !== '127.0.0.1') asked.away.push(socket.url()); });
  await page.goto(`${base}/`);
  return { context, page, asked };
}
const settled = async (page, run) => {
  // The person's words and the app's reply each hold every form; the reply's last words come last.
  await page.getByText(/That is all from the echo app\./).last().waitFor({ timeout: 60000 });
  await page.waitForFunction((end) => document.body.innerText.split(end).length > 2, `done-${run}`, { timeout: 60000 });
  await page.waitForTimeout(1500);
};

/** The links a message's pictures became: [form, words], and whether each is drawn as the message's plain link is. */
const pictureLinks = (page, run) => page.evaluate((run) => {
  const all = [...document.querySelectorAll('a')].filter((a) => (a.getAttribute('href') ?? '').includes(`.${run}.invalid`)
    || (a.dataset.nativeChatFileLink ?? '').includes(`.${run}.invalid`));
  const form = (a) => new RegExp(`([a-z-]+)\\.${run}\\.invalid`).exec(a.getAttribute('href') + (a.dataset.nativeChatFileLink ?? ''))[1];
  const plain = all.find((a) => form(a) === 'anchor');
  return all.filter((a) => !['anchor', 'bare'].includes(form(a)) && a.textContent !== a.getAttribute('href'))
    .map((a) => ({ form: form(a), words: a.textContent, plain: a.className === plain?.className && !a.querySelector('*') }));
}, run);

/** One page's pass: streamed, whole, clicked, reloaded; then this machine's own pictures. */
async function pass(name, browser, run, options) {
  const { context, page, asked } = await open(browser, options);
  await openChat(page, 'echo', 'echo~hello');
  const box = page.locator('textarea.se-composer-textarea').first();
  await box.waitFor({ timeout: 20000 });
  await box.fill(words(run));
  await box.press('Enter');
  await settled(page, run);
  const away = () => [...new Set(asked.away)].join(' ');
  check(`${name}: nothing is asked of any site while a message streams and once it is whole`, asked.away.length === 0, away());
  check(`${name}: the page tells the browser to look up no link's name`, await page.locator('meta[http-equiv="x-dns-prefetch-control"][content="off"]').count() === 1);

  const want = [...links(run), ...links(run)].map(String).sort().join(' | ');
  const drawn = await pictureLinks(page, run);
  const got = drawn.map(({ form, words }) => String([form, words])).sort().join(' | ');
  check(`${name}: each web picture is a link with its own words or its site's name, in the person's words and in the reply`, got === want, got === want ? '' : got);
  check(`${name}: those links are drawn as the message's other links`, drawn.length > 0 && drawn.every(({ plain }) => plain));
  const seen = await page.evaluate((local) => [...document.querySelectorAll('img.fm-md-image-img')]
    .map((img) => ({ src: img.getAttribute('src'), drawn: img.naturalWidth > 0 })).filter(({ src }) => src.includes(local)), `?${run}`);
  check(`${name}: a picture from a server on this machine shows`, seen.length === 2 && seen.every((img) => img.drawn), JSON.stringify(seen));

  // A click is the chat's link: the address in a new tab, this page where it was.
  const before = page.url();
  const opened = context.waitForEvent('page', { timeout: 10000 }).catch(() => null);
  await page.locator(`a[href^="https://markdown.${run}.invalid"]`).last().click();
  const tab = await opened;
  await tab?.waitForLoadState().catch(() => {});
  check(`${name}: a click opens the address in a new tab, as any link`, tab?.url() === `https://markdown.${run}.invalid/p.png?chat=secret-words` && page.url() === before, String(tab?.url()));
  await tab?.close();
  check(`${name}: the page itself still asked nothing`, asked.away.length === 0, away());

  await page.reload();
  await settled(page, run);
  check(`${name}: after a reload nothing is asked`, asked.away.length === 0 && (await pictureLinks(page, run)).length === drawn.length, away());

  // What an agent is asked to do: save the picture in its project folder and name it in the reply.
  await openChat(page, 'fx', 'fx~fixture-history');
  await box.waitFor({ timeout: 20000 });
  await box.fill(`Saved ${run}. ![saved ${run}](${project}/saved.png) ![web svg ${run}](${project}/web.svg) ![here svg ${run}](${project}/here.svg) end-${run}.`);
  await box.press('Enter');
  await page.waitForFunction((end) => document.body.innerText.split(end).length > 2, `end-${run}`, { timeout: 60000 });
  served.length = 0;
  for (const file of ['saved', 'web svg', 'here svg']) {
    const picture = page.getByLabel(`View image: ${file} ${run}`).last(); // its file is read only near the view
    await picture.scrollIntoViewIfNeeded({ timeout: 10000 }).catch(() => {});
    const width = await picture.locator('img').evaluate(async (img) => { await img.decode().catch(() => {}); return img.naturalWidth; }, null, { timeout: 10000 }).catch(() => 0);
    check(`${name}: a file in the project folder shows (${file})`, width === (file === 'saved' ? 1 : 80), `${width} px`);
  }
  for (const file of ['web svg', 'here svg']) {
    await page.getByRole('button', { name: `View image: ${file} ${run}` }).last().click();
    const viewer = page.getByRole('dialog');
    await viewer.locator('img, svg, canvas').first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(800);
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'hidden', timeout: 10000 });
  }
  check(`${name}: an SVG that names other addresses asks for none, in the chat and in the viewer`,
    asked.away.length === 0 && served.length === 0, `${away()} ${served.join(' ')}`);

  // The same forms in a Markdown file, opened from the reply that names it (a phone opens no file beside its chat).
  if (!options.isMobile) {
    fs.writeFileSync(path.join(project, `notes-${run}.md`), `![own](saved.png)\n\n${words(run)}`);
    await box.fill(`Read [notes ${run}](${project}/notes-${run}.md) last-${run}.`);
    await box.press('Enter');
    await page.waitForFunction((end) => document.body.innerText.split(end).length > 2, `last-${run}`, { timeout: 60000 });
    asked.away.length = 0;
    await page.getByText(`notes ${run}`, { exact: true }).last().click();
    const file = page.locator('.fm-file-markdown').last();
    await file.getByText(`done-${run}`).waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    check(`${name}: a Markdown file opened in the viewer asks nothing of any site`, asked.away.length === 0, away());
    const inFile = await file.evaluate((view) => ({
      link: [...view.querySelectorAll('a')].filter((a) => a.textContent === 'markdown').map((a) => `${a.getAttribute('href')} ${a.target}`),
      own: [...view.querySelectorAll('img')].filter((img) => img.alt === 'own' && img.naturalWidth === 1).length,
    }));
    check(`${name}: its web picture is a link to the address, its own picture shows`,
      String(inFile.link) === `https://markdown.${run}.invalid/p.png?chat=secret-words _blank` && inFile.own === 1, JSON.stringify(inFile));
  }
  await context.close();
}

async function openChat(page, home, chat) {
  await page.locator('.fm-rail').waitFor({ state: 'attached', timeout: 20000 });
  const phone = await page.evaluate(() => document.documentElement.hasAttribute('data-phone'));
  if (phone) await page.locator('.fm-phone-sheet-button').click();
  if (phone || home !== 'echo') await page.locator(`.fm-rail [data-home="${home}"]`).click();
  const row = page.locator(`[data-session-id="${chat}"]`).first();
  await row.waitFor({ timeout: 20000 });
  await row.click();
}
const tag = Date.now().toString(36);
try {
  for (const type of [chromium, webkit]) {
    const name = type.name();
    const browser = await launchBrowser(type, { headless: true });
    try {
      await pass(name, browser, `${name[0]}d${tag}`, { viewport: { width: 1280, height: 900 } });
      await pass(`${name}-phone`, browser, `${name[0]}p${tag}`, { viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    } finally {
      await browser.close();
    }
  }
} finally {
  here.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
process.exit(bad.length ? 1 : 0);
