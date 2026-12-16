// Ported from stablyai/orca @ ccd4592: src/shared/status-bar-usage-mode.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: none
export type StatusBarUsageMode = 'verbose' | 'compact'

export const DEFAULT_STATUS_BAR_USAGE_MODE: StatusBarUsageMode = 'compact'

export function normalizeStatusBarUsageMode(value: unknown): StatusBarUsageMode {
  return value === 'verbose' || value === 'compact' ? value : DEFAULT_STATUS_BAR_USAGE_MODE
}
