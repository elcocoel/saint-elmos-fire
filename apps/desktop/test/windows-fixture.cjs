// The shell's real main.cjs with Fire's windows, headless: a stand-in Electron keeps every window it builds (its
// bounds, focus, what it was sent, its key handler), the engine reports its port and answers at once, and a scenario
// drives the windows through the shell's own handlers (the page's bridge, New Window's keys, the tray, closing,
// quitting) and prints what it saw. windows.test.mts runs it in a scratch folder:
//   WINDOWS_SCENARIO=first|relaunch|restart|permissions|forward|behind|folders|files|menu WINDOWS_ROOT=<scratch folder> node apps/desktop/test/windows-fixture.cjs
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const {PassThrough} = require('node:stream');
const {promisify} = require('node:util');

const root = process.env.WINDOWS_ROOT;
const scenario = process.env.WINDOWS_SCENARIO;
Object.defineProperty(process, 'platform', {value: process.env.WINDOWS_SYSTEM || 'linux'});
if (process.env.WINDOWS_CHIP) Object.defineProperty(process, 'arch', {value: process.env.WINDOWS_CHIP});
process.env.LOCALAPPDATA = path.join(root, 'share');
process.env.XDG_DATA_HOME = path.join(root, 'share');
process.env.XDG_STATE_HOME = path.join(root, 'state');
process.env.XDG_CACHE_HOME = path.join(root, 'cache');
process.resourcesPath = path.join(root, 'resources');
const main = path.join(__dirname, '..', 'main.cjs');
const ORIGIN = 'http://127.0.0.1:18848';
const display = {x: 0, y: 0, width: 1536, height: 834};
// The displays: one as Windows and X11 describe it, with a taskbar, unless the test gives others.
const screens = JSON.parse(process.env.WINDOWS_SCREENS || 'null') ?? [{bounds: {...display, height: 864}, workArea: display}];
const all = [];
let awake = false, mayCheck = null, mayRequest = null; // the shell's two permission handlers
let spelling = null, download = null, popped = null; // the dictionaries it asked for, its download handler, the menu it opened
let focused = null, ids = 0, command = null, identify = null, tray = null, broker = null;
const appEvents = {}, paths = {downloads: '/downloads'};

