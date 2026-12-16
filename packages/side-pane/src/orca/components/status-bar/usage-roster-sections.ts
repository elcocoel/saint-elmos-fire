// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/status-bar/UsageRosterPanel.tsx (usedSections, providerMaxUsed, shortLabel,
//     getTightestUsageSection, getUsageHeadlineSection, soonestResetLabel)
//   src/renderer/src/components/status-bar/tooltip.tsx (getWindowSections, getWindowSectionLabel)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the panel's and the tooltip's pure section logic in one .ts file (Orca keeps it in the two components),
// so the meter's chips, panel and details share it without a component cycle; English labels in place of i18n.
import { formatRateLimitWindowChipLabel, formatWindowLabel } from '../../shared/rate-limit-window-label'
import { formatResetCountdown } from '../../shared/rate-limit-reset-format'
import { CURSOR_MODELS_BUCKET_NAME } from '../../shared/cursor-usage-buckets'
import type { ProviderRateLimits, RateLimitWindow } from '../../shared/rate-limit-types'
import { clampUsedPercent } from '../../shared/usage-percentage-display'
import { getUsageWindowSections, type UsageWindowSection } from '../../shared/usage-provider-windows'

export type UsageSection = { label: string; window: RateLimitWindow }

function getWindowSectionLabel(section: UsageWindowSection): string {
  switch (section.kind) {
    case 'bucket':
      return section.name
    case 'session':
      return 'Session'
    case 'weekly':
      return 'Weekly'
    case 'fableWeekly':
      return 'Fable'
    case 'monthly':
      return 'Monthly'
    case 'plan':
      return 'Plan'
    case 'mcp':
      return 'MCP'
  }
}

export function getWindowSections(p: ProviderRateLimits): { label: string; window: RateLimitWindow | null }[] {
  return getUsageWindowSections(p).map((section) => ({
    label: getWindowSectionLabel(section),
    window: section.window
  }))
}

// Drop null and missing windows from partial/rehydrated snapshots before reading percentages.
export function usedSections(p: ProviderRateLimits): UsageSection[] {
  return getWindowSections(p).filter(
    (s): s is UsageSection => s.window !== null && s.window !== undefined
  )
}

export function providerMaxUsed(sections: UsageSection[]): number {
  return sections.length > 0
    ? Math.max(...sections.map((s) => clampUsedPercent(s.window.usedPercent)))
    : 0
}

// Buckets (Gemini Flash/Pro) keep their model name; windows use their duration.
export function shortLabel(
  p: ProviderRateLimits,
  section: UsageSection,
  useRemainingDuration = false,
  now?: number
): string {
  if (p.buckets?.some((b) => b.name === section.label)) {
    return section.label
  }
  // Distinguish Fable from the other weekly window instead of rendering two wk labels.
  if (section.window === p.fableWeekly) {
    return 'Fable'
  }
  if (p.provider === 'zcode' && section.window === p.monthly) {
    return section.label
  }
  return useRemainingDuration
    ? formatRateLimitWindowChipLabel(section.window, now)
    : formatWindowLabel(section.window.windowMinutes)
}

export function getTightestUsageSection(p: ProviderRateLimits, now?: number): UsageSection | null {
  const sections = usedSections(p)
  if (sections.length === 0) {
    return null
  }
  // Rank by consumption even when the displayed percentage means remaining allowance.
  const tightest = sections.reduce((current, candidate) =>
    clampUsedPercent(candidate.window.usedPercent) > clampUsedPercent(current.window.usedPercent)
      ? candidate
      : current
  )
  return { ...tightest, label: shortLabel(p, tightest, true, now) }
}

export function getUsageHeadlineSection(p: ProviderRateLimits, now?: number): UsageSection | null {
  if (p.provider === 'cursor') {
    const primary = usedSections(p).find((section) => section.label === CURSOR_MODELS_BUCKET_NAME)
    if (primary) {
      return { ...primary, label: shortLabel(p, primary, true, now) }
    }
  }
  return getTightestUsageSection(p, now)
}

export function soonestResetLabel(sections: UsageSection[], now: number): string | null {
  const resets = sections
    .map((s) => s.window.resetsAt)
    .filter((r): r is number => typeof r === 'number' && Number.isFinite(r))
  if (resets.length === 0) {
    return null
  }
  return formatResetCountdown(Math.min(...resets) - now)
}
