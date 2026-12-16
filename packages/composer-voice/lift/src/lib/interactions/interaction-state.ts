// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
export type PendingInteraction = {
  requestId: string;
  error?: string;
};

export function beginInteractionHydration(
  generations: Map<string, number>,
  owner: string,
): number {
  const generation = (generations.get(owner) ?? 0) + 1;
  generations.set(owner, generation);
  return generation;
}

export function isCurrentInteractionHydration(
  generations: Map<string, number>,
  owner: string,
  generation: number,
): boolean {
  return generations.get(owner) === generation;
}

export function invalidateInteractionHydration(
  generations: Map<string, number>,
  owner: string,
): void {
  beginInteractionHydration(generations, owner);
}

export function withPendingInteractionError<T extends PendingInteraction>(
  pendingByOwner: Record<string, T>,
  owner: string,
  requestId: string,
  error: string,
): Record<string, T> {
  const pending = pendingByOwner[owner];
  if (!pending || pending.requestId !== requestId) return pendingByOwner;
  return {
    ...pendingByOwner,
    [owner]: { ...pending, error },
  };
}

export function withoutPendingInteraction<T extends PendingInteraction>(
  pendingByOwner: Record<string, T>,
  owner: string,
  requestId: string,
): Record<string, T> {
  const pending = pendingByOwner[owner];
  if (!pending || pending.requestId !== requestId) return pendingByOwner;
  const next = { ...pendingByOwner };
  delete next[owner];
  return next;
}

export function replacePendingInteraction<T extends PendingInteraction>(
  pendingByOwner: Record<string, T>,
  owner: string,
  pending: T | null,
): Record<string, T> {
  if (pending) {
    if (pendingByOwner[owner] === pending) return pendingByOwner;
    return { ...pendingByOwner, [owner]: pending };
  }
  if (!(owner in pendingByOwner)) return pendingByOwner;
  const next = { ...pendingByOwner };
  delete next[owner];
  return next;
}

export function firstPendingInteractionError(
  ...pendingMaps: Array<Record<string, PendingInteraction>>
): string | null {
  for (const pendingMap of pendingMaps) {
    for (const pending of Object.values(pendingMap)) {
      if (pending.error) return pending.error;
    }
  }
  return null;
}

/** A runtime withdrawal names Fire's parked id; native ids are process-local. */
export function withdrawnInteractionRequestId(chunk: { type: string; method?: string; payload?: unknown }): string | null {
  if (chunk.type !== 'raw' || !['control_cancel_request', 'interaction.withdrawn'].includes(chunk.method ?? '')) return null;
  const payload = chunk.payload;
  if (!payload || typeof payload !== 'object' || !('parkedRequestId' in payload)) return null;
  return typeof payload.parkedRequestId === 'string' ? payload.parkedRequestId : null;
}
