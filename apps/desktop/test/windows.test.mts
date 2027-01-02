// Fire's windows on Windows and Linux (apps/desktop/windows.cjs and the shell that uses it), headless: the list and its
// numbers, the saved file and its cleaning, reopening and cascading, New Window's keys; then the real main.cjs on a
// stand-in Electron (windows-fixture.cjs): the bridge's window messages, Ctrl+Alt+N, the tray's list, closing,
// quitting, the next launch reopening every window where it was, and an engine restart bringing them back.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const windows = require('../windows.cjs');

test('numbers are the lowest free from 2; keys open once; the limit counts the main window', () => {
  const list = new windows.WindowList(null);
  assert.deepEqual([list.open({key: 'a'}), list.open({key: 'b'}), list.open({key: 'c'})].map(w => w.number), [2, 3, 4]);
  list.close('b');
  assert.equal(list.open({key: 'd'}).number, 3, 'a closed window\'s number is the next one\'s');
  for (const key of ['a', 'main', '', 'a b', 'x'.repeat(65), 7]) assert.equal(list.open({key}), null, String(key));
  assert.match(list.open().key, /^[0-9a-f-]{36}$/);
  assert.deepEqual(list.entries('d').map(e => [e.title, e.focused]),
    [['Fire', false], ['Fire 2', false], ['Fire 3', true], ['Fire 4', false], ['Fire 5', false]]);
  const full = new windows.WindowList(null);
  while (full.open()) {}
  assert.equal(full.windows.length, windows.LIMIT - 1);
  assert.equal(full.canOpen, false);
});

test('a window keeps the place to come back to while maximized or in full screen', () => {
  const list = new windows.WindowList(null);
  list.open({key: 'a', bounds: {x: 10, y: 20, width: 900, height: 600}});
  list.place('a', {bounds: {x: 0, y: 0, width: 1536, height: 834}, maximized: true});
  assert.deepEqual(list.get('a'), {key: 'a', number: 2, bounds: {x: 10, y: 20, width: 900, height: 600}, maximized: true});
  list.place('a', {bounds: {x: 0, y: 0, width: 1536, height: 834}, fullScreen: true});
  assert.deepEqual(list.get('a'), {key: 'a', number: 2, bounds: {x: 10, y: 20, width: 900, height: 600}, fullScreen: true});
  list.place('a', {bounds: {x: 40, y: 50, width: 800, height: 500}});
  assert.deepEqual(list.get('a'), {key: 'a', number: 2, bounds: {x: 40, y: 50, width: 800, height: 500}});
  list.place('a', {bounds: {x: 40, y: 50, width: 100, height: 100}});
  assert.deepEqual(list.get('a').bounds, {x: 40, y: 50, width: 800, height: 500}, 'below the minimum is never saved');
  list.place('main', {bounds: {x: 1, y: 2, width: 1000, height: 700}, fullScreen: true});
  assert.deepEqual(list.main, {bounds: null}, 'the main window keeps no full screen flag');
  list.place('nobody', {bounds: {x: 0, y: 0, width: 900, height: 600}});
});

