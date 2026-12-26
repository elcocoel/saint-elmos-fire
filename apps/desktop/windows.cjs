// Fire's windows on Windows and Linux as data, the Mac's FireWindows.swift after Orca 1.4.310's window list: the main
// window is "main", number 1; each window New Window opens gets a key of its own (a UUID) and the lowest free number
// from 2, and both stay with it across launches. The page reads them from fireShell.window (preload.cjs). A window the
// user closes leaves the list; the list as it stands at quit (main's bounds too) is what the next launch reopens, each
// window where it was while that place is still on a display, otherwise cascaded from the main window.
const crypto = require('node:crypto');

const MAIN = 'main';
const FILE = 'windows.json';
// Every Fire window counted, the main one too: a page asking for windows in a loop stops here.
const LIMIT = 12;
const MINIMUM = {width: 480, height: 360};
// How far a new window steps right and down from the one it opens from (Orca's cascade).
const STEP = 28;

const title = number => number <= 1 ? 'Fire' : 'Fire ' + number;
const validKey = key => typeof key === 'string' && key !== MAIN && /^[A-Za-z0-9-]{1,64}$/.test(key);
/** Bounds worth keeping: four finite numbers, at least the minimum size. */
function validBounds(b) {
  if (!b || typeof b !== 'object') return null;
  const {x, y, width, height} = b;
  if (![x, y, width, height].every(Number.isFinite) || width < MINIMUM.width || height < MINIMUM.height) return null;
  return {x, y, width, height};
}

class WindowList {
  /** A saved list, cleaned: unknown versions, bad keys, repeated keys or numbers and anything past the limit are
   *  dropped; bounds that aren't four finite numbers at least the minimum size are forgotten. */
  constructor(saved) {
    this.main = {bounds: null};
    this.windows = [];
    if (!saved || saved.version !== 1) return;
    this.main = {bounds: validBounds(saved.main?.bounds), ...(saved.main?.maximized === true && {maximized: true})};
    const keys = new Set(), numbers = new Set();
    for (const w of Array.isArray(saved.windows) ? saved.windows : []) {
      if (!w || !validKey(w.key) || !Number.isInteger(w.number) || w.number < 2 || w.number > 99) continue;
      if (keys.has(w.key) || numbers.has(w.number)) continue;
      keys.add(w.key); numbers.add(w.number);
      this.windows.push({key: w.key, number: w.number, bounds: validBounds(w.bounds),
        ...(w.maximized === true && {maximized: true}), ...(w.fullScreen === true && {fullScreen: true})});
      if (this.windows.length === LIMIT - 1) break;
    }
  }
  get canOpen() { return this.windows.length < LIMIT - 1; }
  get(key) { return key === MAIN ? this.main : this.windows.find(w => w.key === key); }
  /** A new window: its key and the lowest number from 2 no open window has. */
  open({key = crypto.randomUUID(), bounds = null} = {}) {
    if (!this.canOpen || !validKey(key) || this.get(key)) return null;
    const taken = new Set(this.windows.map(w => w.number));
    let number = 2;
    while (taken.has(number)) number++;
    const record = {key, number, bounds: validBounds(bounds)};
    this.windows.push(record);
    return record;
  }
  /** The user closed it: it leaves the list and won't come back at the next launch. */
  close(key) { this.windows = this.windows.filter(w => w.key !== key); }
  /** Where a window is now. Maximized or in full screen only the flag changes: the bounds to come back to are the
   *  ones before. */
  place(key, {bounds, maximized = false, fullScreen = false}) {
    const record = this.get(key);
    if (!record) return;
    if (maximized) record.maximized = true; else delete record.maximized;
    if (key !== MAIN) { if (fullScreen) record.fullScreen = true; else delete record.fullScreen; }
    if (!maximized && !fullScreen && validBounds(bounds)) record.bounds = validBounds(bounds);
  }
  /** The list of windows to show: the main one, then the others by number, the focused one marked. */
  entries(focused = null) {
    return [{key: MAIN, number: 1}, ...[...this.windows].sort((a, b) => a.number - b.number)]
      .map(({key, number}) => ({key, number, title: title(number), focused: key === focused}));
  }
  toJSON() { return {version: 1, main: this.main, windows: this.windows}; }
}

/** Saved bounds worth reopening at: at least the minimum size, and overlapping some display's work area by at least
 *  half the minimum each way, so a display that is gone never strands a window (Orca's rule); then all of it on
 *  screen (`inside`). */
function restoredBounds(saved, areas) {
  const b = validBounds(saved);
  if (!b) return null;
  return areas.some(a => Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x) >= MINIMUM.width / 2
    && Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y) >= MINIMUM.height / 2) ? inside(b, areas) : null;
}

const shared = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
// Windows counts an unseen resize border of up to eight pixels in a window's bounds.
const EDGE = 8;
/** A window's bounds so that all of it is on screen: as they are when the work areas hold every part (one display, or
 *  two side by side), else moved, and made smaller where it must, into the area that holds most of it. A place saved
 *  on a larger screen, or before the scaling changed, never comes back with its foot below this one. */
