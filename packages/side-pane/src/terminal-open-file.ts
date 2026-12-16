/** A file link the user opened in a terminal (TerminalEmulator, Orca's "Open file"): the window shows it in its file
 *  viewer at its line and column. `path` is relative to the workspace's folder. */
export const TERMINAL_OPEN_FILE_EVENT = 'fire:terminal-open-file';
export type TerminalOpenFile = { workspace: string; path: string; line: number | null; column: number | null };
