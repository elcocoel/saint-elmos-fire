// The chat only ever scrolls up and down (the iPhone's wobble): one turn full of what runs wide (a long
// word, a path, a URL, inline code, a list, a quote, a heading, a code block, a table, a picture) and a long chat
// title, then at each size, in WebKit as on the iPhone: the page and the chat are no wider than the screen, the chat
// can't be moved sideways, nothing sticks out past the screen unless a box of its own scrolls it (a code block, a
// table), and on a phone a table still scrolls in its box while a code block starts wrapped. A long unbroken draft in the composer too.
//
//   node phone_wobble_e2e.mjs <base> <shots folder>     (test_phone_wobble.py runs it on the no-Orca engine)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { webkit } from 'playwright-core';
import { launchBrowser } from '../../../../tools/test-browser.mjs';

const [base, shots] = process.argv.slice(2);
assert.ok(base && shots, 'usage: phone_wobble_e2e.mjs <base> <shots folder>');
fs.mkdirSync(shots, { recursive: true });

const CHAT = 'fx~fixture-history';
const SIZES = [
  { name: 'iphone-390', width: 390, height: 844, phone: true },
  { name: 'iphone-430', width: 430, height: 932, phone: true },
  { name: 'iphone-375', width: 375, height: 667, phone: true },
  { name: 'ipad-820', width: 820, height: 1180, touch: true },
  { name: 'window-1024', width: 1024, height: 768 },
  { name: 'window-1440', width: 1440, height: 900 },
];
const WORD = 'Pneumonoultramicroscopicsilicovolcanoconiosis_'.repeat(3);
const PATH = '/opt/projects/Application_Support/orca/agent-session-attachments/1f2f7ee5-5282-4153-8cda-babeec0885dd/very/deep/folder/file_with_a_long_name.tsx';
const URL_ = 'https://example.com/a/very/long/path/that/keeps/going/and/going?with=query&and=more&parameters=thatnevereverstop';
const PICTURE = 'http://localhost/wobble-test/wide.png'; // on this machine: a web picture is a link (web_pictures_e2e.mjs)
// The fixture app answers "ok: <the words>", so the reply carries all of it too. No "list", "ask me", "background"
// or "date": those words start the fixture's other turns.
const TURN = [
  `A long word: ${WORD}`,
  `A path: ${PATH}`,
  `A URL: ${URL_}`,
  `Inline code: \`${WORD.replaceAll('_', '.')}\``,
  '',
  `- A bullet: ${WORD}`,
  `1. A numbered one: ${URL_}`,
  '',
  `> A quote: ${PATH}`,
  '',
  `### A heading ${WORD}`,
  '',
  `**${WORD}**`,
  '',
  '```ts',
  'const aVeryLongLineOfCodeThatScrollsInsideItsOwnBox = someFunction(argumentNumberOne, argumentNumberTwo, argumentNumberThree);',
  '```',
  '',
  '| Column one | Column two | Column three | Column four | Column five | Column six | Column seven |',
  '|---|---|---|---|---|---|---|',
  `| a value | ${URL_} | yet another value | and another | still more | more values | the last one |`,
  '',
  `![A wide picture](${PICTURE})`,
].join('\n');
const DRAFT = `${WORD}${WORD} ${URL_}${'x'.repeat(120)}`;
const TITLE = `A_chat_title_without_any_spaces_${WORD}`;

/** A 1600 × 40 PNG, wider than any screen here. */
function widePng() {
  const width = 1600, height = 40;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x80)]);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = widePng();

/** In the page: how wide the page and the chat are, whether the chat moves sideways, and what sticks out. */
function measure(dockOnly = false) {
  const vw = document.documentElement.clientWidth;
  const chat = document.querySelector('.compact-transcript-content')?.parentElement ?? null;
  const main = document.querySelector('.fm-main');
  const fits = (el) => { const r = el.getBoundingClientRect(); return r.left >= -0.5 && r.right <= vw + 0.5; };
  // A box that keeps its content: it clips or scrolls sideways itself, and it fits on the screen. Inside the chat
  // the chat's own scroller doesn't count: that one must never need to.
  const kept = (el) => {
    const stop = chat && chat.contains(el) ? chat : main;
    for (let a = el.parentElement; a && a !== stop; a = a.parentElement) {
      if (getComputedStyle(a).overflowX !== 'visible' && fits(a)) return true;
    }
    return false;
  };
  const name = (el) => {
    const bits = [];
    for (let e = el; e && e !== main && bits.length < 4; e = e.parentElement) {
      const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
      bits.unshift(e.tagName.toLowerCase() + (cls ? `.${cls}` : ''));
    }
    return bits.join(' > ');
  };
  const wide = [];
  for (const el of main.querySelectorAll('*')) {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const spills = style.overflowX === 'visible' && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1;
    if ((fits(el) && !spills) || kept(el) || (dockOnly && chat?.contains(el))) continue;
    wide.push(el);
  }
  const leaves = wide.filter((el) => !wide.some((other) => other !== el && el.contains(other)));
  let moved = null;
  if (chat) {
    chat.scrollLeft = 100000;
    moved = chat.scrollLeft;
    chat.scrollLeft = 0;
  }
  // the turn's own code block and table (the user's and the reply's), each scrolling in its box (a code block's
  // box is its pre, or the highlighted code inside it)
  const scrollsItself = (el) => getComputedStyle(el).overflowX === 'auto' && el.scrollWidth > el.clientWidth + 1;
  const scrolls = (selector, text) => [...(chat?.querySelectorAll(selector) ?? [])].filter((el) => el.textContent.includes(text))
    .map((el) => scrollsItself(el) || [...el.children].some(scrollsItself));
  return {
    vw,
    page: [document.scrollingElement.scrollWidth, document.scrollingElement.clientWidth],
    chat: chat && [chat.scrollWidth, chat.clientWidth],
    moved,
    wide: leaves.slice(0, 8).map((el) => {
      const r = el.getBoundingClientRect();
      return `${name(el)} (${Math.round(r.left)}..${Math.round(r.right)}, ${el.scrollWidth}/${el.clientWidth}): ${(el.textContent ?? '').trim().slice(0, 50)}`;
    }),
    codeScrolls: scrolls('pre', 'aVeryLongLineOfCode'),
    // a phone starts each code block wrapped (MarkdownView modification 3): its long line fits the box, no scrolling
    codeWraps: [...(chat?.querySelectorAll('pre') ?? [])].filter((el) => el.textContent.includes('aVeryLongLineOfCode'))
      .map((el) => getComputedStyle(el).whiteSpace === 'pre-wrap' && [el, ...el.children].every((box) => box.scrollWidth <= box.clientWidth + 1)),
    tableScrolls: scrolls('div:has(> table)', 'Column seven'),
    pictures: [...(chat?.querySelectorAll('img') ?? [])].filter((img) => img.currentSrc.includes('wobble-test'))
      .map((img) => [Math.round(img.getBoundingClientRect().width), img.naturalWidth]),
  };
}

