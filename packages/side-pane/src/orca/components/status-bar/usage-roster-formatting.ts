// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/usage-roster-formatting.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: usageTextColorClass answers a tone ('urgent' | 'warning' | 'normal', drawn by usage.css in the
// fire status tokens) instead of Tailwind's red/yellow classes; the thresholds are Orca's.
export function formatPlanLabel(planType: string | null | undefined): string | null {
  const trimmed = planType?.trim()
  if (!trimmed) {
    return null
  }
  return trimmed
    .split(/[\s_-]+/)
    .map((word) => {
      const normalized = word.toLowerCase()
      return normalized === 'chatgpt'
        ? 'ChatGPT'
        : normalized.charAt(0).toUpperCase() + normalized.slice(1)
    })
    .join(' ')
}

export type UsageTextTone = 'urgent' | 'warning' | 'normal'

// Match usage-bar 60/80 thresholds while keeping low consumption neutral.
export function usageTextTone(usedPercent: number): UsageTextTone {
  if (usedPercent >= 80) {
    return 'urgent'
  }
  if (usedPercent >= 60) {
    return 'warning'
  }
  return 'normal'
}