class WebContents extends EventEmitter {
  constructor() { super(); this.id = ++ids; this.mainFrame = {url: ''}; this.sent = []; this.reloads = 0; this.asked = []; }
  isLoading() { return false; } setWindowOpenHandler() {} // A page is blank the first two times it is asked.
  async loadURL(url) { this.mainFrame.url = url; }
  // Maximized, it takes the page a while to be as large as its window.
  async executeJavaScript(code) {
    if (code === '[innerWidth, innerHeight]') {
      const {width, height} = this.window.getContentBounds(), small = this.window.maximized && (this.small = (this.small ?? 0) + 1) < 20;
      this.window.steps.push(small ? 'page small' : 'page full');
      return small ? [width - 400, height - 200] : [width, height];
    }
    this.asked.push(!!this.window?.visible && !this.window.cover); return this.asked.length > 2; }
  async capturePage(part) { this.window?.steps.push('captured ' + part.width + 'x' + part.height); }
  send(name, event, detail) { this.sent.push([event, detail]); }
  downloadURL(url) { this.saved = url; }
  reload() { this.reloads++; } reloadIgnoringCache() { this.reloads++; }
  navigationHistory = {clear: () => { this.cleared = true; }}; loadFile() {} close() { this.closed = true; } focus() {}
}
// Linux's splash: a cover on the main window (its size, and whether it is there).
class WebContentsView { constructor() { this.webContents = new WebContents(); } setBounds(bounds) { this.bounds = bounds; } setBackgroundColor() {} }
class BrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    // As Electron: never smaller than its minimum, whatever is asked.
    this.setMinimumSize(options.minWidth ?? 0, options.minHeight ?? 0);
    const scaled = Number(process.env.WINDOWS_SCALED || 1); // the size worked out by another display's scaling
    this.bounds = this.atLeast({x: options.x, y: options.y, width: options.width * scaled, height: options.height * scaled});
    this.destroyed = false; this.visible = false; this.maximized = false; this.fullScreen = false;
    this.steps = [];  // how it came onto the screen
    this.webContents = new WebContents();
    this.webContents.window = this;
    this.contentView = Object.assign(new EventEmitter(), {getBounds: () => ({x: 0, y: 0, width: this.bounds.width, height: this.bounds.height}),
      addChildView: view => { this.cover = view; }, removeChildView: view => { if (this.cover === view) { this.cover = null; this.steps.push('uncovered'); } }});
    all.push(this);
  }
  get args() {
    // The main window is there before the engine's address: its page asks (preload.cjs).
    if (this.options.webPreferences?.preload && !this.options.webPreferences.additionalArguments.length) {
      const event = {sender: this.webContents, senderFrame: this.webContents.mainFrame};
      identify(event);
      return {window: event.returnValue?.window, caps: event.returnValue?.capabilities, origin: event.returnValue?.origin};
    }
    const read = prefix => this.options.webPreferences?.additionalArguments?.find(a => a.startsWith(prefix))?.slice(prefix.length);
    return {window: read('--fire-window=') && JSON.parse(read('--fire-window=')), caps: read('--fire-caps=') && JSON.parse(read('--fire-caps='))};
  }
  async loadURL(url) { this.webContents.mainFrame.url = url; }
  loadFile() {}
  show() { this.visible = true; this.steps.push('shown'); this.focus(); }
  hide() { this.visible = false; this.steps.push('hidden'); }
  setOpacity(value) { this.steps.push('opacity ' + value); }
  showInactive() { this.visible = true; }
  focus() { if (focused && focused !== this) focused.emit('blur'); focused = this; this.emit('focus'); }
  hookWindowMessage(code, heard) { (this.heard ??= {})[code] = heard; }
  setMenu(menu) { this.menu = menu; } setMenuBarVisibility(shown) { this.bar = shown; }
  setTitleBarOverlay() {} setBackgroundColor() {} maximize() { this.maximized = this.visible = true; this.steps.push('maximized'); } setFullScreen(on) { this.fullScreen = on; }
  isFocused() { return focused === this; } isVisible() { return this.visible; } isMinimized() { return !!this.minimized; }
  // As Electron on Windows: a minimised window comes back, one that is not loses maximized (on X11 it keeps it).
  restore() { if (this.minimized) this.minimized = false; else this.maximized = false; }
  isMaximized() { return this.maximized; } isFullScreen() { return this.fullScreen; }
  isDestroyed() { return this.destroyed; }
  getBounds() { return {...this.bounds}; } getContentBounds() { return this.getBounds(); }
  setMinimumSize(width, height) { this.least = {width, height}; }
  atLeast(b) { return {...b, width: Math.max(b.width, this.least.width), height: Math.max(b.height, this.least.height)}; }
  setBounds(bounds) { this.bounds = this.atLeast(bounds); this.emit('move'); }
  close() {
    const event = {defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }};
    this.emit('close', event);
    if (!event.defaultPrevented) this.destroy();
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (focused === this) focused = null;
    this.emit('closed');
    if (!all.some(w => !w.destroyed)) for (const h of appEvents['window-all-closed'] || []) h();
  }
}
const app = {
  commandLine: {appendSwitch() {}, getSwitchValue: name => name === 'ozone-platform' ? process.env.WINDOWS_DESKTOP || '' : ''}, getVersion: () => '0.2.3', getPreferredSystemLanguages: () => ['nl-NL', 'en-US'], isPackaged: true, requestSingleInstanceLock: more => { first.lock = more; return true; },
  setPath: (name, value) => { paths[name] = value; }, getPath: name => paths[name],
  setAppUserModelId() {}, whenReady: () => Promise.resolve(),
  on: (name, handler) => (appEvents[name] ??= []).push(handler),
  quit() {
    if (app.quitting) return;
    app.quitting = true;
    for (const h of appEvents['before-quit'] || []) h();
    for (const w of all.filter(w => !w.destroyed)) w.close();
  },
};
const electron = {
  app, BrowserWindow, WebContentsView, dialog: {showMessageBox: async () => ({response: 2})},
  ipcMain: {handle: (name, handler) => { if (name === 'fire:command') command = handler; }, on: (name, handler) => { if (name === 'fire:window') identify = handler; }},
  Menu: {buildFromTemplate: items => Object.assign(items, {popup: at => { popped = {items, at}; }}), setApplicationMenu() {}},
  nativeImage: {createFromPath: () => ({resize: () => ({})})},
  nativeTheme: {shouldUseDarkColors: false, on() {}, off() {}},
  net: {isOnline: () => true},
  Notification: class extends EventEmitter { static isSupported() { return true; } show() { this.emit('show'); } },
  powerMonitor: {on() {}}, powerSaveBlocker: {start: () => { awake = true; return 1; }, stop() { awake = false; }},
  screen: Object.assign(new EventEmitter(), {getPrimaryDisplay: () => screens[0], getDisplayMatching: () => screens[0], getAllDisplays: () => screens}),
  session: {fromPartition: () => ({availableSpellCheckerLanguages: ['en-US', 'nl'], setSpellCheckerLanguages: codes => { spelling = codes; }, webRequest: {onBeforeRequest() {}}, setPermissionCheckHandler(handler) { mayCheck = handler; },
    setPermissionRequestHandler(handler) { mayRequest = handler; }, on: (name, handler) => { if (name === 'will-download') download = handler; }, cookies: {set: async () => {}}})},
  shell: {openPath: async () => '', openExternal: async () => {}},
  Tray: class { on() {} setToolTip() {} setContextMenu(menu) { tray = menu; } destroy() {} },
};
const programs = {};  // where the shell keeps Fire's own programs, and for which system and chip
class Payloads {
  constructor(folder, seed, target) { this.root = folder; this.state = {current: 'v1'}; programs.payload = folder; programs.target = target; }
  async prepareNewest() { return false; } async prepare() {} async check() {} status() { return {}; } async stage() {}
  async painted() {} async rollback() { return false; } async clearBlame() {}
}
const execFile = () => { throw Error('the shell runs uv through promisify(execFile)'); };
execFile[promisify.custom] = async (command, args) => { programs.python = args?.at(-1); return {stdout: path.join(root, 'python') + '\n'}; };
const child = {...require('node:child_process'), execFile, spawn: (command, args, options) => {
  programs.uv = options.env.FIRE_UV_HOME;
  broker = Object.assign(new EventEmitter(), {stdin: new PassThrough(), stdout: new PassThrough()});
  queueMicrotask(() => broker.stdout.write('{"port":18848}\n'));
  return broker;
}};
global.fetch = async () => ({ok: true, json: async () => ({origins: {fire: ORIGIN}})});
const load = Module._load;
Module._load = function (request, parent) {
  if (request === 'electron') return electron;
  if (parent?.filename === main && request === 'node:child_process') return child;
  if (parent?.filename === main && request === './payload.cjs') return {Payloads};
  return load.apply(this, arguments);
};

