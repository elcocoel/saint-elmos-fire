// The terminal colours a theme may set among its `expressive` roles: terminalBackground, terminalRed, terminalBrightRed…
// They are drawn exactly as written. A theme that leaves one out keeps the terminal's own for it
// (@elmo/side-pane/terminal-palette.ts), and what the user picks in Settings, Terminal wins over both.

import { cssRoleName } from './fire/css-role-projection.ts';

/** Roster cursors stay separate from the colours inherited by themes the user makes. */
export const ROSTER_TERMINAL_CURSORS = new Map([
  ['pitch', { light: '#c2582a', dark: '#cbbc9d' }],
]);

/** Named as xterm names them. */
export const TERMINAL_COLOURS = [
  'background', 'foreground', 'cursor',
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const;

type TerminalColour = (typeof TERMINAL_COLOURS)[number];
export type TerminalRole = `terminal${Capitalize<TerminalColour>}`;

const roleOf = (colour: TerminalColour) => `terminal${colour[0]!.toUpperCase()}${colour.slice(1)}` as TerminalRole;
export const TERMINAL_ROLES = TERMINAL_COLOURS.map(roleOf);
/** The custom property a terminal colour is emitted as: `--terminal-bright-red`. */
export const terminalToken = (colour: TerminalColour) => cssRoleName(roleOf(colour));
