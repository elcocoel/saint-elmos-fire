// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/usage-error-copy.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: English strings in place of i18n; the remote-owner branches (ownerNotSetUp, unverifiableOwner) are
// gone: they are renderer-only marks for usage owned by another host, and Fire reads the local Orca's own.
// "Settings > AI Provider Accounts" is Orca's; Fire opens Orca for it.
import type { ProviderRateLimits } from '../../shared/rate-limit-types'
import { getProviderDisplayName } from '../../shared/usage-provider-windows'

function isUsageRateLimitError(p: ProviderRateLimits): boolean {
  const failureKind = p.usageMetadata?.failureKind
  // Structured failure kinds outrank wording that may only name the unread rate limits.
  if (failureKind && failureKind !== 'unknown') {
    return failureKind === 'rate-limited'
  }
  const message = p.error
  // Authentication-required errors describe unread rate limits, not exhausted quota.
  if (!message || /\bauthentication required\b/i.test(message)) {
    return false
  }
  return /\brate[- ]?limits?\b|\brate[- ]?limited\b/i.test(message)
}

const USAGE_AUTH_ERROR_PATTERNS = [
  // OAuth can name an upstream route; soften details only for credential/session failures.
  /\binvalid (?:authentication )?credentials?\b/i,
  /\b(?:no|missing|invalid|expired|stale|unavailable) (?:oauth )?(?:access token|refresh token|token|credentials?|auth(?:entication)? session|auth cookie)\b/i,
  /\b(?:access token|refresh token|token|credentials?|auth(?:entication)? session|auth cookie) (?:is |are |was |were |could not be |cannot be |can't be )?(?:missing|unavailable|invalid|expired|stale|used|refreshed|loaded|found)\b/i,
  /\bcredentials?[ -]file (?:is |was )?(?:missing|unavailable|invalid|expired|stale)\b/i,
  /\b(?:access token|refresh token|token|credentials?|auth(?:entication)? session|auth cookie) not (?:found|available)\b/i,
  /\b(?:token data|tokens?) (?:is |are )?not available\b/i,
  /\bauth (?:is missing|tokens are missing|does not expose)\b/i,
  /\bunauthori[sz]ed\b/i,
  /\bunauthenticated\b/i,
  /\bauthentication required\b/i,
  /\bplease reauthenticate\b/i,
  /\bsign in\b/i,
  /\blogged in to another account\b/i,
  /\bnot logged in\b/i,
  /\blog[ -]?in\b/i,
  /\blog(?:ged)? out\b/i
]

function isUsageAuthError(message: string | null): boolean {
  return Boolean(message && USAGE_AUTH_ERROR_PATTERNS.some((pattern) => pattern.test(message)))
}

function getDelegatedCliRefreshProvider(
  p: ProviderRateLimits
): Extract<ProviderRateLimits['provider'], 'grok' | 'kimi'> | null {
  if (p.usageMetadata?.failureKind !== 'delegated-refresh-required') {
    return null
  }
  // Only these providers require a CLI-run credential rotation; Claude reports the same kind in-app.
  return p.provider === 'grok' || p.provider === 'kimi' ? p.provider : null
}

/** An idle login's access token lapsed, not the login: Claude refreshes it the next time it runs. */
export function isClaudeUsageWaitingForClaude(p: ProviderRateLimits): boolean {
  return p.provider === 'claude' && p.usageMetadata?.failureKind === 'stale-token'
}

export function getProviderUsageStatusLabel(p: ProviderRateLimits): string {
  const delegatedCliProvider = getDelegatedCliRefreshProvider(p)
  if (delegatedCliProvider === 'grok') {
    return 'Run Grok to refresh'
  }
  if (delegatedCliProvider === 'kimi') {
    return 'Run Kimi to refresh'
  }
  if (p.provider === 'claude') {
    switch (p.usageMetadata?.failureKind) {
      // Why: only an older host, which still defers a refresh for a live session, reports this.
      case 'deferred-by-live-session':
        return 'Waiting for Claude session'
      case 'stale-token':
        return 'Updates when Claude runs'
      // Why: Orca never refreshes a Claude login; only an older host that still does reports these.
      case 'refreshable-credentials-without-token':
      case 'delegated-refresh-required':
        return 'Refreshing sign-in'
      case 'keychain-unavailable':
        return 'Sign-in unavailable'
      case 'cli-unavailable':
      case 'usage-unavailable':
        return 'Usage unavailable'
      // Why: the host reports this only for a selected account whose own profile has no login.
      case 'missing-credentials':
        return 'Sign in again'
      default:
        break
    }
  }
  if (p.usageMetadata?.failureKind === 'network') {
    return 'Network issue'
  }
  // MiniMax signals credential expiry in its payload, so generic refresh-failure copy is misleading.
  if (p.provider === 'minimax' && p.usageMetadata?.failureKind === 'stale-token') {
    return 'Sign-in expired'
  }
  // Cursor-agent owns token rotation; signing into its CLI repairs expiry, not another Orca fetch.
  if (p.provider === 'cursor' && p.usageMetadata?.failureKind === 'stale-token') {
    return 'Sign-in expired'
  }
  // No subscription is settled account state; refresh-failure copy would imply a fetch problem.
  if (p.usageMetadata?.failureKind === 'no-subscription') {
    return 'No subscription'
  }
  if (isUsageRateLimitError(p)) {
    return 'Limited'
  }
  return 'Refresh failed'
}

export function getProviderUsageErrorMessage(p: ProviderRateLimits): string {
  const fallback = 'Unable to fetch usage'
  if (!p.error) {
    return fallback
  }
  const delegatedCliProvider = getDelegatedCliRefreshProvider(p)
  if (delegatedCliProvider === 'grok') {
    return 'Run grok in a terminal on the computer running Orca and wait for it to start. If prompted, complete sign-in, then retry usage. You do not need to send a chat message.'
  }
  if (delegatedCliProvider === 'kimi') {
    return 'Run kimi in a terminal on the computer running Orca and wait for it to start, then retry usage.'
  }
  if (p.provider === 'cursor' && p.usageMetadata?.failureKind === 'stale-token') {
    return 'Run cursor-agent login in a terminal on the computer running Orca, then retry usage.'
  }
  if (p.provider === 'claude') {
    switch (p.usageMetadata?.failureKind) {
      case 'deferred-by-live-session':
        return 'Claude usage will refresh after the live Claude terminal rotates its credentials.'
      case 'stale-token':
        return 'Claude usage updates the next time Claude runs.'
      case 'refreshable-credentials-without-token':
      case 'delegated-refresh-required':
        return 'Claude sign-in is being refreshed. Agent sessions may still be signed in.'
      case 'missing-scope':
        return p.error
      case 'network':
        return 'Claude usage could not be refreshed because the network request failed.'
      case 'keychain-unavailable':
        return 'Claude sign-in credentials could not be read.'
      case 'missing-credentials':
        return 'The selected Claude account needs you to sign in again. Open Settings > AI Provider Accounts in Orca, or choose System default.'
      case 'server':
      case 'parse':
      case 'usage-unavailable':
      case 'cli-unavailable':
        return 'Claude usage is unavailable right now.'
      default:
        break
    }
  }
  if (isUsageRateLimitError(p)) {
    return p.error
  }
  if (p.provider === 'minimax' && p.usageMetadata?.failureKind === 'stale-token') {
    return p.usageMetadata.credentialSource === 'api-key'
      ? 'MiniMax API key expired. Replace it in Orca’s Settings.'
      : 'MiniMax session cookie expired. Replace it in Orca’s Settings.'
  }
  // The entitlement verdict names the account state; generic auth copy would bury it.
  if (p.usageMetadata?.failureKind === 'no-subscription') {
    return p.error
  }
  if (isUsageAuthError(p.error)) {
    return `${getProviderDisplayName(p.provider)} usage could not be refreshed. Agent sessions may still be signed in.`
  }
  return p.error
}