const open = () => all.filter(w => !w.destroyed && w.webContents.mainFrame.url === ORIGIN && !w.cover);
const pageOf = key => open().find(w => w.args.window?.key === key);
const mainPage = () => pageOf('main');
const splashes = () => all.filter(w => !w.destroyed && (w.cover || (process.platform === 'win32' && !w.args.window)));
const ask = (w, message) => command({sender: w.webContents, senderFrame: w.webContents.mainFrame}, message)
  .then(value => ({value}), error => ({error: error.message}));
const keys = (w, input) => {
  const event = {defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }};
  w.webContents.emit('before-input-event', event, {type: 'keyDown', control: false, alt: false, shift: false, meta: false, ...input});
  return event.defaultPrevented;
};
const describe = w => ({key: w.args.window.key, number: w.args.window.number, title: w.options.title ?? null,
  bounds: w.getBounds(), visible: w.visible, focused: w.isFocused(), notify: w.args.caps.includes('notify'),
  windowCaps: w.args.caps.filter(c => c.startsWith('window'))});
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
async function until(test, ms = 5000) {
  const end = Date.now() + ms;
  while (!test()) { if (Date.now() > end) throw Error('timed out'); await settle(); }
}
const listFile = () => path.join(paths.userData, 'windows.json');
const saved = () => fs.existsSync(listFile()) ? JSON.parse(fs.readFileSync(listFile(), 'utf8')) : null;

