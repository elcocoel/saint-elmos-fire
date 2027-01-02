// How Fire shows on the desktop, in one place for Windows and Linux: its app id, the icon every window carries and the
// names GTK gives its own windows. The menu entry and the hicolor icons come from the package (.deb, .rpm, the AUR's)
// or, for the AppImage, from the user's own integration tool (Gear Lever, AppImageLauncher); Fire never writes them.
const fs = require('node:fs');
const path = require('node:path');
const {fileURLToPath} = require('node:url');

// builder.cjs's appId, and its Linux desktopName without ".desktop". Windows groups windows and notifications by it
// (AppUserModelID). On Linux Electron takes CHROME_DESKTOP (desktopName) for every BrowserWindow's Wayland app_id and
// X11 WM_CLASS, and the desktop matches the window to com.elementarycomplexity.fire.desktop by it.
const APP_ID = 'com.elementarycomplexity.fire';
const NAME = 'Fire';

/** The icon every window carries, from the shell's resources (builder.cjs): Windows' .ico, which holds every size it
 *  draws, and the PNG elsewhere. Without one a Linux window has none until the desktop matches its entry. */
function windowIcon(resources, platform = process.platform) {
  return path.join(resources, platform === 'win32' ? 'icon.ico' : 'icon.png');
}

/** The tray's icon: on Windows the .ico, of which Windows takes the size its scaling asks for; on Linux a 24 px PNG, with
 *  tray@2x.png beside it. */
function trayIcon(resources, platform = process.platform) {
  return path.join(resources, platform === 'win32' ? 'icon.ico' : 'tray.png');
}

/** Linux: the switches that name GTK's own windows (message boxes, file choosers, GTK's leader window) after the app
 *  id. Electron names every BrowserWindow from desktopName, but GTK takes the executable's name, "fire-desktop". GTK
 *  reads --name and --class from the command line at its start, which comes after main.cjs's top level has run. */
function linuxSwitches(platform = process.platform) {
  return platform === 'linux' ? [['name', APP_ID], ['class', APP_ID]] : [];
}

/** Windows and Linux: Chromium's overlay scroll bars, as the Mac's. A bar takes no room and hides while nothing scrolls, so
 *  lists keep their full width (the side panel's rows, 248 px as on the Mac) and no bar flashes as the composer grows.
 *  Chromium shows them only while scrolling; the composer field's thumb, which also shows near the edge, is the
 *  page's (packages/composer-voice/src/field-thumb.ts). */
function scrollbarSwitches() {
  return [['enable-features', 'OverlayScrollbar']];
}

/** The folder the app stands in, so that a window for opening or saving a file starts there until the user has picked
 *  another folder in it: Documents, as in the system's own apps, or the home folder where there is none. Windows' start
 *  menu opens Fire inside its own program folder, and there such a window showed Fire's own files. Every one of them
 *  reads it: the page's file fields, its downloads, and the shell's own (main.cjs). */
function startFolder(app, enter = folder => process.chdir(folder)) {
  for (const place of ['documents', 'home']) {
    try { enter(app.getPath(place)); return place; } catch {} // not there, or not the user's to open
  }
  return null;
}

/** The files Fire was started with (Open with, a double click, a drop on its icon), by their whole paths: Windows gives
 *  paths, Linux' file managers paths or file:// addresses. Everything else on the command line is a switch. */
function openedFiles(args, folder = process.cwd()) {
  return args.filter(arg => arg && !arg.startsWith('-')).flatMap(arg => {
    try {
      const file = path.resolve(folder, /^file:/i.test(arg) ? fileURLToPath(arg) : arg);
      return fs.statSync(file).isFile() ? [file] : [];
    } catch { return []; }  // no file, or not there any more
  });
}

module.exports = {APP_ID, NAME, windowIcon, trayIcon, linuxSwitches, scrollbarSwitches, startFolder, openedFiles};
