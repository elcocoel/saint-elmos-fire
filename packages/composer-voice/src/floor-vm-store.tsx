// fire host file: the window's view model, read by selector.
//
// useFloorVM is one hook at the top of the window, and its value is a new object on every commit of its state (each
// lane frame, each voice and playback change, about ten as focus moves between panes). Passed down as a prop, every
// commit drew the whole floor: the tab strips, the rail, the panel and every pane wrapper. FloorVMHost runs the hook and
// publishes the value; its children are the same element on each of its renders, so they are not drawn again. A piece
// of the window reads only what it shows (useFloorVMSelector, a store: it draws when that changes, in a second commit
// before paint); the pane bodies read the whole value (useFloorVMValue, a context: they draw in the host's own commit,
// with no second one). The same pattern as the drafts (draft-store.ts).
'use client';

import { createContext, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useFloorVM, type FloorViewModel } from './ChatFloor';

export type FloorVMStore = Readonly<{
  get: () => FloorViewModel;
  subscribe: (listener: () => void) => () => void;
}>;

type WritableStore = FloorVMStore & { set: (vm: FloorViewModel) => void };

export function createFloorVMStore(first: FloorViewModel): WritableStore {
  let current = first;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: (vm) => {
      if (vm === current) return;
      current = vm;
      for (const listener of [...listeners]) listener();
    },
  };
}

const FloorVMContext = createContext<FloorVMStore | null>(null);
const FloorVMValueContext = createContext<FloorViewModel | null>(null);

/** Publishes a view model to the pieces under it; `children` are not drawn again when it changes. */
export function FloorVMProvider({ vm, children }: { vm: FloorViewModel; children: ReactNode }) {
  const [store] = useState(() => createFloorVMStore(vm));
  // Before paint: the pieces that read a changed value draw in the same frame.
  useLayoutEffect(() => { store.set(vm); }, [store, vm]);
  return (
    <FloorVMContext.Provider value={store}>
      <FloorVMValueContext.Provider value={vm}>{children}</FloorVMValueContext.Provider>
    </FloorVMContext.Provider>
  );
}

/** The window's view model (useFloorVM), with `adapt` applied (kept steady: give it a stable function). */
export function FloorVMHost({ adapt, children }: { adapt?: (vm: FloorViewModel) => FloorViewModel; children: ReactNode }) {
  const raw = useFloorVM();
  const vm = useMemo(() => (adapt ? adapt(raw) : raw), [adapt, raw]);
  return <FloorVMProvider vm={vm}>{children}</FloorVMProvider>;
}

function useStore(): FloorVMStore {
  const store = useContext(FloorVMContext);
  if (!store) throw new Error('useFloorVMSelector needs a FloorVMHost (or FloorVMProvider) above it');
  return store;
}

/** One part of the view model; the caller draws again only when it changes (by ===: pick a value the view model keeps,
 *  or a primitive, never a new object). */
export function useFloorVMSelector<T>(pick: (vm: FloorViewModel) => T): T {
  const store = useStore();
  const read = () => pick(store.get());
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The whole view model: draws on each of its commits, in the host's own (a pane's body, which shows the chat). */
export function useFloorVMValue(): FloorViewModel {
  const vm = useContext(FloorVMValueContext);
  if (!vm) throw new Error('useFloorVMValue needs a FloorVMHost (or FloorVMProvider) above it');
  return vm;
}
