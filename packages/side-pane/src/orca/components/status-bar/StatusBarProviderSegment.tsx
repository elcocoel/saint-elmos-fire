// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/StatusBarProviderSegment.tsx
//   (ProviderSegment, MiniBar, WindowLabel, getUsageTone, the capped-plan balance)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. English strings in place of i18n; usage.css's classes (fire tokens) instead of Tailwind's; Phosphor's
//      Warning for lucide's AlertTriangle.
//   2. `now` comes from the meter's one countdown clock (Orca: each chip reads the time as it renders), so every
//      chip's "4d 6h" moves on the same boundary.
//   3. No remote-owner placeholder (Fire reads the local Orca); the letter badge and the overflow chip, which
//      serve Orca's density steps, are not lifted (Fire has no density stepping yet).
import { Fragment } from 'react'
import { Warning } from '@phosphor-icons/react'
import type { ProviderRateLimits } from '../../shared/rate-limit-types'
import { getDisplayedUsagePercentage, type UsagePercentageDisplay } from '../../shared/usage-percentage-display'
import type { StatusBarUsageMode } from '../../shared/status-bar-usage-mode'
import { formatCurrencyAmount } from '../../shared/currency-format'
import { formatCreditCount } from '../../shared/credit-count-format'
import {
  ProviderIcon,
  USAGE_URGENT_PERCENT,
  USAGE_WARNING_PERCENT,
  clampUsedPercent,
  getProviderUsageStatusLabel
} from './tooltip'
import { isClaudeUsageWaitingForClaude } from './usage-error-copy'
import { getTightestUsageSection, getUsageHeadlineSection } from './usage-roster-sections'
import { formatBareUsagePercentage } from './usage-percentage-label'
import { getStatusBarUsageSections } from './status-bar-usage-sections'
import { GroupedPoolUsage } from './usage-grouped-pools'
import { formatStatusBarSectionLabel, isGroupedUsagePool } from './usage-pool-label'
import type { RateLimitWindow } from '../../shared/rate-limit-types'

const CALM_STALE_USAGE_MAX_AGE_MS = 30 * 60_000

function MiniBar({ usedPct, display }: { usedPct: number; display: UsagePercentageDisplay }) {
  return (
    <span data-usage-bar="" className="fm-usage-track fm-usage-track--chip">
      <span className="fm-usage-fill" data-tone="quiet" style={{ width: `${getDisplayedUsagePercentage(usedPct, display)}%` }} />
    </span>
  )
}

function WindowLabel({
  w,
  label,
  display,
  showLabel = true,
  labelFirst = false
}: {
  w: RateLimitWindow
  label: string
  display: UsagePercentageDisplay
  showLabel?: boolean
  labelFirst?: boolean
}) {
  return (
    <span className="fm-usage-num">
      {showLabel && labelFirst ? `${label} ` : ''}
      {formatBareUsagePercentage(w.usedPercent, display)}
      {showLabel && !labelFirst ? ` ${label}` : ''}
    </span>
  )
}

export type UsageTone = 'urgent' | 'warning' | 'normal'

/** Urgency by consumption, matching the usage bar colors, whatever % display the user chose. */
export function getUsageTone(p: ProviderRateLimits): UsageTone {
  const tightest = getTightestUsageSection(p)
  const used = tightest ? clampUsedPercent(tightest.window.usedPercent) : 0
  return used >= USAGE_URGENT_PERCENT ? 'urgent' : used >= USAGE_WARNING_PERCENT ? 'warning' : 'normal'
}

// Treat 99.5% as capped to tolerate rounding before revealing spendable overage.
const CAP_THRESHOLD_PERCENT = 99.5

export function isExtraUsageActive(p: ProviderRateLimits): boolean {
  if (
    !p.extraUsage ||
    !p.extraUsage.enabled ||
    (p.extraUsage.unit === 'currency' && (p.extraUsage.balance === null || p.extraUsage.balance <= 0))
  ) {
    return false
  }
  return [p.session, p.weekly, p.monthly, p.fableWeekly].some(
    (w) => w != null && clampUsedPercent(w.usedPercent) >= CAP_THRESHOLD_PERCENT
  )
}

