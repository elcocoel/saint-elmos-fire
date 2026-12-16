// Lifted from: orca src/shared/status-bar/status-bar-usage-mode.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
export type StatusBarUsageMode = 'verbose' | 'compact'

export const DEFAULT_STATUS_BAR_USAGE_MODE: StatusBarUsageMode = 'compact'

export function normalizeStatusBarUsageMode(value: unknown): StatusBarUsageMode {
  return value === 'verbose' || value === 'compact' ? value : DEFAULT_STATUS_BAR_USAGE_MODE
}