async function first() {
  const seen = {};
  await until(() => mainPage()?.visible);
  const m = mainPage();
  seen.main = describe(m);
  seen.asked = m.webContents.asked;
  seen.opened = await ask(m, {type: 'window.open'});
  await until(() => open().length === 2);
  seen.keys = {altGr: keys(m, {control: true, alt: true, key: 'ń'}), shifted: keys(m, {control: true, shift: true, key: 'N'}),
    chord: keys(m, {control: true, alt: true, key: 'n'})};
  await until(() => open().length === 3);
  const [, second, third] = open();
  seen.windows = open().map(describe);
  const notice = {type: 'notify', title: 'x'}, permission = {type: 'notify.permission'};
  seen.notices = [await ask(m, permission), await ask(m, notice), await ask(m, {...permission, request: true}), await ask(m, notice)];
  seen.secondNotify = await ask(second, {type: 'notify', title: 'x'});
  seen.secondState = await ask(second, {type: 'window.state'});
  seen.list = await ask(third, {type: 'window.list'});
  seen.closeMain = await ask(second, {type: 'window.close', key: 'main'});
  third.setBounds({x: 300, y: 150, width: 900, height: 600});
  second.close();
  await settle();
  seen.afterClose = saved();
  seen.reopened = await ask(third, {type: 'window.open', focus: false});
  await until(() => open().length === 3);
  seen.focus = await ask(m, {type: 'window.focus', key: third.args.window.key});
  seen.focused = open().filter(w => w.isFocused()).map(w => w.args.window.number);
  seen.missing = await ask(m, {type: 'window.focus', key: 'nobody'});
  seen.tray = tray.map(i => i.label ?? i.type);
  seen.lastWindowsEvent = m.webContents.sent.filter(([name]) => name === 'windows').at(-1)?.[1];
  const fourth = open().find(w => w.args.window.number === 2);
  fourth.maximized = true; fourth.emit('maximize');
  app.quit();
  seen.saved = saved();
  seen.allClosed = all.every(w => w.destroyed);
  return seen;
}

// Every way a window opens, on the test's displays and with its saved list.
async function opening() {
  const look = w => ({bounds: {...w.bounds}, maximized: w.maximized});
  await until(() => splashes().length);
  const splash = look(splashes()[0]), steps = [...splashes()[0].steps];
  await until(() => mainPage()?.visible && open().length >= 2);
  await settle();
  const seen = {splash, ...(process.env.WINDOWS_DESKTOP != null && {steps}), main: look(mainPage()), saved: look(open()[1])};
  await ask(mainPage(), {type: 'window.open'});
  await until(() => open().length === 3);
  await settle();
  return {...seen, added: look(open()[2])};
}

// A right-click in Fire's window, and the pictures saved from it.
async function menu() {
  await until(() => mainPage()?.visible);
  const w = mainPage(), contents = w.webContents;
  const click = more => {
    popped = null;
    contents.emit('context-menu', {}, {x: 40, y: 50, linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', misspelledWord: '',
      dictionarySuggestions: [], isEditable: false, editFlags: {}, menuSourceType: 'mouse', ...more});
    return popped;
  };
  const offered = [];
  const refused = url => {
    let stopped = false;
    download({preventDefault() { stopped = true; }}, {getURL: () => url, getFilename: () => 'a.png', getSavePath: () => '/pictures/b.png',
      setSaveDialogOptions: options => offered.push(options.defaultPath), once: (_done, ended) => ended({}, 'completed')}, contents);
    return stopped;
  };
  const picture = 'data:image/png;base64,AAAA', seen = {spelling, bar: w.bar, keys: w.menu[0].submenu.map(row => row.role)};
  seen.nothing = click({});
  const text = click({isEditable: true, misspelledWord: 'luanch', dictionarySuggestions: ['launch']});
  seen.text = {rows: text.items.length, x: text.at.x, y: text.at.y, own: text.at.window === w};
  seen.before = refused(picture);
  click({mediaType: 'image', hasImageContents: true, srcURL: picture}).items.at(-1).click();
  seen.asked = contents.saved === picture;
  seen.saves = [refused(picture), refused(picture), refused('blob:' + ORIGIN + '/1'), refused('https://example.com/a.png')];
  seen.offered = offered;
  return seen;
}

