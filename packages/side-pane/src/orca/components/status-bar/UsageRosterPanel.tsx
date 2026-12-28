// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/UsageRosterPanel.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Drawn as Fire's overlay menu (usage.css, the fire overlay tokens) instead of Radix's DropdownMenu:
//      rows are menu items whose click (or hover, or →) opens the provider's details beside the panel, as Orca's
//      submenus do; the details themselves are the host's (renderDetails), as Orca's renderRow is.
//   2. The density picker is Fire's segmented control (.fm-segmented, the chat settings' own); beside it, the
//      Used / Remaining choice, which Orca keeps in its Settings (Fire doesn't rebuild Orca's settings, and the
//      choice belongs with the meter).
//   3. English strings in place of i18n; the pure section logic lives in usage-roster-sections.ts (re-exported);
//      lucide's RefreshCw and ChevronRight are Phosphor's ArrowClockwise and CaretRight.
//   4. "Usage details & history" and "Manage Accounts…" open Orca (Fire's Open in Orca), and a row whose
//      provider is signed out offers Orca's sign-in.
//   5. The host places the panel (fixed, above its trigger), so no clipping parent can cut it.
//   6. Hover opens a provider's details only for a pointer that hovers (finger-hover.ts).
import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowClockwise, CaretRight, ChartBar } from '@phosphor-icons/react'
import { hovers } from '@elmo/ui/finger-hover'
import { SurfaceHead } from '@elmo/ui/SurfaceHead'
import { useResetCountdownClock } from '../../hooks/useResetCountdownClock'
import type { ProviderRateLimits } from '../../shared/rate-limit-types'
import { clampUsedPercent, getDisplayedUsagePercentage, type UsagePercentageDisplay } from '../../shared/usage-percentage-display'
import { getProviderDisplayName } from '../../shared/usage-provider-windows'
import type { StatusBarUsageMode } from '../../shared/status-bar-usage-mode'
import { barColor, ProviderIcon, ProviderPanel } from './tooltip'
import { formatPlanLabel, usageTextTone } from './usage-roster-formatting'
import { getUsageRosterRowState, type UsageRosterRowState } from './usage-roster-row-state'
import {
  getUsageHeadlineSection,
  providerMaxUsed,
  shortLabel,
  soonestResetLabel,
  usedSections,
  type UsageSection
} from './usage-roster-sections'

export { getTightestUsageSection, getUsageHeadlineSection, type UsageSection } from './usage-roster-sections'

type ProviderId = ProviderRateLimits['provider']

function UsageMetric({
  section,
  label,
  display,
  showBar = true
}: {
  section: UsageSection
  label: string
  display: UsagePercentageDisplay
  showBar?: boolean
}) {
  const used = clampUsedPercent(section.window.usedPercent)
  const shown = getDisplayedUsagePercentage(section.window.usedPercent, display)
  return (
    <span data-usage-window={section.label} className="fm-usage-metric">
      <span className="fm-usage-metric-label">{label}</span>
      {showBar ? (
        <span data-usage-bar="" className="fm-usage-track fm-usage-track--row">
          <span className="fm-usage-fill" data-tone={barColor(used)} style={{ width: `${shown}%` }} />
        </span>
      ) : null}
      <span className="fm-usage-num" data-tone={usageTextTone(used)}>
        {shown}%
      </span>
    </span>
  )
}

