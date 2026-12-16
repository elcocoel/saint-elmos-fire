'use client';

export type TabAudioAuthorityClaim = {
  ownerId: string;
  epoch: number;
};

export type TabAudioAuthorityMessage =
  | ({ type: 'claim' } & TabAudioAuthorityClaim)
  | ({ type: 'release' } & TabAudioAuthorityClaim);

type TabAudioAuthorityOptions = {
  id: string;
  publish: (message: TabAudioAuthorityMessage) => void;
  onOwnershipChange: (ownsAudio: boolean) => void;
};

export type TabAudioAuthority = {
  activate: () => void;
  deactivate: () => void;
  receive: (message: TabAudioAuthorityMessage) => void;
  ownsAudio: () => boolean;
};

function compareClaims(a: TabAudioAuthorityClaim, b: TabAudioAuthorityClaim): number {
  if (a.epoch !== b.epoch) return a.epoch - b.epoch;
  return a.ownerId.localeCompare(b.ownerId);
}

function sameClaim(a: TabAudioAuthorityClaim | null, b: TabAudioAuthorityClaim): boolean {
  return Boolean(a && a.epoch === b.epoch && a.ownerId === b.ownerId);
}

/**
 * Cross-window audio-owner election for a door's tabs.
 *
 * Epochs are Lamport-style: every activation advances beyond every claim this
 * tab has observed. Concurrent claims use the stable tab id as a tie-breaker,
 * so independent visible windows always converge on exactly one owner.
 */
export function createTabAudioAuthority({
  id,
  publish,
  onOwnershipChange,
}: TabAudioAuthorityOptions): TabAudioAuthority {
  let eligible = false;
  let owns = false;
  let maxEpoch = 0;
  let current: TabAudioAuthorityClaim | null = null;

  const setOwns = (next: boolean) => {
    if (owns === next) return;
    owns = next;
    onOwnershipChange(next);
  };

  const activate = () => {
    eligible = true;
    const claim = { ownerId: id, epoch: maxEpoch + 1 };
    maxEpoch = claim.epoch;
    current = claim;
    setOwns(true);
    publish({ type: 'claim', ...claim });
  };

  const deactivate = () => {
    eligible = false;
    const released = current;
    const wasOwner = owns && released?.ownerId === id;
    setOwns(false);
    if (wasOwner && released) publish({ type: 'release', ...released });
  };

  const receive = (message: TabAudioAuthorityMessage) => {
    maxEpoch = Math.max(maxEpoch, message.epoch);

    if (message.type === 'release') {
      if (!sameClaim(current, message)) return;
      current = null;
      setOwns(false);
      if (eligible) activate();
      return;
    }

    if (!current || compareClaims(message, current) > 0) {
      current = { ownerId: message.ownerId, epoch: message.epoch };
      setOwns(eligible && message.ownerId === id);
      return;
    }

    // Two windows can activate in the same tick. Re-publish the winning claim
    // when a lower concurrent claim arrives so every peer converges even when
    // BroadcastChannel delivery order differs between them.
    if (compareClaims(message, current) < 0 && owns && current.ownerId === id) {
      publish({ type: 'claim', ...current });
    }
  };

  return {
    activate,
    deactivate,
    receive,
    ownsAudio: () => owns,
  };
}
