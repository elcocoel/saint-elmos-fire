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

function isProviderSnapshotPending(provider: ProviderRateLimits | null | undefined): boolean {
  return provider == null || (provider.status === 'fetching' && !hasUsageData(provider))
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

export function hasUsageProviderSettings(facts: UsageSetupFacts | null | undefined): boolean {
  return USAGE_ROSTER.some(([id]) => hasUsageProviderSettingsForProvider(id, facts))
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

/** The chips, in Orca's order: every provider Orca has read, or that is set up and being read. */
export function getRosterProviders(
  snapshots: Partial<UsageProviderSnapshots>,
  facts: UsageSetupFacts | null | undefined
): ProviderRateLimits[] {
  return USAGE_ROSTER.map(([id, key]) => getVisibleUsageProvider(id, snapshots[key], facts)).filter(
    (p): p is ProviderRateLimits => p !== null
  )
}

export function isUsageEmptyState(
  snapshots: Partial<UsageProviderSnapshots>,
  facts: UsageSetupFacts | null | undefined
): boolean {
  // Wait for the setup facts before offering setup that could contradict saved accounts.
  if (!facts) {
    return false
  }
  // System-default Claude/Codex have no saved account row; wait for snapshots before proposing setup.
  if (
    USAGE_ROSTER.some(([id, key]) => {
      const snapshot = snapshots[key]
      if ((key === 'zcode' || key === 'muse') && snapshot === undefined) {
        return false
      }
      if (id === 'antigravity') {
        return hasUsageProviderSettingsForProvider('antigravity', facts) && isProviderSnapshotPending(snapshot)
      }
      return isProviderSnapshotPending(snapshot)
    })
  ) {
    return false
  }
  return !hasUsageProviderSettings(facts) && USAGE_ROSTER.every(([, key]) => !isProviderConfigured(snapshots[key]))
}

export function isAnyUsageFetching(snapshots: Partial<UsageProviderSnapshots>): boolean {
  return USAGE_ROSTER.some(([, key]) => snapshots[key]?.status === 'fetching')
}
