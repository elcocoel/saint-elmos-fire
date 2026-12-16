// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/provider-extra-usage-section.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: English strings in place of i18n; barColor answers a tone (usage.css draws it in the fire
// status tokens) instead of Tailwind classes; the section's classes are usage.css's (fm-usage-*), not the
// inverted-tooltip class props.
import type { ExtraUsageBalance, ProviderRateLimits } from '../../shared/rate-limit-types'
import type { UsagePercentageDisplay } from '../../shared/usage-percentage-display'
import { clampUsedPercent } from '../../shared/usage-percentage-display'
import { formatCreditCount } from '../../shared/credit-count-format'
import { formatCurrencyAmount } from '../../shared/currency-format'
import { formatUsagePercentageLabel } from './usage-percentage-label'

export const USAGE_WARNING_PERCENT = 60
export const USAGE_URGENT_PERCENT = 80

export type UsageBarTone = 'normal' | 'warning' | 'urgent'

export function barColor(usedPct: number): UsageBarTone {
  if (usedPct < USAGE_WARNING_PERCENT) {
    return 'normal'
  }
  if (usedPct < USAGE_URGENT_PERCENT) {
    return 'warning'
  }
  return 'urgent'
}

export function getExtraUsageLabel(provider: ProviderRateLimits['provider']): string {
  if (provider === 'claude') {
    return 'Usage credits'
  }
  if (provider === 'opencode-go') {
    return 'Zen balance'
  }
  if (provider === 'codex') {
    return 'Credits'
  }
  return 'Balance'
}

function renderUncappedBalanceLine(balance: ExtraUsageBalance): string {
  if (balance.unit === 'credits') {
    if (balance.unlimited) {
      return 'Unlimited'
    }
    return `${formatCreditCount(balance.balance)} credits available`
  }
  if (balance.balance === null) {
    return ''
  }
  return `${formatCurrencyAmount(balance.balance, balance.currencyCode)} available`
}

export function ProviderExtraUsageSection({
  balance,
  provider,
  usagePercentageDisplay
}: {
  balance: ExtraUsageBalance
  provider: ProviderRateLimits['provider']
  usagePercentageDisplay: UsagePercentageDisplay
}) {
  const label = getExtraUsageLabel(provider)
  if (balance.unit === 'credits') {
    return (
      <div className="fm-usage-window">
        <div className="fm-usage-window-name">{label}</div>
        <div className="fm-usage-muted">{renderUncappedBalanceLine(balance)}</div>
      </div>
    )
  }

  if (provider === 'opencode-go' && balance.balance === null) {
    const status = balance.disabledReason === 'refresh-failed' ? 'Refresh failed' : 'Unavailable'
    return (
      <div className="fm-usage-window">
        <div className="fm-usage-window-name">{label}</div>
        <div className="fm-usage-muted">{status}</div>
        {balance.disabledReason === 'api-key-source' ? (
          <div className="fm-usage-faint">Balance is not included in this usage response.</div>
        ) : null}
      </div>
    )
  }

  const capped = balance.spendLimit !== null && balance.spentPercent !== null && balance.spent !== null
  const balanceText = balance.balance === null ? null : formatCurrencyAmount(balance.balance, balance.currencyCode)
  if (!capped) {
    const limitText = balance.spendLimit === null ? null : formatCurrencyAmount(balance.spendLimit, balance.currencyCode)
    const limitLabel = limitText === null ? null : `Limit ${limitText}`
    if (balanceText === null && limitLabel === null) {
      return null
    }
    return (
      <div className="fm-usage-window">
        <div className="fm-usage-window-name">{label}</div>
        <div className="fm-usage-muted">{balanceText === null ? limitLabel : renderUncappedBalanceLine(balance)}</div>
      </div>
    )
  }

  const spentPct = clampUsedPercent(balance.spentPercent ?? 0)
  const spent = formatCurrencyAmount(balance.spent ?? 0, balance.currencyCode)
  const limit = formatCurrencyAmount(balance.spendLimit ?? 0, balance.currencyCode)
  return (
    <div className="fm-usage-window">
      <div className="fm-usage-window-name">{label}</div>
      <div className="fm-usage-track fm-usage-track--wide">
        <div className="fm-usage-fill" data-tone={barColor(spentPct)} style={{ width: `${spentPct}%` }} />
      </div>
      <div className="fm-usage-window-foot fm-usage-muted">
        <span>{`${spent} / ${limit}`}</span>
        <span>{formatUsagePercentageLabel(spentPct, usagePercentageDisplay)}</span>
      </div>
      {balanceText !== null ? <div className="fm-usage-faint">{`Balance ${balanceText}`}</div> : null}
    </div>
  )
}
