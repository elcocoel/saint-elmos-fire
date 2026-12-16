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
import {fileURLToPath} from 'node:url';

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
function runShell(platform: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-desktop-')));
  try {
    const resources = path.join(root, 'resources');
    fs.mkdirSync(resources);
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    const env = {PATH: process.env.PATH!, HOME: home, SHELL_FIXTURE: platform, SHELL_ROOT: root,
      APPIMAGE: path.join(root, 'Fire.AppImage'), LOCALAPPDATA: path.join(root, 'local'),
      XDG_STATE_HOME: path.join(root, 'state'), XDG_CACHE_HOME: path.join(root, 'cache')};
    const out = execFileSync(process.execPath, [path.join(here, 'shell-fixture.cjs')], {encoding: 'utf8', env, timeout: 30000});
    return {resources, seen: JSON.parse(out.trim().split('\n').at(-1)!), wroteEntry: fs.existsSync(path.join(home, '.local', 'share', 'applications'))};
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
}

test('Linux shell: both windows carry the icon, GTK\'s windows take the app id, overlay scroll bars, no menu entry even as an AppImage', () => {
  const {resources, seen, wroteEntry} = runShell('linux');
  assert.equal(seen.dialog, null);
  assert.equal(seen.windows.length, 2, 'the splash, then the page');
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
