// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/tooltip.tsx
//   (ProviderIcon, formatTimeAgo, formatResetCreditExpiry, ErrorMessage, ProviderRateLimitWindowSection, ProviderPanel)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. ProviderIcon draws the marks Fire already has (@elmo/ui's AgentIcon: Claude's and Codex's SVGs, the
//      bundled favicons, OpenCode's mark for OpenCode Go, Orca's letter mark for the rest) at Orca's 13 px, instead
//      of Orca's status-bar icon set (one look, no new assets).
//   2. English strings in place of i18n; the inverted-tooltip and embedded variants are gone (the panel is drawn on
//      the overlay surface, usage.css's fm-usage-* classes).
//   3. getWindowSections lives in usage-roster-sections.ts; recomputeOn (React Compiler) is not needed here.
import type { ProviderRateLimits, RateLimitWindow } from '../../shared/rate-limit-types'
import { formatResetCountdown, formatResetDuration } from '../../shared/rate-limit-reset-format'
import { getProviderDisplayName } from '../../shared/usage-provider-windows'
import {
  clampUsedPercent,
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../shared/usage-percentage-display'
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon'
import { useResetCountdownClock } from '../../hooks/useResetCountdownClock'
import { getProviderUsageErrorMessage, getProviderUsageStatusLabel } from './usage-error-copy'
import { formatUsagePercentageLabel } from './usage-percentage-label'
import { barColor, ProviderExtraUsageSection } from './provider-extra-usage-section'
import { getWindowSections } from './usage-roster-sections'

export { barColor, getExtraUsageLabel, USAGE_URGENT_PERCENT, USAGE_WARNING_PERCENT } from './provider-extra-usage-section'
export { clampUsedPercent }
export { getProviderUsageErrorMessage, getProviderUsageStatusLabel } from './usage-error-copy'
export { formatResetCountdown }

export function formatTimeAgo(ts: number, now: number = Date.now()): string {
  const diff = now - ts
  if (diff < 60_000) {
    return 'just now'
  }
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) {
    return `${mins}m ago`
  }
  const hours = Math.floor(mins / 60)
  return `${hours}h ago`
}

export function formatResetCreditExpiry(expiresAt: number | null | undefined, count: number, now: number = Date.now()): string | null {
  if (!expiresAt) {
    return null
  }
  const duration = formatResetDuration(expiresAt - now)
  if (duration === 'now') {
    return count > 1 ? 'Next expires now' : 'Expires now'
  }
  return count > 1 ? `Next expires in ${duration}` : `Expires in ${duration}`
}

/** Orca's status-bar provider id → the agent whose mark Fire already draws. */
const PROVIDER_MARK: Readonly<Record<string, string>> = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'gemini',
  'opencode-go': 'opencode',
  kimi: 'kimi',
  antigravity: 'antigravity',
  grok: 'grok',
  cursor: 'cursor',
  minimax: 'minimax',
  zcode: 'zcode',
  muse: 'muse'
}

export function ProviderIcon({ provider }: { provider: string }) {
  return <AgentIcon agent={PROVIDER_MARK[provider] ?? provider} size={13} className="fm-usage-mark" />
}

function ErrorMessage({ message, label, stale = false }: { message: string; label?: string; stale?: boolean }) {
  const genericRefreshLabel = 'Refresh failed'
  const resolvedLabel =
    stale && (!label || label === genericRefreshLabel) ? 'Refresh failed — showing cached data' : (label ?? genericRefreshLabel)
  return (
    <div className="fm-usage-error">
      <div className="fm-usage-error-label">{resolvedLabel}</div>
      <div className="fm-usage-muted">{message}</div>
    </div>
  )
}

