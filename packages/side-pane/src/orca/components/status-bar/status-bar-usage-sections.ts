// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/status-bar-usage-sections.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: English labels in place of i18n; the headline comes from usage-roster-sections.ts (Orca: the panel);
// `now` passes through to the countdown labels, so one clock drives every chip;
// an app whose only windows have names of its own shows its headline one in the verbose bar too.
import type { ProviderRateLimits, RateLimitWindow } from '../../shared/rate-limit-types'
import type { StatusBarUsageMode } from '../../shared/status-bar-usage-mode'
import { isCursorUsageBucket } from '../../shared/cursor-usage-buckets'
import { formatRateLimitWindowChipLabel } from '../../shared/rate-limit-window-label'
import { getUsageHeadlineSection } from './usage-roster-sections'

export type StatusBarUsageSection = {
  key: string
  window: RateLimitWindow
  label: string
  labelFirst?: boolean
}

const STATUS_BAR_BUCKET_NAMES = new Set(['Flash', 'Pro', '1.5 Pro'])

export function getStatusBarUsageSections(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  now?: number
): StatusBarUsageSection[] {
  if (!p || p.status === 'idle' || p.status === 'unavailable') {
    return []
  }
  if (mode === 'compact') {
    const headline = getUsageHeadlineSection(p, now)
    return headline ? [{ key: 'headline', ...headline }] : []
  }
  if (p.buckets?.length) {
    // Antigravity pool names vary by account tier; Gemini's experimental pools stay hidden.
    const buckets = p.buckets.filter(
      (bucket) =>
        p.provider === 'antigravity' ||
        STATUS_BAR_BUCKET_NAMES.has(bucket.name) ||
        isCursorUsageBucket(bucket.name)
    )
    if (buckets.length > 0) {
      return buckets.map((bucket) => ({
        key: bucket.name,
        window: bucket,
        label: bucket.name,
        labelFirst: true
      }))
    }
    const fallback = p.session ?? p.monthly ?? p.weekly
    if (fallback) {
      return [{ key: 'fallback', window: fallback, label: formatRateLimitWindowChipLabel(fallback, now) }]
    }
    // An app's own named windows, when it has no other: the headline one, as in the compact bar.
    const headline = p.provider === 'gemini' ? null : getUsageHeadlineSection(p, now)
    return headline ? [{ key: 'headline', ...headline }] : []
  }
  return [
    p.session
      ? { key: 'session', window: p.session, label: formatRateLimitWindowChipLabel(p.session, now) }
      : null,
    p.weekly
      ? { key: 'weekly', window: p.weekly, label: formatRateLimitWindowChipLabel(p.weekly, now) }
      : null,
    p.fableWeekly ? { key: 'fableWeekly', window: p.fableWeekly, label: 'Fable' } : null,
    // Monthly-only providers keep their limit inline; other plans show it in the details.
    p.monthly && !p.session && !p.weekly
      ? { key: 'monthly', window: p.monthly, label: formatRateLimitWindowChipLabel(p.monthly, now) }
      : null
  ].filter((section) => section !== null)
}
