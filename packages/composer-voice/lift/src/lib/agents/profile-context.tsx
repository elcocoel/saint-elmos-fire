// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { RosterDistrict } from '@/shared/districts/roster';
import { createAgentProfiles, type AgentProfilesStore } from './profile-state';
const Context = createContext<AgentProfilesStore | null>(null);
/**
 * The shared profile store for one SwitchBoard authority. Given the roster district,
 * the authored half of every profile is the district's (seeded from cards, adopted
 * from the held document, saved through its command); without one, the store reads
 * the identity route for everything, as it always did.
 */
export function AgentProfilesProvider({ roster = null, children }: { roster?: RosterDistrict | null; children: ReactNode }) {
  const [store] = useState(() => createAgentProfiles(fetch, roster));
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
/** Provide an already-built store — a test or a lab, over a real district with injected ports. */
export function ProvideAgentProfiles({ store, children }: { store: AgentProfilesStore; children: ReactNode }) {
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
/**
 * THE store: its commands, its by-call reads, and — through the door's one hook —
 * its slices: `useSlice(useAgentProfileStore(), 'profiles')`. The store is a district
 * in all but name (design §18.1), so it is read exactly as one; nothing reads the
 * whole state, and a component redraws only when the slice it named moved. Call this
 * ONCE per component and read every slice off that one store.
 *
 * Without a provider above it, a component gets a STANDALONE store: no roster
 * district, every read the route, its own fan-out. Runtime-door and lab surfaces
 * depend on that path, so it stays — and it says so once per orphaned mount, because
 * a consumer silently outside the shared cache is exactly the mis-mount that turns
 * one cache back into many (design §18.1c).
 */
export function useAgentProfileStore(): AgentProfilesStore {
  const shared = useContext(Context);
  const [local] = useState(() => {
    if (shared) return null;
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[agent-profiles] no AgentProfilesProvider above this component: it holds a standalone profile store with no roster district (a runtime-door or lab surface). Mount it under SwitchBoard to share the one cache.');
    }
    return createAgentProfiles(fetch, null, { standalone: true });
  });
  return shared ?? local!;
}