test('the saved file round-trips, and a damaged one is cleaned on the way in', () => {
  const list = new windows.WindowList(null);
  list.open({key: 'a', bounds: {x: 10, y: 20, width: 900, height: 600}});
  list.place('main', {bounds: {x: 1, y: 2, width: 1000, height: 700}, maximized: true});
  assert.deepEqual(new windows.WindowList(JSON.parse(JSON.stringify(list))).toJSON(), list.toJSON());
  const cleaned = new windows.WindowList({version: 1, main: {bounds: {x: 0, y: 0, width: Infinity, height: 1}}, windows: [
    {key: 'x', number: 2, bounds: {x: 0, y: 0, width: 900, height: 600}, fullScreen: true},
    {key: 'x', number: 5}, {key: 'y', number: 2}, {key: 'main', number: 6}, {key: 'z', number: 1},
    {key: 'w', number: 7, bounds: {x: 0, y: 0, width: 'wide', height: 600}, maximized: 'yes'}, null, 'v']});
  assert.deepEqual(cleaned.toJSON(), {version: 1, main: {bounds: null},
    windows: [{key: 'x', number: 2, bounds: {x: 0, y: 0, width: 900, height: 600}, fullScreen: true}, {key: 'w', number: 7, bounds: null}]});
  assert.deepEqual(new windows.WindowList({version: 2, windows: [{key: 'x', number: 2}]}).windows, []);
  assert.deepEqual(new windows.WindowList({version: 1, windows: 'x'}).windows, []);
  const crowded = new windows.WindowList({version: 1, windows: Array.from({length: 40}, (_, i) => ({key: 'k' + i, number: i + 2}))});
  assert.equal(crowded.windows.length, windows.LIMIT - 1);
  const restored = new windows.WindowList({version: 1, windows: [{key: 'p', number: 3}]});
  assert.equal(restored.open({key: 'q'}).number, 2);
});

test('a saved place comes back while enough of it is on a display; a new window cascades inside the work area', () => {
  const laptop = {x: 0, y: 0, width: 1536, height: 834}, left = {x: -1920, y: 0, width: 1920, height: 1040};
  const at = (x: number, y = 100, width = 900, height = 600) => ({x, y, width, height});
  assert.deepEqual(windows.restoredBounds(at(100), [laptop]), at(100));
  assert.deepEqual(windows.restoredBounds(at(-1500), [laptop, left]), at(-1500));
  assert.equal(windows.restoredBounds(at(-1500), [laptop]), null, 'its display is gone');
  assert.equal(windows.restoredBounds(at(1400), [laptop]), null, 'a sliver on screen is not enough');
  assert.deepEqual(windows.restoredBounds(at(1200), [laptop]), at(636), 'partly off screen: all of it comes back');
  assert.equal(windows.restoredBounds(at(0, 0, 300, 200), [laptop]), null, 'below the minimum');
  assert.equal(windows.restoredBounds(null, [laptop]), null);
  assert.deepEqual(windows.cascade({x: 100, y: 50, width: 1040, height: 740}, laptop), {x: 128, y: 78, width: 1040, height: 740});
  assert.deepEqual(windows.cascade({x: 600, y: 90, width: 1040, height: 740}, laptop), {x: 496, y: 94, width: 1040, height: 740},
    'pushed back inside the right and bottom edges');
  assert.deepEqual(windows.cascade({x: 0, y: 0, width: 2000, height: 1200}, laptop), {x: 0, y: 0, width: 1536, height: 834});
  assert.deepEqual(windows.cascade({x: 0, y: 0, width: 200, height: 100}, null), {x: 28, y: 28, width: 480, height: 360});
});

test('a place saved on a larger screen comes back whole on this one', () => {
  const laptop = {x: 0, y: 0, width: 1366, height: 728}, left = {x: -1920, y: 0, width: 1920, height: 1040};
  const back = (x: number, y: number, width: number, height: number, areas = [laptop]) => windows.restoredBounds({x, y, width, height}, areas);
  assert.deepEqual(back(300, 100, 1040, 1300), {x: 300, y: 0, width: 1040, height: 728}, 'its foot was 672 below the screen');
  assert.deepEqual(back(0, 0, 2560, 1400), laptop, 'never larger than the screen');
  assert.deepEqual(back(100, 300, 1040, 700), {x: 100, y: 28, width: 1040, height: 700}, 'its last row was behind the taskbar');
  assert.deepEqual(back(-700, 100, 1400, 600, [laptop, left]), {x: -700, y: 100, width: 1400, height: 600}, 'across two displays it stays');
  assert.deepEqual(back(-700, 100, 1400, 900, [laptop, left]), {x: -1400, y: 100, width: 1400, height: 900}, 'unless one is too low for it: then whole on the other');
  // Filling the screen on Windows: the unseen border is outside the work area, and nothing moves.
  assert.deepEqual(back(-7, 0, 697, 735), {x: -7, y: 0, width: 697, height: 735});
});

