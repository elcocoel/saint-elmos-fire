// How Fire shows on the desktop (apps/desktop/desktop-integration.cjs and the shell that uses it), on the Mac in a
// second: the icon on every window, one WM_CLASS for every window, and the app id builder.cjs, main.cjs and the release
// tools agree on. The AppImage found in the Kali VM had no window icon; the shell tests here fail on that shell.
// The menu entry and hicolor icons are the packages' (linux-packages.test.mts); the shell writes none.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = path.join(here, '..');
const repo = path.join(shell, '..', '..');
const require = createRequire(import.meta.url);
const desktop = require('../desktop-integration.cjs');
const {APP_ID} = desktop;

test('Every window\'s icon and GTK\'s window names: .ico on Windows, the PNG on Linux, switches on Linux only', () => {
  assert.equal(desktop.windowIcon('/r', 'win32'), path.join('/r', 'icon.ico'));
  assert.equal(desktop.windowIcon('/r', 'linux'), path.join('/r', 'icon.png'));
  assert.equal(desktop.trayIcon('/r', 'win32'), path.join('/r', 'icon.ico'));
  assert.equal(desktop.trayIcon('/r', 'linux'), path.join('/r', 'tray.png'));
  assert.deepEqual(desktop.linuxSwitches('linux'), [['name', APP_ID], ['class', APP_ID]]);
  assert.deepEqual(desktop.linuxSwitches('win32'), []);
});

test('Overlay scroll bars, one enable-features for both systems', () => {
  assert.deepEqual(desktop.scrollbarSwitches(), [['enable-features', 'OverlayScrollbar']]);
  assert.doesNotMatch(fs.readFileSync(path.join(shell, 'main.cjs'), 'utf8'), /appendSwitch\(\s*'enable-features'/,
    'a second enable-features would replace this one');
});

test('The files Fire was started with: paths and file:// addresses, no switches, folders or files that are gone', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-opened-'));
  const note = path.join(folder, 'mes notes é.md'), other = path.join(folder, 'b.pdf');
  for (const file of [note, other]) fs.writeFileSync(file, '');
  try {
    assert.deepEqual(desktop.openedFiles(['--no-sandbox', pathToFileURL(note).href, 'b.pdf', folder, path.join(folder, 'gone.md'), 'https://a.b/c.md'], folder),
      [note, other]);
  } finally { fs.rmSync(folder, {recursive: true}); }
});

// builder.cjs as package-desktop.sh reads it, for one target.
function builder(flag: string) {
  const code = 'console.log(JSON.stringify(require(process.argv[1])))';
  return JSON.parse(execFileSync(process.execPath, ['-e', code, path.join(shell, 'builder.cjs'), flag],
    {encoding: 'utf8', env: {PATH: process.env.PATH, FIRE_PACKAGE_INPUT: '/input'}}));
}

test('One app id: builder.cjs, its Linux desktopName, the release identity and main.cjs agree', () => {
  const linux = builder('--linux'), windows = builder('--win');
  assert.equal(linux.appId, APP_ID);
  assert.equal(linux.extraMetadata.desktopName, APP_ID + '.desktop', 'Electron names every BrowserWindow from it');
  assert.equal(windows.appId, APP_ID);
  const candidate = fs.readFileSync(path.join(repo, 'tools', 'release', 'candidate.cjs'), 'utf8');
  assert.equal(/const IDENTITY = \{appId: '([^']+)'/.exec(candidate)?.[1], APP_ID);
  const main = fs.readFileSync(path.join(shell, 'main.cjs'), 'utf8');
  assert.match(main, /app\.setAppUserModelId\(desktop\.APP_ID\)/);
  assert.doesNotMatch(main, /com\.elementarycomplexity/, 'main.cjs names the app id only through desktop-integration.cjs');
});

