// Fire shim at the boundary of: orca src/renderer/src/store/index.ts
// Mode: shim
// Modifications: useAppStore is declared, never run. Orca's window store composes 51 slices over the whole renderer; the
// carried lineage projection (lineage-row-projection.ts) imports it only for its React hook useLineageRowProjection,
// which reads the card properties from the window. Fire calls the pure builder (buildLineageRowProjection) with the
// card properties from Orca's UI read, and never the hook.
/* eslint-disable @typescript-eslint/no-explicit-any */
export function useAppStore<T>(_select: (state: { [member: string]: any }) => T): T {
  throw new Error("Orca's window store is not in Fire: call buildLineageRowProjection, not its hook")
}
