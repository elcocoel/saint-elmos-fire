// The bot whose page is drawn: its home workspace (Fire's id for the bot's folder) and the folder's path. An item's file
// chip opens a file in it (Orca's bot-item-file-open.ts confines an item's file links to the bot's folder); the page's
// host provides it (BotGroupSurface, or CompanionShell's page beside a bot's pane), with how the window opens one of
// Orca's terminals as a tab, where a terminal worker's row opens it (revealWorkerPane).
import { createContext, useContext } from 'react';
import { TERMINAL_OPEN_FILE_EVENT, type TerminalOpenFile } from '../terminal-open-file';

export type BotFolder = Readonly<{
  workspace: string; path: string | null;
  /** Opens one of Orca's terminals (its handle, in its workspace) as a tab in the focused group; absent where the
   *  window has no terminal tabs. */
  openTerminal?: (workspace: string, handle: string, title: string) => void;
}>;

export const BotFolderContext = createContext<BotFolder | null>(null);
export const useBotFolder = () => useContext(BotFolderContext);

/** A path the bot linked, as a path inside its folder (forward slashes), or null when it points outside it: a relative
 *  path that climbs out, or an absolute one elsewhere. */
export function pathInFolder(path: string, folder: string | null): string | null {
  const slashed = path.replace(/\\/g, '/');
  const absolute = /^(?:\/|[a-z]:\/)/i.test(slashed);
  let rest = slashed;
  if (absolute) {
    const root = folder?.replace(/\\/g, '/').replace(/\/+$/, '');
    // A Windows folder's case is the file system's, not the path's.
    const fold = /^[a-z]:\//i.test(slashed) ? (text: string) => text.toLowerCase() : (text: string) => text;
    if (!root || !fold(slashed).startsWith(`${fold(root)}/`)) return null;
    rest = slashed.slice(root.length + 1);
  }
  const parts: string[] = [];
  for (const part of rest.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') return null;
    parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

/** The file opens in a pane of the focused group, the bot's own after a press on its page (what the terminal's file links
 *  use). False when the path is outside the bot's folder. */
export function openBotFile(folder: BotFolder, path: string): boolean {
  const inside = pathInFolder(path, folder.path);
  if (!inside) return false;
  window.dispatchEvent(new CustomEvent<TerminalOpenFile>(TERMINAL_OPEN_FILE_EVENT, { detail: {
    workspace: folder.workspace, path: inside, line: null, column: null,
  } }));
  return true;
}
