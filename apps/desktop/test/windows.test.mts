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
  assert.deepEqual(windows.restoredBounds(at(1200), [laptop]), at(1200));
  assert.equal(windows.restoredBounds(at(0, 0, 300, 200), [laptop]), null, 'below the minimum');
  assert.equal(windows.restoredBounds(null, [laptop]), null);
  assert.deepEqual(windows.cascade({x: 100, y: 50, width: 1040, height: 740}, laptop), {x: 128, y: 78, width: 1040, height: 740});
  assert.deepEqual(windows.cascade({x: 600, y: 90, width: 1040, height: 740}, laptop), {x: 496, y: 94, width: 1040, height: 740},
    'pushed back inside the right and bottom edges');
  assert.deepEqual(windows.cascade({x: 0, y: 0, width: 2000, height: 1200}, laptop), {x: 0, y: 0, width: 1536, height: 834});
  assert.deepEqual(windows.cascade({x: 0, y: 0, width: 200, height: 100}, null), {x: 28, y: 28, width: 480, height: 360});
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
function run(scenario: string, root: string) {
  fs.mkdirSync(path.join(root, 'resources'), {recursive: true});
  const out = execFileSync(process.execPath, [path.join(here, 'windows-fixture.cjs')], {encoding: 'utf8', timeout: 30000,
    env: {PATH: process.env.PATH, HOME: root, WINDOWS_ROOT: root, WINDOWS_SCENARIO: scenario}, stdio: ['ignore', 'pipe', 'pipe']});
  const seen = JSON.parse(out.trim().split('\n').at(-1)!);
  assert.equal(seen.error, undefined, seen.error);
  return seen;
}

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
    assert.deepEqual(second.bounds, {x: 276, y: 75, width: 1040, height: 740}, 'a step right and down from the main window');
    assert.deepEqual([second.notify, second.windowCaps], [false, allCaps], 'only the main window notifies');
    assert.equal(third.focused, true, 'New Window\'s keys open a window in front');
    assert.deepEqual(first.secondNotify, {error: 'Unsupported shell request'});
    assert.deepEqual(first.secondState.value, {focused: false, visible: true, occluded: false});
    assert.deepEqual(first.list.value.windows.map((w: {title: string}) => w.title), ['Fire', 'Fire 2', 'Fire 3']);
    assert.deepEqual(first.closeMain, {error: 'Only a window New Window opened closes this way.'});
    // The user closed Fire 2: it left the saved list at once; the next window takes its number.
    assert.deepEqual(first.afterClose.windows.map((w: {number: number}) => w.number), [3]);
    assert.deepEqual(first.afterClose.windows[0].bounds, {x: 300, y: 200, width: 900, height: 600});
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
    assert.deepEqual(first.saved.main, {bounds: {x: 248, y: 47, width: 1040, height: 740}});
    assert.deepEqual(first.saved.windows.map((w: {number: number; maximized?: boolean}) => [w.number, w.maximized ?? false]), [[3, false], [2, true]]);

    const next = run('relaunch', root);
    assert.deepEqual(next.windows.map((w: {key: string; number: number; bounds: object}) => [w.key, w.number, w.bounds]),
      [['main', 1, first.saved.main.bounds], ...first.saved.windows.map((w: {key: string; number: number; bounds: object}) => [w.key, w.number, w.bounds])]);
    assert.deepEqual(next.windows.map((w: {focused: boolean}) => w.focused), [true, false, false], 'they come back behind the main window');
    assert.deepEqual(next.maximized, [false, false, true]);
    assert.equal(next.keys.chord, true);
    assert.equal(next.added.number, 4);
    assert.deepEqual(next.added.bounds, {x: 276, y: 75, width: 1040, height: 740}, 'cascaded from the window in front');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('an engine restart gives every window to one splash and brings them back with their keys', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-windows-'));
  try {
    const seen = run('restart', root);
    assert.equal(seen.under, 1, 'the splash stays until the window stands over it');
    assert.equal(seen.during.splash, true);
    assert.deepEqual([seen.during.bounds, seen.during.maximized, seen.during.shown],
      [seen.during.saved.main.bounds, true, false], 'the splash stands where the main window was, as large');
    assert.equal(seen.during.saved.windows.length, 1, 'the window stays in the list while the engine restarts');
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
