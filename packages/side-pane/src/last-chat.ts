// Fire host file. The last chat this browser chose, so a reload
// comes back to it (replaces decision D2). Per browser only; storage
// can be missing or blocked, so every access is guarded.
// Per-app memory: one last chat per app on the rail (the picked one unless named); Orca's keeps the key
// it always had, so switching apps and back, or reloading, comes back to that app's chat.
import { ORCA_HOME, pickedHome } from '@elmo/orca-client/homes';

const KEY = 'fire.last-chat';
const lastChatKey = (home: string) => (home === ORCA_HOME ? KEY : `${KEY}.${home}`);

export function readLastChat(home: string = pickedHome()): string | null {
  try {
    return window.localStorage.getItem(lastChatKey(home));
  } catch {
    return null;
  }
}

export function writeLastChat(sessionId: string, home: string = pickedHome()): void {
  try {
    window.localStorage.setItem(lastChatKey(home), sessionId);
  } catch {
    // a blocked store only means the next load starts unchosen
  }
}

const PANEL_KEY = 'fire.panel-open';

/** The panel as this browser last left it; null until the person toggles it. */
export function readPanelState(): 'open' | 'closed' | null {
  try {
    const value = window.localStorage.getItem(PANEL_KEY);
    return value === 'open' || value === 'closed' ? value : null;
  } catch {
    return null;
  }
}

export function writePanelOpen(open: boolean): void {
  try {
    window.localStorage.setItem(PANEL_KEY, open ? 'open' : 'closed');
  } catch {
    // per-browser convenience only
  }
}
