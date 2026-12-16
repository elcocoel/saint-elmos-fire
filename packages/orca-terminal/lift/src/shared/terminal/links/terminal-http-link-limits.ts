// Lifted from: orca src/shared/terminal/links/terminal-http-link-limits.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
export const TERMINAL_HTTP_URL_MAX_LENGTH = 2048

// Punctuation-only continuation rows are valid, so URL length also bounds framed row count.
export const TERMINAL_HTTP_URL_MAX_HARD_WRAPPED_ROWS = TERMINAL_HTTP_URL_MAX_LENGTH
