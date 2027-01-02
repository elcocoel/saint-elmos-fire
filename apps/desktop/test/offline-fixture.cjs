// One launch of the shell's real main.cjs, payload.cjs and broker.py on a machine folder the test made, headless: only
// Electron, the uv that names Python and the feed are stand-ins. The engine folders are the test's. It ends once Fire's
// page is asked for, or at LAUNCH_LIMIT, and prints what the splash said and when, and what the page reads of updates. offline-update.test.mts runs it:
//   LAUNCH_ROOT=<folder> LAUNCH_AS=linux|win32 LAUNCH_PYTHON=<python> node apps/desktop/test/offline-fixture.cjs
// <folder>/network holds up, slow or down; with LAUNCH_BACK the internet is back once the splash says it waits.
const crypto = require('node:crypto');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const {promisify} = require('node:util');

const root = process.env.LAUNCH_ROOT, main = path.join(__dirname, '..', 'main.cjs');
Object.defineProperty(process, 'platform', {value: process.env.LAUNCH_AS});
Object.defineProperty(process, 'arch', {value: 'x64'});
process.resourcesPath = path.join(root, 'resources');
const network = () => fs.readFileSync(path.join(root, 'network'), 'utf8');
const began = Date.now(), lines = [], quits = [];
let page = null, broker = null, dialog = null, command = null, open = null;

/** Anything of Electron's that this launch only passes through. */
const nothing = (own = {}) => new Proxy(own, {get: (it, name) => name in it ? it[name] : name === 'then' ? undefined : () => undefined});
const contents = () => Object.assign(new EventEmitter(), {isLoading: () => false, send() {}, setWindowOpenHandler() {}, mainFrame: {}, focus() {},
  close() {}, navigationHistory: {clear() {}}, capturePage: async () => {}, loadURL: async () => {},
  loadFile() { setTimeout(() => this.emit('did-finish-load')); },
  executeJavaScript: async code => {
    if (!code.includes('progress(')) return true;
    const [line] = JSON.parse('[' + code.slice(code.indexOf('progress(') + 9, -1) + ']');
    if (lines.at(-1)?.line !== line) lines.push({line, at: Date.now() - began});
    if (process.env.LAUNCH_BACK && /^Waiting|Trying again…$/.test(line)) fs.writeFileSync(path.join(root, 'network'), 'up');
  }});
class WebContentsView { constructor() { this.webContents = contents(); this.webContents.loadFile = () => setTimeout(() => this.webContents.emit('did-finish-load')); } setBounds() {} setBackgroundColor() {} }
class BrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.webContents = contents();
    this.contentView = Object.assign(new EventEmitter(), {getBounds: () => options, addChildView() {}, removeChildView() {}});
    return new Proxy(this, {get: (it, name) => name in it ? it[name] : /^(is|set|hook|show|hide|focus|max|min|restore|remove)/.test(String(name)) ? () => false : undefined});
  }
  getBounds() { return {x: 0, y: 0, width: 1040, height: 740}; }
  loadFile() { setTimeout(() => { this.emit('ready-to-show'); this.webContents.emit('did-finish-load'); }); }
  async loadURL(url) { if (/^http:/.test(url)) { open = this.webContents; open.mainFrame.url = url; page ??= Date.now() - began; } }
  destroy() { this.emit('closed'); }
}
const area = {x: 0, y: 0, width: 1536, height: 834}, display = {bounds: area, workArea: area};
const electron = {
  app: nothing({commandLine: nothing(), getVersion: () => '0.2.0', getPreferredSystemLanguages: () => [], getPath: () => root, requestSingleInstanceLock: () => true, whenReady: async () => {},
    on: (name, act) => { if (name === 'before-quit') quits.push(act); }}),
  BrowserWindow, WebContentsView, ipcMain: nothing({handle: (_, answer) => { command = answer; }}), Menu: nothing(), Notification: {isSupported: () => false},
  nativeImage: {createFromPath: () => ({resize: () => ({})})}, nativeTheme: nothing({shouldUseDarkColors: false}),
  net: {isOnline: () => network() !== 'down'}, powerMonitor: nothing(), powerSaveBlocker: nothing(), shell: nothing(), clipboard: nothing(),
  screen: nothing({getPrimaryDisplay: () => display, getDisplayMatching: () => display, getAllDisplays: () => [display]}),
  session: {fromPartition: () => nothing({availableSpellCheckerLanguages: [], webRequest: nothing(), cookies: {set: async () => {}}})}, Tray: class { constructor() { return nothing({on() {}}); } },
  dialog: {showMessageBox: (_, options) => { dialog = options.message; return new Promise(() => {}); }},
};
// uv names the Python that is on this machine; the broker and all it starts are real processes.
const real = require('node:child_process');
const execFile = () => { throw Error('the shell runs uv through promisify(execFile)'); };
execFile[promisify.custom] = async () => ({stdout: process.env.LAUNCH_PYTHON + '\n'});
const child = {...real, execFile, spawn: (...args) => (broker = real.spawn(...args))};
// The feed answers from <folder>/feed while there is internet. No release here is signed with Fire's key.
crypto.verify = () => true;
const ask = global.fetch;
global.fetch = async (url, options) => {
  if (new URL(url).hostname === '127.0.0.1') return ask(url, options);
  if (network() === 'down') throw TypeError('fetch failed');
  try { return new Response(fs.readFileSync(path.join(root, 'feed', path.basename(new URL(url).pathname)))); }
  catch { return new Response('', {status: 404}); }
};
const load = Module._load;
Module._load = function (request, parent) {
  if (request === 'electron') return electron;
  if (parent?.filename === main && request === 'node:child_process') return child;
  return load.apply(this, arguments);
};

require(main);
(async () => {
  while (page == null && !dialog && Date.now() - began < Number(process.env.LAUNCH_LIMIT || 40000)) await new Promise(done => setTimeout(done, 20));
  // What Settings and the rail's link read, asked as the page does.
  const update = open && await command({sender: open, senderFrame: open.mainFrame}, {type: 'update.status'});
  const closed = broker && new Promise(done => broker.once('close', done));
  for (const act of quits) act();
  await closed;
  process.stdout.write(JSON.stringify({page, dialog, lines, update}) + '\n', () => process.exit(0));
})();
