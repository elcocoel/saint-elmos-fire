'use client';

/**
 * Selection authority — generic priority leases over ONE owned slot.
 *
 * Exactly one selected conversation owns capture routing and audible playback
 * (the operator's ownership invariant). This module holds that selection as
 * two tiers of owner-tokened claims: a standing `base` claim and an optional
 * `override` claim that takes precedence while it exists and hands ownership
 * straight back when released. The tiers are PRIORITY ONLY — this module knows
 * nothing about what kind of conversation holds either tier, and must never
 * learn: plurality, surfaces, and product topology live entirely above it.
 *
 * Owner-tokened like the mic route authority: a stale release can only ever
 * release itself, never a successor that replaced it.
 */

export type SelectionTier = 'base' | 'override';

/** What a selected conversation must offer the runtime: the ability to begin
 *  and end receiving the one capture route. Mechanics live in the source; the
 *  DECISION to attach or detach lives with the runtime alone. */
export type VoiceSource = Readonly<{
  attach: () => void;
  detach: () => void;
}>;

export type SelectionLease = Readonly<{ id: number; tier: SelectionTier }>;

export type SelectionOwner = Readonly<{ key: string; source: VoiceSource }>;

export type SelectionAuthority = Readonly<{
  claim: (tier: SelectionTier, key: string, source: VoiceSource) => SelectionLease;
  release: (lease: SelectionLease) => boolean;
  owner: () => SelectionOwner | null;
  ownerKey: () => string | null;
}>;

export function createSelectionAuthority(
  onOwnerChange: (next: SelectionOwner | null, prev: SelectionOwner | null) => void,
): SelectionAuthority {
  let nextLeaseId = 0;
  const holders = new Map<SelectionTier, { lease: SelectionLease; owner: SelectionOwner }>();

  function resolveOwner(): SelectionOwner | null {
    return holders.get('override')?.owner ?? holders.get('base')?.owner ?? null;
  }

  let currentOwner: SelectionOwner | null = null;
  function settle(): void {
    const next = resolveOwner();
    if (next === currentOwner) return;
    // Same key re-claimed with a fresh source is still a transfer: the old
    // source must stop receiving before the new one starts.
    const prev = currentOwner;
    currentOwner = next;
    onOwnerChange(next, prev);
  }

  return {
    claim(tier, key, source) {
      const lease = Object.freeze({ id: ++nextLeaseId, tier });
      holders.set(tier, { lease, owner: Object.freeze({ key, source }) });
      settle();
      return lease;
    },
    release(lease) {
      const held = holders.get(lease.tier);
      if (held?.lease !== lease) return false;
      holders.delete(lease.tier);
      settle();
      return true;
    },
    owner: () => currentOwner,
    ownerKey: () => currentOwner?.key ?? null,
  };
}
