// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/usage-percentage-label.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: English strings in place of i18n (`t`).
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../shared/usage-percentage-display'

export function formatUsagePercentageLabel(usedPercent: number, display: UsagePercentageDisplay): string {
  const percentage = getDisplayedUsagePercentage(usedPercent, display)
  return display === 'used' ? `${percentage}% used` : `${percentage}% left`
}

export function formatBareUsagePercentage(usedPercent: number, display: UsagePercentageDisplay): string {
  return `${getDisplayedUsagePercentage(usedPercent, display)}%`
}
