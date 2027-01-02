// The shell's real main.cjs as Windows or Linux runs it, headless: a stand-in Electron records each window it builds
// and each switch it appends, uv finds Python at once, the engine reports its port and answers at once, and the fixture
// stops once the page window is up. It prints what it saw. desktop-integration.test.mts runs it in a scratch home:
//   SHELL_FIXTURE=linux|win32 SHELL_ROOT=<scratch folder> node apps/desktop/test/shell-fixture.cjs
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const {PassThrough} = require('node:stream');
const {promisify} = require('node:util');

const root = process.env.SHELL_ROOT;
Object.defineProperty(process, 'platform', {value: process.env.SHELL_FIXTURE});
if (process.env.SHELL_ARGS) process.argv.push(...process.env.SHELL_ARGS.split(' '));
process.env.TEMP = root;  // where os.tmpdir() looks as Windows
process.resourcesPath = path.join(root, 'resources');
const main = path.join(__dirname, '..', 'main.cjs');
const seen = {switches: [], windows: [], appUserModelId: null, dialog: null};

const heard = {};

class WebContentsView {
  constructor() { this.webContents = Object.assign(new EventEmitter(), {isLoading: () => false, executeJavaScript: async () => true, close() {}}); }
  setBounds() {} setBackgroundColor() {}
}
class BrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.seen = {title: options.title ?? null, show: options.show, shown: false, steps: [], maximized: false, icon: options.icon ?? null, backgroundColor: options.backgroundColor ?? null, bar: options.titleBarOverlay ?? null, bounds: [options.x, options.y, options.width, options.height]};
    this.seen.themeSource = electron.nativeTheme.themeSource;
    seen.windows.push(this.seen);
    (seen.windowsNow ??= []).push(this);
    this.destroyed = false;
    if (options.webPreferences.preload) seen.page = this;
    this.webContents = Object.assign(new EventEmitter(), {isLoading: () => false, send() {}, setWindowOpenHandler() {},
      mainFrame: {url: 'http://127.0.0.1:18848/'}, executeJavaScript: async code => { if (code === '[innerWidth, innerHeight]') return [1040, 740]; if (code.includes('fonts.ready')) { await new Promise(done => setTimeout(done, 100)); this.step('drawn with its font'); } return true; }, capturePage: async () => {}, loadURL: async () => {}, focus() {}, navigationHistory: {clear() {}}});
    // Linux's splash: a cover on the main window. What it loads is the window's.
    this.contentView = Object.assign(new EventEmitter(), {getBounds: () => this.getBounds(), removeChildView: () => { this.seen.uncovered = true; }, addChildView: view => {
      // It takes a while to draw what it has loaded.
      view.webContents.executeJavaScript = async code => { if (code.includes('requestAnimationFrame')) { await new Promise(done => setTimeout(done, 200)); this.step('drawn'); } return true; };
      view.webContents.loadFile = (file, {hash}) => { Object.assign(this.seen, {file, hash}); setTimeout(() => view.webContents.emit('did-finish-load')); };
    }});
  }
  loadFile(file, options) { Object.assign(this.seen, {file, hash: options?.hash ?? null}); setTimeout(() => { this.emit('ready-to-show'); this.webContents.emit('did-finish-load'); }); }
  async loadURL() {} restore() {} show() { this.visible = this.seen.shown = true; this.since = Date.now(); this.step('shown'); } hide() { this.visible = false; }
  // How it came onto the screen, and whether the updating window had been told to go by then.
  step(name) { this.seen.steps.push(name + (fs.existsSync(path.join(root, 'local/Fire/app-update/opened')) ? ', told' : '')); }
  setOpacity(value) { this.step('opacity ' + value); } showInactive() { this.visible = true; } focus() {}
  maximize() { this.seen.maximized = true; this.step('maximized'); } isVisible() { return !!this.visible; } isMinimized() { return false; } isMaximized() { return false; }
  isFullScreen() { return false; } isFocused() { return false; } hookWindowMessage() {}
  setMinimumSize() {} setMenu() {} setMenuBarVisibility() {} isDestroyed() { return this.destroyed; }
  getBounds() { return {x: 0, y: 0, width: 1040, height: 740}; } getContentBounds() { return this.getBounds(); }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('closed'); } }
}
const display = {bounds: {x: 0, y: 0, width: 1536, height: 864}, workArea: {x: 0, y: 0, width: 1536, height: 834}};
const electron = {
  app: {
    commandLine: {getSwitchValue: () => '', appendSwitch: (name, value) => seen.switches.push([name, value])},
    getVersion: () => '0.2.0', getPreferredSystemLanguages: () => [], getPath: name => ['documents', 'home'].includes(name) ? path.join(root, name) : seen.userData, setPath: (name, folder) => { seen.userData = folder; }, requestSingleInstanceLock: () => true, on() {}, quit() {}, exit: () => { seen.exited = true; seen.stood = Date.now() - seen.windowsNow?.[0]?.since; },
    setAppUserModelId: id => { seen.appUserModelId = id; },
    whenReady: () => Promise.resolve(),
  },
  BrowserWindow, WebContentsView, ipcMain: {handle: (channel, act) => { heard[channel] = act; }, on: (channel, act) => { heard[channel] = act; }},
  dialog: {showMessageBox: async (window, options) => { seen.dialog = options.message; return {response: 2}; }},
  Menu: {buildFromTemplate: () => ({}), setApplicationMenu: menu => { seen.menu = menu; }},
  nativeImage: {createFromPath: () => ({resize: () => ({})})},
  nativeTheme: {shouldUseDarkColors: false, on() {}, off() {}, themeSource: 'system'},
  net: {isOnline: () => true},
  Notification: {isSupported: () => false},
  powerMonitor: {on() {}}, powerSaveBlocker: {start: () => 1, stop() {}},
  screen: {on() {}, getPrimaryDisplay: () => display, getDisplayMatching: () => display},
  session: {fromPartition: () => ({availableSpellCheckerLanguages: [], setSpellCheckerLanguages() {}, webRequest: {onBeforeRequest() {}}, setPermissionCheckHandler() {},
    setPermissionRequestHandler() {}, on() {}, cookies: {set: async () => {}}})},
  shell: {openPath: async () => '', openExternal: async () => {}},
  Tray: class { on() {} setToolTip() {} setContextMenu() {} destroy() {} },
};
class Payloads {
  constructor(folder) { this.root = folder; this.state = {current: 'v1'}; }
  async prepareNewest() { return false; } async prepare() {} async check() {} status() { return {}; } async stage() {} name() { return this.state.current; }
}
const execFile = () => { throw Error('the shell runs uv through promisify(execFile)'); };
execFile[promisify.custom] = async () => ({stdout: path.join(root, 'python') + '\n'});
const child = {...require('node:child_process'), execFile, spawn: () => {
  const broker = Object.assign(new EventEmitter(), {stdin: new PassThrough(), stdout: new PassThrough()});
  setTimeout(() => broker.stdout.write('{"port":18848}\n'), Number(process.env.SHELL_WAIT || 0));  // a real engine takes its time
  return broker;
}};
global.fetch = async () => ({ok: true, json: async () => ({origins: {fire: 'http://127.0.0.1:18848'}})});
const load = Module._load;
Module._load = function (request, parent) {
  if (request === 'electron') return electron;
  if (parent?.filename === main && request === 'node:child_process') return child;
  if (parent?.filename === main && request === './payload.cjs') return {Payloads};
  return load.apply(this, arguments);
};

