// Fire shim at the boundary of: orca src/renderer/src/lib/browser/navigation/http-link-routing.ts
// Mode: shim
// Modifications: the source-owner type the carried link code names, and canHttpLinkOpenInSourceGroup answering false (Fire has no Orca browser); Orca's link routing (its browser store) is not carried.
export type HttpLinkSourceOwner =
  | { kind: 'local' }
  | { kind: 'runtime'; runtimeEnvironmentId: string; executionHostId?: string }
  | { kind: 'ssh'; connectionId: string }
  | { kind: 'unknown' }

/** Orca's answer reads its tab groups and browser store. Fire has no Orca browser to open a link's new tab in, so no
 *  source can: the "Open in new tab" row Orca adds beside its own browser never appears. */
export function canHttpLinkOpenInSourceGroup(
  _workspaceId: string,
  _sourceTabId?: string | null,
  _url?: string,
  _sourceOwner?: HttpLinkSourceOwner
): boolean {
  return false
}