function ProviderRateLimitWindowSection({
  window,
  label,
  usagePercentageDisplay,
  now
}: {
  window: RateLimitWindow | null
  label: string
  usagePercentageDisplay: UsagePercentageDisplay
  now: number
}) {
  if (!window) {
    return null
  }
  const usedPct = clampUsedPercent(window.usedPercent)
  const displayedPct = getDisplayedUsagePercentage(usedPct, usagePercentageDisplay)
  const resetLabel = window.resetsAt ? formatResetCountdown(window.resetsAt - now) : null
  return (
    <div className="fm-usage-window" data-usage-window={label}>
      <div className="fm-usage-window-name">{label}</div>
      <div className="fm-usage-track fm-usage-track--wide">
        {/* Why: fill follows the selected percentage; color still signals consumption urgency. */}
        <div className="fm-usage-fill" data-tone={barColor(usedPct)} style={{ width: `${displayedPct}%` }} />
      </div>
      <div className="fm-usage-window-foot fm-usage-muted">
        <span>{formatUsagePercentageLabel(usedPct, usagePercentageDisplay)}</span>
        {resetLabel && <span>{resetLabel}</span>}
      </div>
    </div>
  )
}

export function ProviderPanel({
  p,
  title,
  showResetCredits = true,
  usagePercentageDisplay = 'used'
}: {
  p: ProviderRateLimits | null
  title?: string
  showResetCredits?: boolean
  usagePercentageDisplay?: UsagePercentageDisplay
}) {
  const windowSections = p ? getWindowSections(p) : []
  const now = useResetCountdownClock(windowSections.map((section) => section.window?.resetsAt))

  if (!p) {
    return <span className="fm-usage-muted">No data available</span>
  }

  const name = title ?? getProviderDisplayName(p.provider)

  if (p.status === 'unavailable') {
    return (
      <div className="fm-usage-details">
        <div className="fm-usage-details-name">
          <ProviderIcon provider={p.provider} />
          {name}
        </div>
        <div className="fm-usage-muted">{p.error ?? 'Unavailable'}</div>
      </div>
    )
  }

  if (p.status === 'error' && !p.session && !p.weekly && !p.fableWeekly && !p.monthly) {
    return (
      <div className="fm-usage-details">
        <div className="fm-usage-details-name">
          <ProviderIcon provider={p.provider} />
          {name}
        </div>
        <ErrorMessage label={getProviderUsageStatusLabel(p)} message={getProviderUsageErrorMessage(p)} />
      </div>
    )
  }

  const updatedAgo = p.updatedAt ? `Updated ${formatTimeAgo(p.updatedAt, Math.max(now, Date.now()))}` : 'Not yet updated'
  const resetCreditCount =
    showResetCredits && p.provider === 'codex' ? (p.rateLimitResetCredits?.availableCount ?? null) : null
  const resetCreditExpiry =
    resetCreditCount != null ? formatResetCreditExpiry(p.rateLimitResetCredits?.nextExpiresAt, resetCreditCount) : null

  return (
    <div className="fm-usage-details">
      <div>
        <div className="fm-usage-details-name">
          <ProviderIcon provider={p.provider} />
          {name}
        </div>
        <div className="fm-usage-faint">{updatedAgo}</div>
        {resetCreditCount !== null && resetCreditCount !== undefined ? (
          <div className="fm-usage-muted">
            {resetCreditCount === 1 ? '1 rate-limit reset available' : `${resetCreditCount} rate-limit resets available`}
          </div>
        ) : null}
        {resetCreditExpiry ? <div className="fm-usage-faint">{resetCreditExpiry}</div> : null}
      </div>

      <div className="fm-usage-rule" />

      {windowSections.map((s) => (
        <ProviderRateLimitWindowSection
          key={s.label}
          window={s.window}
          label={s.label}
          usagePercentageDisplay={usagePercentageDisplay}
          now={now}
        />
      ))}

      {p.extraUsage ? (
        <ProviderExtraUsageSection balance={p.extraUsage} provider={p.provider} usagePercentageDisplay={usagePercentageDisplay} />
      ) : null}

      {p.error ? <ErrorMessage message={p.error} stale={!!(p.session || p.weekly || p.fableWeekly || p.monthly)} /> : null}
    </div>
  )
}
