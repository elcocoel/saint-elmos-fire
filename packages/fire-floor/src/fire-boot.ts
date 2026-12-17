// Fire's window starts the same way on every door that draws it: Fire's own settings shared across devices (the first
// paint is this device's copy, the window drawn once the engine's are in place), the world's commands for buttons and
// keys, Fire's window setup (@elmo/composer-voice/fire-window), and the page following the Mac's newer page on an iPad.
// Moved as it was from apps/fire/src/main.tsx, which calls it.
import { bootFireWindow } from '@elmo/composer-voice/fire-window';
import { installSharedSettings, loadSharedSettings } from '@elmo/surface/shared-settings';
import { installWorldCommands } from '@elmo/surface/world-commands';
import { followPage } from '@elmo/ui/page-follow';
import { holdSplash } from './opening';

/** Boots Fire's window, then `render`s once the shared settings are in place (or could not be read). */
export function startFireWindow(render: () => void) {
  holdSplash(); // Fire is opening: its splash stays until the chat on screen is there (opening.ts)
  // Fire's own settings are the same on every device Fire is open on (engine/fire_engine/fire_settings.py).
  installSharedSettings();
  void installWorldCommands(); // a button or key naming an app's own command runs it from the engine's list
  bootFireWindow();
  // Fire for iPad and iPhone: the page reloads into the Mac's newer page at a calm moment, keeping its place.
  followPage();
  void loadSharedSettings().then((changed) => { if (changed) bootFireWindow(); }, () => {}).finally(render);
}
