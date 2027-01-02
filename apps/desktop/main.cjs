const {app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, powerSaveBlocker, screen, session, shell, Tray, WebContentsView} = require('electron');
const {spawn, execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {setTimeout: wait} = require('node:timers/promises');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const {Payloads} = require('./payload.cjs');
const {AppUpdate, finish, Door, knock} = require('./app-update.cjs');
const desktop = require('./desktop-integration.cjs');
const windows = require('./windows.cjs');
const menus = require('./menus.cjs');
const said = require('./said.cjs');
const {copyScreen} = require('./updating-screen.cjs');

// An update asks a new app whether it starts here before it takes the old one's place (app-update.cjs). Every version
// answers this, before anything else happens.
if (process.argv.includes('--update-check')) { fs.writeSync(1, 'Fire ' + app.getVersion() + '\n'); process.exit(0); }

// Linux: GTK's own windows take the app id too, so every window Fire opens has one WM_CLASS (desktop-integration.cjs).
for (const [name, value] of desktop.linuxSwitches()) app.commandLine.appendSwitch(name, value);
// Scroll bars that float over the page and take no room, as on the Mac (desktop-integration.cjs scrollbarSwitches).
for (const [name, value] of desktop.scrollbarSwitches()) app.commandLine.appendSwitch(name, value);

const win = process.platform === 'win32';
const NAME = 'Fire';
const data = win ? path.join(process.env.LOCALAPPDATA, 'Fire')
  : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'Fire');
const logs = win ? path.join(data, 'logs')
  : path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'Fire/logs');
const cache = win ? path.join(data, 'cache') : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'Fire');
const resources = process.resourcesPath;
const windowIcon = desktop.windowIcon(resources);
const target = (win ? 'win' : 'linux') + '-' + process.arch;
// The ARM Fire on Windows can take an x64 Fire's place on the same data folder. Fire's own programs (payloads, uv's Python
// and packages) carry no chip in their names, so its are in folders of their own; the x64 ones stay as they are.
const OWN = target === 'win-arm64' ? '-arm64' : '';
const store = new Payloads(path.join(data, 'payload' + OWN), path.join(resources, 'FirstPayload'), target, app.getVersion());
// Files opened with Fire, until the page asks for them (files.opened). An update starts the new Fire without them.
const toOpen = app.isPackaged ? desktop.openedFiles(process.argv.slice(1)) : [];
const appUpdate = new AppUpdate({data, args: process.argv.slice(1).filter(arg => arg.startsWith('-')), target, version: app.getVersion(), feeds: store.feeds, log: line => engineLog(line)});
// This is the old app's copy that shows the updating screen, and on Windows installs the new one (app-update.cjs finish, cover).
const finishing = process.argv.includes('--finish-update');
const secret = crypto.randomBytes(32).toString('hex');
const capabilities = ['versions','openExternal','window.state','keepAwake','voice.state','voice.background',
  'menuBar','sleep','wake','update.status','update.install','update.apply','update.app','file.open','file.save',
  'window.open','window.focus','window.close','window.list','windows','files.opened','paste'];
// Only the main window notifies, so a second window never repeats a notification, and only it shows an opened file.
const MAIN_ONLY = new Set(['notify','notify.permission','files.opened']);
let page, splash, broker, tray, awake, origin, web, epoch = 0, failures = 0, timer, probation, canUseSetupWatchdog = false;
// Fire's other windows (windows.cjs): key -> BrowserWindow, each the same engine page. `list` is read from
// windows.json when the main window first opens; until every saved window is back (`restored`) nothing is written, so
// a launch that never got that far keeps the saved list whole.
const extras = new Map();
let list = null, restored = false, listTimer, micWindow = null;
const shutdown = new AbortController();
// The splash's words: one plain line, and none of them name the app.
const LINE = {starting: 'Starting…', setup: 'First-time setup…',
  updating: 'Updating…',
  offline: 'Waiting for the internet…',
  setupRetry: 'Setup stopped. Trying again…',
  setupFailed: said.SETUP, failed: said.FAILED,
  retry: 'It didn\'t start. Trying again.'};
// One automatic return to an earlier version per bad streak (until a version works through probation): when the one
// returned to fails too, the fault is likely the machine's, and going on would swap versions forever.
let wentBack = false, setupFailures = 0;
// Why the engine's setup stopped, in its own sentence (a full disk, a blocked network); empty when it gave none.
let stopReason = '';
const countedSetup = new Set();
// This launch switched to a newer release on a machine where one has worked: until its page is up the splash says so.
let updating = false;
let quitting = false, muted = false, listening = false, trayVisible = true, lastLine = LINE.starting, lastShare = null;

