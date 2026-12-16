// Headless: main.cjs runs against a stand-in electron and stops right after the tray is built, before anything launches.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

if (process.env.TRAY_FIXTURE) {
  Object.defineProperty(process, 'platform', {value: process.env.TRAY_FIXTURE});
  Object.defineProperty(process, 'resourcesPath', {value: path.join(process.env.TRAY_HOME, 'resources')});
  const seen = {};
  const stub = () => new Proxy(function () {}, {get: (_, k) => k === 'then' ? undefined : stub(), apply: () => stub()});
  const electron = new Proxy({
    app: new Proxy({}, {get: (_, k) => ({
      getVersion: () => '0.1.0', requestSingleInstanceLock: () => true, on() {},
      setPath: (name, value) => { seen[name] = value; },
      setAppUserModelId: id => { seen.appUserModelId = id; },
      whenReady: () => ({then: ready => { seen.ready = ready; }}),
    })[k] ?? stub()}),
    Tray: class { setToolTip(t) { seen.tooltip = t; } setContextMenu(m) { seen.menu = m; } on() {} },
    Menu: {buildFromTemplate: items => items.map(i => i.label ?? i.type), setApplicationMenu: m => { seen.applicationMenu = m; }},
    powerMonitor: {on() { throw Object.assign(Error('stop after the tray'), {stop: true}); }},
    Notification: {isSupported: () => false},
  }, {get: (o, k) => o[k] ?? stub()});
  const Module = require('node:module');
  const load = Module._load;
  const main = path.join(__dirname, '..', 'main.cjs');
  // The tray needs no payload store; a stand-in keeps the fixture free of node_modules.
  class Payloads {}
  Module._load = (request, parent, ...rest) => request === 'electron' ? electron
    : request === './payload.cjs' && parent?.filename === main ? {Payloads} : load(request, parent, ...rest);
  require(main);
  seen.ready().catch(e => { if (!e.stop) throw e; }).then(() => {
    delete seen.ready;
    process.stdout.write(JSON.stringify(seen));
  });
} else {
  const run = (platform, env) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-fixture-'));
    try {
      const vars = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, path.join(home, v)]));
      const out = execFileSync(process.execPath, [__filename],
        {env: {PATH: process.env.PATH, HOME: home, TRAY_HOME: home, TRAY_FIXTURE: platform, ...vars}});
      return {home, vars, ...JSON.parse(out)};
    } finally { fs.rmSync(home, {recursive: true, force: true}); }
  };

  test('Windows tray says Fire; its data folder stays Fire', () => {
    const r = run('win32', {LOCALAPPDATA: 'AppData/Local'});
    assert.equal(r.tooltip, 'Fire · Microphone idle');
    assert.deepEqual(r.menu, ['Microphone idle', 'Mute', 'Open Fire', 'New Window', 'separator', 'Quit Fire']);
    assert.equal(r.userData, path.join(r.vars.LOCALAPPDATA, 'Fire', 'shell'));
    assert.equal(r.appUserModelId, 'com.elementarycomplexity.fire');
    assert.equal(r.applicationMenu, null, 'no stock File / Edit / View bar');
  });

  test('Linux tray and data folder stay Fire', () => {
    const r = run('linux', {XDG_DATA_HOME: 'share', XDG_STATE_HOME: 'state', XDG_CACHE_HOME: 'cache'});
    assert.equal(r.tooltip, 'Fire · Microphone idle');
    assert.deepEqual(r.menu, ['Microphone idle', 'Mute', 'Open Fire', 'New Window', 'separator', 'Quit Fire']);
    assert.equal(r.userData, path.join(r.vars.XDG_DATA_HOME, 'Fire', 'shell'));
    assert.equal(r.applicationMenu, null, 'no stock File / Edit / View bar');
  });
}