require(main);
const end = Date.now() + 10000;
(async function wait() {
  if (seen.windows.length < 2 && !seen.windows[0]?.uncovered && !seen.dialog && !seen.exited && Date.now() < end) return setTimeout(wait, 20);
  if (process.env.SHELL_WAIT) await new Promise(done => setTimeout(done, Number(process.env.SHELL_WAIT)));
  seen.stands = process.cwd();
  // The page paints another mode (preload.cjs says it); a page that isn't Fire's is not listened to.
  const {webContents} = seen.page ?? {};
  seen.modes = webContents ? ['light', 'system', 'dark', undefined].map(mode => {
    heard['fire:mode']?.({sender: webContents, senderFrame: webContents.mainFrame}, mode);
    return electron.nativeTheme.themeSource;
  }) : [];
  if (webContents) heard['fire:mode']?.({sender: {}, senderFrame: {url: 'https://example.com/'}}, 'dark');
  seen.themeSource = electron.nativeTheme.themeSource;
  // The page asks for the update's state, reads it again, and says the user closed the notice.
  if (webContents) {
    const ask = message => heard['fire:command']({sender: webContents, senderFrame: webContents.mainFrame}, {type: 'update.status', ...message});
    await new Promise(done => setTimeout(done, 200));  // what the first window's opening reads and writes
    seen.refused = [];
    for (const message of [{type:'foreground',engine:1}, {type:'openExternal',url:'file:///tmp/x'},
        {type:'openExternal',url:'fire-activation:' + 'a'.repeat(32)}, {type:'openExternal',url:'vendor://settings'}]) {
      try { await ask(message); } catch { seen.refused.push(message.type); }
    }
    seen.failed = [await ask(), await ask(), await ask({seen: true}), await ask()].map(status => status.failed ?? null);
  }
  delete seen.page; delete seen.windowsNow;
  process.stdout.write(JSON.stringify(seen) + '\n');
  process.exit(0);
})();