function show() {
  if (!page && !splash && origin && extras.size) return reopenMain();
  const w = page || splash;
  if (w) forward(w);
}
/** The page is on screen with the chats and panes it opens with: it asks for the files opened with Fire. */
function offerFiles(w) { w.fireOpens = true; if (toOpen.length) emit('files.opened', {}, [w]); }
/** Only a minimised window is restored: a maximised one would get small. */
function forward(w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
/** Neither system asks for an app, so Fire does, as the Mac does: no system notification before the user pressed
 *  "Allow system notifications". Their yes is a file beside the windows' list. */
const mayNotify = () => fs.existsSync(path.join(app.getPath('userData'), 'notifications-allowed'));
const notices = new Set(); // a notification that is let go of never says it was pressed
/** A system notification, and whether the system took it; a press on it brings Fire forward, as the Mac does by itself
 *  (GNOME on Wayland lets no app do that, and says "Fire is ready" instead, to press).
 *  Windows plays its own sound with it. Linux plays none, so there the page plays Fire's (`sound: false`). */
function notify({title, body, sound}) {
  if (!mayNotify()) return {delivered:false};
  return new Promise(done => {
    const notice = new Notification({title:String(title),body:String(body || ''),silent:sound !== true});
    const gone = () => notices.delete(notice);
    notices.add(notice);
    notice.on('show',() => done({delivered:true,sound:win}));
    notice.on('failed',() => {gone(); done({delivered:false});});
    notice.on('click',() => {gone(); show();});
    notice.on('close',gone);
    notice.show();
    setTimeout(() => done({delivered:false}),2000).unref(); // a system that says nothing at all
  });
}
/** Fire's page windows: the main one, then the others. */
function pageWindows() { return [page, ...extras.values()].filter(w => w && !w.isDestroyed()); }
function windowOf(contents) { return pageWindows().find(w => w.webContents === contents) || null; }
function keyOf(w) { return w === page ? windows.MAIN : [...extras].find(([, x]) => x === w)?.[0] ?? null; }
function capabilitiesOf(key) { return key === windows.MAIN ? capabilities : capabilities.filter(c => !MAIN_ONLY.has(c)); }
function trusted(frame) {
  if (!frame || !pageWindows().some(w => frame === w.webContents.mainFrame)) return false;
  try {return new URL(frame.url).origin === origin;} catch {return false;}
}
function emit(name, detail = {}, to = pageWindows()) {
  for (const w of to) if (w && !w.isDestroyed() && trusted(w.webContents.mainFrame)) w.webContents.send('fire:event', name, detail);
}
// The splash page draws the line, and the bar while something counts (fire-splash/index.html FireSplash.progress). A
// line keeps its share until a larger one arrives; a new line starts its own count. "… 42%" at the end of a payload's
// line is its share.
function status(line, share = null) {
  const counted = / (100|[1-9]?[0-9])%$/.exec(line);
  if (counted) { line = line.slice(0, counted.index); share = Number(counted[1]) / 100; }
  const same = line === lastLine;
  lastShare = share != null ? (same ? Math.max(lastShare ?? 0, share) : share) : (same ? lastShare : null);
  lastLine = line;
  showLine();
}
/** What a launch does as it should: an update has one line for all of it (its setup, its start). */
function working(line) { status(updating ? LINE.updating : line); }
function showLine() {
  if (splash && !splashPage().isLoading())
    splashPage().executeJavaScript('window.FireSplash && FireSplash.progress(' + JSON.stringify(lastLine) + ','
      + JSON.stringify(lastShare) + ')').catch(() => {});
}
function firstPlace(previous) {
  const display = previous && !previous.isDestroyed()
    ? screen.getDisplayMatching(previous.getBounds()) : screen.getPrimaryDisplay();
  return windows.firstPlace(display, !win, displays()); // Electron uses logical pixels for both workArea and window bounds.
}
const settings = () => {try {return fs.readFileSync(path.join(data, 'state/fire_settings.json'), 'utf8');} catch {return '';}};
// The frame around Fire's windows is the system's: it is dark when Fire is, and follows the system when Fire does. The
// saved mode until a page is up; from then on the page says what it paints (preload.cjs).
function followMode(mode) { nativeTheme.themeSource = mode === 'light' || mode === 'dark' ? mode : 'system'; }
function followSavedMode() {
  let mode;
  try {mode = JSON.parse(settings()).values['constellation.appearance.mode'];} catch {}
  followMode(mode);
}
// What the splash shows: one of the eight prints and the saved Fire theme's colours, read from the engine's own settings
// file, so they are known before it is up, by the same script as the Mac's (fire-splash/launch.js).
function launchLook() {
  const folder = path.join(resources, 'fire-splash');
  const text = file => {try {return fs.readFileSync(file, 'utf8');} catch {return '';}};
  try {
    return require(path.join(folder, 'launch.js')).fireLaunch(settings(),
      text(path.join(folder, 'themes.json')), text(path.join(folder, 'eight.json')), nativeTheme.shouldUseDarkColors);
  } catch (error) {console.error('Splash: ' + error.message); return {colours: null, print: null};}
}
// On Windows the splash's own bar is the splash: no title, its three buttons drawn in the theme's colours on a strip as
// high as the normal bar, so the page beneath stands where Fire's will. On Linux the desktop draws the bar.
const SPLASH_BAR = 32;
// A window with a hidden bar is as large as what it shows; the normal one counts its unseen resize border too: four
// pixels that never scale and four that do (8 at 100%, 10 at 150%, 12 at 200%), here in window units.
const splashEdge = bounds => Math.round(4 + 4 / (screen.getDisplayMatching(bounds).scaleFactor || 1));
const splashBar = colours => ({color: colours.background, symbolColor: colours.text, height: SPLASH_BAR});
// Where the main window opens: the place it was left, or the middle of the display.
function mainPlace(previous) {
  list ??= readList();
  const saved = windows.restoredBounds(list.main.bounds, displayAreas());
  const {bounds, maximized} = saved ? windows.fit(saved, displays(), !win) : firstPlace(previous);
  return {bounds, maximized: !!list.main.maximized || maximized};
}
// The engine stops or restarts: every Fire window gives way to one splash, and the windows come back where they were
// once the engine is ready again (they stay in the list). The splash stands where the main window will; on Linux it is
// that window (coverMain).
function showSplash() {
  const previous = page;
  if (previous && !previous.isDestroyed()) savePlace(windows.MAIN, previous);
  page = null;
  if (!win) {coverMain(previous); closeExtras(); return;}
  if (splash) {previous?.destroy(); closeExtras(); return;}
  const look = launchLook();
  const {bounds, maximized} = mainPlace(previous), own = look.colours, edge = own ? splashEdge(bounds) : 0;
  // After an app update the updating window stands there: it stays until this one has something drawn.
  const over = !opened && fs.existsSync(appUpdate.standing);
  splash = new BrowserWindow({...bounds, show: !maximized && !over, icon: windowIcon, backgroundColor: look.colours?.background,
    ...(own && {x: bounds.x + edge, width: bounds.width - 2 * edge, height: bounds.height - edge,
      titleBarStyle: 'hidden', titleBarOverlay: splashBar(look.colours)}),
    webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false}});
  if (maximized && !over) splash.maximize();
  previous?.destroy();
  closeExtras();
  splash.on('closed', () => { splash = null; nativeTheme.off('updated', recolour); });
  nativeTheme.on('updated', recolour);
  splash.webContents.on('did-finish-load', showLine);
  if (over) {
    const w = splash;
    Promise.all([new Promise(done => w.once('ready-to-show', done)), new Promise(done => w.webContents.once('did-finish-load', done))])
      .then(() => { if (!w.isDestroyed()) takeOver(w, maximized, shown); });
  } else splash.webContents.once('did-finish-load', shown);
  splash.loadFile(path.join(resources, 'fire-splash/index.html'), {hash: encodeURIComponent(JSON.stringify(own ? {...look, strip: SPLASH_BAR} : look))});
}
/** Windows: a window that comes over another of Fire's in the same place. The system opens a window with an animation, whose
 *  first picture can be in the corner of the screen (walk 5), so it opens unseen and is there at once, in its place and
 *  filled: a page drawn while its window was hidden and small takes its time to be as large as a maximized one. */
function takeOver(w, maximized, done) {
  w.setOpacity(0);
  if (maximized) w.maximize();
  checked(w).show();
  Promise.all([new Promise(ended => setTimeout(ended, TAKEOVER)), filled(w)]).then(() => { if (!w.isDestroyed()) w.setOpacity(1); done(); });
}
/** What the window shows is on the screen at the window's size; four seconds at most. The page knows its new size before
 *  that is painted, and a frame of its own comes before it too: only a picture taken of it waits for the painting. */
function filled(w) {
  let late = false;
  const limit = new Promise(done => setTimeout(done, 4000)).then(() => { late = true; });
  const full = async () => {
    for (; !late; await new Promise(done => setTimeout(done, 30))) {
      const {width, height} = w.getContentBounds();
      const page = await w.webContents.executeJavaScript('[innerWidth, innerHeight]');
      // The splash's hidden bar counts the window's unseen edge on both sides (splashEdge).
      if (Math.abs(page[0] - width) <= 20 && Math.abs(page[1] - height) <= 20) break;
    }
    // The second is taken once the first one's picture has gone to the screen.
    for (let taken = 0; taken < 2 && !late; taken++) {
      await drawn(w.webContents);
      await w.webContents.capturePage({x: 0, y: 0, width: 1, height: 1});
    }
  };
  return Promise.race([limit, full().catch(() => {})]);
}
/** One rule for every window of Fire that takes over from another, on every system: the one before goes this long after the
 *  next one stands (the system fades a window in), so the desktop never shows in between. */
