// Lifted from: orca src/shared/terminal-themes/terminal-minimum-contrast-settings.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
// Share xterm’s 1–21 range across persistence and renderer; 1 disables correction.
export const MIN_TERMINAL_CONTRAST_RATIO = 1
export const MAX_TERMINAL_CONTRAST_RATIO = 21

/** Unset/invalid values preserve the automatic luminance floor; never pass non-finite values to xterm. */
export function normalizeTerminalMinimumContrastRatio(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.min(MAX_TERMINAL_CONTRAST_RATIO, Math.max(MIN_TERMINAL_CONTRAST_RATIO, value))
}