function inside(b, areas, edge = EDGE) {
  const seen = {x: b.x + edge, y: b.y + edge, width: b.width - 2 * edge, height: b.height - 2 * edge};
  if (areas.reduce((sum, a) => sum + shared(seen, a), 0) >= seen.width * seen.height) return b;
  const area = areas.reduce((best, a) => shared(b, a) > shared(b, best) ? a : best);
  const width = Math.min(b.width, area.width), height = Math.min(b.height, area.height);
  return {width, height, x: Math.max(area.x, Math.min(b.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(b.y, area.y + area.height - height))};
}

const PREFERRED = {width: 1040, height: 740};
// Room for a desktop's bars and Fire's title bar where the desktop doesn't say what they take: GNOME's top bar and
// title are 69 high and Ubuntu's dock 70 wide, KDE's panel and title 72 high.
const BARS = {width: 80, height: 100};
// On X11 a window's bounds leave out its title bar and border: 34 high on Xfce, 37 on GNOME.
const FRAME = 40;
/** What a window may fill on each display. Wayland tells no program where its bars stand: every work area is the whole
 *  display (`blind`), and the desktop alone chooses the display a window opens on. */
function rooms(displays, linux) {
  const blind = linux && displays.every(({bounds, workArea}) => ['x', 'y', 'width', 'height'].every(side => bounds[side] === workArea[side]));
  return {blind, areas: displays.map(({workArea: area}) => blind
    ? {...area, width: area.width - BARS.width, height: area.height - BARS.height}
    : linux ? {...area, height: area.height - FRAME} : area)};
}
/** How small the user can make a window: never larger than what the smallest display has room for (800x600 at 200%). */
function minimum(displays, linux = false) {
  const {areas} = rooms(displays, linux);
  return {width: Math.min(MINIMUM.width, ...areas.map(a => a.width)), height: Math.min(MINIMUM.height, ...areas.map(a => a.height))};
}
/** How a window with these bounds opens so that all of it is on screen, whichever display that is. Where the desktop
 *  doesn't say what its bars take, one that may not leave room for them opens maximized, the size the desktop gives it,
 *  and its own size leaves the room. Else its last row, setup's button in it, is behind the bar on a small screen:
 *  1024x768, 1366x768, or 1920x1080 at 150%. */
function fit(bounds, displays, linux = false) {
  const {blind, areas} = rooms(displays, linux);
  if (!blind) return {bounds: inside(bounds, areas, linux ? 0 : EDGE), maximized: false};
  const width = Math.min(bounds.width, ...areas.map(a => a.width)), height = Math.min(bounds.height, ...areas.map(a => a.height));
  return {bounds: {...bounds, width, height}, maximized: width < bounds.width || height < bounds.height};
}
/** The same for a window already open when a display went away or changed. On Wayland, where nothing says which display it
 *  is on, only one too large for all of them changes. */
function refit(bounds, displays, linux = false) {
  const {blind, areas} = rooms(displays, linux);
  if (!blind) return inside(bounds, areas, linux ? 0 : EDGE);
  if (areas.some(a => bounds.width <= a.width && bounds.height <= a.height)) return bounds;
  const area = areas.reduce((best, a) => a.width * a.height > best.width * best.height ? a : best);
  return {...bounds, width: Math.min(bounds.width, area.width), height: Math.min(bounds.height, area.height)};
}
/** Where the first window opens: the middle of what it may fill on a display. */
function firstPlace(display, linux = false, displays = [display]) {
  const {blind} = rooms(displays, linux), all = display.workArea;
  const area = linux && !blind ? {...all, height: all.height - FRAME} : all, wanted = {...PREFERRED, x: area.x, y: area.y};
  const {bounds: {width, height}, maximized} = blind ? fit(wanted, displays, linux) : {bounds: inside(wanted, [area], 0), maximized: false};
  return {maximized, bounds: {width, height,
    x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2)}};
}

/** A new window's bounds: the size of the window it opens from, a step right and down, kept inside the area. */
function cascade(source, area) {
  let width = Math.max(MINIMUM.width, source.width), height = Math.max(MINIMUM.height, source.height);
  let x = source.x + STEP, y = source.y + STEP;
  if (area && area.width > 0 && area.height > 0) {
    width = Math.min(width, Math.max(MINIMUM.width, area.width));
    height = Math.min(height, Math.max(MINIMUM.height, area.height));
    x = Math.max(area.x, Math.min(x, area.x + area.width - width));
    y = Math.max(area.y, Math.min(y, area.y + area.height - height));
  }
  return {x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height)};
}

/** New Window's keys, Ctrl+Alt+N (the Mac's Option-Command-N; Orca 1.4.310 has no shortcut for a new window and uses
 *  Ctrl+N and Ctrl+Shift+N for a new workspace, which Fire's page mirrors). By the key it types, so AltGr+N on a
 *  layout where that types a letter (Polish ń) stays a letter. */
function newWindowKeys(input) {
  return input?.type === 'keyDown' && input.control === true && input.alt === true && !input.shift && !input.meta
    && typeof input.key === 'string' && input.key.toLowerCase() === 'n';
}

module.exports = {MAIN, FILE, LIMIT, MINIMUM, STEP, title, validKey, validBounds, WindowList, restoredBounds, inside, minimum, fit, refit, firstPlace, cascade,
  newWindowKeys};
