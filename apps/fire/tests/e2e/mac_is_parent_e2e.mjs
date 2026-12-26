import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Who takes from whom: the Mac from nobody, a paired iPad from the Mac, a paired iPhone from the Mac or the iPad,
// whichever was used last; nothing from the iPhone. Driven by test_mac_is_parent.py on a scratch Orca world, the devices'
// pages through the real phone door, each with its own paired token.
//   node mac_is_parent_e2e.mjs <shots>   (stdin: {mac, app, limited, door, tokens: {ipad, iphone}, side: [three side chats of the bot Scout]})
//   MAC_IS_PARENT_ENGINE=webkit: in WebKit
// Checks:
//   - chats closed on the Mac are not on the iPad when it opens with the Mac's groups;
//   - groups closed on the iPad leave the chats that were open there, also once a chat works and the chat list changes;
//   - a chat closed on the iPad, and those groups, stay as they were on the Mac: its panes, its closed chats, its stamp;
//   - a chat closed on the Mac while the iPad is away is closed on the iPad on its return, with the Mac's groups;
//   - the iPhone opens on the iPad's chats, closed chats and chat in front after the iPad was used last, and on the
//     Mac's after the Mac was; a chat that works and an app that is open are no use; it keeps its own chat otherwise;
//   - what the iPhone opens and closes changes neither the Mac nor the iPad, and the iPad never takes from it;
//   - another app on the Mac (its own door) opens on the Mac's groups and closed chats, follows nothing while it is open,
//     keeps what was arranged there when the user leaves and comes back, takes the Mac's state again when it opens again, and what it closes or brings back stays there;
//   - an app limited to its own folder takes the closed chats and keeps its own panes.
const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium, webkit } = require('playwright-core');

const shots = process.argv[2] ?? '.gate/mac-is-parent-e2e/shots';
fs.mkdirSync(shots, { recursive: true });
const { mac: macUrl, app: appUrl, limited: limitedUrl, door: doorUrl, tokens, side } = JSON.parse(fs.readFileSync(0, 'utf8'));
const [kept, closed1, closed2] = side;

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const label = (id) => (id === kept ? 'kept' : id === closed1 ? 'closed1' : id === closed2 ? 'closed2' : 'other');