const TAKEOVER = 300;
/** What the splash shows its page in: a cover over the main window's page on Linux, its own window otherwise. */
const splashPage = () => (splash.fireCover ?? splash).webContents;
// Linux: the splash is a cover on the main window itself, which goes once Fire's page stands under it. A second window
// would open some fifty pixels away from the first: on Wayland the desktop alone chooses where one goes (Electron's
// BrowserWindow, setPosition: "Not supported on Wayland"), and GNOME never puts it over another (Mutter, place.c).
function coverMain(previous) {
  let w = splash ?? previous;
  if (w?.fireCover) {
    if (w === previous) empty(w);
    return;
  }
  const look = launchLook(), before = w;
  if (w) empty(w);
  else {
    const {bounds, maximized} = mainPlace(null);
    w = createMain(bounds);
    page = null;
    if (maximized) maximize(w);
  }
  splash = w;
  const cover = w.fireCover = new WebContentsView({webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false}});
  const whole = () => {const {width, height} = w.contentView.getBounds(); cover.setBounds({x: 0, y: 0, width, height});};
  if (look.colours) cover.setBackgroundColor(look.colours.background);
  w.contentView.addChildView(cover);
  whole();
  w.contentView.on('bounds-changed', whole);
  nativeTheme.on('updated', recolour);
  w.fireUncover = () => {
    w.fireCover = w.fireUncover = null;
    if (splash === w) splash = null;
    nativeTheme.off('updated', recolour);
    if (!w.isDestroyed()) {
      w.contentView.off('bounds-changed', whole);
      w.contentView.removeChildView(cover);
    }
    cover.webContents?.close();
    for (const later of [0, 500, 2000]) setTimeout(draw, later, w);
  };
  cover.webContents.on('did-finish-load', showLine);
  // Up is what is on the screen, not what is loaded: only then does an updating window that stands there go.
  cover.webContents.once('did-finish-load', () => { draw(w); drawn(cover.webContents).then(shown); });
  cover.webContents.loadFile(path.join(resources, 'fire-splash/index.html'), {hash: encodeURIComponent(JSON.stringify(look))});
  if (before?.isMinimized()) before.restore();
  if (before) before.show(); else checked(w).show();
}
/** Linux: what the window shows now gets onto the screen. On Wayland Chromium draws a picture only once the desktop has
 *  said the one before is out; when that word is lost, the last picture stays until the user touches the window. Only
 *  while the page is being captured does it go on without it (wayland_frame_manager.cc, EvaluateShouldSkipFrameCallbacks). */
function draw(w) { if (!w.isDestroyed() && w.isVisible()) w.webContents.capturePage({x: 0, y: 0, width: 1, height: 1}).catch(() => {}); }
/** A hidden window that is to show maximized. Electron shows it here. On Wayland it asks for a window first and for
 *  maximized after that, so the first picture can be the small one; hidden again before it is drawn, it keeps maximized
 *  and asks for it at once when it shows. X11 and Windows show it at its full size as it is. */
