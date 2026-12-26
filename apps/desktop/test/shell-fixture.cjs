// The shell's real main.cjs as Windows or Linux runs it, headless: a stand-in Electron records each window it builds
// and each switch it appends, uv finds Python at once, the engine reports its port and answers at once, and the fixture
// stops once the page window is up. It prints what it saw. desktop-integration.test.mts runs it in a scratch home:
//   SHELL_FIXTURE=linux|win32 SHELL_ROOT=<scratch folder> node apps/desktop/test/shell-fixture.cjs
const {EventEmitter} = require('node:events');
const Module = require('node:module');
const path = require('node:path');
const {PassThrough} = require('node:stream');
const {promisify} = require('node:util');

const root = process.env.SHELL_ROOT;
Object.defineProperty(process, 'platform', {value: process.env.SHELL_FIXTURE});
process.resourcesPath = path.join(root, 'resources');
const main = path.join(__dirname, '..', 'main.cjs');
const seen = {switches: [], windows: [], appUserModelId: null, dialog: null};

class BrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.seen = {icon: options.icon ?? null, backgroundColor: options.backgroundColor ?? null, bar: options.titleBarOverlay ?? null, bounds: [options.x, options.y, options.width, options.height]};
    seen.windows.push(this.seen);
    this.destroyed = false;
    this.webContents = Object.assign(new EventEmitter(), {isLoading: () => false, send() {}, setWindowOpenHandler() {},
      mainFrame: {}, executeJavaScript: async () => true});
  }
  loadFile(file, options) { Object.assign(this.seen, {file, hash: options?.hash ?? null}); }
  async loadURL() {} restore() {} show() { this.visible = true; } showInactive() { this.visible = true; } focus() {}
  maximize() {} isVisible() { return !!this.visible; } isMinimized() { return false; } isMaximized() { return false; }
  isFullScreen() { return false; } isFocused() { return false; }
  isDestroyed() { return this.destroyed; }
  getBounds() { return {x: 0, y: 0, width: 1040, height: 740}; }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('closed'); } }
}
const display = {bounds: {x: 0, y: 0, width: 1536, height: 864}, workArea: {x: 0, y: 0, width: 1536, height: 834}};
const electron = {
  app: {
    commandLine: {appendSwitch: (name, value) => seen.switches.push([name, value])},
    getVersion: () => '0.2.0', setPath() {}, requestSingleInstanceLock: () => true, on() {}, quit() {},
    setAppUserModelId: id => { seen.appUserModelId = id; },
    whenReady: () => Promise.resolve(),
  },
  BrowserWindow, ipcMain: {handle() {}},
  dialog: {showMessageBox: async (window, options) => { seen.dialog = options.message; return {response: 2}; }},
  Menu: {buildFromTemplate: () => ({}), setApplicationMenu() {}},
  nativeImage: {createFromPath: () => ({resize: () => ({})})},
  nativeTheme: {shouldUseDarkColors: false, on() {}, off() {}},
  net: {isOnline: () => true},
  Notification: {isSupported: () => false},
  powerMonitor: {on() {}}, powerSaveBlocker: {start: () => 1, stop() {}},
  screen: {on() {}, getPrimaryDisplay: () => display, getDisplayMatching: () => display},
  session: {fromPartition: () => ({webRequest: {onBeforeRequest() {}}, setPermissionCheckHandler() {},
    setPermissionRequestHandler() {}, on() {}, cookies: {set: async () => {}}})},
  shell: {openPath: async () => '', openExternal: async () => {}},
  Tray: class { on() {} setToolTip() {} setContextMenu() {} destroy() {} },
};
class Payloads {
  constructor(folder) { this.root = folder; this.state = {current: 'v1'}; }
  async prepareNewest() { return false; } async prepare() {} async check() {} status() { return {}; } async stage() {}
}
const execFile = () => { throw Error('the shell runs uv through promisify(execFile)'); };
execFile[promisify.custom] = async () => ({stdout: path.join(root, 'python') + '\n'});
const child = {...require('node:child_process'), execFile, spawn: () => {
  const broker = Object.assign(new EventEmitter(), {stdin: new PassThrough(), stdout: new PassThrough()});
  queueMicrotask(() => broker.stdout.write('{"port":18848}\n'));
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
(function wait() {
  if (seen.windows.length < 2 && !seen.dialog && Date.now() < end) return setTimeout(wait, 20);
  process.stdout.write(JSON.stringify(seen) + '\n');
  process.exit(0);
})();