export function UsageRow({
  p,
  display,
  state,
  showSignInAction,
  now,
  mode = 'verbose'
}: {
  p: ProviderRateLimits
  display: UsagePercentageDisplay
  state: UsageRosterRowState
  showSignInAction: boolean
  now: number
  mode?: StatusBarUsageMode
}) {
  const sections = usedSections(p)
  const hasUsage = sections.length > 0
  const name = getProviderDisplayName(p)
  const plan = formatPlanLabel(p.planType)
  const reset = hasUsage ? soonestResetLabel(sections, now) : null
  const tightest = mode === 'compact' ? getUsageHeadlineSection(p, now) : null

  return (
    <span data-usage-mode={mode} className="fm-usage-row-body">
      <span className="fm-usage-row-line">
        <span className="fm-usage-row-mark">
          <ProviderIcon provider={p.provider} />
        </span>
        <span className="fm-usage-row-name">
          {name}
          {plan ? <span className="fm-usage-row-plan"> · {plan}</span> : null}
        </span>
        {!hasUsage ? (
          <>
            <span className="fm-usage-row-status">{state.statusLabel}</span>
            {showSignInAction ? <span className="fm-usage-row-action">Sign in</span> : null}
          </>
        ) : tightest ? (
          <span className="fm-usage-row-end">
            <UsageMetric section={tightest} label={tightest.label} display={display} showBar={false} />
          </span>
        ) : reset ? (
          <span className="fm-usage-row-end fm-usage-muted">{reset}</span>
        ) : null}
      </span>
      {state.detail ? <span className="fm-usage-row-detail">{state.detail}</span> : null}
      {hasUsage && mode === 'verbose' ? (
        <span className="fm-usage-row-metrics">
          {sections.map((section) => (
            <UsageMetric key={section.label} section={section} label={shortLabel(p, section)} display={display} />
          ))}
        </span>
      ) : null}
    </span>
  )
}

function Segmented<T extends string>({
  value,
  onChange,
  ariaLabel,
  options
}: {
  value: T
  onChange: (value: T) => void
  ariaLabel: string
  options: readonly { value: T; label: string; tooltip: string }[]
}) {
  return (
    <div className="fm-segmented fm-usage-segmented" role="radiogroup" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          title={option.tooltip}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** Up and down move between the panel's items, as in Orca's menus. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-usage-item]')]
  if (items.length === 0) return
  event.preventDefault()
  const at = items.indexOf(document.activeElement as HTMLElement)
  const next = event.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length
  items[next]?.focus()
}

