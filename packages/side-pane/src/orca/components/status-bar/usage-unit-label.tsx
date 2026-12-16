// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/usage-unit-label.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: English strings in place of i18n; usage.css's class instead of Tailwind's.
import type { ProviderRateLimits } from '../../shared/rate-limit-types'
import type { StatusBarUsageMode } from '../../shared/status-bar-usage-mode'
import type { UsagePercentageDisplay } from '../../shared/usage-percentage-display'
import { getStatusBarUsageSections } from './status-bar-usage-sections'

export type UsageUnitLabelState = 'absent' | 'collapsed' | 'shown'

export function usageChipShowsPercentage(p: ProviderRateLimits | null, mode: StatusBarUsageMode): boolean {
  return getStatusBarUsageSections(p, mode).length > 0
}

export function getUsageUnitLabelState(
  providers: readonly ProviderRateLimits[],
  collapsedProviders: readonly string[],
  mode: StatusBarUsageMode
): UsageUnitLabelState {
  const withPercentage = providers.filter((p) => usageChipShowsPercentage(p, mode))
  if (withPercentage.length === 0) {
    return 'absent'
  }
  return withPercentage.every((p) => collapsedProviders.includes(p.provider)) ? 'collapsed' : 'shown'
}

/** Stays measurable while collapsed so the density calculation remains stable. */
export function UsageUnitLabel({ collapsed, display }: { collapsed: boolean; display: UsagePercentageDisplay }) {
  return (
    <span data-usage-unit="" data-usage-collapsed={collapsed} aria-hidden={collapsed} className="fm-usage-unit">
      {display === 'used' ? 'Used' : 'Remaining'}
    </span>
  )
}
