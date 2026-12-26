// The shell's real launch() (main.cjs, unchanged) on Windows and Linux, headless: Electron, the payload store and the
// broker spawn are stand-ins. uv is a stand-in script that the shell's own execFile runs (with its signal, timeout and
// exit codes) through this Node at the execFile boundary, so it works the same on every system; a helper that is
// missing or that the machine refuses reaches the real execFile untouched. Each scenario runs in its own Node process
// and reports what the splash said, what uv was asked, what was spawned and what dialog showed. A last check runs the
// pinned uv itself, when this machine has it, on the shell's own `python find` arguments.
//   node --test apps/desktop/tests/launch.cjs
const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

const MAIN = path.join(__dirname, '..', 'main.cjs');
const MARK = '// stand-in uv\n';
const words = require('../said.cjs');
const FULL = words.NO_ROOM;
const TAKEN = 'Another program on this computer is using the connection Fire needs. Restart this computer, then open Fire again.';
const LINE = {starting: 'Starting…', setup: 'Setting up on this machine. This happens once.',
  offline: 'Setting up needs the internet. It goes on by itself when the connection is back.',
  setupFailed: words.SETUP};

if (process.env.LAUNCH_FIXTURE) fixture(process.env.LAUNCH_FIXTURE).catch(error => {
  process.stdout.write(JSON.stringify({error: error.stack}) + '\n');
  process.exitCode = 1;
});