test('the first window is in the middle of the work area, and maximized where a Wayland desktop\'s bars would cover its foot', () => {
  const screen = (width: number, height: number, area = {x: 0, y: 0, width, height}) => ({bounds: {x: 0, y: 0, width, height}, workArea: area});
  const middle = {bounds: {width: 1040, height: 740, x: 440, y: 170}, maximized: false};
  assert.deepEqual(windows.firstPlace(screen(1920, 1080), true), middle);
  assert.deepEqual(windows.firstPlace(screen(1920, 1080)), middle);
  for (const [width, height] of [[1024, 768], [1366, 768], [1280, 720]]) {
    const place = windows.firstPlace(screen(width!, height!), true);
    assert.equal(place.maximized, true, width + 'x' + height);
    assert.equal(place.bounds.height, height! - 100, 'out of maximized it stays clear of the bars too');
  }
  // X11 and Windows say what the bars leave, and Fire fills it: on X11 with room for the title bar, which its bounds leave out.
  const told = screen(1366, 768, {x: 0, y: 0, width: 1366, height: 728});
  assert.deepEqual(windows.firstPlace(told, true), {bounds: {width: 1040, height: 688, x: 163, y: 0}, maximized: false});
  assert.deepEqual(windows.fit({x: 100, y: 60, width: 1040, height: 688}, [told], true).bounds, {x: 100, y: 0, width: 1040, height: 688});
  assert.deepEqual(windows.firstPlace(told), {bounds: {width: 1040, height: 728, x: 163, y: 0}, maximized: false});
  assert.deepEqual(windows.firstPlace(screen(1366, 768)), {bounds: {width: 1040, height: 740, x: 163, y: 14}, maximized: false});
});

test('on Wayland a saved place or a new window opens maximized where the bars would cover its foot', () => {
  const screen = (width: number, height: number, x = 0) => ({bounds: {x, y: 0, width, height}, workArea: {x, y: 0, width, height}});
  const laptop = screen(1366, 768), desk = screen(2560, 1440, 1366), at = (width: number, height: number) => ({x: 0, y: 0, width, height});
  assert.deepEqual(windows.fit(at(1040, 600), [laptop], true), {bounds: at(1040, 600), maximized: false});
  assert.deepEqual(windows.fit(at(1040, 740), [laptop], true), {bounds: at(1040, 668), maximized: true});
  assert.deepEqual(windows.fit(at(1500, 1000), [desk], true), {bounds: at(1500, 1000), maximized: false});
  assert.deepEqual(windows.fit(at(1500, 1000), [desk, laptop], true), {bounds: at(1286, 668), maximized: true},
    'the desktop may open it on the smaller display, and doesn\'t say');
  assert.deepEqual(windows.fit(at(1040, 740), [laptop]), {bounds: at(1040, 740), maximized: false}, 'Windows says what its taskbar leaves');
});

test('New Window\'s keys are Ctrl+Alt+N by the key typed; AltGr letters, Ctrl+Shift+N and key-ups are not', () => {
  const down = (input: object) => windows.newWindowKeys({type: 'keyDown', control: false, alt: false, shift: false, meta: false, ...input});
  assert.equal(down({control: true, alt: true, key: 'n'}), true);
  assert.equal(down({control: true, alt: true, key: 'N'}), true);
  assert.equal(down({control: true, alt: true, key: 'ń'}), false, 'AltGr+N on a Polish layout');
  assert.equal(down({control: true, shift: true, key: 'N'}), false, 'Orca\'s (and Fire\'s page\'s) new workspace');
  assert.equal(down({control: true, key: 'n'}), false);
  assert.equal(down({control: true, alt: true, shift: true, key: 'N'}), false);
  assert.equal(windows.newWindowKeys({type: 'keyUp', control: true, alt: true, key: 'n'}), false);
  assert.equal(windows.newWindowKeys(undefined), false);
});

