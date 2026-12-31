// Fire's own behaviours on the real page, for every app Fire connects (test_app_behaviours_page.py): what a user sees and
// presses in the app's chat. The behaviours are named in engine/tests/app_behaviours.json, and every app is asked each one
// in the same words. This script writes down what it found; the test holds that against the app's features.json.
//
//   node app_behaviours_e2e.mjs <plan.json>
//   {"base", "shots": <folder>, "out": <file>, "behaviours": [names], "apps": [{"app", "name"}]}
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { engine, sleep, waitFor } from './app_chats.mjs';
import { launchTestBrowser } from './test_browser.mjs';

const { chromium } = createRequire(new URL('../../../../package.json', import.meta.url))('playwright-core');
const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { get, post, newChat, open } = engine(() => plan.base);
mkdirSync(plan.shots, { recursive: true });
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const STEP_MS = 15000;

const browser = await launchTestBrowser(chromium, { headless: true });

/** One app's chat on the page, and the moves the behaviours share. */
async function opened(target) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: plan.base });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_MS);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const chat = await newChat(target.app);
  const pane = page.locator('.fm-transcript-viewport').first(), box = page.locator('textarea.se-composer-textarea').first();
  const allow = page.locator('[data-widget-body="consent-approval"] .fm-approval-button[data-primary="true"]').first();
  const t = {
    ...target, page, pane, box, chat, errors,
    there: (locator, ms = STEP_MS) => locator.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false),
    shot: (name) => page.screenshot({ path: `${plan.shots}/${target.app}-${name}.png` }),
    async show() {
      await page.goto(plan.base);
      await open(chat);
      await waitFor(() => box.isEnabled(), STEP_MS);
      await sleep(500);
    },
    /** The user's words, sent, and the turn they start played to its end. */
    async turn(words) {
      await waitFor(() => box.isEnabled(), STEP_MS);
      await box.fill(words);
      await box.press('Enter');
      await t.there(pane.getByText(words.split('\n')[0]).last());
      await sleep(300);
      const done = await waitFor(async () => {
        if (await allow.count()) await allow.click({ timeout: 1000 }).catch(() => null);
        return !(await page.locator('.se-composer-turn-stop').count());
      }, 30000);
      if (!done) throw new Error(`the turn ${JSON.stringify(words)} never ended`);
      await sleep(300);
    },
  };
  await t.show();
  return t;
}