// The large display goes away while three windows are open: one plain, one maximized, one that fits what is left.
async function unplugged() {
  await until(() => mainPage()?.visible && open().length >= 3);
  await until(() => !splashes().length);
  const [m, big, fits] = open();
  const before = open().map(w => w.getBounds());
  screens.splice(0, 1);
  electron.screen.emit('display-removed', {}, {});
  await new Promise(resolve => setTimeout(resolve, 700));
  const after = open().map(w => w.getBounds());
  big.maximized = false; big.emit('unmaximize');
  await new Promise(resolve => setTimeout(resolve, 200));
  return {before, after, unmaximized: big.getBounds(), kept: fits.getBounds(), main: m.getBounds()};
}

async function relaunch() {
  await until(() => mainPage()?.visible);
  await until(() => open().length >= 2);
  await settle();
  const seen = {windows: open().map(describe), maximized: open().map(w => w.maximized), saved: saved()};
  seen.keys = {chord: keys(open()[1], {control: true, alt: true, key: 'N'})};
  await until(() => open().length === seen.windows.length + 1);
  seen.added = describe(open().at(-1));
  return seen;
}

const later = async w => { await new Promise(done => setTimeout(done, 2300)); return w.steps; };
async function restart() {
  const seen = {};
  await until(() => mainPage()?.visible && tray.find(i => i.label === 'New Window').enabled);
  await ask(mainPage(), {type: 'window.open'});
  await until(() => open().length === 2);
  seen.under = splashes().length;
  await until(() => !splashes().length);
  mainPage().setBounds({x: 300, y: 60, width: 900, height: 600});
  mainPage().maximized = true; mainPage().emit('maximize');
  await ask(mainPage(), {type: 'voice.state', active: true});
  seen.voice = awake;
  const key = open()[1].args.window.key, main = mainPage(), before = all.length;
  broker.stdout.write(JSON.stringify({generation: 1, exit: 1}) + '\n');
  await until(() => open().length === 0);
  const [covered] = splashes();
  const during = {voice: awake, tray: tray[0].label, splash: !!covered, shown: covered?.options.show, same: covered === main, added: all.length - before, page: main.webContents.mainFrame.url, asks: main.args.window ?? null, maximized: covered?.maximized,
    bounds: covered?.getBounds(), cover: covered?.cover?.bounds, saved: saved()};
  const {cover} = covered;
  if (cover) { covered.setBounds({...covered.getBounds(), width: 1000}); covered.contentView.emit('bounds-changed'); during.follows = cover.bounds.width; }
  await until(() => open().length === 2, 8000);
  return {...seen, during, gone: cover?.webContents.closed, steps: await later(mainPage()), still: mainPage() === main, back: main.webContents.cleared, after: open().map(describe), sameKey: open()[1].args.window.key === key};
}

// Fire started again, the tray's Open Fire and a page's window.focus, on a maximized window: in front, plain and minimised.
async function forward() {
  await until(() => mainPage()?.visible && !splashes().length);
  const m = mainPage(), seen = {};
  const ways = {again: () => appEvents['second-instance'].forEach(h => h()), tray: () => tray.find(i => i.label === 'Open Fire').click(),
    focus: () => ask(m, {type: 'window.focus', key: 'main'})};
  for (const [name, act] of Object.entries(ways)) for (const minimized of [false, true]) {
    Object.assign(m, {maximized: true, minimized});
    focused = null;
    await act();
    seen[name + (minimized ? ' minimised' : '')] = [m.maximized, m.minimized, m.isFocused()];
  }
  return seen;
}