const browser = await launchBrowser(process.env.MAC_IS_PARENT_ENGINE === 'webkit' ? webkit : chromium);
try {
  const errors = [];
  const context = async (options, token) => {
    const made = await browser.newContext({ reducedMotion: 'reduce', ignoreHTTPSErrors: true, ...options });
    await made.addInitScript(() => { localStorage.setItem('fire.home', 'orca'); });
    if (token) await made.addCookies([{ name: 'fire_phone', value: token, domain: new URL(doorUrl).hostname, path: '/',
      secure: true, httpOnly: true, sameSite: 'Strict' }]);
    return made;
  };
  const iphoneContext = await context({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FirePhone/1 FireBuild/9' }, tokens.iphone);
  const open = async (made, url) => {
    const page = await made.newPage();
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(url);
    return page;
  };
  /** The groups by name, each with its chats' tabs. */
  const groups = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-window-group]')].map((group) => [
    group.querySelector('.fm-window-group-name').textContent,
    [...group.querySelectorAll('[data-testid="sortable-tab"]')].map((tab) => tab.getAttribute('data-tab-id'))])));
  const scout = async (page) => ((await groups(page)).Scout ?? []);
  const says = (tabs) => tabs.map(label).join(',');
  const until = async (test, ms = 15000) => {
    const end = Date.now() + ms;
    for (;;) {
      if (await test()) return true;
      if (Date.now() > end) return false;
      await new Promise((done) => setTimeout(done, 200));
    }
  };
  const layout = (page) => page.evaluate(async () => (await fetch('/api/panes/layout', { cache: 'no-store' })).json());
  const hidden = (page) => page.evaluate(async () => (await fetch('/api/hidden', { cache: 'no-store' })).json());
  /** A chat works and finishes: the chat list changes on every page, and a bot's pane takes in the chats listed for it. */
  const aChatWorks = async (page) => {
    // sent from the iPhone, whose use counts nowhere: on the Mac and the iPad it is a chat at work, not the user
    const sent = await iphoneContext.request.post(new URL('/api/turn', doorUrl).href, { headers: { Origin: new URL(doorUrl).origin },
      data: { text: 'Say more', sessionId: closed1, resend: true } });
    if (!sent.ok()) throw new Error('the chat did not get its message');
    await page.waitForTimeout(3000);
  };
  const closeTab = async (page, id) => {
    const tab = page.locator(`[data-tab-id="${id}"]`);
    await tab.hover();
    await tab.getByRole('button', { name: /tab/i }).last().click({ force: true });
    return until(async () => !(await scout(page)).includes(id));
  };

  // The Mac: main, voice-lab and Scout side by side, two of Scout's side chats closed.
  const mac = await open(await context({ viewport: { width: 1680, height: 950 } }), macUrl);
  const row = (name) => mac.locator('.fm-sidebody .fm-row--workspace').filter({ hasText: name }).first();
  await row('main').waitFor({ timeout: 60000 });
  for (const name of ['main', 'voice-lab', 'Scout']) {
    await row(name).click();
    await mac.locator(`[data-window-group] .fm-window-group-name:text-is("${name}")`).waitFor({ timeout: 30000 });
  }
  check('the Mac shows the bot with its side chats', await until(async () => (await scout(mac)).length === 4), says(await scout(mac)));
  check('the Mac closes two of them', await closeTab(mac, closed1) && await closeTab(mac, closed2), says(await scout(mac)));
  await mac.waitForTimeout(3000); // its arrangement is sent once its panes are still
  await mac.screenshot({ path: path.join(shots, '1-mac.png') });

  // The iPad opens on the Mac's state.
  const ipad = await open(await context({ viewport: { width: 1366, height: 1024 }, hasTouch: true }, tokens.ipad), doorUrl);
  await ipad.locator('[data-window-group]').nth(2).waitFor({ timeout: 60000 });
  await aChatWorks(ipad);
  let tabs = await scout(ipad);
  check('the iPad opens with the Mac\'s groups', Object.keys(await groups(ipad)).sort().join() === 'Scout,main,voice-lab', Object.keys(await groups(ipad)).join());
  check('the chats closed on the Mac are not on the iPad', !tabs.includes(closed1) && !tabs.includes(closed2) && tabs.includes(kept), says(tabs));
  await ipad.screenshot({ path: path.join(shots, '2-ipad-opened.png') });

  // The iPad closes the other two groups.
  const macBefore = { layout: await layout(mac), hidden: await hidden(mac), groups: await groups(mac) };
  for (const name of ['main', 'voice-lab']) await ipad.getByRole('button', { name: `Move ${name} back` }).click();
  check('the iPad closes the other groups', await until(async () => Object.keys(await groups(ipad)).join() === 'Scout'), Object.keys(await groups(ipad)).join());
  await aChatWorks(ipad);
  tabs = await scout(ipad);
  check('only the chats that were open are left; none closed comes back', tabs.length === 2 && tabs.includes(kept), says(tabs));
  await ipad.screenshot({ path: path.join(shots, '3-ipad-groups-closed.png') });

  // And closes a chat of its own.
  check('the iPad closes a chat', await closeTab(ipad, kept), says(await scout(ipad)));
  await aChatWorks(ipad);
  check('it stays closed on the iPad', !(await scout(ipad)).includes(kept), says(await scout(ipad)));
  await mac.waitForTimeout(2500);
  check('the Mac\'s groups and chats are as they were', JSON.stringify(await groups(mac)) === JSON.stringify(macBefore.groups), says(await scout(mac)));
  check('the Mac\'s kept arrangement is as it was', JSON.stringify(await layout(mac)) === JSON.stringify(macBefore.layout));
  check('the Mac\'s closed chats are as they were',
    JSON.stringify((await hidden(mac)).hidden.map((chat) => [chat.sessionId, chat.hiddenAt])) === JSON.stringify(macBefore.hidden.hidden.map((chat) => [chat.sessionId, chat.hiddenAt])));
  await mac.screenshot({ path: path.join(shots, '4-mac-after.png') });

  // The iPad away, a chat closed on the Mac, the iPad back: the Mac's state again.
  const show = (state, page = ipad) => page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await show('visible');
  await ipad.waitForTimeout(1500);
  check('back with the Mac unchanged, the iPad keeps its own', Object.keys(await groups(ipad)).join() === 'Scout' && !(await scout(ipad)).includes(kept), says(await scout(ipad)));
  await show('hidden');
  check('the Mac closes the third', await closeTab(mac, kept), says(await scout(mac)));
  await mac.waitForTimeout(3000);
  await show('visible');
  check('the iPad is back on the Mac\'s groups', await until(async () => Object.keys(await groups(ipad)).length === 3), Object.keys(await groups(ipad)).join());
  await aChatWorks(ipad);
  tabs = await scout(ipad);
  check('with none of the chats closed on the Mac', tabs.length === 1 && !side.some((id) => tabs.includes(id)), says(tabs));
  await ipad.screenshot({ path: path.join(shots, '5-ipad-back.png') });

  // ── the iPhone ──
  /** The chats' tabs in view and in front: on the iPhone one, whatever its panes hold. */
  const inFront = (page) => page.evaluate(() => [...document.querySelectorAll('[data-window-group] [data-testid="sortable-tab"][data-active="true"]')]
    .filter((tab) => tab.getBoundingClientRect().width > 0).map((tab) => tab.getAttribute('data-tab-id')));
  const only = async (group) => (await groups(mac))[group][0];
  const main = await only('main'); const lab = await only('voice-lab');
  const named = (id) => (id === main ? 'main' : id === lab ? 'voice-lab' : label(id));
  const shows = (id, ms) => until(async () => (await inFront(iphone)).join() === id, ms);
  const front = async () => (await inFront(iphone)).map(named).join();
  const closedOn = async (page) => (await hidden(page)).hidden.map((chat) => chat.sessionId).sort().join();
  /** What the engine keeps of the Mac and of the iPad: their panes with the stamps, and their closed chats. */
  const engineKeeps = async () => JSON.stringify([await layout(mac), await groups(mac), await closedOn(mac), await groups(ipad), await closedOn(ipad)]);
  const press = (page, id) => page.locator(`[data-tab-id="${id}"]`).click();
  const away = async (page, doing) => { await show('hidden', page); await doing(); await page.waitForTimeout(2500); await show('visible', page); };
  /** On the iPhone, as the user does it: the list, then the workspace. */
  const iphoneOpens = async (name) => {
    const target = iphone.locator('.fm-sidebody .fm-row--workspace').filter({ hasText: name }).first();
    if (!await target.isVisible().catch(() => false)) await iphone.locator('.fm-phone-sheet-button:visible').first().click();
    await target.click();
  };

  // The third side chat is open on the Mac again, and on the iPad; the iPad closes it and puts main in front.
  await away(ipad, () => mac.evaluate(async (id) => fetch(`/api/chats/${id}/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), kept));
  check('a chat brought back on the Mac is back on the iPad', await until(async () => (await scout(ipad)).includes(kept)), says(await scout(ipad)));
  await closeTab(ipad, kept);
  await ipad.getByRole('button', { name: 'Move voice-lab back' }).click();
  await press(ipad, main);
  await ipad.waitForTimeout(3000);
  await aChatWorks(mac); // a chat at work, the Mac open: neither is use
  const iphone = await open(iphoneContext, doorUrl);
  check('after the iPad was used last, the iPhone opens on its chat in front, that one alone', await shows(main, 30000), await front());
  await aChatWorks(iphone);
  check('with the iPad\'s open chats', Object.keys(await groups(iphone)).sort().join() === 'Scout,main', Object.keys(await groups(iphone)).join());
  const iphoneTabs = Object.values(await groups(iphone)).flat();
  check('and its closed ones, none of them back', await closedOn(iphone) === await closedOn(ipad) && !side.some((id) => iphoneTabs.includes(id)), says(await scout(iphone)));
  await iphone.screenshot({ path: path.join(shots, '6-iphone-from-ipad.png') });

  // The Mac used last.
  await away(iphone, () => press(mac, lab));
  check('after the Mac was used last, the iPhone is on the Mac\'s chat in front', await shows(lab), await front());
  await aChatWorks(iphone);
  check('with the Mac\'s open chats and its closed ones', JSON.stringify(await groups(iphone)) === JSON.stringify(await groups(mac))
    && await closedOn(iphone) === await closedOn(mac) && (await scout(iphone)).includes(kept), says(await scout(iphone)));
  await iphone.screenshot({ path: path.join(shots, '7-iphone-from-mac.png') });

  // The iPhone's own: another chat, a chat closed there. Nothing of it goes anywhere.
  await away(ipad, async () => {}); // the iPad is back on the Mac's groups first: the Mac put another one in front
  await ipad.waitForTimeout(4000);
  const before = await engineKeeps();
  await iphoneOpens('main');
  check('the iPhone opens another chat', await shows(main), await front());
  await iphone.evaluate(async (id) => fetch(`/api/chats/${id}/hide`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), kept);
  check('and closes one', await until(async () => !(await scout(iphone)).includes(kept)), says(await scout(iphone)));
  await aChatWorks(iphone);
  await away(ipad, async () => {});
  await ipad.waitForTimeout(1500);
  check('the Mac and the iPad are as they were, also once the iPad is back', await engineKeeps() === before);
  await away(iphone, async () => {});
  await iphone.waitForTimeout(1500);
  check('back with nothing used elsewhere, the iPhone keeps its own', (await front()) === 'main' && !(await scout(iphone)).includes(kept), await front());

  // Both open: the iPad puts another chat in front, the iPhone stays, and takes it on its next return.
  await ipad.getByRole('button', { name: 'Move voice-lab back' }).click();
  await press(ipad, (await scout(ipad))[0]);
  await ipad.waitForTimeout(2500);
  check('the iPad used while the iPhone is open: the iPhone stays on its chat', (await front()) === 'main', await front());
  check('and the Mac has nothing of either', JSON.stringify(await layout(mac)) === JSON.stringify(JSON.parse(before)[0]));
  await away(iphone, async () => {});
  check('on its return it is on the iPad\'s', await shows((await scout(ipad))[0]) && Object.keys(await groups(iphone)).sort().join() === 'Scout,main', await front());
  await iphone.screenshot({ path: path.join(shots, '8-iphone-back.png') });
  // ── another app on the Mac ──
  const app = await open(await context({ viewport: { width: 1680, height: 950 } }), appUrl);
  const tell = (page, id, what) => page.evaluate(async ([chat, act]) => (await fetch(`/api/chats/${chat}/${act}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: '{}' })).ok, [id, what]);
  const appHas = (id) => async () => (await scout(app)).includes(id);
  const appHasNot = (id) => async () => (await scout(app)).length > 0 && !(await scout(app)).includes(id);
  await app.locator('[data-window-group]').nth(2).waitFor({ timeout: 60000 });
  await aChatWorks(app);
  check('another app opens on the Mac\'s groups and closed chats', JSON.stringify(await groups(app)) === JSON.stringify(await groups(mac))
    && await closedOn(app) === await closedOn(mac), says(await scout(app)));
  await app.screenshot({ path: path.join(shots, '9-app-opened.png') });
  check('the Mac closes a chat', await closeTab(mac, kept), says(await scout(mac)));
  await aChatWorks(mac);
  check('the app, open, keeps it', await appHas(kept)(), says(await scout(app)));
  await app.reload();
  check('opened again, it has it closed', await until(appHasNot(kept), 30000), says(await scout(app)));
  await aChatWorks(app);
  check('and a chat at work does not bring it back', await appHasNot(kept)(), says(await scout(app)));
  await tell(mac, kept, 'show');
  await mac.waitForTimeout(3000);
  check('brought back on the Mac, the app, open, does not follow', await appHasNot(kept)(), says(await scout(app)));
  await app.reload();
  check('opened again, the app has it open', await until(appHas(kept), 30000), says(await scout(app)));
  await app.waitForTimeout(3000);
  const macKeeps = async () => JSON.stringify([await layout(mac), await groups(mac), (await hidden(mac)).hidden.map((chat) => [chat.sessionId, chat.hiddenAt])]);
  const macKept = await macKeeps();
  check('the app closes a chat', await closeTab(app, kept), says(await scout(app)));
  await tell(app, closed1, 'show');
  await app.waitForTimeout(3000);
  check('what it closes and brings back changes nothing on the Mac', await macKeeps() === macKept);
  await app.reload();
  await until(async () => (await scout(app)).length > 0, 30000);
  await aChatWorks(app);
  check('opened again with the Mac unchanged, the app keeps its own', await appHasNot(kept)() && !(await closedOn(app)).includes(closed1), says(await scout(app)));
  await app.screenshot({ path: path.join(shots, '10-app-own.png') });

  // Arranged by hand, left, returned to after the Mac's panes changed; then opened again.
  await app.getByRole('button', { name: 'Move voice-lab back' }).click();
  await until(async () => !('voice-lab' in await groups(app)));
  const arranged = JSON.stringify(await groups(app));
  await away(app, async () => {
    await mac.getByRole('button', { name: 'Move main back' }).click();
    await until(async () => !('main' in await groups(mac)));
    await mac.waitForTimeout(3000);
  });
  await app.waitForTimeout(3000);
  check('left and returned to after the Mac\'s panes changed, the app keeps its arrangement', JSON.stringify(await groups(app)) === arranged, Object.keys(await groups(app)).join());
  await app.reload();
  check('opened again, it has the Mac\'s', await until(async () => JSON.stringify(await groups(app)) === JSON.stringify(await groups(mac)), 30000), Object.keys(await groups(app)).join());

  // An app limited to its own folder.
  const limitedContext = await context({ viewport: { width: 1680, height: 950 } });
  const own = JSON.stringify({ layout: { type: 'leaf', groupId: 'g1' }, focusedGroupId: 'g1',
    groups: { g1: { id: 'g1', activeTabId: main, tabOrder: [main], recentTabIds: [main] } } });
  await limitedContext.addInitScript((text) => { if (!localStorage.getItem('fire.split-layout')) localStorage.setItem('fire.split-layout', text); }, own);
  const limited = await open(limitedContext, limitedUrl);
  await limited.locator(`[data-tab-id="${main}"]`).waitFor({ timeout: 60000 });
  await limited.waitForTimeout(3000);
  const limitedTabs = Object.values(await groups(limited)).flat();
  check('an app limited to its folder keeps its own panes', limitedTabs.join() === main, limitedTabs.map(named).join());
  check('and has the Mac\'s closed chats', await closedOn(limited) === await closedOn(mac) && !!(await closedOn(mac)));
  check('no page error', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `all ${results.length} ok`);
process.exit(failed ? 1 : 0);
