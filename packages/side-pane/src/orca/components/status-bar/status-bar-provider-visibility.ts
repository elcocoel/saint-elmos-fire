// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/status-bar/status-bar-provider-visibility.ts
//   src/renderer/src/components/status-bar/use-status-bar-controller.ts (the roster: which providers, in which order;
//     whether any is fetching)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the setup facts come from the engine's GET /api/usage `configured` (Orca's own presence flags and a
// count of saved Claude and Codex accounts) instead of Orca's GlobalSettings, which hold secrets and stay in Orca.
// Two of Orca's setup facts don't cross (Gemini's CLI OAuth switch, Antigravity's checked item): those providers
// show once Orca has read them. Orca's per-item hide toggles and PATH gating (statusBarItems, detectedAgentIds)
// are its window's UI state, not on the runtime RPC: every provider Orca has read shows.
// Orca's eleven keep its order; the accounts only a connected app reads (its own provider ids) come after them.
import type { ProviderRateLimits, RateLimitState } from '../../shared/rate-limit-types'
import { hasUsageData } from '../../shared/usage-provider-windows'

export type UsageProviderId = ProviderRateLimits['provider']

/** The engine's `configured`: presence only, no secret, no account. */
export type UsageSetupFacts = Readonly<{
  claudeManagedAccounts?: number
  codexManagedAccounts?: number
  minimaxCookieConfigured?: boolean
  minimaxApiKeyConfigured?: boolean
  opencodeGoApiKeyConfigured?: boolean
  grokAuthConfigured?: boolean
  cursorAuthConfigured?: boolean
  zcodePlanApiKeyConfigured?: boolean
}>

/** The eleven providers' snapshots, keyed as Orca's RateLimitState keys them. */
export type UsageProviderSnapshots = Pick<
  RateLimitState,
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'antigravity'
  | 'opencodeGo'
  | 'kimi'
  | 'minimax'
  | 'grok'
  | 'cursor'
  | 'zcode'
  | 'muse'
>

/** What the engine sends: Orca's eleven, and any other a connected app gave. */
export type UsageSnapshots = Partial<UsageProviderSnapshots> & Readonly<Record<string, ProviderRateLimits | null | undefined>>

/** Orca's roster order (use-status-bar-controller.ts) and each provider's RateLimitState key. */
export const USAGE_ROSTER: readonly (readonly [UsageProviderId, keyof UsageProviderSnapshots])[] = [
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['gemini', 'gemini'],
  ['antigravity', 'antigravity'],
  ['opencode-go', 'opencodeGo'],
  ['kimi', 'kimi'],
  ['minimax', 'minimax'],
  ['grok', 'grok'],
  ['cursor', 'cursor'],
  ['zcode', 'zcode'],
  ['muse', 'muse']
]

const ROSTER_KEYS: ReadonlySet<string> = new Set(USAGE_ROSTER.map(([, key]) => key))

/** The readings that aren't one of Orca's eleven, in the engine's order. */
function getOtherProviders(snapshots: UsageSnapshots): ProviderRateLimits[] {
  return Object.keys(snapshots)
    .filter((key) => !ROSTER_KEYS.has(key))
    .map((key) => snapshots[key])
    .filter(isProviderConfigured)
}

// Hide unavailable/unproven snapshots; retain configured providers through transient errors to avoid flicker.
export function isProviderConfigured(
  provider: ProviderRateLimits | null | undefined
): provider is ProviderRateLimits {
  // Older main processes may omit newer provider keys during HMR.
  if (provider == null || provider.status === 'unavailable') {
    return false
  }
  if (provider.status === 'fetching' && !hasUsageData(provider)) {
    return false
  }
  return true
}

export function hasUsageProviderSettingsForProvider(
  providerId: UsageProviderId,
  facts: UsageSetupFacts | null | undefined
): boolean {
  if (!facts) {
    return false
  }
  if (providerId === 'claude') {
    return (facts.claudeManagedAccounts ?? 0) > 0
  }
  if (providerId === 'codex') {
    return (facts.codexManagedAccounts ?? 0) > 0
  }
  if (providerId === 'opencode-go') {
    return facts.opencodeGoApiKeyConfigured === true
  }
  if (providerId === 'minimax') {
    return facts.minimaxCookieConfigured === true || facts.minimaxApiKeyConfigured === true
  }
  if (providerId === 'grok') {
    return facts.grokAuthConfigured === true
  }
  if (providerId === 'cursor') {
    return facts.cursorAuthConfigured === true
  }
  if (providerId === 'zcode') {
    return facts.zcodePlanApiKeyConfigured === true
  }
  return false
}

export function createPendingProviderSnapshot(providerId: UsageProviderId): ProviderRateLimits {
  return {
    provider: providerId,
    session: null,
    weekly: null,
    ...(providerId === 'opencode-go' ? { monthly: null } : {}),
    // Bucket-backed providers need bucket-shaped pending skeletons to avoid layout changes on their first reading.
    ...(providerId === 'gemini' || providerId === 'cursor' || providerId === 'antigravity'
      ? { buckets: [] }
      : {}),
    updatedAt: 0,
    error: null,
    status: 'fetching'
  }
}

export function getVisibleUsageProvider(
  providerId: UsageProviderId,
  provider: ProviderRateLimits | null | undefined,
  facts: UsageSetupFacts | null | undefined
): ProviderRateLimits | null {
  if (isProviderConfigured(provider)) {
    return provider
  }
  if (!hasUsageProviderSettingsForProvider(providerId, facts)) {
    return null
  }
  return provider ?? createPendingProviderSnapshot(providerId)
}

/** The chips, in Orca's order: every provider Orca has read, or that is set up and being read; then the others. */
export function getRosterProviders(
  snapshots: UsageSnapshots,
  facts: UsageSetupFacts | null | undefined
): ProviderRateLimits[] {
  return [
    ...USAGE_ROSTER.map(([id, key]) => getVisibleUsageProvider(id, snapshots[key], facts)).filter(
      (p): p is ProviderRateLimits => p !== null
    ),
    ...getOtherProviders(snapshots)
  ]
}

export function isAnyUsageFetching(snapshots: Partial<UsageProviderSnapshots>): boolean {
  return USAGE_ROSTER.some(([, key]) => snapshots[key]?.status === 'fetching')
}
