// Lifted from: orca src/shared/color/color-validation.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
// Why: Ghostty allows colors with or without the leading hash.
export const HEX_COLOR_RE = /^#?([0-9a-fA-F]{3}){1,2}$/