/** Each returns true, or in words what a user would miss. */
const LOOK = {
  async find(t) {
    // The key opens the bar; the first message is older than what the page holds after a reload.
    await t.show();
    await t.box.press(`${MOD}+f`);
    const bar = t.page.getByRole('search').filter({ has: t.page.getByLabel('Find in chat') });
    if (!(await t.there(bar, 5000))) { await t.shot('find'); return 'the key for Find in Chat opens nothing'; }
    const field = bar.getByLabel('Find in chat');
    for (const words of [FIRST, LAST]) {
      await field.fill(words);
      // a made-up app may say the words back
      if (!(await waitFor(async () => /^0\/[1-9]/.test(await bar.locator('span').textContent()), STEP_MS))) return `${words}: ${await bar.locator('span').textContent()}`;
      await field.press('Enter');
      const row = t.page.locator('[data-chat-find-active]');
      if (!(await waitFor(async () => (await row.count()) === 1 && (await row.textContent()).includes(words), STEP_MS))) return `Find doesn't go to ${words}`;
      const seen = await row.evaluate((el) => { const a = el.getBoundingClientRect(), b = el.closest('section').getBoundingClientRect(); return a.bottom > b.top && a.top < b.bottom; });
      if (!seen) return `${words} was found and is not on the screen`;
      if (words === FIRST) await t.shot('find');
    }
    await field.press('Escape');
    return (await waitFor(async () => !(await bar.count()), 3000)) ? true : 'Escape leaves the bar open';
  },

  async convertFiles(t) {
    await t.page.locator('.fm-attach-input').first().setInputFiles({ name: 'scan.bmp', mimeType: 'image/bmp', buffer: bitmap(64) });
    const offer = t.page.locator('.fm-attention-line', { hasText: 'Convert to' });
    if (!(await t.there(offer))) { await t.shot('convertFiles'); return 'the picture is attached, and nothing offers to convert it'; }
    const words = (await offer.textContent()).trim();
    if (!words.includes('scan.bmp · Convert to PNG?')) return `the offer says ${words}`;
    if (!(await offer.evaluate((el) => !el.closest('.se-control-dock')))) return 'the offer is inside the message box';
    await t.shot('convertFiles');
    await offer.getByRole('button', { name: 'Convert', exact: true }).click();
    const chip = t.page.locator('.fm-attach-strip .fm-chip');
    const drawn = await waitFor(() => chip.locator('img').first().evaluate((img) => img.complete && img.naturalWidth > 0 && !img.src.startsWith('blob:'), null, { timeout: 500 }).catch(() => false), STEP_MS);
    if (!drawn || (await chip.count()) !== 1 || await offer.count()) { await t.shot('convertFiles-broke'); return 'the converted picture has no chip of its own'; }
    const sent = [];
    const note = (request) => { if (request.postData()?.includes('Look at this picture')) sent.push(request.postData()); };
    t.page.on('request', note);
    await t.turn('Look at this picture');
    t.page.off('request', note);
    return sent.some((body) => body.includes('scan.png') && !body.includes('scan.bmp')) || `the message went as ${sent}`;
  },

  async commands(t) {
    const list = t.page.getByRole('listbox', { name: 'Slash commands' }), rows = list.locator('.fm-overlay-item-name');
    try {
      await t.box.click();
      await t.box.pressSequentially('/');
      if (!(await t.there(list, 8000))) { await t.shot('commands'); return '"/" opens no list'; }
      await t.shot('commands');
      const name = (await rows.first().textContent()).trim();
      await t.box.pressSequentially(name.slice(1));
      if (!(await waitFor(async () => (await rows.first().textContent()).trim() === name, 3000))) return `typing ${name} doesn't find it`;
      await t.box.press('Tab');
      if (!(await waitFor(async () => (await t.box.inputValue()) === `${name} `, 3000))) return `picking ${name} writes ${JSON.stringify(await t.box.inputValue())}`;
      return (await list.count()) ? 'the list stays open' : true;
    } finally {
      await t.box.fill('');
    }
  },

  async search(t) {
    // the key for Go to File, the file it opens, and @ in the message box
    await t.show();
    await t.box.press(`${MOD}+p`);
    const picker = t.page.getByRole('dialog', { name: 'Go to file' });
    const went = await t.there(picker, 4000);
    if (went) {
      await picker.getByRole('combobox').fill('second');
      const hit = picker.getByRole('option').filter({ hasText: 'second.md' });
      if (!(await t.there(hit))) return `Go to File says ${await picker.textContent()}`;
      await t.shot('search');
      await t.page.keyboard.press('Enter');
      if (!(await t.there(t.page.locator('[data-file-viewer$="second.md"]')))) { await t.shot('search-broke'); return 'the picked file does not open'; }
      await t.show();
    }
    try {
      await t.box.click();
      await t.box.pressSequentially('@thi');
      const files = t.page.getByRole('listbox', { name: 'Files' });
      const listed = await t.there(files, 4000);
      if (!listed) { await t.shot('search'); return `${went ? 'Go to File works, and' : 'the key for Go to File opens nothing, and'} "@" lists nothing`; }
      if (!(await t.there(files.getByRole('option').filter({ hasText: 'third.md' })))) return `"@" lists ${await files.textContent()}`;
      await t.shot('search-at');
      await t.box.press('Enter');
      if (!(await waitFor(async () => (await t.box.inputValue()) === '@notes/third.md ', 3000))) return `picking it writes ${JSON.stringify(await t.box.inputValue())}`;
      // the skills are Orca's workspace's: "$" and "/skill:" open no list here
      await t.box.fill('');
      await t.box.pressSequentially('$rev');
      await sleep(400);
      if (await files.count()) return '"$" opens a skills list';
    } finally {
      await t.box.fill('');
    }
    return went || 'the key for Go to File opens nothing';
  },

  async messageTools(t) {
    // Copies are kept in the page, never written to this machine's clipboard.
    await t.page.addInitScript(() => {
      window.copied = [];
      const keep = async (type, value) => { const blob = await value; window.copied.push([type, type === 'text/plain' ? await blob.text() : blob.size]); };
      navigator.clipboard.writeText = async (text) => { window.copied.push(['text/plain', text]); };
      navigator.clipboard.write = async (items) => { for (const item of items) for (const type of item.types) await keep(type, item.getType(type)); };
    });
    await t.show();
    const copied = () => t.page.evaluate(() => window.copied.at(-1) ?? null);
    const long = ['Keep every line of this', ...Array.from({ length: 24 }, (_, n) => `line ${n + 1} of a long message`)].join('\n\n');
    await t.turn(long);
    const mine = t.pane.locator('[data-rail-item]').last(), answer = t.pane.locator('[data-chat-find-item]:not([data-rail-item])').last();
    const missing = [];
    const more = mine.getByRole('button', { name: 'Show full message' });
    if (await t.there(more, 4000)) {
      await mine.scrollIntoViewIfNeeded();
      const folded = (await mine.boundingBox()).height;
      await mine.hover();
      await t.shot('messageTools');
      await more.click();
      if (!(await waitFor(async () => (await mine.boundingBox()).height > folded + 100, 3000))) missing.push('Show full message opens nothing');
      if (!(await mine.getByRole('button', { name: 'Show less' }).count())) missing.push('it doesn\'t fold again');
    } else { await t.shot('messageTools'); missing.push('a long message isn\'t folded'); }
    for (const [whose, row, words] of [['the user\'s message', mine, long], ['the answer', answer, null]]) {
      await row.hover();
      const copy = row.getByRole('button', { name: 'Copy message' });
      if (!(await copy.count())) { missing.push(`${whose} can't be copied`); continue; }
      await t.page.evaluate(() => { window.copied = []; });
      await copy.click();
      const [, got] = (await waitFor(copied, 3000)) || [];
      const right = words === null ? !!got && got !== long && (await row.textContent()).replace(/\s/g, '').includes(got.split('\n')[0].replace(/[\s`*]/g, '')) : got === words;
      if (!right) missing.push(`${whose} is copied as ${JSON.stringify(got)}`);
    }
    if (await t.page.locator('.fm-attach-input').count()) {
      await t.page.locator('.fm-attach-input').first().setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: DOT });
      const chip = t.page.locator('.fm-attach-strip .fm-chip').first();
      await waitFor(() => chip.locator('img').evaluate((img) => img.naturalWidth > 0 && !img.src.startsWith('blob:')).catch(() => false), STEP_MS);
      await chip.locator('.fm-chip-thumb').click({ button: 'right' });
      const item = t.page.getByRole('menuitem', { name: 'Copy image' });
      if (await t.there(item, 3000)) {
        await t.shot('messageTools-picture');
        await item.click();
        if (!(await waitFor(async () => (await copied())?.[0] === 'image/png', 5000))) missing.push(`a picture is copied as ${JSON.stringify(await copied())}`);
      } else { await t.shot('messageTools-picture'); missing.push('a picture can\'t be copied'); }
      await t.page.keyboard.press('Escape');
      await chip.locator('button').last().click();
    }
    return missing.join(', ') || true;
  },

  async unheardReplies(t) {
    // The voice is on in another chat, the one in view, while this one's reply ends.
    const other = await newChat(t.app);
    await open(other);
    await waitFor(async () => (await get('/api/health')).selected === other, STEP_MS);
    const talk = (chat) => t.page.evaluate((id) => new Promise((resolve, reject) => {
      window.talking?.close();
      const socket = window.talking = new WebSocket(`${location.origin.replace('http', 'ws')}/api/ws?instance=${encodeURIComponent(id)}&conversation_id=${encodeURIComponent(id)}&speech_pipeline=nemotron_pvad_candidate`);
      socket.onmessage = () => resolve(); // its first state: the voice is on
      socket.onclose = (event) => reject(new Error(`the voice's socket closed: ${event.reason}`));
    }), chat);
    await talk(other);
    // An app with a list of its own (Pi, Hermes) has no row in Fire's list: there the tab says it.
    const row = t.page.locator(`[data-session-id="${t.chat}"]`), tab = t.page.locator(`[data-tab-id="${t.chat}"]`);
    const dot = (place) => place.locator('.fm-unheard[aria-label="Audio queued"]');
    if (await dot(row).count() || await dot(tab).count()) return 'the dot is there before the reply';
    await post('/test-fixture/turn', { chat: t.chat, text: 'Say something out of view' });
    const lit = await t.there(dot(tab), 6000);
    await sleep(300);
    await t.shot('unheardReplies');
    if (!lit) return 'a reply that ended out of view has no dot';
    if (await row.count() && !(await dot(row).count())) return 'its row in the list has no dot';
    console.log(`     ${t.name}: the dot is on its tab${await row.count() ? ' and in the list' : '; it has no row in Fire\'s list'}`);
    await open(t.chat);
    await waitFor(async () => (await get('/api/health')).selected === t.chat, STEP_MS);
    await talk(t.chat);
    if (!(await waitFor(async () => (await get('/test-fixture/spoken')).some((words) => words.trim()), STEP_MS))) return 'opening the chat speaks nothing';
    const gone = await waitFor(async () => !(await dot(tab).count()) && !(await dot(row).count()), 5000);
    await t.page.evaluate(() => window.talking.close());
    return gone || 'the dot stays after the chat was opened';
  },

  async spokenAnswers(t) {
    // The words go in as the voice's do once they are heard (/api/turn: the same function takes both).
    await t.show();
    const card = t.page.locator('[data-widget-body="consent-approval"]').first();
    for (const [words, answer] of [['no', 'Denied.'], ['yes', 'Approved.']]) { // a yes makes the file, and Copilot asks about a new file only
      await t.box.fill('WAVE2_A_FILE_APPROVAL');
      await t.box.press('Enter');
      const asked = await t.there(card, 6000);
      if (!asked) return 'it asks before no tool';
      await sleep(300);
      if (words === 'yes') await t.shot('spokenAnswers');
      const said = await post('/api/turn', { text: words });
      const text = said.notice?.text ?? said.text ?? JSON.stringify(said);
      if (text !== answer) { await t.shot('spokenAnswers-broke'); await t.page.locator('[data-widget-body="consent-approval"] .fm-approval-button').last().click(); return `${words}: ${text}`; }
      if (!(await waitFor(async () => !(await card.count()), 5000))) return `the question stays after a spoken ${words}`;
      if (!(await waitFor(async () => !(await t.page.locator('.se-composer-turn-stop').count()), 10000))) return `it doesn't go on after a spoken ${words}`;
      if (words === 'yes') await t.shot('spokenAnswers-yes');
    }
    return true;
  },
};

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A small BMP: a picture no agent is given as one. */
function bitmap(side) {
  const head = Buffer.alloc(54), rows = Buffer.alloc(side * side * 3, Buffer.from([0xe0, 0x5f, 0x1f]));
  head.write('BM'); head.writeUInt32LE(54 + rows.length, 2); head.writeUInt32LE(54, 10); head.writeUInt32LE(40, 14);
  head.writeInt32LE(side, 18); head.writeInt32LE(side, 22); head.writeUInt16LE(1, 26); head.writeUInt16LE(24, 28); head.writeUInt32LE(rows.length, 34);
  return Buffer.concat([head, rows]);
}

const FIRST = 'WAVE2_A_FILE_CHANGE', LAST = 'Say the last words';
const found = {};
for (const target of plan.apps) {
  const said = (found[target.app] = {});
  let t;
  try {
    t = await opened(target);
    for (const words of [FIRST, ...Array(5).fill('WAVE2_A_COMMAND_OUTPUT'), LAST]) await t.turn(words);
    for (const name of plan.behaviours) {
      said[name] = await LOOK[name](t).catch(async (error) => { await t.shot(`${name}-broke`).catch(() => null); return `stopped: ${String(error).slice(0, 300)}`; });
      console.log(`${said[name] === true ? 'ok  ' : 'gap '} ${target.name}: ${name}${said[name] === true ? '' : `: ${said[name]}`}`);
    }
    said.errors = t.errors;
  } catch (error) {
    await t?.shot('broke').catch(() => null);
    said.stopped = String(error).slice(0, 400);
    console.log(`FAIL ${target.name} stopped: ${said.stopped}`);
  }
  await t?.page.context().close();
}
writeFileSync(plan.out, JSON.stringify(found));
process.exit(0); // the browser goes with this process