test('The shell writes no menu entry of its own: that is the package\'s, or the user\'s AppImage tool\'s', () => {
  for (const file of ['main.cjs', 'desktop-integration.cjs']) {
    const code = fs.readFileSync(path.join(shell, file), 'utf8');
    assert.doesNotMatch(code, /APPIMAGE|\.local\/share\/applications|['"]applications['"]/, file);
  }
});

test('The shell ships what it loads: every local module main.cjs requires is in the asar, the icons in resources', () => {
  const main = fs.readFileSync(path.join(shell, 'main.cjs'), 'utf8');
  const local = [...main.matchAll(/require\('\.\/([^']+)'\)/g)].map(m => m[1]);
  assert(local.includes('desktop-integration.cjs'));
  for (const target of ['--linux', '--win']) {
    const b = builder(target);
    for (const file of local) assert(b.files.includes(file), `${file} is in the ${target} asar`);
    const resources = [...b.extraResources, ...((target === '--win' ? b.win : b.linux).extraResources ?? [])].map(r => r.to);
    assert(resources.includes('icon.png'), `${target}: icon.png`);
    if (target === '--linux') for (const name of ['tray.png', 'tray@2x.png']) assert(resources.includes(name), `Linux: ${name}`);
    if (target === '--win') assert(resources.includes('icon.ico'), 'Windows: icon.ico');
  }
});

// main.cjs itself, under the stand-in Electron (shell-fixture.cjs), in a scratch home.
function runShell(platform: string, {documents = true, settings = null as object | null} = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-desktop-')));
  try {
    const resources = path.join(root, 'resources');
    fs.mkdirSync(resources);
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    if (documents) fs.mkdirSync(path.join(root, 'documents'));
    if (settings) {
      const state = path.join(platform === 'win32' ? path.join(root, 'local') : path.join(home, '.local/share'), 'Fire/state');
      fs.mkdirSync(state, {recursive: true});
      fs.writeFileSync(path.join(state, 'fire_settings.json'), JSON.stringify(settings));
    }
    const env = {PATH: process.env.PATH!, HOME: home, SHELL_FIXTURE: platform, SHELL_ROOT: root,
      APPIMAGE: path.join(root, 'Fire.AppImage'), LOCALAPPDATA: path.join(root, 'local'),
      XDG_STATE_HOME: path.join(root, 'state'), XDG_CACHE_HOME: path.join(root, 'cache')};
    const out = execFileSync(process.execPath, [path.join(here, 'shell-fixture.cjs')], {encoding: 'utf8', env, timeout: 30000});
    return {root, resources, seen: JSON.parse(out.trim().split('\n').at(-1)!), wroteEntry: fs.existsSync(path.join(home, '.local', 'share', 'applications'))};
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
}

test('Linux shell: the window carries the icon, GTK\'s windows take the app id, overlay scroll bars, no menu entry even as an AppImage', () => {
  const {resources, seen, wroteEntry} = runShell('linux');
  assert.equal(seen.dialog, null);
  assert.equal(seen.windows.length, 1, 'the splash covers the page\'s own window');
  for (const w of seen.windows) assert.equal(w.icon, path.join(resources, 'icon.png'));
  assert.deepEqual(seen.switches, [['name', APP_ID], ['class', APP_ID], ['enable-features', 'OverlayScrollbar']]);
  assert.equal(seen.appUserModelId, APP_ID);
  assert.equal(wroteEntry, false);
});

test('Windows shell: both windows carry the .ico, no Linux switches, overlay scroll bars', () => {
  const {resources, seen} = runShell('win32');
  assert.equal(seen.dialog, null);
  assert.equal(seen.windows.length, 2, 'the splash, then the page');
  for (const w of seen.windows) assert.equal(w.icon, path.join(resources, 'icon.ico'));
  assert.deepEqual(seen.switches, [['enable-features', 'OverlayScrollbar']]);
  assert.equal(seen.appUserModelId, APP_ID);
});

for (const platform of ['win32', 'linux']) {
  test(`${platform}: Fire stands in Documents, so every window for a file starts there, never among Fire's own files`, () => {
    // Windows' start menu opens Fire inside its program folder, and a page's file field starts where the app stands.
    const {root, seen} = runShell(platform);
    assert.equal(seen.stands, path.join(root, 'documents'));
    const without = runShell(platform, {documents: false});
    assert.equal(without.seen.stands, path.join(without.root, 'home'), 'no Documents folder: the home folder');
  });

  test(`${platform}: the frame of every window is dark when Fire is, from the splash on, and follows the page`, () => {
    const kept = (mode: string) => ({settings: {values: {'constellation.appearance.mode': mode}}});
    const {seen} = runShell(platform, kept('dark'));
    assert.deepEqual(seen.windows.map((w: any) => w.themeSource), platform === 'linux' ? ['dark'] : ['dark', 'dark'], 'the splash and the page');
    assert.deepEqual(seen.modes, ['light', 'system', 'dark', 'system'], 'each mode the page paints');
    assert.equal(seen.themeSource, 'system', 'another page is not heard');
    assert.equal(runShell(platform, kept('light')).seen.windows[0].themeSource, 'light');
    assert.equal(runShell(platform, kept('system')).seen.windows[0].themeSource, 'system');
    assert.equal(runShell(platform).seen.windows[0].themeSource, 'system', 'nothing saved yet');
  });
}

test('The page\'s mode reaches the shell when it loads and at every change, from Fire\'s own page only', () => {
  const run = (at: string) => {
    const sent: unknown[][] = [], listeners: Record<string, () => void> = {};
    let changed = () => {}, watched: any;
    const root = {dataset: {constellationMode: 'dark'} as Record<string, string>};
    new Function('require', 'process', 'location', 'window', 'document', 'MutationObserver', fs.readFileSync(path.join(shell, 'preload.cjs'), 'utf8'))(
      () => ({contextBridge: {exposeInMainWorld() {}}, ipcRenderer: {on() {}, invoke() {}, send: (...said: unknown[]) => sent.push(said)}}),
      {isMainFrame: true, argv: ['--fire-origin=http://127.0.0.1:1', '--fire-caps=[]']}, {origin: at},
      {addEventListener: (name: string, act: () => void) => { listeners[name] = act; }}, {documentElement: root},
      class { constructor(act: () => void) { changed = act; } observe(target: unknown, how: any) { watched = {target, how}; } });
    listeners.DOMContentLoaded?.();
    root.dataset.constellationMode = 'light';
    changed();
    return {sent, watched, root};
  };
  const {sent, watched, root} = run('http://127.0.0.1:1');
  assert.deepEqual(sent, [['fire:mode', 'dark'], ['fire:mode', 'light']]);
  assert.equal(watched.target, root);
  assert.deepEqual(watched.how.attributeFilter, ['data-constellation-mode']);
  assert.deepEqual(run('https://example.com').sent, []);
});

test('Linux\'s main window asks the shell which window it is, and any other page there gets no bridge', () => {
  const run = (at: string, answer: object | null) => {
    let given: any = null;
    new Function('require', 'process', 'location', 'window', 'document', 'MutationObserver', fs.readFileSync(path.join(shell, 'preload.cjs'), 'utf8'))(
      () => ({contextBridge: {exposeInMainWorld: (_name: string, bridge: unknown) => { given = bridge; }}, ipcRenderer: {on() {}, sendSync: (channel: string) => channel === 'fire:window' ? answer : null}}),
      {isMainFrame: true, argv: []}, {origin: at}, {addEventListener() {}}, {}, class {});
    return given && {capabilities: given.capabilities, window: given.window};
  };
  const answer = {origin: 'http://127.0.0.1:1', capabilities: ['versions'], window: {key: 'main', number: 1}};
  assert.deepEqual(run('http://127.0.0.1:1', answer), {capabilities: ['versions'], window: {key: 'main', number: 1}});
  assert.equal(run('https://example.com', answer), null);
  assert.equal(run('null', null), null, 'the empty page under the splash');
});

test('The page cannot grant activation or pass a file or an app scheme to the shell', () => {
  for (const platform of ['win32', 'linux']) {
    assert.deepEqual(runShell(platform).seen.refused, ['foreground','openExternal','openExternal','openExternal']);
  }
});

test('All native shell opens use the foreground handoff', () => {
  const script = fs.readFileSync(path.join(shell, 'main.cjs'), 'utf8');
  const rest = script.replace(/async function openInFront\([\s\S]*?\n\}/, '');
  assert.doesNotMatch(rest, /shell\.(?:openExternal|openPath|showItemInFolder)\s*\(/);
});