// The real main.cjs, one scenario per Node process, in a scratch folder.
function run(scenario: string, root: string, more: Record<string, string> = {}) {
  fs.mkdirSync(path.join(root, 'resources'), {recursive: true});
  const out = execFileSync(process.execPath, [path.join(here, 'windows-fixture.cjs')], {encoding: 'utf8', timeout: 30000,
    env: {PATH: process.env.PATH, HOME: root, WINDOWS_ROOT: root, WINDOWS_SCENARIO: scenario, ...more}, stdio: ['ignore', 'pipe', 'pipe']});
  const seen = JSON.parse(out.trim().split('\n').at(-1)!);
  assert.equal(seen.error, undefined, seen.error);
  return seen;
}

test('a window brought forward keeps its size: only a minimised one is restored, on every system', () => {
  for (const system of ['win32', 'linux']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-forward-'));
    try {
      const seen = run('forward', root, {WINDOWS_SYSTEM: system});
      assert.equal(Object.keys(seen).length, 6);
      for (const [name, state] of Object.entries(seen)) assert.deepEqual(state, [true, false, true], `${system}, ${name}`);
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  }
});

test('files opened with Fire wait for its page: the one it was started with, then a second start\'s, in the main window, once', () => {
  for (const system of ['win32', 'linux']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-files-'));
    try {
      const seen = run('files', root, {WINDOWS_SYSTEM: system});
      const started = [path.join(here, 'windows-fixture.cjs')];  // the fixture's own command line
      assert.deepEqual([seen.held, seen.told, seen.first.value, seen.again.value], [1, 1, {paths: started}, {paths: []}], system);
      assert.deepEqual([seen.forward, seen.toldAgain], [[false, true], 1], system);
      assert.equal(seen.second.error, 'Unsupported shell request', 'another Fire window shows none');
      assert.deepEqual(seen.more.value, {paths: ['/x/b.md', '/x/c d.pdf']}, system);
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  }
});

test('Windows on ARM keeps its own programs beside an x64 Fire\'s, on an ARM Python; every other system keeps what it has', () => {
  const at = (system: string, chip: string) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-folders-'));
    try { return Object.values(run('folders', root, {WINDOWS_SYSTEM: system, WINDOWS_CHIP: chip})); } finally { fs.rmSync(root, {recursive: true, force: true}); }
  };
  assert.deepEqual(at('win32', 'x64'), ['win-x64', 'share/Fire/payload', 'share/Fire/cache/uv', '3.12.13']);
  assert.deepEqual(at('win32', 'arm64'), ['win-arm64', 'share/Fire/payload-arm64', 'share/Fire/cache/uv-arm64', 'cpython-3.12.13-windows-aarch64-none']);
  for (const chip of ['x64', 'arm64']) assert.deepEqual(at('linux', chip), ['linux-' + chip, 'share/Fire/payload', 'cache/Fire/uv', '3.12.13']);
});

test('the shell opens, lists, focuses and closes windows; quitting keeps them and the next launch reopens them', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    const first = run('first', root);
    const allCaps = ['window.state', 'window.open', 'window.focus', 'window.close', 'window.list', 'windows'];
    assert.deepEqual([first.main.key, first.main.number, first.main.notify, first.main.windowCaps], ['main', 1, true, allCaps]);
    assert.ok(first.asked.length > 2 && first.asked.every((visible: boolean) => !visible), 'the window shows once its page is painted');
    assert.equal(first.opened.value.number, 2);
    assert.match(first.opened.value.key, /^[0-9a-f-]{36}$/);
    assert.deepEqual(first.keys, {altGr: false, shifted: false, chord: true});
    assert.deepEqual(first.windows.map((w: {number: number; title: string | null}) => [w.number, w.title]), [[1, null], [2, 'Fire 2'], [3, 'Fire 3']]);
    const [, second, third] = first.windows;
    assert.equal(second.key, first.opened.value.key);
    assert.deepEqual(second.bounds, {x: 276, y: 54, width: 1040, height: 740}, 'a step right and down from the main window, its title bar on screen too');
    assert.deepEqual([second.notify, second.windowCaps], [false, allCaps], 'only the main window notifies');
    assert.equal(third.focused, true, 'New Window\'s keys open a window in front');
    assert.deepEqual(first.notices.map((n: {value: object}) => n.value), [{permission: 'notDetermined'}, {delivered: false},
      {permission: 'allowed'}, {delivered: true, sound: false}], 'nothing is shown before the user allowed it');
    assert.deepEqual(first.secondNotify, {error: 'Unsupported shell request'});
    assert.deepEqual(first.secondState.value, {focused: false, visible: true, occluded: false});
    assert.deepEqual(first.list.value.windows.map((w: {title: string}) => w.title), ['Fire', 'Fire 2', 'Fire 3']);
    assert.deepEqual(first.closeMain, {error: 'Only a window New Window opened closes this way.'});
    // The user closed Fire 2: it left the saved list at once; the next window takes its number.
    assert.deepEqual(first.afterClose.windows.map((w: {number: number}) => w.number), [3]);
    assert.deepEqual(first.afterClose.windows[0].bounds, {x: 300, y: 150, width: 900, height: 600});
    assert.equal(first.reopened.value.number, 2);
    assert.notEqual(first.reopened.value.key, second.key);
    assert.deepEqual(first.focus, {value: true});
    assert.deepEqual(first.focused, [3]);
    assert.deepEqual(first.missing, {error: 'No such window.'});
    assert.deepEqual(first.tray, ['Microphone idle', 'Mute', 'Open Fire', 'New Window', 'separator', 'Fire', 'Fire 2', 'Fire 3',
      'separator', 'Quit Fire']);
    assert.deepEqual(first.lastWindowsEvent.windows.map((w: {number: number}) => w.number), [1, 2, 3]);
    // Quitting closes every window and keeps them all, the maximized one marked.
    assert.equal(first.allClosed, true);
    assert.deepEqual(first.saved.main, {bounds: {x: 248, y: 27, width: 1040, height: 740}});
    assert.deepEqual(first.saved.windows.map((w: {number: number; maximized?: boolean}) => [w.number, w.maximized ?? false]), [[3, false], [2, true]]);

    const next = run('relaunch', root);
    assert.deepEqual(next.windows.map((w: {key: string; number: number; bounds: object}) => [w.key, w.number, w.bounds]),
      [['main', 1, first.saved.main.bounds], ...first.saved.windows.map((w: {key: string; number: number; bounds: object}) => [w.key, w.number, w.bounds])]);
    assert.deepEqual(next.windows.map((w: {focused: boolean}) => w.focused), [true, false, false], 'they come back behind the main window');
    assert.deepEqual(next.maximized, [false, false, true]);
    assert.equal(next.keys.chord, true);
    assert.equal(next.added.number, 4);
    assert.deepEqual(next.added.bounds, {x: 276, y: 54, width: 1040, height: 740}, 'cascaded from the window in front');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('the shell opens every window inside a small Wayland screen: the saved main one, the splash, a saved second one and a new one', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    const small = {x: 0, y: 0, width: 1366, height: 768}, large = {x: 0, y: 0, width: 1900, height: 1300};
    const seen = run('opening', root, {WINDOWS_SCREENS: JSON.stringify([{bounds: small, workArea: small}]),
      WINDOWS_SAVED: JSON.stringify({version: 1, main: {bounds: large}, windows: [{key: 'two', number: 2, bounds: large}]})});
    for (const [name, w] of Object.entries(seen) as [string, {bounds: {width: number; height: number}; maximized: boolean}][]) {
      if (name !== 'added') assert.equal(w.maximized, true, name); // the new one takes the size that fits already
      assert.ok(w.bounds.width <= 1286 && w.bounds.height <= 668, name + ' ' + JSON.stringify(w.bounds));
    }
    assert.deepEqual(Object.keys(seen), ['splash', 'main', 'saved', 'added']);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('on a screen smaller than a window\'s usual minimum, every window still fits, opened there or left there', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  const tiny = {bounds: {x: 0, y: 0, width: 400, height: 300}, workArea: {x: 0, y: 0, width: 400, height: 280}};
  const large = {bounds: {x: 400, y: 0, width: 1920, height: 1080}, workArea: {x: 400, y: 0, width: 1920, height: 1040}};
  const fits = (b: {width: number; height: number}) => b.width <= 400 && b.height <= 240;
  try {
    const opened = run('opening', root, {WINDOWS_SCREENS: JSON.stringify([tiny]),
      WINDOWS_SAVED: JSON.stringify({version: 1, main: {bounds: null}, windows: [{key: 'two', number: 2, bounds: null}]})});
    for (const [name, w] of Object.entries(opened) as [string, {bounds: {width: number; height: number}}][]) assert.ok(fits(w.bounds), name + ' ' + JSON.stringify(w.bounds));
    const bounds = {x: 500, y: 100, width: 1000, height: 700};
    const left = run('unplugged', root, {WINDOWS_SCREENS: JSON.stringify([large, tiny]), WINDOWS_SAVED: JSON.stringify({version: 1, main: {bounds},
      windows: [{key: 'two', number: 2, bounds}, {key: 'three', number: 3, bounds}]})});
    for (const b of left.after) assert.ok(fits(b), JSON.stringify(b));
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('a window the system made larger than asked is whole on screen when it shows', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    const seen = run('opening', root, {WINDOWS_SCALED: '1.5', WINDOWS_SAVED: JSON.stringify({version: 1, main: {bounds: null}, windows: [{key: 'two', number: 2, bounds: null}]})});
    for (const name of ['main', 'saved', 'added'])
      assert.ok(seen[name].bounds.width <= 1536 && seen[name].bounds.y + seen[name].bounds.height <= 794, name + ' ' + JSON.stringify(seen[name].bounds));
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('a display that goes away while Fire is open leaves every window whole on the one that is left', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    const area = (x: number, width: number, height: number) => ({bounds: {x, y: 0, width, height}, workArea: {x, y: 0, width, height: height - 40}});
    const large = {x: 1500, y: 100, width: 1800, height: 1200}, small = {x: 100, y: 50, width: 900, height: 600};
    const seen = run('unplugged', root, {WINDOWS_SCREENS: JSON.stringify([area(1366, 2560, 1440), area(0, 1366, 768)]),
      WINDOWS_SAVED: JSON.stringify({version: 1, main: {bounds: large},
        windows: [{key: 'two', number: 2, bounds: large, maximized: true}, {key: 'three', number: 3, bounds: small}]})});
    assert.deepEqual(seen.before, [large, large, small]);
    const whole = {x: 0, y: 0, width: 1366, height: 688};
    assert.deepEqual(seen.after, [whole, large, small], 'the maximized one is the system\'s to place');
    assert.deepEqual(seen.unmaximized, whole, 'and follows once it is a plain window again');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
  const wide = (width: number, height: number) => ({bounds: {x: 0, y: 0, width, height}, workArea: {x: 0, y: 0, width, height}});
  const b = {x: 0, y: 0, width: 1500, height: 1000};
  assert.deepEqual(windows.refit(b, [wide(1366, 768), wide(2560, 1440)], true), b, 'Wayland: it fits one of them, and may be on it');
  assert.deepEqual(windows.refit(b, [wide(1366, 768)], true), {x: 0, y: 0, width: 1286, height: 668});
});

test('an engine restart gives every window to one splash and brings them back with their keys', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    const seen = run('restart', root);
    assert.equal(seen.under, 0, 'Linux: the splash was a cover on the main window, gone once the page is there');
    assert.deepEqual([seen.during.same, seen.during.added, seen.still], [true, 0, true], 'no window takes over from another, so none moves');
    assert.deepEqual([seen.during.bounds, seen.during.maximized], [{x: 300, y: 60, width: 900, height: 600}, true]);
    assert.deepEqual([seen.during.cover, seen.during.follows], [{x: 0, y: 0, width: 900, height: 600}, 1000], 'the cover fills it, and follows');
    assert.deepEqual([seen.during.page, seen.during.asks], ['about:blank', null], 'nothing of the page runs on under it');
    // Drawn without a touch, also when the desktop's word that the last picture is out was lost.
    assert.deepEqual(seen.steps.slice(seen.steps.lastIndexOf('uncovered')).slice(0, 4), ['uncovered', ...Array(3).fill('captured 1x1')]);
    assert.deepEqual([seen.gone, seen.back], [true, true], 'the cover\'s page is closed, and there is nothing to go back to');
    assert.equal(seen.during.saved.windows.length, 1, 'the window stays in the list while the engine restarts');
    assert.deepEqual([seen.voice, seen.during.voice, seen.during.tray], [true, false, 'Microphone idle'], 'its voice ends with the page');
    assert.deepEqual(seen.after.map((w: {number: number}) => w.number), [1, 2]);
    assert.equal(seen.sameKey, true);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('a maximized window on Wayland asks for its full size before its first picture; elsewhere nothing is hidden', () => {
  for (const [system, desktop, steps] of [['linux', 'wayland', ['maximized', 'hidden', 'shown']], ['linux', 'x11', ['maximized', 'shown']], ['win32', '', ['maximized']]] as [string, string, string[]][]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
    try {
      const place = {bounds: {x: 100, y: 60, width: 1000, height: 700}, maximized: true};
      const seen = run('opening', root, {WINDOWS_SYSTEM: system, WINDOWS_DESKTOP: desktop, WINDOWS_SAVED: JSON.stringify({version: 1, main: place, windows: [{key: 'two', number: 2, title: 'Fire 2', ...place}]})});
      assert.deepEqual(seen.steps, steps, system + desktop);
      for (const w of [seen.splash, seen.main, seen.saved]) assert.equal(w.maximized, true, 'and it is maximized');
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  }
});

test('Windows: Fire opened behind the window the user works in does not count as in front', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    assert.deepEqual(run('behind', root, {WINDOWS_SYSTEM: 'win32'}),
      {electron: true, behind: [false, false], front: [true, true], left: [false, false]});
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('Windows: an engine restart gives every window to one splash, which stays until the window stands over it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    const seen = run('restart', root, {WINDOWS_SYSTEM: 'win32'});
    assert.equal(seen.under, 1);
    assert.deepEqual(seen.steps, ['opacity 0', 'maximized', 'shown', ...Array(19).fill('page small'), 'page full', 'captured 1x1', 'captured 1x1', 'opacity 1'],
      'the page opens unseen, and is there at once in its place, as large as its window');
    assert.deepEqual([seen.during.splash, seen.during.same, seen.during.maximized, seen.during.shown], [true, false, true, false]);
    assert.deepEqual(seen.during.bounds, seen.during.saved.main.bounds, 'the splash stands where the main window was, as large');
    assert.deepEqual([seen.voice, seen.during.voice, seen.during.tray], [true, false, 'Microphone idle'], 'its voice ends with the page');
    assert.deepEqual(seen.after.map((w: {number: number}) => w.number), [1, 2]);
    assert.equal(seen.sameKey, true);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('Fire\'s own page may write to the clipboard and use the microphone; reading the clipboard, a frame and any other page may not', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    const seen = run('permissions', root);
    // Each: what the shell answers when the page asks, and when it only checks.
    assert.deepEqual(seen.write, [true, true], 'the Copy buttons write');
    assert.deepEqual(seen.microphone, [true, true]);
    for (const refused of ['read', 'frame', 'otherSite', 'stranger', 'camera', 'location', 'left'])
      assert.deepEqual(seen[refused], [false, false], refused);
    assert.equal(seen.noAddress, false);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
