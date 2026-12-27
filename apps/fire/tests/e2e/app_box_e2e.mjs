// The words of Fire for iPhone's own message box (packages/composer-voice/src/native-box), with the app played in this
// process (app_box_app.mjs) and the voice's answers written here: no letter lost, none doubled, none in another chat.
// Run by test_app_box.py, under tsx (the app's end uses the page's own TypeScript).
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';
import { App } from './app_box_app.mjs';

const base = process.argv[2];
const out = process.argv[3];
const SIZE = { width: 428, height: 926 }, PAD = { width: 1210, height: 834 };
const browser = await launchTestBrowser(chromium, { headless: true, args: ['--disable-gpu', '--disable-audio-output',
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
function dice(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function api(url, data) {
  const response = await fetch(base + url, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
async function wait(check, name, ms = 8000) {
  const end = performance.now() + ms;
  while (performance.now() < end) { if (await check()) return; await sleep(25); }
  assert.fail(typeof name === 'function' ? name() : name);
}

const chats = [];
async function phone({ late, version, under, chosen = true, box = true, panes = null } = {}) {
  const size = panes ? PAD : SIZE;
  const context = await browser.newContext({ viewport: size, screen: size, hasTouch: true, isMobile: true, reducedMotion: 'reduce', permissions: ['microphone'] });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [], sends = [];
  page.on('pageerror', (error) => { if (!/WebSocket is already in CLOSING/.test(error.message)) errors.push(error.message); });
  const voice = { socket: null, mode: '', say: null, heard: [], flush: null, lines: [] };
  await page.routeWebSocket(/\/api\/ws(?:\?|$)/, (ws) => {
    voice.socket = ws;
    voice.mode = ''; // until this connection's engine says it is ready
    const line = { chat: new URL(ws.url()).searchParams.get('conversation_id'), sound: 0 };
    voice.lines.push(line);
    const server = ws.connectToServer();
    server.onMessage((message) => { const frame = JSON.parse(message); if (frame.event === 'dispatch_state' && voice.socket === ws) voice.mode = frame.mode; ws.send(message); });
    ws.onMessage((message) => {
      const frame = JSON.parse(message);
      if (frame.event === 'media') { line.sound += 1; return; } // written transcripts take the place of the fake microphone's noise
      voice.heard.push(frame);
      if (frame.event === 'text_input') sends.push(frame.text);
      if (frame.event === 'flush' && voice.flush) { // the last words and the end of the dictation, in one go
        voice.say(...voice.flush);
        voice.flush = null;
        ws.send(JSON.stringify({ event: 'flush_complete', id: frame.id }));
        return;
      }
      server.send(message);
    });
  });
  voice.say = (text, complete, key) => voice.socket.send(JSON.stringify({ event: 'text', role: 'user', text, complete, correlationKey: key }));
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !/\/(turn|send|steer|messages?|queue)\b/.test(new URL(request.url()).pathname)) return;
    const body = request.postDataJSON?.() ?? {};
    sends.push(body.text ?? body.message ?? body.prompt ?? JSON.stringify(body));
  });
  await page.addInitScript(([on, panes]) => {
    localStorage.setItem('fire.home', 'fx');
    if (sessionStorage.getItem('once')) return;
    sessionStorage.setItem('once', '1');
    if (!on) localStorage.setItem('fire.message-box.v1', 'page');
    if (!panes) return;
    const groups = Object.fromEntries(panes.chats.map((chat, i) => [`g${i}`, { id: `g${i}`, activeTabId: chat, tabOrder: [chat], recentTabIds: [chat] }]));
    const layout = { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'g0' }, second: { type: 'leaf', groupId: 'g1' }, ratio: panes.ratio ?? 0.5 };
    localStorage.setItem('fire.last-chat', panes.chats[0]);
    localStorage.setItem('fire.panel-open', 'closed');
    localStorage.setItem('fire.split-layout.fx', JSON.stringify({ groups, layout, focusedGroupId: 'g0' }));
  }, [chosen, panes]);
  const app = new App(page, { late, version, pad: !!panes, ...(under === undefined ? {} : { under }) });
  if (box) await app.install();
  await page.goto(base);
  const field = page.locator('.se-composer-textarea');
  const draft = () => field.inputValue();
  const open = async (chat) => {
    await page.locator('.fm-phone-sheet-button').click();
    const home = page.locator('.fm-rail [data-home="fx"]');
    if (await home.isVisible()) await home.click();
    await page.locator(`[data-session-id="${chat}"]`).first().click();
  };
  const done = async () => { await context.close(); assert.deepEqual(errors, []); };
  return { page, app, voice, sends, field, draft, open, done };
}
/** Settings' Message box row, its two choices. */
const openStyle = async (it) => {
  await it.app.quiet();
  const style = it.page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio');
  const sheet = it.page.locator('.fm-phone-sheet-button');
  if (await sheet.isVisible()) await sheet.click();
  await it.page.getByRole('button', { name: /settings/i }).first().click();
  await it.page.getByRole('dialog', { name: /settings/i }).waitFor();
  if (!(await style.first().isVisible())) await it.page.getByRole('button', { name: 'Daily use' }).first().click();
  await style.first().waitFor();
  await style.first().scrollIntoViewIfNeeded();
  return style;
};
const same = async (it, words) => {
  await it.app.quiet();
  await wait(async () => (await it.draft()) === it.app.text, `${words}: both ends hold the same words ("${it.app.text}" and "${await it.draft()}")`);
};
const here = (it, chat) => wait(() => it.app.shown && it.app.doc?.chat === chat && !it.app.away && !it.app.covered, `the box opens ${chat}, with nothing over it`);

try {
  for (const name of ['one', 'two']) {
    const { sessionId } = await api('/api/workspaces/start', { worktree: 'fx~fixture', agent: 'fixture', prompt: `date ${name}` });
    chats.push(sessionId);
  }
  const [one, two] = chats;

  // the app's box is the default (nothing is stored below); today's stays where Settings turned the app's off, and for an app
  // that speaks another version or has no box
  for (const [name, options] of Object.entries({ 'turned off in Settings': { chosen: false }, 'an older or newer app': { version: 2 }, 'no app': { box: false } })) {
    const it = await phone(options);
    await it.open(one);
    await it.field.waitFor();
    await sleep(600);
    assert.equal(await it.field.isVisible(), true, `${name}: today's box is there`);
    assert.equal(await it.page.locator('.fm-app-box:visible').count(), 0, `${name}: and no other`);
    assert.equal(it.app.shown, false);
    await it.field.fill('today');
    assert.equal(await it.draft(), 'today');
    await it.done();
  }
  console.log('ok today’s box stays for everyone else');

  // an app whose box is glass: the chat runs on under it, and its newest words still rest above it
  for (const under of [true, false]) {
    const it = await phone({ under });
    await it.open(one);
    await here(it, one);
    const stands = () => it.page.evaluate(() => {
      const box = document.querySelector('.fm-app-box').getBoundingClientRect(), chat = document.querySelector('.fm-main .fm-transcript-viewport');
      chat.scrollTop = chat.scrollHeight;
      return { top: box.top, foot: box.bottom, chat: chat.getBoundingClientRect().bottom, words: chat.lastElementChild.getBoundingClientRect().bottom };
    });
    for (const height of [it.app.height, it.app.height + 44]) {
      await it.app.press({ word: 'ready', height, under });
      await wait(async () => { const at = await stands(); return Math.round(at.foot - at.top) === height; }, 'the box has its height');
      const at = await stands();
      if (under) assert.ok(Math.abs(at.chat - at.foot) < 1, `the chat reaches the box's foot (${JSON.stringify(at)})`);
      else assert.ok(at.chat <= at.top + 1, `the chat ends over the box (${JSON.stringify(at)})`);
      assert.ok(at.words <= at.top + 1, `the newest words rest above the box (${JSON.stringify(at)})`);
    }
    assert.ok(it.app.look['surface-card'] && it.app.look['border-subtle'], 'the theme is told by its tokens’ names');
    await it.done();
  }
  console.log('ok the chat under the box');

  // attached files stand whole over the box, on the chat's own ground, with the newest words over them
  for (const under of [true, false]) {
    const it = await phone({ under });
    await it.page.route(/\/attachments\//, () => {}); // an upload that never ends: its chip is there from the first moment
    await it.open(one);
    await here(it, one);
    const near = () => it.app.log.findLast((word) => word.word === 'covered')?.near;
    await wait(() => near() === false, 'nothing stands over the box');
    await it.field.evaluate((field) => {
      const files = new DataTransfer();
      for (const name of ['hall.txt', 'window.txt', 'desk.txt']) files.items.add(new File(['lamps'], name, { type: 'text/plain' }));
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }));
    });
    await wait(async () => await it.page.locator('.fm-attach-strip .fm-chip').count() === 3 && near() === true, 'three files over the box, and the app told');
    const at = await it.page.evaluate(() => {
      const chat = document.querySelector('.fm-main .fm-transcript-viewport'), box = document.querySelector('.fm-app-box').getBoundingClientRect();
      chat.scrollTop = chat.scrollHeight;
      return { box: box.top, width: innerWidth, words: chat.lastElementChild.getBoundingClientRect().bottom, chips: [...document.querySelectorAll('.fm-attach-strip .fm-chip')].map((chip) => {
        const { left, right, top, bottom } = chip.getBoundingClientRect(), remove = chip.querySelector('.fm-chip-remove')?.getBoundingClientRect();
        const seen = [[left + 4, bottom - 4], [(left + right) / 2, (top + bottom) / 2]].every(([x, y]) => chip.contains(document.elementFromPoint(x, y)));
        return { left, right, top: Math.min(top, remove?.top ?? top), bottom, seen };
      }) };
    });
    for (const chip of at.chips) {
      assert.ok(chip.seen && chip.left >= 0 && chip.right <= at.width, `the file is in sight (${JSON.stringify(at)})`);
      assert.ok(chip.bottom <= at.box && chip.top >= at.words - 1, `it stands between the newest words and the box (${JSON.stringify(at)})`);
    }
    for (let left = 3; left; left -= 1) await it.page.locator('.fm-attach-strip .fm-chip:not([inert]) .fm-chip-remove').first().click();
    await wait(() => near() === false, 'the files gone, the room is the chat’s again');
    await it.done();
  }
  console.log('ok files over the box');

  // a photo from the app waits in its box until words carry it, also words heard on the computer
  {
    const it = await phone();
    let feed = null, carried = null;
    const stages = [];
    await it.page.routeWebSocket(/\/ws\/view-changes$/, (ws) => { feed = ws; ws.connectToServer(); });
    await it.page.route(/\/attachments\/stage$/, async (route) => {
      const says = route.request().postDataJSON(), response = await route.fetch(), answer = await response.json();
      if (carried) Object.assign(answer, { staged: [], sent: says.paths.filter((path) => path === carried) });
      stages.push({ says, answer });
      await route.fulfill({ response, json: answer });
    });
    await it.page.reload(); // the feed opens again, through here
    await it.open(one);
    await here(it, one);
    const part = Buffer.alloc(3 * 256 * 1024, 7).toString('base64');
    const started = performance.now();
    for (let i = 0; i < 5; i += 1) it.app.say({ word: 'file', id: 'cake', chat: one, name: 'Photo.jpg', type: 'image/jpeg', part, last: i === 4 });
    const held = () => stages.at(-1)?.answer.staged?.length === 1;
    await wait(held, () => `the engine has the photo for the next spoken words (${JSON.stringify(stages)})`);
    console.log(`   a ${(5 * 0.75).toFixed(1)} MB photo: ${Math.round(performance.now() - started)} ms from the app to the engine's hands`);
    assert.ok(stages.at(-1).says.page, 'the box has a name of its own');
    assert.equal(await it.page.locator('.fm-attach-strip .fm-chip:not([inert])').count(), 1);
    [carried] = stages.at(-1).says.paths;
    feed.send(JSON.stringify({ topic: 'attachments' })); // the computer heard the words, and they took it
    await wait(async () => await it.page.locator('.fm-attach-strip .fm-chip:not([inert])').count() === 0, 'the photo has left the box');
    await wait(() => stages.at(-1).says.paths.length === 0, 'and the engine knows');
    await it.done();
  }
  console.log('ok a photo goes with words heard elsewhere');

  // the line drops in the middle of a photo, with a message sent beside it: both go by themselves when it is back
  {
    const it = await phone();
    let down = false, cut = 0;
    const turns = [];
    await it.page.route(/\/attachments\/(start|append|commit|abort)$/, async (route) => {
      if (route.request().url().endsWith('/append')) down ||= cut === 0;
      if (!down) return route.continue();
      cut += 1;
      return route.abort('connectionreset');
    });
    await it.page.route(/\/api\/turn$/, async (route) => { turns.push(route.request().postDataJSON()); await route.fulfill({ json: { ok: true } }); });
    await it.open(one);
    await here(it, one);
    const part = Buffer.alloc(3 * 256 * 1024, 7).toString('base64');
    for (let i = 0; i < 2; i += 1) it.app.say({ word: 'file', id: 'cut', chat: one, name: 'Photo.jpg', type: 'image/jpeg', part, last: i === 1 });
    await wait(() => cut > 0, 'the line dropped in the middle of the photo');
    it.app.type('what is this');
    await same(it, 'words beside the photo');
    await it.app.press({ word: 'send', doc: it.app.doc.id });
    await sleep(4000); // past a try of its own
    assert.equal(turns.length, 0, 'the words wait for their photo');
    assert.equal(await it.page.getByText("Couldn't attach").count(), 0, 'and nobody is asked for anything');
    assert.equal(await it.page.locator('.fm-attach-strip .fm-chip--unavailable').count(), 0);
    down = false;
    const back = performance.now();
    await wait(() => turns.length === 1, 'the message went by itself');
    console.log(`   the line is back: ${Math.round(performance.now() - back)} ms to the photo and its words gone`);
    assert.equal(turns[0].text, 'what is this');
    assert.equal(turns[0].attachments?.length, 1, 'with its photo');
    await sleep(3500);
    assert.equal(turns.length, 1, 'once');
    assert.equal(await it.page.locator('.fm-attach-strip .fm-chip:not([inert])').count(), 0);
    await it.done();
  }
  console.log('ok a photo and its words go by themselves once the line is back');

  // typing fast, with any wait either way, while a sentence is dictated into the same box
  let crossed = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const roll = dice(seed);
    const it = await phone({ late: () => Math.floor(roll() * 60) });
    await it.open(one);
    await here(it, one);
    assert.equal(await it.field.isVisible(), false, 'the page’s own box is out of sight');
    const line = 'the quick brown fox jumps over the lazy dog and back again';
    for (const letter of line) { it.app.type(letter); await sleep(roll() * 8); }
    await same(it, 'typing fast');
    assert.equal(it.app.text, line);
    await it.app.place(0, line.length);
    it.app.erase();
    await same(it, 'erased');
    assert.equal(await it.draft(), '');

    await it.app.press({ word: 'mode', mode: 'dictation' });
    await wait(() => it.app.state?.orb.mode === 'dictation', 'dictation is chosen');
    assert.equal(it.voice.socket, null, 'choosing a mode opens no microphone');
    await it.app.press({ word: 'orb' });
    await wait(() => it.voice.mode === 'manual' && it.app.state?.orb.state === 'listening', 'dictating');
    assert.equal(it.app.state.hint, 'Speak to type');
    // three sentences, in the middle of what was written; letters only the user types (capitals) land between their words
    it.app.type('[]');
    await it.app.place(1);
    let typed = '';
    const sentences = ['turn the hall lamp on', 'a little earlier', 'on sundays'];
    for (const [n, sentence] of sentences.entries()) {
      const words = sentence.split(' ');
      for (let k = 1; k <= words.length; k++) {
        it.voice.say(words.slice(0, k).join(' '), false, `s${seed}-${n}`);
        for (let m = 0; m < 3; m++) {
          if (roll() < 0.5) { const letter = String.fromCharCode(65 + (typed.length % 26)); if (it.app.type(letter)) typed += letter; }
          await sleep(roll() * 40);
        }
      }
      it.voice.say(sentence, true, `s${seed}-${n}`);
      await sleep(roll() * 80);
    }
    await same(it, `typing while dictating (${seed})`);
    crossed += it.app.crossed;
    assert.match(it.app.text, /^\[.*\]$/, 'all of it where the caret was');
    const left = it.app.text;
    assert.equal(left.replace(/[^A-Z]/g, ''), typed, 'every typed letter once, in order');
    assert.equal(left.replace(/[A-Z \[\]]/g, ''), sentences.join('').replaceAll(' ', ''), 'every spoken word once, in order');

    await it.app.place(left.length);
    // Send in the middle of a dictated sentence: what was there goes, what is said after stays
    it.voice.say('and one more', false, `m${seed}`);
    await wait(() => it.app.text.endsWith('and one more'), () => `the sentence grows (seed ${seed}: "${it.app.text}", orb ${JSON.stringify(it.app.state?.orb)})`);
    const before = it.sends.length;
    await it.app.send();
    await wait(() => it.sends.length > before, 'it was sent');
    it.voice.say('and one more thing', true, `m${seed}`);
    await wait(async () => (await it.draft()).trim() === 'thing', 'the rest starts in the empty box');
    await same(it, 'after Send');
    assert.equal(it.sends.length, before + 1, 'sent once');
    assert.equal(it.sends.at(-1), `${left}${/\s$/.test(left) ? '' : ' '}and one more`.trim());
    // the orb again finishes: microphone off, words kept
    await it.app.press({ word: 'orb' });
    await wait(() => it.app.state?.orb.state === 'idle', 'a second tap finishes the dictation');
    assert.equal(it.app.text.trim(), 'thing');
    await it.done();
  }
  assert.ok(crossed > 20, `letters and spoken words crossed on the way (${crossed} times)`);
  console.log('ok typing, dictating and sending at once, eight ways');

  // a dictation finished by a tap: its last words are kept, and never come back with the next one
  for (let n = 1; n <= 3; n++) {
    const it = await phone();
    await it.open(one);
    await here(it, one);
    await it.app.press({ word: 'mode', mode: 'dictation' });
    await wait(() => it.app.state?.orb.mode === 'dictation', 'dictation is chosen');
    for (let turn = 0; turn < 3; turn++) {
      await it.app.press({ word: 'orb' });
      await wait(() => it.app.state?.orb.state === 'listening' && it.voice.mode === 'manual', 'dictating');
      await same(it, 'a new dictation');
      assert.equal(it.app.text, '', 'it starts with nothing of the last one');
      const key = `finish${n}-${turn}`;
      it.voice.say('turn the hall', false, key);
      await wait(() => it.app.text === 'turn the hall', 'the words land');
      it.voice.flush = ['turn the hall lamp on', true, key];
      await it.app.press({ word: 'orb' });
      await wait(() => it.app.state?.orb.state === 'idle', 'finished');
      await same(it, 'finished');
      assert.equal(it.app.text.trim(), 'turn the hall lamp on', 'the last words, heard as it ended, are there');
      await it.app.place(0, it.app.text.length);
      it.app.erase();
      await same(it, 'erased');
    }
    await it.done();
  }
  console.log('ok a finished dictation keeps its last words, once');

  // the caret moved just as a sentence ends: the next words go where the user put it
  {
    const roll = dice(71);
    const it = await phone({ late: () => Math.floor(roll() * 12) });
    await it.open(one);
    await here(it, one);
    await it.app.press({ word: 'mode', mode: 'dictation' });
    await it.app.press({ word: 'orb' });
    await wait(() => it.app.state?.orb.state === 'listening' && it.voice.mode === 'manual', 'dictating');
    for (let n = 0; n < 24; n++) {
      it.app.type('[]');
      await it.app.place(1);
      await same(it, 'ready');
      it.voice.say('inside', false, `c${n}`);
      await wait(() => it.app.text.includes('inside'), 'the words land');
      it.voice.say('inside', true, `c${n}`);
      await sleep(roll() * 12);
      await it.app.place(it.app.text.length);
      await sleep(30);
      it.voice.say('after', false, `d${n}`);
      await wait(() => it.app.text.includes('after'), 'the next words land');
      it.voice.say('after', true, `d${n}`);
      await same(it, 'both sentences');
      assert.match(it.app.text, /^\[inside ?\] ?after$/, `the second where the caret was put (${n})`);
      await it.app.place(0, it.app.text.length);
      it.app.erase();
      await same(it, 'erased');
    }
    await it.done();
  }
  console.log('ok a caret moved as a sentence ends');

  // the end of the sentence that may still change is told with the words, also when the pause leaves them as they were;
  // a selection made meanwhile stays the user's through all of it
  {
    const it = await phone();
    await it.open(one);
    await here(it, one);
    await it.app.press({ word: 'mode', mode: 'dictation' });
    await it.app.press({ word: 'orb' });
    await wait(() => it.app.state?.orb.state === 'listening' && it.voice.mode === 'manual', 'dictating');
    const say = (settled, tail) => it.voice.socket.send(JSON.stringify({ event: 'text', role: 'user', partial: true,
      text: [settled, tail].filter(Boolean).join(' '), correlationKey: 'live', ...(tail ? { tentative: tail } : {}) }));
    const light = () => it.app.tail && it.app.text.slice(...it.app.tail);
    say('', 'turn the');
    await wait(() => it.app.text === 'turn the' && light() === 'turn the', 'the first words are light');
    say('Turn the hall', 'lamp');
    await wait(() => it.app.text === 'Turn the hall lamp' && light() === 'lamp', 'only their end is');
    await it.app.place(5, 8);
    await it.app.quiet();
    say('Turn the hall', 'lamp on now');
    await wait(() => it.app.text === 'Turn the hall lamp on now' && light() === 'lamp on now', 'the end grows');
    assert.deepEqual(it.app.caret, [5, 8], 'the selection stays');
    say('Turn the hall lamp on now', '');
    await wait(() => it.app.tail === null, 'settled as they were');
    assert.equal(it.app.text, 'Turn the hall lamp on now');
    assert.deepEqual(it.app.caret, [5, 8]);
    it.voice.say('Turn the hall lamp on now.', true, 'live');
    await wait(() => it.app.text === 'Turn the hall lamp on now.', () => `the last of it: "${it.app.text}"`);
    await same(it, 'live words');
    assert.deepEqual(it.app.caret, [5, 8]);
    await it.done();
  }
  console.log('ok live words, their light end, and the user’s selection');

  // push to talk: let go, it is sent; slid up, nothing is, and its words leave the chat, a late one too. The draft stays.
  {
    const it = await phone();
    await it.open(one);
    await here(it, one);
    it.app.type('a draft');
    await same(it, 'a draft');
    await it.app.press({ word: 'mode', mode: 'push-to-talk' });
    await wait(() => it.app.state?.orb.mode === 'push-to-talk', 'push to talk is chosen');
    assert.equal(it.voice.socket, null, 'choosing it opens no microphone');
    const shown = (text) => it.page.getByText(text, { exact: true }).count();
    const hold = async () => {
      await it.app.press({ word: 'hold', now: 'down' });
      await wait(() => it.app.state?.orb.state === 'transmitting' && it.voice.mode === 'release', 'held');
      assert.equal(it.app.state.hint, 'Release to send');
    };
    await hold();
    it.voice.say('never mind the hall', false, 'h1');
    await wait(() => shown('never mind the hall'), 'the words grow in the chat');
    const before = it.voice.heard.length;
    await it.app.press({ word: 'hold', now: 'cancel' });
    it.voice.say('never mind the hall lamp', false, 'h1');
    await wait(async () => !(await shown('never mind the hall')) && !(await shown('never mind the hall lamp')), 'the words are gone');
    await wait(() => it.voice.heard.slice(before).some((frame) => frame.event === 'discard'), 'the voice was told');
    assert.equal(it.voice.heard.slice(before).some((frame) => frame.event === 'flush'), false, 'nothing is sent');
    await wait(() => it.app.state?.orb.state === 'ready', 'ready for the next hold');
    await hold();
    it.voice.say('turn the window lamp off', false, 'h2');
    await wait(() => shown('turn the window lamp off'), 'the next hold is heard');
    it.voice.flush = ['turn the window lamp off', true, 'h2'];
    await it.app.press({ word: 'hold', now: 'up' });
    await wait(() => it.app.state?.orb.state === 'ready', 'sent');
    assert.equal(await shown('turn the window lamp off'), 1, 'and stays in the chat');
    await same(it, 'after speaking');
    assert.equal(it.app.text, 'a draft', 'the draft stays in the box');
    await it.done();
  }
  console.log('ok push to talk, sent and taken back');

  // changing chats in the middle of a sentence, over and over
  for (let seed = 21; seed <= 26; seed++) {
    const roll = dice(seed);
    const it = await phone({ late: () => Math.floor(roll() * 60) });
    await it.open(one);
    await here(it, one);
    const wrote = { [one]: '', [two]: '' };
    for (let turn = 0; turn < 6; turn++) {
      const next = turn % 2 ? one : two;
      let going = true;
      const typing = (async () => {
        let n = 0;
        while (going || n < 12) {
          const letter = String.fromCharCode(97 + Math.floor(roll() * 26));
          const chat = it.app.doc?.chat; // the chat whose words the user sees
          it.app.caret = [it.app.text.length, it.app.text.length];
          if (it.app.type(letter)) wrote[chat] += letter;
          n++;
          await sleep(roll() * 15);
        }
      })();
      await sleep(roll() * 120);
      await it.open(next);
      await here(it, next);
      going = false;
      await typing;
    }
    await it.app.quiet();
    assert.equal(it.app.text, wrote[it.app.doc.chat], 'this chat has its own letters');
    const other = it.app.doc.chat === one ? two : one;
    await it.open(other);
    await here(it, other);
    await same(it, 'the other chat');
    assert.equal(it.app.text, wrote[other], 'and the other its own');
    await it.done();
  }
  console.log('ok changing chats mid-sentence');

  // the page goes and comes back in the middle of a word (its process ended, a new version, a lost connection)
  for (let seed = 41; seed <= 46; seed++) {
    const roll = dice(seed);
    const it = await phone({ late: () => Math.floor(roll() * 60) });
    await it.open(one);
    await here(it, one);
    const line = 'the hall keeps its own rhythm';
    for (const letter of line) { it.app.type(letter); await sleep(roll() * 12); }
    await it.page.reload();
    await here(it, one);
    await same(it, 'after the page came back');
    assert.equal(it.app.text, line, 'every letter is there once');
    // no connection: the words stay; Send's refusal gives them back
    await it.page.context().setOffline(true);
    for (const letter of ' at night') it.app.type(letter);
    await same(it, 'with no connection');
    await it.page.context().setOffline(false);
    await same(it, 'connected again');
    assert.equal(it.app.text, `${line} at night`);
    const before = it.sends.length;
    await it.app.send();
    await wait(() => it.sends.length > before, 'sent');
    await wait(() => it.app.text === '', 'the box is empty');
    await it.page.reload();
    await here(it, one);
    await same(it, 'after a sent message and a new page');
    assert.equal(it.app.text, '', 'a sent message never comes back');
    assert.equal(it.sends.length, before + 1);
    await it.done();
  }
  console.log('ok losing and regaining the page and the connection');

  // the same chat open on the computer, its draft changed at the same time; and the page changing its own draft
  {
    const roll = dice(61);
    const it = await phone({ late: () => Math.floor(roll() * 60) });
    await it.open(one);
    await here(it, one);
    const desk = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await desk.addInitScript(() => localStorage.setItem('fire.home', 'fx'));
    await desk.goto(base);
    await desk.locator('.fm-rail [data-home="fx"]').click();
    await desk.locator(`[data-session-id="${one}"]`).first().click();
    const deskField = desk.locator('.se-composer-textarea');
    await deskField.waitFor();
    const typing = deskField.pressSequentially('written on the computer', { delay: 20 });
    for (const letter of 'written on the phone') { it.app.type(letter); await sleep(roll() * 30); }
    await typing;
    await same(it, 'beside the computer');
    assert.equal(it.app.text, 'written on the phone');
    assert.equal(await deskField.inputValue(), 'written on the computer', 'each has its own draft, as today');
    await desk.close();
    // what the page puts in the draft itself, between the phone's letters
    it.app.place(it.app.text.length);
    for (let n = 0; n < 12; n++) {
      it.app.type(String.fromCharCode(65 + n));
      await it.page.evaluate((k) => {
        const field = document.querySelector('.se-composer-textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, `${k} ${field.value}`);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }, n);
      await sleep(roll() * 30);
    }
    await same(it, 'changed at both ends');
    assert.equal(it.app.text.replace(/[^A-Z]/g, ''), 'ABCDEFGHIJKL');
    assert.deepEqual(it.app.text.match(/\d+/g).map(Number).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    if (out) await it.page.screenshot({ path: `${out}/app-box.png` });

    // the style: the page's own box at once, with the draft; and the app's again
    const draft = it.app.text;
    const style = await openStyle(it);
    assert.deepEqual(await style.allTextContents(), ['Mobile', 'Desktop']);
    assert.equal(await style.nth(0).getAttribute('aria-checked'), 'true', 'Mobile is the default');
    if (out) await it.page.screenshot({ path: `${out}/app-box-style-iphone.png` });
    await wait(() => it.app.covered, 'the app hears that Settings lies over the box');
    await style.nth(1).click();
    await wait(() => !it.app.shown, 'the new box goes');
    assert.equal(await style.nth(1).getAttribute('aria-checked'), 'true');
    assert.equal(await it.draft(), draft, 'with the draft');
    assert.equal(await it.page.evaluate(() => [...document.querySelectorAll('.fm-rail-host, .fm-transcript-viewport')].map((node) => node.style.cssText).join('')), '', 'and the chat ends over it again');
    await style.nth(0).click();
    await wait(() => it.app.shown && it.app.text === draft, 'the new box is back, with the draft');
    await it.done();
  }
  console.log('ok the computer’s own draft, the page’s own changes, and the style');

  // the page draws its dock anew, as it does when the chat's live journal arrives after the app opened: the box shows the
  // new one. One that kept to the first would show a microphone that never goes on, while Fire listens.
  {
    const it = await phone();
    await it.open(one);
    await here(it, one);
    await wait(() => it.app.state?.orb, 'the box knows the microphone');
    const was = it.app.state.orb.state;
    await it.page.evaluate(() => {
      const dock = document.querySelector('.fm-main [data-widget="control-dock"]');
      dock.replaceWith(dock.cloneNode(true));
    });
    await sleep(100);
    await it.page.evaluate(() => { document.querySelector('.fm-main [data-widget="control-dock"] .se-voice-orb').dataset.state = 'listening'; });
    assert.notEqual(was, 'listening');
    await wait(() => it.app.state.orb.state === 'listening', 'the box shows the dock that is there');
    await it.page.context().close(); // React no longer knows this page
  }
  console.log('ok a dock drawn anew');

  // on an iPad the box is in the pane in front, and goes to the one that is tapped: each chat keeps its draft, a sentence
  // stays where it began, and a hold where its finger is
  {
    const it = await phone({ panes: { chats: [one, two] } }), { page, app } = it;
    const panes = () => page.evaluate(() => [...document.querySelectorAll('[data-tab-group-id]')].map((pane) => {
      const { left, width } = pane.getBoundingClientRect();
      return { left, width, front: pane.hasAttribute('data-focused') };
    }));
    const inside = async (nth) => {
      await app.quiet();
      const all = await panes(), pane = all[nth];
      assert.equal(all.length, 2);
      assert.ok(app.pane.left >= pane.left - 1 && app.pane.left + app.pane.width <= pane.left + pane.width + 1, `the box is in pane ${nth}: ${JSON.stringify([app.pane, pane])}`);
      assert.ok(app.pane.width > pane.width - 4, 'and as wide');
      assert.ok(app.pane.typing <= app.pane.foot, 'the usage line steps away for the keyboard');
      assert.equal(await page.locator('[data-widget="control-dock"]:visible').count(), 0, 'no other box is drawn');
    };
    const tap = async (nth) => { const pane = (await panes())[nth]; await page.touchscreen.tap(pane.left + pane.width / 2, 300); };
    await here(it, one);
    await inside(0);
    app.type('for the first');
    await same(it, 'the first pane');
    await app.press({ word: 'typing', on: true, up: true });
    await wait(() => page.evaluate(() => document.documentElement.hasAttribute('data-keyboard')), 'the app says the keyboard is up');
    await tap(1);
    await here(it, two);
    await inside(1);
    assert.equal(app.text, '', 'the second chat has its own draft');
    assert.ok(app.log.some((word) => word.word === 'stay'), 'the keyboard stays up for the tap');
    await page.evaluate(() => { document.body.append(Object.assign(document.createElement('div'), { className: 'fm-composer-menu' })); }); // this agent has no commands
    await wait(() => app.keys.list, 'with a list open, its arrows are the list’s');
    await page.evaluate(() => document.querySelector('.fm-composer-menu').remove());
    await wait(() => !app.keys.list, 'until it closes');
    app.type('for the second');
    await same(it, 'the second pane');
    await tap(0);
    await here(it, one);
    assert.equal(app.text, 'for the first', 'and the first its own');
    assert.deepEqual(app.caret, [13, 13], 'with the caret at its end');
    await app.press({ word: 'typing', on: false, up: false });

    // a real keyboard: Shift and Return is a line, a shortcut of Fire's is Fire's, Return sends
    assert.ok(app.keys.chords.length > 10 && app.keys.list === false, 'the app knows which keys are Fire’s');
    await app.press({ word: 'return', doc: app.doc.id, shift: true });
    await wait(() => app.text === 'for the first\n', 'a new line');
    const next = app.keys.chords.find((chord) => /^(Meta|Ctrl)\+BracketRight$/.test(chord)) ?? app.keys.chords.find((chord) => /BracketRight$/.test(chord));
    assert.ok(next, 'the next pane has a shortcut');
    await app.key('BracketRight', ']', { meta: next.includes('Meta'), ctrl: next.includes('Ctrl'), alt: next.includes('Alt'), shift: next.includes('Shift') });
    await here(it, two);
    await inside(1);

    // in the middle of a sentence
    await app.press({ word: 'mode', mode: 'dictation' });
    await wait(() => app.state?.orb.mode === 'dictation', 'dictation');
    if (app.state.orb.state !== 'listening') await app.press({ word: 'orb' });
    // the ring is on from the press; words can only come once the connection is there and its engine is ready
    const heard = async (chat, name) => {
      await wait(() => app.state?.orb.state === 'listening' && it.voice.mode === 'manual', () => `${name}: it listens (${JSON.stringify([app.state?.orb, it.voice.mode])})`);
      const line = it.voice.lines.at(-1), from = line.sound;
      await wait(() => line.sound > from + 5, `${name}: the microphone is heard`);
      assert.equal(line.chat, chat, `${name}: by the chat in front`);
      return line;
    };
    await heard(two, 'the second pane');
    await tap(0);
    await here(it, one);
    await wait(() => it.voice.lines.at(-1).chat === one, 'the voice goes along to the first pane');
    await heard(one, 'the first pane');
    await tap(1);
    await here(it, two);
    await wait(() => it.voice.lines.at(-1).chat === two, 'and back');
    const line = await heard(two, 'the second pane again');
    it.voice.say('turn the hall lamp', false, 'p1');
    await wait(() => app.text.includes('turn the hall lamp'), 'the words are in the second chat');
    await tap(0);
    await here(it, one);
    const from = line.sound;
    await wait(() => line.sound > from + 20, 'the second chat hears the rest of its sentence');
    assert.equal(it.voice.lines.at(-1), line, 'on the same connection');
    it.voice.say('turn the hall lamp off', true, 'p1');
    await app.quiet();
    assert.equal(app.text.includes('hall lamp'), false, 'none in the first');
    await tap(1);
    await here(it, two);
    await wait(() => app.text.includes('turn the hall lamp off'), () => `the whole sentence is in the second ("${app.text}")`);
    await app.press({ word: 'orb' });

    // a hold: another finger moves the box to no other pane until it is let go
    await app.press({ word: 'mode', mode: 'push-to-talk' });
    await wait(() => app.state?.orb.mode === 'push-to-talk', 'push to talk');
    await app.press({ word: 'hold', now: 'down' });
    await wait(() => app.state?.orb.state === 'transmitting', 'held');
    await tap(0);
    await app.quiet();
    assert.equal((await panes())[1].front, true, 'the box stays under the finger');
    assert.equal(app.doc.chat, two);
    await app.press({ word: 'hold', now: 'cancel' });
    await wait(() => app.state?.orb.state !== 'transmitting', 'let go');
    await tap(0);
    await here(it, one);
    await inside(0);
    const before = it.sends.length;
    await app.press({ word: 'return', doc: app.doc.id });
    await wait(() => it.sends.length > before && app.text === '', 'Return sends');
    assert.match(it.sends.at(-1), /for the first/);
    const style = await openStyle(it);
    assert.deepEqual(await style.allTextContents(), ['Mobile', 'Desktop'], 'the iPad has the same choice');
    assert.equal(await style.nth(0).getAttribute('aria-checked'), 'true');
    if (out) await page.screenshot({ path: `${out}/app-box-style-ipad.png` });
    await it.done();
  }
  // the narrowest pane Fire makes is as wide as the narrowest iPhone, and has the app's box; one narrower still would
  // keep today's box, with the app's in the wide one beside it
  {
    const it = await phone({ panes: { chats: [one, two], ratio: 0.2 } }), { page, app } = it;
    const pane = (nth) => page.evaluate((n) => { const { left, width } = [...document.querySelectorAll('[data-tab-group-id]')][n].getBoundingClientRect(); return { left, width }; }, nth);
    await here(it, one);
    const least = await pane(0);
    assert.equal(least.width, 320, 'the narrowest pane');
    assert.ok(app.pane.left >= least.left - 1 && app.pane.left + app.pane.width <= least.left + least.width + 1, `the box is in it: ${JSON.stringify([app.pane, least])}`);
    await page.addStyleTag({ content: ':root { --size-pane-min: 0px !important; }' });
    await wait(async () => (await pane(0)).width < 320, 'a pane narrower than Fire makes');
    await wait(() => !app.shown, 'no box of the app’s in a narrower pane');
    await page.locator('[data-tab-group-id][data-focused] .se-composer-textarea').waitFor();
    const wide = await pane(1);
    await page.touchscreen.tap(wide.left + wide.width / 2, 300);
    await here(it, two);
    await it.done();
  }
  console.log('ok the panes of an iPad');
} finally {
  for (const chat of chats) await api(`/api/chats/${chat}/close`, { stop: true }).catch(() => {});
  await browser.kill();
}