const browser = await launchBrowser(webkit);
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'ok' : 'FAIL'} ${label}${ok || !detail ? '' : `\n     ${detail}`}`);
  if (!ok) failures++;
};

try {
  let sent = false;
  for (const size of SIZES) {
    const touch = Boolean(size.phone || size.touch);
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.phone ? 3 : 1,
      isMobile: Boolean(size.phone), hasTouch: touch, reducedMotion: 'reduce',
    });
    await context.route(`${PICTURE}*`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(base);
    await page.locator('.fm-main').waitFor();
    const phone = await page.waitForFunction((want) => document.documentElement.hasAttribute('data-phone') === want,
      Boolean(size.phone), { timeout: 10000 }).then(() => Boolean(size.phone), () => !size.phone);
    check(`${size.name}: ${size.phone ? 'the phone layout' : 'not the phone layout'}`, phone === Boolean(size.phone));
    if (phone) await page.locator('.fm-phone-sheet-button').click();
    await page.locator('.fm-rail [data-home="fx"]').click();
    await page.locator(`[data-session-id="${CHAT}"]`).first().click();
    const composer = page.locator('textarea.se-composer-textarea').first();
    await composer.waitFor();
    if (!sent) {
      await composer.fill(TURN);
      await composer.press('Enter');
      await page.getByText('That is all for now from the fixture.').last().waitFor({ timeout: 90000 });
      const renamed = await page.evaluate(async ([chat, title]) => (await fetch(`/api/chats/${encodeURIComponent(chat)}/rename`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }),
      })).status, [CHAT, TITLE]);
      check('the chat takes a long title', renamed === 200, `rename answered ${renamed}`);
      sent = true;
    }
    await page.getByText(TITLE.slice(0, 30)).first().waitFor({ timeout: 10000 }).catch(() => {});
    // The reply's picture drawn (pictures load near the view), then its long words in view for the picture.
    const picture = page.locator(`img[src^="${PICTURE}"]`).last();
    await picture.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForFunction((src) => [...document.images].some((img) => img.src.startsWith(src) && img.complete && img.naturalWidth > 0),
      PICTURE, { timeout: 10000 }).catch(() => {});
    await page.locator('p', { hasText: 'ok: A long word' }).last().evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(400);
    const m = await page.evaluate(measure);
    await page.screenshot({ path: path.join(shots, `${size.name}.png`) });
    const label = size.name;
    check(`${label}: the page is no wider than the screen (${m.page.join('/')})`, m.page[0] <= m.page[1]);
    check(`${label}: the chat is no wider than the screen (${m.chat?.join('/')})`, m.chat !== null && m.chat[0] <= m.chat[1] + 1,
      m.wide.join('\n     '));
    check(`${label}: the chat doesn't move sideways (${m.moved} px)`, m.moved === 0);
    check(`${label}: nothing sticks out past the screen`, m.wide.length === 0, m.wide.join('\n     '));
    check(`${label}: the picture is drawn within the text (${JSON.stringify(m.pictures)})`,
      m.pictures.length > 0 && m.pictures.every(([shown]) => shown <= m.vw));
    if (size.phone) {
      check(`${label}: the code blocks start wrapped, within their boxes`, m.codeWraps.length >= 2 && m.codeWraps.every(Boolean),
        JSON.stringify(m.codeWraps));
      check(`${label}: the tables scroll in their own boxes`, m.tableScrolls.length >= 2 && m.tableScrolls.every(Boolean),
        JSON.stringify(m.tableScrolls));
    }
    await composer.fill(DRAFT);
    const d = await page.evaluate(measure, true);
    check(`${label}: a long unbroken draft stays in the composer`, d.page[0] <= d.page[1] && d.wide.length === 0, d.wide.join('\n     '));
    await composer.fill('');
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `${failures} check(s) failed; pictures in ${shots}` : `all checks passed; pictures in ${shots}`);
process.exit(failures ? 1 : 0);