/** Render one usage row per provider; the host draws each provider's details beside the panel. */
export function UsageRosterPanel({
  providers,
  display,
  onDisplayChange,
  statusBarUsageMode,
  onStatusBarUsageModeChange,
  isRefreshing,
  onRefresh,
  onSignIn,
  onManageAccounts,
  onUsageDetails,
  chatLimits,
  openProvider,
  onOpenProvider,
  renderDetails,
  style,
  onClose
}: {
  chatLimits?: ProviderRateLimits | null
  providers: ProviderRateLimits[]
  display: UsagePercentageDisplay
  onDisplayChange: (display: UsagePercentageDisplay) => void
  statusBarUsageMode: StatusBarUsageMode
  onStatusBarUsageModeChange: (mode: StatusBarUsageMode) => void
  isRefreshing: boolean
  onRefresh: () => void
  onSignIn: (provider: ProviderId) => void
  /** Without Orca there are no accounts to manage in it, and no history of its own: no row. */
  onManageAccounts?: () => void
  onUsageDetails?: () => void
  openProvider: ProviderId | null
  onOpenProvider: (provider: ProviderId | null) => void
  /** `bottom`: from the panel's bottom edge to the row's, so the details grow upward beside their row (the meter
   *  sits at the window's foot; Orca's submenus shift to stay in the window). */
  renderDetails: (p: ProviderRateLimits, bottom: number) => ReactNode
  /** Where the host anchors the panel (fixed, above its trigger, so no clipping parent cuts it). */
  style?: CSSProperties
  /** The head's ×. */
  onClose?: () => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  // Why: one boundary-scheduled clock keeps every open row current without per-provider timers.
  const now = useResetCountdownClock(
    providers.flatMap((provider) => usedSections(provider).map((section) => section.window.resetsAt))
  )
  const sorted = [...providers].sort((a, b) => providerMaxUsed(usedSections(b)) - providerMaxUsed(usedSections(a)))
  const rowBottom = (provider: ProviderId): number => {
    const row = panel.current?.querySelector<HTMLElement>(`[data-usage-row="${provider}"]`)
    return row && panel.current ? Math.max(0, panel.current.clientHeight - row.offsetTop - row.offsetHeight) : 0
  }
  const opened = openProvider ? sorted.find((p) => p.provider === openProvider) ?? null : null

  return (
    <div className="fm-usage-panel" role="menu" aria-label="Usage" ref={panel} onKeyDown={moveFocus} style={style}>
      <SurfaceHead icon={<ChartBar aria-hidden="true" />} title="Usage" onClose={onClose}>
        <span className="fm-usage-panel-tools">
          <span className="fm-usage-faint">{providers.length ? 'all agents' : 'current chat'}</span>
          <button
            type="button"
            className="fm-usage-icon-button"
            data-usage-item=""
            aria-label="Refresh rate limits"
            title="Refresh usage data"
            onClick={onRefresh}
          >
            <ArrowClockwise aria-hidden="true" className={isRefreshing ? 'fm-usage-spin' : undefined} />
          </button>
        </span>
      </SurfaceHead>
      {/* Keep the density picker in the popover so both usage modes are discoverable. */}
      <div className="fm-usage-panel-modes">
        <Segmented<StatusBarUsageMode>
          value={statusBarUsageMode}
          onChange={onStatusBarUsageModeChange}
          ariaLabel="Usage footer detail"
          options={[
            { value: 'verbose', label: 'Detailed', tooltip: 'Full usage with bars, labels, and percentages' },
            { value: 'compact', label: 'Compact', tooltip: 'Condensed usage: one summary per provider' }
          ]}
        />
        <Segmented<UsagePercentageDisplay>
          value={display}
          onChange={onDisplayChange}
          ariaLabel="Usage percentages"
          options={[
            { value: 'used', label: 'Used', tooltip: 'Show how much of each limit is used' },
            { value: 'remaining', label: 'Remaining', tooltip: 'Show how much of each limit is left' }
          ]}
        />
      </div>
      <div className="fm-usage-rule" />
      {chatLimits ? <>
        <section className="fm-usage-panel-modes" aria-label="This chat’s account limits">
          <ProviderPanel p={chatLimits} title={`This chat · ${getProviderDisplayName(chatLimits)}`} usagePercentageDisplay={display} />
        </section>
        <div className="fm-usage-rule" />
      </> : null}
      {sorted.map((p) => {
        const state = getUsageRosterRowState(p, usedSections(p).length > 0)
        const signIn = state.kind === 'sign-in'
        const rowNode = (
          <UsageRow p={p} display={display} state={state} showSignInAction={signIn} now={now} mode={statusBarUsageMode} />
        )
        if (signIn) {
          return (
            <button
              key={p.provider}
              type="button"
              role="menuitem"
              className="fm-usage-row"
              data-usage-row={p.provider}
              data-usage-item=""
              onClick={() => onSignIn(p.provider)}
            >
              {rowNode}
            </button>
          )
        }
        const expanded = openProvider === p.provider
        return (
          <button
            key={p.provider}
            type="button"
            role="menuitem"
            className="fm-usage-row"
            data-usage-row={p.provider}
            data-usage-item=""
            aria-haspopup="menu"
            aria-expanded={expanded}
            aria-label={`${getProviderDisplayName(p)}: open usage details`}
            // A finger's tap is the click alone: opened by its press, the click closed it again.
            onPointerEnter={(event) => { if (hovers(event)) onOpenProvider(p.provider) }}
            onClick={() => onOpenProvider(expanded ? null : p.provider)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') { event.preventDefault(); onOpenProvider(p.provider) }
              if (event.key === 'ArrowLeft') { event.preventDefault(); onOpenProvider(null) }
            }}
          >
            {rowNode}
            <CaretRight className="fm-usage-row-caret" aria-hidden="true" />
          </button>
        )
      })}
      {onUsageDetails || onManageAccounts ? <div className="fm-usage-rule" /> : null}
      {onUsageDetails ? <button type="button" role="menuitem" className="fm-usage-link" data-usage-item="" onClick={onUsageDetails}>
        Usage details &amp; history
        <CaretRight aria-hidden="true" />
      </button> : null}
      {onManageAccounts ? <button type="button" role="menuitem" className="fm-usage-link" data-usage-item="" onClick={onManageAccounts}>
        Manage accounts
        <CaretRight aria-hidden="true" />
      </button> : null}
      {opened ? renderDetails(opened, rowBottom(opened.provider)) : null}
    </div>
  )
}
