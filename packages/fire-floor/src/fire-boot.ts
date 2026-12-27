// Fire's window starts the same way on every door that draws it: Fire's own settings shared across devices (the first
// paint is this device's copy, the window drawn once the engine's are in place), the world's commands for buttons and
// keys, Fire's window setup (@elmo/composer-voice/fire-window), the page following the Mac's newer page on an iPad, and
// the Mac's newer arrangement of panes taken there (pane-carry.ts).
// Moved as it was from apps/fire/src/main.tsx, which calls it.
import { bootFireWindow } from '@elmo/composer-voice/fire-window';
import { installSharedSettings, loadSharedSettings } from '@elmo/surface/shared-settings';
import { installWorldCommands } from '@elmo/surface/world-commands';
import { installFingerMenus } from '@elmo/ui/finger-hold';
import { followPage, recoverLostPart } from '@elmo/ui/page-follow';
import { holdSplash } from './opening';
import { carryPanes } from './pane-carry';

/** Boots Fire's window, then `render`s once the shared settings are in place (or could not be read). */
export function startFireWindow(render: () => void) {
  holdSplash(); // Fire is opening: its splash stays until the chat on screen is there (opening.ts)
  // Fire's own settings are the same on every device Fire is open on (engine/fire_engine/fire_settings.py).
  installSharedSettings();
  void installWorldCommands(); // a button or key naming an app's own command runs it from the engine's list
  bootFireWindow();
  installFingerMenus(); // a finger that rests opens the menu a right-click opens
  // Fire for iPad and iPhone: the page reloads into the Mac's newer page at a calm moment, keeping its place.
  followPage();
  recoverLostPart(); // a part of the page that could not be loaded never leaves the window white
  // The Mac's arrangement of panes: an iPad takes the Mac's newer one before the window is drawn (pane-carry.ts).
  const panes = carryPanes().catch(() => {});
  void loadSharedSettings().then((changed) => { if (changed) bootFireWindow(); }, () => {})
    .finally(() => { void panes.finally(render); });
}