// ---- The child: one scenario against the shell ----
async function fixture(scenario) {
  const Module = require('node:module');
  const {EventEmitter} = require('node:events');
  const {PassThrough} = require('node:stream');
  const {promisify} = require('node:util');
  const realChild = require('node:child_process');
  const root = process.env.LAUNCH_ROOT;
  const platform = scenario.startsWith('linux') ? 'linux' : 'win32';
  Object.defineProperty(process, 'platform', {value: platform});
  process.env.LOCALAPPDATA = path.join(root, 'local');
  process.env.XDG_DATA_HOME = path.join(root, 'xdg-data');
  process.env.XDG_STATE_HOME = path.join(root, 'xdg-state');
  process.env.XDG_CACHE_HOME = path.join(root, 'xdg-cache');
  process.env.VIRTUAL_ENV = path.join(root, 'someone-elses-venv');
  const resources = path.join(root, 'resources');
  process.resourcesPath = resources;
  const network = path.join(root, 'network');
  const setNetwork = mode => fs.writeFileSync(network, mode);
  const t0 = Date.now();
  let counted = 0;
  const lines = [], dialogs = [], spawns = [], events = {}, windows = [];
  const display = scenario.endsWith('small-display')
    ? {x: 0, y: 0, width: 911, height: 480}
    : {x: 0, y: 0, width: 1536, height: 834};
  const nextDisplay = {x: -960, y: 40, width: 960, height: 540};
  const checkWindows = scenario.endsWith('-display');
  let quitAt = null, dialogAnswer = () => ({response: 3}), copied = '';
  const engineLog = platform === 'win32' ? path.join(root, 'local/Fire/logs/engine.log')
    : path.join(root, 'xdg-state/Fire/logs/engine.log');

  const shown = area => ({bounds: {...area, height: area.height + 30}, workArea: area}); // a taskbar at its foot
  class Win extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      windows.push(options);
      this.destroyed = false;
      this.webContents = Object.assign(new EventEmitter(), {
        isLoading: () => false, send() {}, setWindowOpenHandler() {}, mainFrame: {},
        executeJavaScript: code => {
          const [line] = JSON.parse('[' + code.slice(code.indexOf('progress(') + 9, -1) + ']');
          if (lines.at(-1)?.line !== line) lines.push({line, at: Date.now() - t0});
          return Promise.resolve();
        }});
    }
    loadFile() {} loadURL() {} restore() {} show() {} focus() {} setMenu() {} removeMenu() {} isDestroyed() { return this.destroyed; }
    setMinimumSize() {} setBounds(bounds) { Object.assign(this.options, bounds); } showInactive() {} maximize() {} isVisible() { return true; } isMinimized() { return false; } isMaximized() { return false; }
    isFullScreen() { return false; } isFocused() { return false; }
    getBounds() { return this.options; }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('closed'); } }
  }
  const app = {
    getVersion: () => '0.1.80', setPath() {}, setAppUserModelId() {}, requestSingleInstanceLock: () => true,
    commandLine: {appendSwitch() {}},
    on: (name, handler) => (events[name] ??= []).push(handler),
    whenReady: () => Promise.resolve(),
    quit() { if (quitAt == null) { quitAt = Date.now() - t0; for (const h of events['before-quit'] || []) h(); } },
  };
  const electron = {
    clipboard: {writeText: text => { copied = text; }},
    app, BrowserWindow: Win, ipcMain: {handle() {}},
    Menu: {buildFromTemplate: () => ({}), setApplicationMenu() {}},
    nativeImage: {createFromPath: () => ({resize: () => ({})})},
    nativeTheme: {shouldUseDarkColors: false, on() {}, off() {}},
    net: {isOnline: () => fs.readFileSync(network, 'utf8') !== 'down'},
    Notification: class { static isSupported() { return false; } },
    powerMonitor: {on() {}}, powerSaveBlocker: {start: () => 1, stop() {}},
    screen: {
      on() {},
      getPrimaryDisplay: () => shown(display),
      getAllDisplays: () => [display, nextDisplay].filter(Boolean).map(shown),
      getDisplayMatching: () => shown(scenario.endsWith('small-display') ? nextDisplay : display),
    },
    session: {fromPartition: () => ({webRequest: {onBeforeRequest() {}}, setPermissionCheckHandler() {},
      setPermissionRequestHandler() {}, on() {}, cookies: {set: async () => {}}})},
    shell: {openPath: async () => '', openExternal: async () => {}},
    Tray: class { on() {} setToolTip() {} setContextMenu() {} destroy() {} },
    dialog: {showMessageBox: async (w, options) => {
      dialogs.push({message: options.message, detail: options.detail, at: Date.now() - t0});
      return dialogAnswer(dialogs.length);
    }},
  };
  class Payloads {
    constructor(root) { this.root = root; this.state = {current: 'v1'}; }
    async prepareNewest() { return false; } async prepare() {} async check() {} status() { return {}; }
    async stage() {} async painted() {} async rollback() { return false; } async clearBlame() {}
    async countSetupFailure() { counted++; return 1; }
  }
  // The stand-in is a script, not a program: this Node runs it, with the shell's own arguments and options.
  const standIn = file => { try { return fs.readFileSync(file, 'utf8').startsWith(MARK); } catch { return false; } };
  const boundary = (file, args, options) => standIn(file) ? [process.execPath, [file, ...args], options] : [file, args, options];
  function execFile(file, args, options, callback) { return realChild.execFile(...boundary(file, args, options), callback); }
  execFile[promisify.custom] = (file, args, options) => promisify(realChild.execFile)(...boundary(file, args, options));
  const child = {...realChild, execFile, spawn: (cmd, args) => {
    spawns.push({cmd, args, at: Date.now() - t0});
    const process = Object.assign(new EventEmitter(), {stdin: new PassThrough(), stdout: new PassThrough()});
    if (checkWindows) queueMicrotask(() => process.stdout.write('{"port":18848}\n'));
    // The engine's setup stops for a reason of this machine's, every time (broker.py: `stopped`, then exit 78).
    if (scenario === 'setup-full') {
      queueMicrotask(() => process.stdout.write('{"port":18848}\n'));
      process.stdin.on('data', data => String(data).trim().split('\n').map(JSON.parse).filter(m => m.generation).forEach(m =>
        process.stdout.write(JSON.stringify({stopped: FULL, generation: m.generation}) + '\n' + JSON.stringify({exit: 78, generation: m.generation}) + '\n')));
    }
    if (scenario === 'port-taken') setTimeout(() => {
      process.stdout.write(JSON.stringify({error: 'Taken: ' + TAKEN, said: TAKEN}) + '\n');
      setTimeout(() => process.emit('close', 1), 50);
    }, 50);
    return process;
  }};
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    if (request === 'node:child_process' && parent?.filename === MAIN) return child;
    if (request === './payload.cjs' && parent?.filename === MAIN) return {Payloads};
    return load.apply(this, arguments);
  };
  const until = async (what, ms = 15000) => {
    const end = Date.now() + ms;
    while (!what()) { if (Date.now() > end) throw Error('timed out waiting'); await new Promise(r => setTimeout(r, 20)); }
  };
  const uvCalls = () => fs.existsSync(path.join(root, 'uv.log'))
    ? fs.readFileSync(path.join(root, 'uv.log'), 'utf8').trim().split('\n').map(JSON.parse) : [];
  const offline = () => lines.some(l => l.line === LINE.offline);

  if (checkWindows) global.fetch = async () => ({ok: true, json: async () => ({origins: {fire: 'http://127.0.0.1:18848'}})});
  setNetwork({fresh: 'up', warm: 'up', 'warm-offline': 'down', 'linux-fresh': 'up', 'linux-warm': 'up',
    'linux-warm-offline': 'down', 'linux-offline': 'down', 'linux-tls': 'tls', offline: 'down',
    recovery: 'unreachable', 'online-failure': 'broken', tls: 'tls', full: 'full', 'setup-full': 'up', 'port-taken': 'up', 'missing-helper': 'down', 'no-access': 'down',
    'bad-config': 'down', 'quit-waiting': 'down', 'quit-downloading': 'unreachable',
    'windows-small-display': 'down', 'windows-large-display': 'down', 'linux-small-display': 'down',
    'linux-large-display': 'down'}[scenario]);
  if (checkWindows || ['warm', 'warm-offline', 'linux-warm', 'linux-warm-offline'].includes(scenario))
    fs.writeFileSync(path.join(root, 'installed'), '');
  if (scenario === 'bad-config') fs.writeFileSync(path.join(root, 'bad-config'), '');
  if (scenario === 'online-failure') dialogAnswer = n => { if (n === 1) setNetwork('up'); return {response: n === 1 ? 0 : 3}; };
  if (scenario === 'setup-full') dialogAnswer = n => ({response: n === 1 ? 1 : 3});

  require(MAIN);
  switch (scenario) {
    case 'windows-small-display': case 'windows-large-display': case 'linux-small-display': case 'linux-large-display':
      await until(() => windows.length === 2);
      app.quit(); break;
    case 'fresh': case 'warm': case 'warm-offline': case 'linux-fresh': case 'linux-warm': case 'linux-warm-offline':
    case 'online-failure':
      await until(() => spawns.length); break;
    case 'setup-full': case 'port-taken': case 'full':
    case 'tls': case 'linux-tls': case 'missing-helper': case 'no-access': case 'bad-config':
      await until(() => quitAt != null, 30000); break;
    case 'offline': case 'linux-offline':
      // Windows reports no network: the offline line, no download attempted; the network comes back mid-wait.
      await until(offline);
      await new Promise(r => setTimeout(r, 1500));
      setNetwork('up');
      await until(() => spawns.length); break;
    case 'recovery':
      // Windows says online but the download never reaches the server: same line, it tries again by itself.
      await until(offline);
      setNetwork('up');
      await until(() => spawns.length); break;
    case 'quit-waiting':
      await until(offline);
      app.quit(); break;
    case 'quit-downloading':
      // The first try fails offline; the second, slow one is downloading when the person quits.
      await until(offline);
      setNetwork('slow');
      await until(() => uvCalls().filter(c => c.args[1] === 'install').length === 2 && lines.at(-1).line === LINE.setup, 15000);
      await new Promise(r => setTimeout(r, 300));
      app.quit(); break;
  }
  // Anything late (a second broker, a stray retry) shows up here.
  await new Promise(r => setTimeout(r, scenario.startsWith('quit') ? 6000 : 300));
  const log = fs.existsSync(engineLog) ? fs.readFileSync(engineLog, 'utf8') : '';
  const windowBounds = windows.map(({x, y, width, height}) => ({x, y, width, height}));
  process.stdout.write(JSON.stringify({counted, copied, lines, dialogs, spawns, quitAt, windowBounds, uv: uvCalls(), engineLog: log, at: Date.now() - t0,
    engineLogPath: engineLog, installed: fs.existsSync(path.join(root, 'installed'))}) + '\n');
}