function maximize(w) { w.maximize(); if (app.commandLine.getSwitchValue('ozone-platform') === 'wayland') w.hide(); }
/** Fire's page leaves a window that stays: nothing of it runs on while the engine restarts. */
function empty(w) { silent(w); updateTray(); w.webContents.loadURL('about:blank').catch(() => {}); }
/** A window's page is gone, and its voice with it. */
function silent(w) { if (micWindow === w) { micWindow = null; listening = false; keepAwake(false); } }
// While the new app takes the old one's place: the updating screen the page showed when it closed, in a window like the page's and
// where that stood. The old app closes once this one is drawn, however long that takes, so nothing comes in between.
async function showUpdating() {
  Menu.setApplicationMenu(null);
  followSavedMode();
  app.setAppUserModelId(desktop.APP_ID);
  const {bounds, maximized} = mainPlace();
  const w = splash = new BrowserWindow({...bounds, minWidth: windows.MINIMUM.width, minHeight: windows.MINIMUM.height, icon: windowIcon, title: NAME,
    show: false, backgroundColor: launchLook().colours?.background, webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false}});
  const filled = new Promise(done => w.once('ready-to-show', done));
  w.on('closed', () => { splash = null; nativeTheme.off('updated', recolour); });
  nativeTheme.on('updated', recolour);
  // Without the page's screen, the window in Fire's own colour stands all the same.
  const missing = new Promise(done => Promise.resolve(w.loadFile(appUpdate.screen)).catch(error => {
    engineLog('App update: ' + error.message);
    done();
  }));
  await Promise.race([filled, missing]);
  // The first picture can come before its font, which the page holds, and then has no words.
  await drawn(w.webContents, 'document.fonts.ready');
  if (w.isDestroyed()) return;
  if (win) await new Promise(done => takeOver(w, maximized, done));
  else { if (maximized) maximize(w); w.show(); }
  fs.writeFileSync(appUpdate.standing, '');
}
// The system changed between light and dark while the splash, or the updating screen, is up.
function recolour() {
  const {colours} = launchLook();
  if (!splash || !colours) return;
  splash.setBackgroundColor(colours.background);
  if (finishing) {
    splash.webContents.executeJavaScript('for (const [name, value] of Object.entries(' + JSON.stringify(colours)
      + ")) document.documentElement.style.setProperty('--' + name, value)").catch(() => {});
    return;
  }
  if (win) splash.setTitleBarOverlay(splashBar(colours));
  splashPage().executeJavaScript('window.FireSplash && FireSplash.colours(' + JSON.stringify(colours) + ')').catch(() => {});
}
function state(w = page) {
  return {focused: w.isFocused() && !w.fireBehind, visible: w.isVisible() && !w.isMinimized(),
    occluded: w.isMinimized() || !w.isVisible()};
}
function updateTray() {
  if (!trayVisible) { tray?.destroy(); tray = null; return; }
  if (!tray) {
    tray = new Tray(desktop.trayIcon(resources));
    tray.on('click', show);
  }
  const label = !listening ? 'Microphone idle' : muted ? 'Microphone muted' : 'Listening';
  tray.setToolTip(NAME + ' · ' + label);
  // Fire's windows by number when there is more than one, as the Mac's Window menu lists them.
  const open = list && pageWindows().length > 1 ? list.entries().filter(e => e.key === windows.MAIN ? page : extras.has(e.key)) : [];
  tray.setContextMenu(Menu.buildFromTemplate([{label,enabled:false},
    {label: muted ? 'Unmute' : 'Mute', enabled:listening,click:() => emit('mute', {}, [micWindow || page])},
    {label:'Open ' + NAME,click:show},
    {label:'New Window',accelerator:'Ctrl+Alt+N',registerAccelerator:false,enabled:restored && !!origin,click:() => openWindow()},
    ...(open.length ? [{type:'separator'}, ...open.map(e => ({label:e.title,click:() => focusWindow(e.key)}))] : []),
    {type:'separator'},{label:'Quit ' + NAME,role:'quit'}]));
}
function keepAwake(active) {
  if (active && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension');
  if (!active && awake != null) {powerSaveBlocker.stop(awake); awake = null;}
}
// Electron hands the focused window's XDG activation token to xdg-open, with no JS
// accessor for it. For this one synchronous launch use a private receiver. Only a
// random reply name goes through Electron. The actual opener runs in the engine
// with its own PATH, arguments and lifetime, even when the desktop issues no token.
function activationFolder() {
  const folder = fs.mkdtempSync(path.join(data, 'activation-'));
  app.on('will-quit', () => fs.rmSync(folder, {force:true, recursive:true}));
  if (!win && folder.includes(':')) throw Error('Invalid launcher directory');
  if (!win) fs.writeFileSync(path.join(folder, 'xdg-open'), `#!/bin/sh
set -eu
cd "\${0%/*}"
name=\${1#fire-activation:}
case "$name" in ''|*[!0-9a-f]*) exit 1 ;; esac
printf %s "\${XDG_ACTIVATION_TOKEN-}" > "$name.tmp"
/bin/mv "$name.tmp" "$name"
`, {mode:0o700,flag:'wx'});
  return folder;
}

// Only the broker knows the pid of the engine holding its socket. No target, pid
// or launch arguments from renderer IPC, navigation or an agent's message.
async function openInFront({link, showLogs, grant}) {
  // Native links and the shell's own log folder open here, already in the
  // foreground process. Only an internal broker request can ask for a grant.
  if (showLogs) return shell.openPath(logs);
  if (!grant) {
    const url = new URL(link);
    if (!['https:', 'http:', 'mailto:'].includes(url.protocol) || url.username || url.password) throw Error('Invalid outside link');
    return shell.openExternal(url.href);
  }
  const {python, folder, ticket, engine} = grant;
  if (!folder || typeof ticket !== 'string' || !/^[a-f0-9]{32}$/.test(ticket) ||
      !Number.isSafeInteger(engine) || engine <= 0 || engine >= 0xffffffff) return;
  if (pageWindows().some(w => w.isFocused())) {
    if (win) {
      // A direct child of the foreground process can pass the right to our engine.
      const grant = 'import ctypes,sys;sys.exit(not ctypes.windll.user32.AllowSetForegroundWindow(int(sys.argv[1])))';
      await promisify(execFile)(python, ['-I', '-c', grant, String(engine)], {windowsHide:true, timeout:2000})
        .catch(() => engineLog('Windows declined foreground permission'));
    } else {
      const previous = process.env.PATH;
      let sent;
      try {
        process.env.PATH = folder;
        sent = shell.openExternal('fire-activation:' + ticket);
      } finally {
        if (previous === undefined) delete process.env.PATH;
        else process.env.PATH = previous;
      }
      if (await sent.then(() => true, () => false)) return;
    }
  }
  await fs.promises.writeFile(path.join(folder, ticket), '', {flag:'wx',mode:0o600});
}
function external(link) { return openInFront({link}); }
const CLIPBOARD_WRITE = 'clipboard-sanitized-write';
function originOf(url) { try {return new URL(url).origin;} catch {return null;} }
function secureSession() {
  web = session.fromPartition('persist:fire');
  web.webRequest.onBeforeRequest((d, done) => {
    const url = new URL(d.url);
    const allowed = origin && (url.origin === origin || (url.protocol === 'ws:' && 'http://' + url.host === origin)
      || ['data:', 'blob:'].includes(url.protocol));
    done({cancel: !allowed});
  });
  // Fire's own page may use the microphone and write to the clipboard (its Copy buttons). Reading it stays refused.
  web.setPermissionCheckHandler((wc,perm,url,details) => !!windowOf(wc) && details.isMainFrame
    && (perm === 'media' ? url === origin && details.mediaType === 'audio'
      : perm === CLIPBOARD_WRITE && trusted(wc.mainFrame) && originOf(url) === origin));
  web.setPermissionRequestHandler((wc,perm,done,d) => done(!!windowOf(wc)
    && trusted(wc.mainFrame) && d.isMainFrame && originOf(d.requestingUrl) === origin
    && (perm === CLIPBOARD_WRITE || (perm === 'media' && d.mediaTypes?.length === 1 && d.mediaTypes[0] === 'audio'))));
  // Spelling follows the languages the system is set to; by itself Electron checks the first one alone.
  const spelling = menus.spellingLanguages(app.getPreferredSystemLanguages(), web.availableSpellCheckerLanguages);
  if (spelling.length) web.setSpellCheckerLanguages(spelling);
  web.on('will-download',(event,item,wc) => {
    // A picture in the page's own text (data:) has no address; the page can't start such a download, only the menu's Save.
    const asked = saving.get(item.getURL());
    const own = saving.delete(item.getURL()) || new URL(item.getURL()).origin === origin;
    if (!windowOf(wc) || !trusted(wc.mainFrame) || !own) return event.preventDefault();
    // Without a title of its own Electron shows the download's address: a raw blob:.
    const name = asked || path.basename(item.getFilename());
    // Windows alone would start in Documents.
    item.setSaveDialogOptions({title:name, defaultPath:path.join(savedIn || app.getPath('downloads'), name)});
    item.once('done', (_event, state) => { if (state === 'completed') savedIn = path.dirname(item.getSavePath()); });
  });
}
/** A loaded page is still blank: the shells' shared probe (fire-splash/door-probe.js) says when Fire is there. Four
 *  seconds at most. */
async function painted(w) {
  let probe = 'true';
  try {probe = fs.readFileSync(path.join(resources, 'fire-splash/door-probe.js'), 'utf8');} catch {}
  for (const end = Date.now() + 4000; Date.now() < end && !w.isDestroyed();) {
    if (await w.webContents.executeJavaScript(probe).catch(() => false) === true) break;
    await new Promise(done => setTimeout(done, 60));
  }
  // Its words are there; a hidden window still has to draw them.
  if (!w.isDestroyed()) await drawn(w.webContents);
}
/** The page has drawn what it holds now, or once `first` is there; a second and a half at most. */
function drawn(contents, first = 'Promise.resolve()') {
  return Promise.race([new Promise(done => setTimeout(done, 1500)), contents.executeJavaScript(
    first + '.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))').catch(() => {})]);
}
async function ready(generation) {
  if (generation !== epoch || quitting) return;
  try {
    const res = await fetch(origin + '/api/surface', {headers:{Cookie:'fire_session=' + secret},
      redirect:'error',signal:AbortSignal.timeout(2000)});
    if (!res.ok || (await res.json()).origins.fire !== origin) throw Error('Waiting for Fire');
  } catch {
    if (generation === epoch) setTimeout(() => ready(generation), 450);
    return;
  }
  if (generation !== epoch) return;
  clearTimeout(timer);
  await web.cookies.set({url:origin,name:'fire_session',value:secret,httpOnly:true,sameSite:'strict',path:'/'});
  if (generation !== epoch) return;
  const {bounds, maximized} = mainPlace(splash), covered = splash?.fireCover ? splash : null;
  const w = covered ? page = covered : createMain(bounds);
  await w.loadURL(origin);
  await painted(w);
  if (generation !== epoch || w.isDestroyed()) return;
  updating = false;
  offerFiles(w);
  if (covered) {
    w.webContents.navigationHistory.clear();  // nothing to go back to: a restart leaves an empty page behind
    w.fireUncover();
    if (w.isFocused()) w.webContents.focus();
    onProbation(generation);
    reopenWindows();
    return;
  }
  // The splash goes once the window stands over it: never the desktop in between.
  const under = splash;
  takeOver(w, maximized, () => {
    shown();
    setTimeout(() => {if (page === w && splash === under) under?.destroy();}, TAKEOVER);
    if (generation === epoch && !quitting) reopenWindows();  // behind the main one, so not before it is seen
  });
  onProbation(generation);
}
// The pictures without an address of their own (data:, blob:) the user is saving from the menu (systemMenu), and their names.
const saving = new Map();
let savedIn; // the folder the last download went to, while Fire is open
/** The system's own menu where the page has none of its own, and the keys for its text's size (menus.cjs). */
function systemMenu(w) {
  const contents = w.webContents;
  w.setMenu(Menu.buildFromTemplate(menus.VIEW_KEYS));
  w.setMenuBarVisibility(false);
  contents.on('context-menu', (_event, params) => {
    const rows = menus.contextRows(params, contents, {origin,
      copyText: text => clipboard.writeText(text),
      savePicture: (source, name) => { if (/^(data|blob):/.test(source)) saving.set(source, name); contents.downloadURL(source); }});
    // At the click's own place: on Wayland nothing says where the pointer is.
    if (rows.length) Menu.buildFromTemplate(rows).popup({window: w, x: params.x, y: params.y, sourceType: params.menuSourceType});
  });
}
/** A Fire page window: the bridge with its key and number (preload.cjs), window state, outside links to the browser,
 *  New Window's keys, and its place remembered as it moves. */
function pageWindow(key, number, bounds) {
  const least = windows.minimum(displays(), !win);
  const w = new BrowserWindow({...bounds, minWidth:least.width, minHeight:least.height, icon:windowIcon,
    show:false, backgroundColor:launchLook().colours?.background, ...(key !== windows.MAIN && {title:windows.title(number)}), webPreferences:{session:web,
    // Linux: the main window is there before the engine's address, and stays when that changes; its page asks (fire:window).
    preload:path.join(__dirname,'preload.cjs'),additionalArguments:!win && key === windows.MAIN ? [] : ['--fire-origin=' + origin,
      '--fire-caps=' + JSON.stringify(capabilitiesOf(key)),'--fire-window=' + JSON.stringify({key, number})],
    contextIsolation:true,sandbox:true,nodeIntegration:false,autoplayPolicy:'no-user-gesture-required',backgroundThrottling:false}});
  for (const event of ['focus','blur','show','hide','minimize','restore']) w.on(event, () => {if (!w.isDestroyed()) emit('window.state',state(w),[w]);});
  // Windows lets no window come in front of the one the user works in. Opened there, Electron still says it has the
  // focus, and no blur follows; whether Windows draws it as the active one (WM_NCACTIVATE) is what is true.
  if (win) w.hookWindowMessage(0x86, active => {
    const behind = !active.readUInt32LE(0);
    if (behind === !!w.fireBehind) return;
    w.fireBehind = behind;
    setImmediate(() => {if (!w.isDestroyed()) emit('window.state',state(w),[w]);});
  });
  for (const event of ['restore','unmaximize','leave-full-screen']) w.on(event, () => setTimeout(() => refit(w), 100));
  for (const event of ['move','resize','maximize','unmaximize','enter-full-screen','leave-full-screen']) w.on(event, scheduleSave);
  w.webContents.setWindowOpenHandler(({url}) => { if (new URL(url).origin !== origin) external(url).catch(() => {}); return {action:'deny'}; });
  w.webContents.on('will-navigate',(e,url) => {if (new URL(url).origin !== origin) {e.preventDefault(); external(url).catch(() => {});}});
  // Only inline chat documents in subframes. Never let a visual navigate to a door route.
  w.webContents.on('will-frame-navigate', e => {
    if (!e.isMainFrame && e.url !== 'about:srcdoc' && e.url !== 'about:blank') e.preventDefault();
  });
  systemMenu(w);
  w.webContents.on('before-input-event',(e,input) => {if (windows.newWindowKeys(input)) {e.preventDefault(); openWindow();}});
  // A second window keeps its number in the taskbar ("Fire 2"); the page's own title would name every window "Fire".
  if (key !== windows.MAIN) w.on('page-title-updated', e => e.preventDefault());
  return w;
}
function createMain(bounds) {
  page = pageWindow(windows.MAIN, 1, bounds);
  const w = page;
  w.on('close', () => { if (!quitting) savePlace(windows.MAIN, w); });
  w.on('closed', () => {
    silent(w);
    if (page === w) { page = null; updateTray(); }
    w.fireUncover?.();
  });
  // Under the splash the window's name stays Fire's, and an open file's unsaved text holds nothing up.
  w.on('page-title-updated', e => {if (w.fireCover) e.preventDefault();});
  w.webContents.on('will-prevent-unload', e => {if (w.fireCover || splash === w) e.preventDefault();});
  w.webContents.on('render-process-gone', () => {if (!quitting && page === w) failed('Fire closed');});
  return w;
}
/** The main window again, from the tray or a second launch, while other Fire windows are still open. */
function reopenMain() {
  const {bounds, maximized} = mainPlace(null), w = createMain(bounds);
  w.loadURL(origin).then(() => { if (w.isDestroyed()) return; if (maximized) maximize(w); checked(w).show(); w.focus(); offerFiles(w); }).catch(() => {});
  updateTray();
}
// Every display; the primary one alone if the system won't list them (Orca: screen queries can throw).
function displays() {
  try { return screen.getAllDisplays(); } catch { return [screen.getPrimaryDisplay()]; }
}
// A display went away, came, or changed its size, scaling or bars: once the system has moved what it moves itself, every
// window is whole on what is left. One minimized, maximized or in full screen now follows when it is a plain window again.
let displayTimer = null;
function displaysChanged() {
  clearTimeout(displayTimer);
  displayTimer = setTimeout(() => {for (const w of [splash, ...pageWindows()]) if (w) {w.fireRefit = true; refit(w);}}, 500);
}
function refit(w) {
  if (w.isDestroyed() || !w.fireRefit || w.isMinimized() || w.isMaximized() || w.isFullScreen()) return;
  w.fireRefit = false;
  const least = windows.minimum(displays(), !win);
  if (w !== splash) w.setMinimumSize(least.width, least.height);
  const now = w.getBounds(), next = windows.refit(now, displays(), !win);
  if (['x', 'y', 'width', 'height'].some(side => now[side] !== next[side])) w.setBounds(next);
}
/** A window about to show: the size it really got, whatever was asked. On a second display with another scaling the system
 *  can work it out by the first one's. */
function checked(w) { w.fireRefit = true; refit(w); return w; }
const displayAreas = () => displays().map(d => d.workArea);
function focusedPage() { return pageWindows().find(w => w.isFocused()) || page || pageWindows()[0] || null; }
/** Opens a Fire window: a saved one when the main window opens, or a new one cascaded from the window in front.
 *  Nothing before the saved windows are back or past the limit. Answers its record, or null. */
function openWindow(saved = null, focus = true) {
  const anchor = focusedPage();
  if (!origin || !web || !anchor || (!restored && !saved)) return null;
  let record = saved;
  if (!record) {
    const source = anchor.getBounds();
    record = list.open({bounds: windows.cascade(source, screen.getDisplayMatching(source).workArea)});
    if (!record) return null;
  }
  const place = windows.fit(windows.restoredBounds(record.bounds, displayAreas())
    ?? windows.cascade((page || anchor).getBounds(), screen.getDisplayMatching((page || anchor).getBounds()).workArea), displays(), !win);
  const maximized = record.maximized || place.maximized, {fullScreen} = record;
  const w = pageWindow(record.key, record.number, place.bounds);
  extras.set(record.key, w);
  w.on('closed', () => {
    if (extras.get(record.key) === w) extras.delete(record.key);
    if (micWindow === w) { micWindow = null; listening = false; keepAwake(false); }
    // The user closed it: it won't come back. At quit, or when the engine restarts, it stays in the list.
    if (!quitting && !w.fireKeep) list.close(record.key);
    windowsChanged();
  });
  w.webContents.on('render-process-gone', () => { if (!quitting && !w.isDestroyed()) w.webContents.reload(); });
  w.loadURL(origin).then(() => {
    if (w.isDestroyed()) return;
    if (maximized) maximize(w);
    if (fullScreen) w.setFullScreen(true);
    if (focus) checked(w).show(); else checked(w).showInactive();
    emit('windows', {windows: openEntries()}, [w]);
  }).catch(() => {});
  windowsChanged();
  return record;
}
/** The windows open at the last quit, behind the main one: at launch, and again after an engine restart. */
function reopenWindows() {
  for (const record of list.windows) if (!extras.has(record.key)) openWindow(record, false);
  restored = true;
  windowsChanged();
}
function closeExtras() {
  for (const w of extras.values()) { w.fireKeep = true; savePlace(keyOf(w), w); w.destroy(); }
  extras.clear();
}
function focusWindow(key) {
  const w = key === windows.MAIN ? page : extras.get(key);
  if (!w || w.isDestroyed()) return false;
  forward(w);
  return true;
}
function openEntries() {
  return list ? list.entries().filter(e => e.key === windows.MAIN ? !!page : extras.has(e.key))
    .map(({key, number, title}) => ({key, number, title})) : [];
}
/** The list changed: save it, redo the tray's menu, tell every Fire window. */
function windowsChanged() {
  saveList();
  updateTray();
  emit('windows', {windows: openEntries()});
}
function readList() {
  try { return new windows.WindowList(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), windows.FILE), 'utf8'))); }
  catch { return new windows.WindowList(null); }
}
function savePlace(key, w) {
  // A window still loading, or minimized, keeps the place it was saved with.
  if (!list || !key || w.isDestroyed() || !w.isVisible() || w.isMinimized()) return;
  list.place(key, {bounds: w.getBounds(), maximized: w.isMaximized(), fullScreen: w.isFullScreen()});
}
function scheduleSave() {
  if (!restored) return;
  clearTimeout(listTimer);
  listTimer = setTimeout(saveList, 500);
}
function saveList() {
  clearTimeout(listTimer);
  if (!restored || !list) return;
  for (const w of pageWindows()) savePlace(keyOf(w), w);
  // Saving never stops a window opening or the engine starting: a failure is only logged.
  try {
    const file = path.join(app.getPath('userData'), windows.FILE);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file + '.tmp', JSON.stringify(list), {mode: 0o600});
    fs.renameSync(file + '.tmp', file);
  } catch (error) { console.error('Saving Fire\'s windows: ' + error.message); }
}
// A version that stays up through probation is remembered as one that works.
function onProbation(generation) {
  clearTimeout(probation);
  probation = setTimeout(() => {if (generation === epoch) store.painted().then(() => {failures=0; setupFailures=0; wentBack=false;}).catch(error => console.error('Could not remember the working payload: ' + error.message));},30000);
}
function start() {
  if (!broker || quitting) return;
  clearTimeout(timer); clearTimeout(probation);
  const version = store.state.current;
  const generation = ++epoch;
  showSplash();
  broker.stdin.write(JSON.stringify({generation,version,payload:path.join(store.root,version)}) + '\n');
  // Without setup the engine reports its port within minutes; only reported setup gets the hour. A program the
  // machine refuses must end on the error with the logs, never on Starting.
  canUseSetupWatchdog = true;
  timer = setTimeout(() => failed('The engine did not report its port.'),300000);
  ready(generation).catch(e => {if (generation === epoch) failed(e.message);});
}
async function failed(message) {
  if (quitting) return;
  epoch++;
  clearTimeout(timer); clearTimeout(probation);
  broker?.stdin.write('{"stop":true}\n');
  showSplash();
  failures++;
  if (failures >= 3) {
    if (!wentBack && await store.rollback()) {wentBack = true; updating = false; failures = 0; start(); return;}
    console.error('Engine: ' + message);
    await store.clearBlame().catch(() => {});
    return recover(LINE.failed, () => {failures = 0; start();});
  }
  const delay = 2 ** Math.min(failures - 1, 5);
  console.error('Engine: ' + message);
  status(LINE.retry);
  timer = setTimeout(start, delay * 1000);
}
async function launch() {
  showSplash();
  try {
    // Every launch starts on the newest signed payload, downloaded under the splash with its share shown; with no
    // network, or nothing newer, it starts on what it has.
    status(LINE.starting);
    await store.prepareNewest(share => status(LINE.updating, share)).catch(() => false);
    const before = store.state.current;
    await store.prepare();
    updating = !!store.state.good && store.state.current !== before;
    working(LINE.starting);
    const uv = path.join(resources,'helpers',win ? 'uv.exe' : 'uv');
    const uvHome = path.join(cache,'uv' + OWN);
    const env = {...process.env,FIRE_DIR:data,FIRE_LOG_DIR:logs,FIRE_UV:uv,
      FIRE_UV_HOME:uvHome,UV_PYTHON_INSTALL_DIR:path.join(uvHome,'python'),UV_CACHE_DIR:path.join(uvHome,'cache'),
      UV_NO_CONFIG:'1',FIRE_SHELL_VERSION:app.getVersion(),PYTHONUTF8:'1'};
    const run = promisify(execFile);
    const opts = {env,windowsHide:true,timeout:1800000,signal:shutdown.signal};
    const python = await managedPython(run,uv,opts);
    if (quitting) return;
    let activation = '';
    try { activation = activationFolder(); }
    catch { engineLog('Could not prepare the foreground handoff'); }
    const fd = fs.openSync(path.join(logs,'engine.log'),'a',0o600);
    // -I ignores PYTHONUTF8 and a Windows pipe reads in the ANSI code page, so a non-ASCII profile path in the JSON
    // below would arrive mangled; -X utf8 is a flag, not the environment, and reads it as the UTF-8 Node writes.
    try { broker = spawn(python, ['-I',...(win ? ['-X','utf8'] : []),'-u',path.join(resources,'broker.pyc')],{
      env:{...env,FIRE_SESSION_SECRET:secret,FIRE_ACTIVATION:activation},windowsHide:true,stdio:['pipe','pipe',fd]}); }
    finally { fs.closeSync(fd); }
    let problem;
    stopReason = '';
    readline.createInterface({input:broker.stdout}).on('line',line => {
      const msg = JSON.parse(line);
      if (msg.error) { engineLog('Broker: ' + msg.error); problem = msg.said || said.why({message: msg.error}, LINE.failed); return; }
      if (msg.port) {origin = 'http://127.0.0.1:' + msg.port; start(); return;}
      if (msg.generation !== epoch) return;
      if (msg.foreground) {
        openInFront({grant:{python, folder:activation, ticket:msg.foreground, engine:msg.engine}})
          .catch(() => engineLog('Could not hand over foreground permission'));
        return;
      }
      if (msg.stopped) { stopReason = msg.stopped; return; }
      if (msg.progress) {
        // The port sentinel ends setup. The plain "Starting…" line that follows only updates the splash.
        if (/^Starting Fire on port \d+\.\.\.$/.test(msg.progress)) {
          canUseSetupWatchdog = false;
          clearTimeout(timer);
          timer = setTimeout(() => failed('Fire did not become ready.'), 120000);
        } else {
          const legacySetup = msg.progress === 'Getting Python ready' || msg.progress === 'Getting the voice engine ready';
          if (canUseSetupWatchdog && (legacySetup || /^Setting up\b/.test(msg.progress))) {
            canUseSetupWatchdog = false;
            clearTimeout(timer);
            timer = setTimeout(() => failed('Setup timed out.'), 3600000);
          }
          working(legacySetup ? LINE.setup : msg.progress);
        }
      }
      if ('exit' in msg) msg.exit === 78 ? setupStopped() : failed('Engine exited (' + msg.exit + ').');
    });
    broker.stdin.on('error',() => {});
    broker.on('error',error => {engineLog('Broker: ' + error.message); problem = said.why(error, LINE.failed);});
    broker.on('close',() => {
      broker=null; epoch++; clearTimeout(timer); clearTimeout(probation);
      origin=null;
      if (!quitting) recover(problem || LINE.failed);
    });
  } catch(error) {
    if (quitting) return;
    engineLog('Launch: ' + error.message);
    recover(error.said || said.why(error, LINE.failed));
  }
}
// Asked for a version alone, uv takes an x64 Python on Windows on ARM, so the ARM app names its own.
const PYTHON = target === 'win-arm64' ? 'cpython-3.12.13-windows-aarch64-none' : '3.12.13';
// uv's answer on a machine without it yet (exit 2, like an invalid setting, so the words decide).
const NOT_INSTALLED = /^error: No interpreter found for (Python |cpython-)3\.12\.13\S* in /m;
// The deepest causes uv 0.11.16 prints when the download never reached a server: no name, no route, no answer
// (macOS, Linux and Windows socket codes). TLS, refused connections and HTTP errors reached something: not offline.
const UNREACHABLE = /^\s*Caused by: (dns error|operation timed out)\b|\b(network|host) is unreachable\b|\bunreachable (network|host)\b|\(os error (51|60|65|101|110|113|10051|10060|10065)\)/im;
function engineLog(line) {
  console.error(line);
  if (line.startsWith(said.UPDATE)) line = line.replace(/\n/g, '\n  ');  // what belongs to it, for said.updateLines
  try { fs.appendFileSync(path.join(logs,'engine.log'),new Date().toISOString() + ' ' + line + '\n',{mode:0o600}); } catch {}
}
// Windows and Linux: the pinned Python, from the app's own uv store (--system: a virtual environment the machine has
// active, or a .venv in the folder Fire was opened from, never stands in for it). Installed, it launches with or
// without a network. Missing, the first launch downloads it under the setup line. Offline it says so and tries again by
// itself, 5 s then doubling to 40 s, never spawning uv while the system reports no network. Anything else (no uv, no
// access, a bad setting, TLS, HTTP) is logged to engine.log and ends on the setup error with Try again, offline or not.
// uv's stderr decides, never the command line execFile adds. Once Python is in, the line is Starting… again and the
// engine's own progress and watchdogs take over. Quitting aborts the download and the wait.
async function managedPython(run, uv, opts) {
  const find = async () => (await run(uv,['python','find','--managed-python','--system',PYTHON],opts)).stdout.trim();
  const fail = (step, error) => {
    engineLog('Python ' + PYTHON + ' ' + step + ': ' + error.message.trim());
    return Object.assign(Error(LINE.setupFailed), {said: said.why(error, LINE.setupFailed)});
  };
  try { return await find(); }
  catch (error) {
    if (quitting) throw error;
    if (!NOT_INSTALLED.test(error.stderr || '')) throw fail('find', error);
  }
  for (let tries = 1; ; tries++) {
    if (net.isOnline()) {
      updating ||= !!store.state.good;  // a newer app that brings another Python
      working(LINE.setup);
      try {
        await run(uv,['python','install','--no-bin',PYTHON],opts);
        const installed = await find();
        working(LINE.starting);
        return installed;
      } catch (error) {
        if (quitting) throw error;
        const failure = fail('setup', error);
        if (net.isOnline() && !UNREACHABLE.test(error.stderr || '')) throw failure;
      }
    }
    status(LINE.offline);
    await wait(Math.min(5 * 2 ** (tries - 1), 40) * 1000,null,{signal:shutdown.signal});
  }
}
// The app's first window of this launch is up: after an app update, the sign that the new app works here.
let opened = false;
async function shown() {
  if (opened) return;
  opened = true;
  try {
    await updateReady;
    const stopped = await appUpdate.opened();
    if (!stopped) return;
    engineLog('App update: ' + stopped);
    updateFailed = failure(stopped);
    emit('update.status', updateStatus());
  } catch (error) { engineLog('App update: ' + error.message); }
}
let updateReady = null;
// An app update that didn't go through, for the main window's failure notice (packages/side-pane/src/UpdateLink.tsx),
// until the user closes it: the sentence, and behind Copy the update's own lines of the log.
let updateFailed = null;
const about = () => 'Fire ' + app.getVersion() + ' with ' + store.name() + ', ' + process.platform + ' ' + os.release() + ', ' + process.arch;
function failure(error) {
  return {error, errorDetails: said.details('', said.updateLines(lastOfLog(1000000)), about(), os.homedir()).trim()};
}
// What the page reads. An app update restarts the app, which switches a staged payload too. One this copy can't
// install itself is a download, which never stands in the way of a payload that is ready.
function updateStatus() {
  const now = store.status(), offer = appUpdate.offer;
  if (!offer) return now;
  return offer.manual ? {...now, download:appUpdate.url(offer.file)} : {...now, frame:true, page:false};
}
async function lookForApp() { await updateReady; if (await appUpdate.look()) emit('update.status', updateStatus()); }
async function applyApp() {
  if (appUpdate.busy) throw Error('Already updating');
  updateFailed = null;
  try {
    saveList();  // the updating window stands where this one does
    const screen = page && await page.webContents.executeJavaScript('(' + copyScreen + ')()').catch(error => engineLog('App update: ' + error.message));
    if (typeof screen === 'string') fs.writeFileSync(appUpdate.screen, screen, {mode: 0o600});
    await appUpdate.install();
  }
  catch (error) {
    // Refused, or not possible after all: the app stays as it is, and the press opens this system's download. A password
    // window the user closed is a change of mind: nothing opens, and the link stays. It stays too when the update didn't
    // go through (`stopped`), which Fire's own notice says: the next press tries again, and after two the download opens.
    engineLog('App update: ' + said.ending(error.closed ? error.message : error.stack || error.message));
    if (error.stopped) updateFailed = failure(error.message);
    if (!error.closed && !error.stopped) await external(appUpdate.url(appUpdate.offer?.file)).catch(problem => engineLog('App update: ' + problem.message));
    emit('update.status', updateStatus());
    return {stays:true};
  }
  // The new app opens once this one is closed; the updating window stands by now, and this one's go: one window in one
  // place, not two while the engine closes. The engine lets go of its port first.
  saveList();
  quitting = true;
  if (fs.existsSync(appUpdate.standing)) setTimeout(() => {for (const w of pageWindows()) w.hide();}, TAKEOVER);
  const closed = broker && new Promise(done => broker.once('close', done));
  broker?.stdin.end();
  Promise.race([closed, wait(15000)]).then(() => app.quit());
  return true;
}
// The update link's click (one behaviour, one click), never while voice is on (the page turns
// listening off before it asks). A release that changes only the page becomes current and the page reloads from the
// engine: the screen blips. Any other one restarts: the engine stops, the staged payload becomes current, and it starts
// again under the splash; the page reloads where it was. If the switch itself fails, the person gets the dialog, not a
// splash that waits forever.
async function applyUpdate() {
  if (listening) throw Error('Voice is on.');
  if (updateStatus().frame) return applyApp();
  if (!store.state.staged) throw Error('No update is ready.');
  if (page && await store.applyPage()) {
    for (const w of pageWindows()) w.webContents.reloadIgnoringCache();
    onProbation(epoch);
    return true;
  }
  epoch++;
  clearTimeout(timer); clearTimeout(probation);
  broker?.stdin.write('{"stop":true}\n');
  showSplash();
  try { await store.prepare(); }
  catch (error) { console.error('Update: ' + error.message); recover(LINE.failed, () => {failures = 0; start();}); return true; }
  failures = 0;
  start();
  return true;
}
// Setup couldn't finish (exit 78). Offline: it says so and tries again by itself. Online it is likely the release's
// own (a broken lock): each launch where that happens counts for the version, and at the second it goes back with the
// version blocked once the one returned to works. Within a launch, after three tries a version that worked takes
// over without blame, so a dropped connection never skips a release for good. Without the internet an update needs, it
// takes over at the first try, as on the Mac (engine/start), and the update is offered again.
async function setupStopped() {
  if (quitting) return;
  epoch++;
  clearTimeout(timer); clearTimeout(probation);
  broker?.stdin.write('{"stop":true}\n');
  showSplash();
  setupFailures++;
  const version = store.state.current;
  const online = net.isOnline();
  let count = store.state.setupFailures?.[version] || 0;
  // A full disk or a blocked network is this machine's doing, never the release's: not counted against it.
  const reason = stopReason;
  stopReason = '';
  if (online && !reason && !countedSetup.has(version)) {
    countedSetup.add(version);
    count = await store.countSetupFailure(version).catch(() => count);
  }
  const broken = count >= 2;
  const {good} = store.state;
  const unreached = reason === said.UNREACHED && !!good && good !== version;
  if ((setupFailures >= 3 || broken || unreached) && !wentBack && await store.rollback({reject: broken})) {
    wentBack = true; updating = false; setupFailures = 0; failures = 0; start(); return;
  }
  if (setupFailures >= 3 && online) {
    await store.clearBlame().catch(() => {});
    return recover(reason || LINE.setupFailed, () => {setupFailures = 0; start();});
  }
  status(online ? reason ? said.meanwhile(reason) : LINE.setupRetry : LINE.offline);
  timer = setTimeout(start, Math.min(5 * 2 ** (setupFailures - 1), 40) * 1000);
}
// An offered payload downloads by itself, and so does a newer app; once either is ready the rail's update link shows.
async function checkUpdates() {
  lookForApp().catch(() => {});
  await store.check();
  const offered = store.status();
  if (offered.available && !offered.needsShell) await store.stage().catch(() => {});
  emit('update.status', updateStatus());
}
/** The log's end, where the machine's own words of a launch that stopped are. */
function lastOfLog(size = 16000) {
  try { return fs.readFileSync(path.join(logs,'engine.log'),'utf8').slice(-size); } catch { return ''; }
}
async function recover(message, retry = launch) {
  showSplash(); status(message);
  // Its own title: untitled, GTK would title it with the program name (desktop-integration.cjs linuxSwitches).
  const {response} = await dialog.showMessageBox(splash,{type:'error',title:NAME,message,detail:path.join(logs,'engine.log'),
    buttons:['Try again','Copy details','Show logs','Quit']});
  if (quitting) return;
  if (response === 0) retry();
  else if (response === 1) {
    clipboard.writeText(said.details(message, lastOfLog(), about(), os.homedir()));
    recover(message, retry);
  }
  else if (response === 2) {await openInFront({showLogs:true}); if (!quitting) recover(message, retry);}
  else app.quit();
}
ipcMain.handle('fire:command',async (event,m) => {
  const sender = windowOf(event.sender);
  if (!trusted(event.senderFrame) || !sender || !capabilitiesOf(keyOf(sender)).includes(m?.type)) throw Error('Unsupported shell request');
  switch (m.type) {
    case 'versions': return {shell:app.getVersion(),payload:store.state.current};
    case 'window.state': return state(sender);
    case 'window.open': {
      const record = openWindow(null, m.focus !== false);
      if (!record) throw Error(list?.canOpen === false ? 'No more windows' : 'Try again in a moment');
      return {key:record.key,number:record.number};
    }
    case 'window.focus': if (!focusWindow(String(m.key))) throw Error('No such window.'); break;
    case 'window.close': {
      const w = extras.get(String(m.key));
      if (!w) throw Error('Only a window New Window opened closes this way.');
      w.close(); break;
    }
    case 'window.list': return {windows:openEntries()};
    case 'files.opened': return {paths:sender.fireOpens ? toOpen.splice(0) : []};
    case 'update.status':
      if (sender !== page) return updateStatus();
      if (m.seen === true) updateFailed = null;
      return updateFailed ? {...updateStatus(), failed:updateFailed} : updateStatus();
    case 'update.install': lookForApp().catch(() => {}); await store.stage(); return updateStatus();
    case 'update.apply': return applyUpdate();
    case 'openExternal': await external(m.url); break;
    // Into the field that has the keyboard, as Ctrl+V: reading the clipboard stays refused.
    case 'paste': if (sender.isFocused()) event.sender.paste(); break;
    // Whoever turned Fire's off in the system itself gets the toast's own failure.
    case 'notify.permission':
      if (m.request === true) fs.writeFileSync(path.join(app.getPath('userData'), 'notifications-allowed'), '', {mode:0o600});
      return {permission:mayNotify() ? 'allowed' : 'notDetermined'};
    case 'notify': return notify(m);
    case 'keepAwake': keepAwake(m.active === true); break;
    case 'voice.state': listening=m.active === true; muted=m.muted === true; micWindow=listening ? sender : null; keepAwake(listening); updateTray(); break;
    case 'menuBar': trayVisible=m.visible === true; updateTray(); break;
    case 'file.open': return (await dialog.showOpenDialog(sender,{properties:[m.directory ? 'openDirectory' : 'openFile']})).filePaths;
    case 'file.save': return (await dialog.showSaveDialog(sender,{defaultPath:path.basename(String(m.name || ''))})).filePath || null;
    default: throw Error('Event-only capability');
  }
  return true;
});
ipcMain.on('fire:window',event => {
  const main = page && event.sender === page.webContents && trusted(event.senderFrame);
  event.returnValue = main ? {origin,capabilities:capabilitiesOf(windows.MAIN),window:{key:windows.MAIN,number:1}} : null;
});
ipcMain.on('fire:mode',(event,mode) => {if (windowOf(event.sender) && trusted(event.senderFrame)) followMode(mode);});
app.setPath('userData',path.join(data,'shell'));
if (finishing) {
  const signedIn = process.argv.includes('--signed-in');
  list = readList();  // the updating screen stands where Fire's window stood
  app.setPath('userData',path.join(appUpdate.dir,'guard'));
  if (win) app.on('window-all-closed',() => {});  // elsewhere closing it closes only the updating screen
  app.whenReady().then(async () => {
    if (!win) { await showUpdating(); await appUpdate.uncovered(); return wait(TAKEOVER); }
    const door = new Door(data, show);
    const held = await door.hold().then(() => true, error => { engineLog('App update: ' + error.message); return error.code !== 'EADDRINUSE'; });
    if (signedIn && !held) return;  // another copy is at it: one Fire started, and this one Windows did
    if (!signedIn) await showUpdating();  // without it nothing is installed: Fire is still open, and says so
    await finish({data,signedIn,door,log:line => engineLog('App update: ' + line)});
    if (splash) await wait(TAKEOVER);
  }).catch(error => engineLog('App update: ' + error.message)).finally(() => app.exit());
}
else if (!app.requestSingleInstanceLock({files:toOpen})) app.quit();
else {
  app.on('second-instance',(_event, _args, _folder, more) => {
    toOpen.push(...(more?.files ?? []));
    show();
    if (page?.fireOpens) offerFiles(page);
  });
  // At quit every window keeps its place in the list, for the next launch.
  app.on('before-quit',() => {saveList();quitting=true;shutdown.abort();epoch++; clearTimeout(timer);clearTimeout(probation);broker?.stdin.end();});
  app.on('window-all-closed',() => {if (!quitting && !page && !splash) app.quit();});
  app.whenReady().then(async () => {
    // Started while an update is being installed: its window comes forward, and this Fire closes again.
    // After a power cut in one, the copy that puts it right opens Fire once it is whole.
    if (win && (await knock(data) || await appUpdate.recovers())) return app.exit();
    // Windows and Linux otherwise put Electron's stock File / Edit / View bar on every window; Fire's menu is the tray's, and
    // its windows' keys have one that never shows (systemMenu).
    Menu.setApplicationMenu(null);
    desktop.startFolder(app);
    followSavedMode();
    fs.mkdirSync(logs,{recursive:true,mode:0o700});
    app.setAppUserModelId(desktop.APP_ID);
    if (Notification.isSupported()) capabilities.push('notify','notify.permission');
    secureSession(); updateTray();
    updateReady = appUpdate.start();
    updateReady.catch(error => engineLog('App update: ' + error.message));
    for (const event of ['display-added','display-removed','display-metrics-changed']) screen.on(event, displaysChanged);
    powerMonitor.on('resume',() => emit('wake')); powerMonitor.on('suspend',() => emit('sleep'));
    await launch();
    const check = () => checkUpdates().catch(() => {});
    check(); setInterval(check,86400000).unref();
    setTimeout(() => appUpdate.look().then(() => appUpdate.tidy()).catch(() => {}),60000).unref();
  });
}