// Files opened with Fire: the one it was started with, then two from a second start, with a second window open.
async function files() {
  const seen = {held: first.lock.files.length};
  await until(() => mainPage()?.visible && tray.find(i => i.label === 'New Window').enabled);
  const m = mainPage(), take = async w => (await ask(w, {type: 'files.opened'}));
  const told = () => m.webContents.sent.filter(([name]) => name === 'files.opened').length;
  seen.told = told();
  seen.first = await take(m); seen.again = await take(m);
  await ask(m, {type: 'window.open'});
  await until(() => open().length === 2);
  m.minimized = true;
  appEvents['second-instance'].forEach(h => h({}, [], '', {files: ['/x/b.md', '/x/c d.pdf']}));
  seen.forward = [m.minimized, m.isFocused()];
  seen.toldAgain = told() - seen.told;
  seen.second = await take(open()[1]);
  seen.more = await take(m);
  return seen;
}

// Windows opened Fire behind the window the user works in: Electron says it has the focus, WM_NCACTIVATE that it does not.
async function behind() {
  await until(() => mainPage()?.visible && !splashes().length);
  const m = mainPage(), seen = {electron: m.isFocused()};
  const told = () => m.webContents.sent.filter(([name]) => name === 'window.state').at(-1)?.[1].focused;
  for (const [name, active] of [['behind', 0], ['front', 1], ['left', 0]]) {
    m.heard[0x86](Buffer.from([active, 0, 0, 0, 0, 0, 0, 0]));
    await settle();
    seen[name] = [told(), (await ask(m, {type: 'window.state'})).value.focused];
  }
  return seen;
}

async function folders() {
  await until(() => mainPage()?.visible);
  return {target: programs.target, payload: path.relative(root, programs.payload), uv: path.relative(root, programs.uv), python: programs.python};
}

// What Fire's own page, a frame in it, another site's page and a window that isn't Fire's may do.
async function permissions() {
  await until(() => mainPage()?.visible);
  const own = mainPage().webContents, stranger = new WebContents();
  stranger.mainFrame.url = ORIGIN;
  const asked = (wc, permission, {url = ORIGIN + '/', main = true, mediaTypes} = {}) => {
    let granted = null;
    mayRequest(wc, permission, value => { granted = value; }, {requestingUrl: url, isMainFrame: main, mediaTypes});
    return [granted, mayCheck(wc, permission, permission === 'media' ? new URL(url).origin : url,
      {isMainFrame: main, requestingUrl: url, mediaType: mediaTypes?.[0]})];
  };
  const write = 'clipboard-sanitized-write', other = 'http://127.0.0.1:9999/';
  const seen = {write: asked(own, write), read: asked(own, 'clipboard-read'), frame: asked(own, write, {main: false}),
    otherSite: asked(own, write, {url: other}), noAddress: mayCheck(own, write, '', {isMainFrame: true}),
    stranger: asked(stranger, write), microphone: asked(own, 'media', {mediaTypes: ['audio']}),
    camera: asked(own, 'media', {mediaTypes: ['video']}), location: asked(own, 'geolocation')};
  own.mainFrame.url = other;
  seen.left = asked(own, write);
  return seen;
}

if (process.env.WINDOWS_SAVED) {
  const folder = path.join(root, 'share', 'Fire', 'shell');
  fs.mkdirSync(folder, {recursive: true}); fs.writeFileSync(path.join(folder, 'windows.json'), process.env.WINDOWS_SAVED);
}
require(main);
({first, opening, unplugged, relaunch, restart, permissions, forward, behind, folders, files, menu})[scenario]().then(seen => {
  process.stdout.write(JSON.stringify(seen) + '\n');
  process.exit(0);
}, error => {
  process.stdout.write(JSON.stringify({error: error.stack}) + '\n');
  process.exit(1);
});