// ---- The parent: a fresh machine per scenario ----
// uv 0.11.16's own words for each case (the TLS one from a scratch server, the DNS and timeout ones from unreachable
// mirrors), with the Windows target and socket messages.
const URL = 'https://github.com/astral-sh/python-build-standalone/releases/download/20260510/cpython-3.12.13%2B20260510-x86_64-pc-windows-msvc-install_only_stripped.tar.gz';
const HEAD = 'error: Failed to install cpython-3.12.13-windows-x86_64-none\n';
const UV_SAYS = {
  unreachable: HEAD + '  Caused by: Request failed after 3 retries in 7.3s\n  Caused by: Failed to download ' + URL
    + '\n  Caused by: error sending request for url (' + URL + ')\n  Caused by: client error (Connect)\n'
    + '  Caused by: dns error\n  Caused by: No such host is known. (os error 11001)\n',
  tls: HEAD + '  Caused by: Failed to download ' + URL + '\n  Caused by: error sending request for url (' + URL + ')\n'
    + '  Caused by: client error (Connect)\n  Caused by: invalid peer certificate: Other(OtherError(CaUsedAsEndEntity))\n',
  full: HEAD + '  Caused by: failed to write to file\n  Caused by: There is not enough space on the disk. (os error 112)\n',
  broken: HEAD + '  Caused by: HTTP status server error (502 Bad Gateway) for url (' + URL + ')\n',
  notFound: 'error: No interpreter found for Python 3.12.13 in managed installations\n',
  badConfig: 'error: Failed to parse environment variable `UV_HTTP_TIMEOUT` with invalid value `abc`: invalid digit found in string; value should be an integer number of seconds\n',
};
const FAKE_UV = MARK + `// A stand-in for uv: python find/install against a marker file, the network read from a file the test flips.
const fs = require('node:fs'), path = require('node:path');
const root = ROOT, says = SAYS;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(root, 'uv.log'), JSON.stringify({args, at: Date.now(), env: {
  install: process.env.UV_PYTHON_INSTALL_DIR, cache: process.env.UV_CACHE_DIR}}) + '\\n');
const exe = path.join(process.env.UV_PYTHON_INSTALL_DIR, 'cpython-3.12.13-windows-x86_64-none', 'python.exe');
const installed = () => fs.existsSync(path.join(root, 'installed'));
const fail = (words, code) => { process.stderr.write(words); process.exit(code); };
if (fs.existsSync(path.join(root, 'bad-config'))) fail(says.badConfig, 2);
if (args[1] === 'find') {
  if (installed()) { process.stdout.write(exe + '\\n'); process.exit(0); }
  fail(says.notFound, 2);
}
if (args[1] === 'install') {
  const mode = fs.readFileSync(path.join(root, 'network'), 'utf8');
  const ok = () => { fs.writeFileSync(path.join(root, 'installed'), ''); process.exit(0); };
  if (mode === 'up') return setTimeout(ok, 400);
  if (mode === 'slow') return setTimeout(ok, 60000);
  fail(says[mode] || says.unreachable, 1);
}
process.exit(64);
`;