export function formatCompactExtraUsage(balance: ProviderRateLimits['extraUsage']): string {
  if (!balance) {
    return ''
  }
  if (balance.unit === 'credits') {
    return balance.unlimited ? 'Unlimited' : `${formatCreditCount(balance.balance)} credits`
  }
  return balance.balance === null ? '' : `${formatCurrencyAmount(balance.balance, balance.currencyCode)} bal`
}

export function ProviderSegment({
  p,
  compact,
  display,
  mode = 'verbose',
  now = Date.now()
}: {
  p: ProviderRateLimits | null
  compact: boolean
  display: UsagePercentageDisplay
  mode?: StatusBarUsageMode
  now?: number
}) {
  const provider = p?.provider ?? 'claude'
  const statusLabel = p ? getProviderUsageStatusLabel(p) : ''
  // Why: not a problem; Claude updates its own login the next time it runs.
  const calm = p ? isClaudeUsageWaitingForClaude(p) : false
  const tightest = p ? (mode === 'compact' ? getUsageHeadlineSection(p, now) : getTightestUsageSection(p, now)) : null
  const sections = getStatusBarUsageSections(p, mode, now)
  const groupedBuckets = sections.map((section) => section.window).filter(isGroupedUsagePool)
  const showLabels = mode === 'verbose' || !compact

  // Why static: unfocused windows never poll, so a pending chip's pulse would redraw the compositor indefinitely.
  if (!p || p.status === 'idle' || (p.status === 'fetching' && !tightest)) {
    return (
      <span className="fm-usage-chip" data-state="pending">
        <ProviderIcon provider={provider} />
        <span>···</span>
      </span>
    )
  }

  if (p.status === 'unavailable') {
    return (
      <span className="fm-usage-chip" data-state="unavailable">
        <ProviderIcon provider={provider} /> --
      </span>
    )
  }

  if (p.status === 'error' && !tightest) {
    return (
      <span className="fm-usage-chip" data-state="error">
        <ProviderIcon provider={provider} />
        {!calm && <Warning className="fm-usage-warn" aria-hidden="true" />}
        {!compact && <span className="fm-usage-status">{statusLabel}</span>}
      </span>
    )
  }

  // Why: calm is honest only while the kept bars are recent; old ones still deserve the warning.
  const isStale = p.status === 'error' && (!calm || now - p.updatedAt > CALM_STALE_USAGE_MAX_AGE_MS)
  const showBalance = isExtraUsageActive(p)
  const showGroupedPools =
    mode === 'verbose' && groupedBuckets.length > 0 && groupedBuckets.length === sections.length

  return (
    <span className="fm-usage-chip">
      <ProviderIcon provider={provider} />
      {mode === 'verbose' && tightest && !compact ? (
        <MiniBar usedPct={clampUsedPercent(tightest.window.usedPercent)} display={display} />
      ) : null}
      {showGroupedPools ? (
        <GroupedPoolUsage visibleBuckets={groupedBuckets} allBuckets={p.buckets ?? []} display={display} now={now} />
      ) : (
        sections.map((section, index) => (
          <Fragment key={section.key}>
            {index > 0 ? <span className="fm-usage-dot">·</span> : null}
            <WindowLabel
              w={section.window}
              label={formatStatusBarSectionLabel(p, section, now)}
              display={display}
              showLabel={showLabels}
              labelFirst={section.labelFirst}
            />
          </Fragment>
        ))
      )}
      {showBalance && p.extraUsage ? (
        <>
          <span className="fm-usage-dot">·</span>
          <span className="fm-usage-num">{formatCompactExtraUsage(p.extraUsage)}</span>
        </>
      ) : null}
      {isStale && <Warning className="fm-usage-warn" aria-label="Usage may be out of date" />}
    </span>
  )
}
