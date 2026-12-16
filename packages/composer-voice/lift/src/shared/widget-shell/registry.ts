// The widget registry — `id -> descriptor`. Registering a descriptor makes a
// widget placeable with zero shell edits (ADR-0039 §3). A registry is a VALUE,
// not a hidden global: a door builds one from the descriptors it knows, and
// tests build throwaway ones. Neutral core — no React.

import type { WidgetDescriptor } from "./descriptor";

export type WidgetRegistry = ReadonlyMap<string, WidgetDescriptor>;

/**
 * Build a registry from descriptors. Duplicate ids are a build-time error, not a
 * silent last-wins — a collision means two widgets claim the same identity
 * (Doctrine 2: nothing silent).
 */
export function createWidgetRegistry(
  descriptors: readonly WidgetDescriptor[],
): WidgetRegistry {
  const map = new Map<string, WidgetDescriptor>();
  for (const descriptor of descriptors) {
    if (map.has(descriptor.id)) {
      throw new Error(
        `widget-shell: duplicate widget id "${descriptor.id}" in registry`,
      );
    }
    map.set(descriptor.id, descriptor);
  }
  return map;
}