// `noise` lands in every path the shell's execFile error repeats: it must never decide the classification.
function run(scenario, noise = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-launch-' + noise));
  try {
    const helpers = path.join(root, 'resources', 'helpers');
    fs.mkdirSync(helpers, {recursive: true});
    const script = FAKE_UV.replace('ROOT,', JSON.stringify(root) + ',').replace('SAYS;', JSON.stringify(UV_SAYS) + ';');
    for (const name of ['uv.exe', 'uv']) {
      if (scenario === 'missing-helper') continue;
      // No access: a real file the machine refuses to run (not the stand-in, so the real execFile meets it).
      if (scenario === 'no-access') fs.writeFileSync(path.join(helpers, name), 'MZ', {mode: 0o600});
      else fs.writeFileSync(path.join(helpers, name), script, {mode: 0o600});
    }
    const started = Date.now();
    const result = spawnSync(process.execPath, [__filename], {encoding: 'utf8', timeout: 60000,
      env: {...process.env, LAUNCH_FIXTURE: scenario, LAUNCH_ROOT: root}});
    const report = JSON.parse(result.stdout.trim().split('\n').at(-1) || '{}');
    if (report.error) throw Error(report.error);
    report.exit = result.status; report.signal = result.signal; report.wall = Date.now() - started;
    report.root = root;
    return report;
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
}
const said = r => r.lines.map(l => l.line);
const verbs = r => r.uv.map(c => c.args.join(' '));
const FIND = 'python find --managed-python --system 3.12.13', INSTALL = 'python install --no-bin 3.12.13';
const broker = r => {
  assert.equal(r.spawns.length, 1, 'one broker');
  assert(r.spawns[0].args.includes('-I'));
  assert.equal(path.basename(r.spawns[0].args.at(-1)), 'broker.pyc');
};
const at = (sentence, host) => sentence.replace('{host}', host);
const HOST = 'github.com', WATCHED = at(words.WATCHED, HOST);
const setupFailed = (r, cause, line = LINE.setupFailed) => {
  assert.equal(r.dialogs.length, 1);
  assert.equal(r.dialogs[0].message, line);
  assert.equal(r.dialogs[0].detail, r.engineLogPath);
  assert.equal(said(r).at(-1), line);
  assert(!said(r).includes(LINE.offline), 'never the offline line');
  assert.match(r.engineLog, cause);
  assert.equal(r.spawns.length, 0);
  assert.notEqual(r.quitAt, null, 'Quit from the dialog');
  assert.equal(r.exit, 0, 'nothing left pending');
};

if (!process.env.LAUNCH_FIXTURE) {
  for (const system of ['windows', 'linux']) {
    const title = system === 'linux' ? 40 : 0; // on X11 a window's bounds leave out its title bar
    test(system + ' sizes the splash and main window to their display work areas', () => {
      const result = run(system + '-small-display');
      assert.deepEqual(result.windowBounds, [
        {x: 0, y: 0, width: 911, height: 480 - title},
        {x: -960, y: 40, width: 960, height: 540 - title},
      ]);
      assert.equal(result.exit, 0);
    });

    test(system + ' keeps the default window size on a display with room for it', () => {
      const result = run(system + '-large-display');
      assert.deepEqual(result.windowBounds, Array(2).fill({x: 248, y: 47 - title / 2, width: 1040, height: 740}));
      assert.equal(result.exit, 0);
    });
  }

  test('Windows fresh install: the setup line while uv downloads Python, then Starting…, one broker', () => {
    const r = run('fresh');
    assert.deepEqual(said(r), [LINE.starting, LINE.setup, LINE.starting]);
    assert.deepEqual(verbs(r), [FIND, INSTALL, FIND]);
    assert(r.uv.every(c => c.env.install.endsWith(path.join('Fire', 'cache', 'uv', 'python'))), 'the app\'s own store');
    broker(r);
    assert.match(r.spawns[0].cmd, /cpython-3\.12\.13-windows-x86_64-none[\\/]python\.exe$/);
    assert.deepEqual(r.dialogs, []);
    assert.equal(r.exit, 0, 'nothing left pending');
  });

  test('Windows warm launch: Python found, no install, the line never leaves Starting…', () => {
    const r = run('warm');
    assert.deepEqual(said(r), [LINE.starting]);
    assert.deepEqual(verbs(r), [FIND]);
    broker(r);
    assert.deepEqual(r.dialogs, []);
  });

  test('Windows warm launch offline: Python already in, it launches with no network', () => {
    const r = run('warm-offline');
    assert.deepEqual(said(r), [LINE.starting]);
    assert.deepEqual(verbs(r), [FIND]);
    broker(r);
    assert.deepEqual(r.dialogs, []);
  });

  test('Windows offline: the offline line, no download while Windows reports no network, on by itself when it is back', () => {
    const r = run('offline');
    assert.deepEqual(said(r), [LINE.starting, LINE.offline, LINE.setup, LINE.starting]);
    assert.deepEqual(verbs(r), [FIND, INSTALL, FIND], 'uv never asked to download while offline');
    const back = r.lines.find(l => l.line === LINE.setup).at - r.lines.find(l => l.line === LINE.offline).at;
    assert(back >= 4800 && back < 6500, 'the first retry after 5 s, was ' + back);
    broker(r);
    assert.deepEqual(r.dialogs, []);
    assert(!said(r).some(l => /Command failed|uv/.test(l)), 'no raw command on the splash');
  });

  test('Windows recovery: a DNS failure is offline too, logged, retried by itself once service is back', () => {
    const r = run('recovery');
    assert.deepEqual(said(r), [LINE.starting, LINE.setup, LINE.offline, LINE.setup, LINE.starting]);
    assert.deepEqual(verbs(r), [FIND, INSTALL, INSTALL, FIND]);
    const installs = r.uv.filter(c => c.args[1] === 'install');
    const gap = installs[1].at - installs[0].at;
    assert(gap >= 4800 && gap < 7000, 'one retry after 5 s, was ' + gap);
    assert.match(r.engineLog, /Python 3\.12\.13 setup: Command failed: .*uv\.exe python install --no-bin 3\.12\.13\n[^]*dns error/);
    broker(r);
    assert.deepEqual(r.dialogs, []);
  });

  test('Windows TLS failure: it reached something, so its reason at once, never offline forever', () => {
    setupFailed(run('tls'), /invalid peer certificate/, WATCHED);
  });

  test('Windows online failure: whose doing it is with the log, details in engine.log; Try again launches once '
    + '(uv\'s stderr decides, not the command line, even when the path reads like a network error)', () => {
    const r = run('online-failure', 'network is unreachable (os error 10060) timed out-');
    assert.equal(r.dialogs.length, 1);
    assert.equal(r.dialogs[0].message, at(words.BUSY, HOST));
    assert.equal(r.dialogs[0].detail, r.engineLogPath);
    assert.deepEqual(said(r), [LINE.starting, LINE.setup, at(words.BUSY, HOST), LINE.starting, LINE.setup, LINE.starting]);
    assert.match(r.engineLog, /Python 3\.12\.13 setup: Command failed: .*network is unreachable \(os error 10060\)[^]*502 Bad Gateway/);
    assert.deepEqual(verbs(r), [FIND, INSTALL, FIND, INSTALL, FIND]);
    broker(r);
  });

  test('Windows offline with no uv helper: the setup error, not the offline line', () => {
    const r = run('missing-helper');
    setupFailed(r, /Python 3\.12\.13 find: .*ENOENT/);
    assert.deepEqual(verbs(r), []);
  });

  test('Windows offline with a helper the machine refuses to run: the setup error, not the offline line', () => {
    const r = run('no-access');
    setupFailed(r, /Python 3\.12\.13 find: .*(EACCES|ENOEXEC|UNKNOWN)/);
  });

  test('Windows offline with an invalid uv setting: the setup error, not the offline line', () => {
    const r = run('bad-config');
    setupFailed(r, /Python 3\.12\.13 find: [^]*UV_HTTP_TIMEOUT/);
    assert.deepEqual(verbs(r), [FIND]);
  });

  test('Windows quit while waiting to retry: the wait ends, no broker, no dialog, no further uv, nothing pending', () => {
    const r = run('quit-waiting');
    assert.notEqual(r.quitAt, null);
    assert.deepEqual(said(r), [LINE.starting, LINE.offline]);
    assert.deepEqual(verbs(r), [FIND]);
    assert.equal(r.spawns.length, 0);
    assert.deepEqual(r.dialogs, []);
    assert.equal(r.exit, 0);
  });

  test('Windows quit during a retried download: the shell\'s abort stops uv, no broker, no dialog, nothing pending', () => {
    const r = run('quit-downloading');
    assert.deepEqual(said(r), [LINE.starting, LINE.setup, LINE.offline, LINE.setup]);
    assert.deepEqual(verbs(r), [FIND, INSTALL, INSTALL]);
    assert.equal(r.spawns.length, 0);
    assert.deepEqual(r.dialogs, []);
    assert(!r.installed, 'the download never finished');
    assert.equal(r.exit, 0);
    assert(r.wall < 20000, 'the 60 s download did not hold the quit: ' + r.wall);
  });

  // Linux runs the same uv and the same Electron network signal, so the same path: the app's own store only, the setup
  // line while Python downloads, the offline line with its own retry, the setup error with the log otherwise.
  test('Linux fresh install: the setup line while uv downloads Python, then Starting…, one broker', () => {
    const r = run('linux-fresh');
    assert.deepEqual(said(r), [LINE.starting, LINE.setup, LINE.starting]);
    assert.deepEqual(verbs(r), [FIND, INSTALL, FIND]);
    assert(r.uv.every(c => c.env.install.endsWith(path.join('Fire', 'uv', 'python'))));
    assert(r.uv.every(c => c.env.install.startsWith(path.join(r.root, 'xdg-cache'))), 'the XDG cache, not LOCALAPPDATA');
    broker(r);
    assert.deepEqual(r.dialogs, []);
  });

  test('Linux warm launch, online or not: Python found, no install, the line never leaves Starting…', () => {
    for (const scenario of ['linux-warm', 'linux-warm-offline']) {
      const r = run(scenario);
      assert.deepEqual(said(r), [LINE.starting]);
      assert.deepEqual(verbs(r), [FIND]);
      broker(r);
      assert.deepEqual(r.dialogs, []);
    }
  });

  test('Linux offline first run: the offline line, no download while offline, on by itself when it is back', () => {
    const r = run('linux-offline');
    assert(said(r).includes(LINE.offline));
    assert.equal(verbs(r)[0], FIND);
    assert.deepEqual(verbs(r).slice(-2), [INSTALL, FIND]);
    broker(r);
    assert.deepEqual(r.dialogs, []);
  });

  test('A full disk while Python downloads: that, never uv\'s words', () => {
    setupFailed(run('full'), /os error 112/, FULL);
  });

  test('A full disk while the engine sets up: it says so while it tries again, stops on it, and blames no release', () => {
    const r = run('setup-full');
    assert.equal(r.dialogs.length, 2, 'Copy details leaves the question open');
    assert.equal(r.dialogs[0].message, FULL);
    assert(r.copied.startsWith(FULL + '\n\n') && /\nFire 0\.1\.80 with v1, /.test(r.copied), r.copied);
    assert(said(r).includes('This computer ran out of room for Fire. Trying again in a moment.') && !said(r).includes(LINE.setupFailed), said(r).join(' / '));
    assert.equal(r.counted, 0, 'not counted against the release');
  });

  test('Fire\'s port taken: whose doing it is and what to do, no port number', () => {
    const r = run('port-taken');
    assert.equal(r.dialogs[0].message, TAKEN);
    assert.match(r.engineLog, /Taken/);
  });

  test('Linux TLS failure: its reason with the log, never uv\'s raw words in the dialog', () => {
    const r = run('linux-tls');
    setupFailed(r, /invalid peer certificate/, WATCHED);
  });

  // The pinned uv's own find (apps/desktop's uv-desktop.json version), when this machine has it and a uv-managed
  // 3.12.13 to make a virtual environment from: --system ignores an active virtual environment, and an empty store
  // answers with the words the shell takes as "not installed".
  const pinned = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../engine/fire_engine/boxes/uv-desktop.json'))).version;
  const version = spawnSync('uv', ['--version'], {encoding: 'utf8'}).stdout || '';
  test('pinned uv: the shell\'s find ignores an active virtual environment and finds only the app\'s store',
    {skip: !version.startsWith('uv ' + pinned + ' ') && 'no uv ' + pinned + ' on this machine'}, () => {
      const base = spawnSync('uv', ['python', 'find', '--managed-python', '--system', '3.12.13'],
        {encoding: 'utf8', env: {...process.env, UV_NO_CONFIG: '1', VIRTUAL_ENV: ''}}).stdout.trim();
      if (!base) return;
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-uv-find-'));
      try {
        const env = {...process.env, UV_NO_CONFIG: '1', UV_CACHE_DIR: path.join(temp, 'cache'),
          UV_PYTHON_INSTALL_DIR: path.join(temp, 'empty-store')};
        execFileSync('uv', ['venv', '-q', '-p', base, path.join(temp, 'venv')], {env});
        const find = args => spawnSync('uv', ['python', 'find', ...args, '3.12.13'],
          {encoding: 'utf8', cwd: temp, env: {...env, VIRTUAL_ENV: path.join(temp, 'venv')}});
        const before = find(['--managed-python']);
        assert.equal(before.status, 0, 'without --system the venv stands in for the store');
        assert(before.stdout.includes(path.join(temp, 'venv')));
        const shell = find(['--managed-python', '--system']);
        assert.equal(shell.status, 2, 'the shell\'s find: an empty store is not found');
        assert.equal(shell.stderr, UV_SAYS.notFound, 'the stand-in\'s words are uv\'s');
      } finally {
        fs.rmSync(temp, {recursive: true, force: true});
      }
    });
}
