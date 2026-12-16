// fire host file: the composer drafts, outside the window's view model.
//
// The drafts were a useState in the window's one view model (useSwitchBoardVM's `draftsBySession`), so each keystroke
// re-rendered the whole window: every chat row, the rail, the tabs, the panes (970
// renders per key with 54 chats). Orca keeps such state in small stores its components read through
// `useSyncExternalStore` selectors; this is that store for the drafts. The view model owns one per window and writes
// it (`setSelectedDraft`, the attachment moves); only what reads a draft subscribes (the composer, its slash menu and
// mention picker, the chips, the reload keeper), each to the slice it shows.
import { useMemo, useSyncExternalStore } from 'react';

export type DraftStore<D> = {
  /** A scope's draft, or the empty one. */
  selected: (scope: string) => D;
  /** Change the drafts; listeners hear of it only when the record changed. */
  update: (change: (drafts: Readonly<Record<string, D>>) => Readonly<Record<string, D>>) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createDraftStore<D>(empty: D, initial: Readonly<Record<string, D>> = {}): DraftStore<D> {
  let drafts = initial;
  const listeners = new Set<() => void>();
  return {
    selected: (scope) => drafts[scope] ?? empty,
    update: (change) => {
      const next = change(drafts);
      if (next === drafts) return;
      drafts = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** What a view model hands its readers: the store and the scope its selected chat's draft is kept under. */
export type DraftSource<D> = { drafts: DraftStore<D>; draftScope: string };

const whole = <D,>(draft: D) => draft;

/** The selected chat's draft, or the slice of it `pick` returns; re-renders only when that slice changes (it must be
 *  a value or a part of the draft, never a new object). */
export function useSelectedDraft<D>(source: DraftSource<D>): D;
export function useSelectedDraft<D, T>(source: DraftSource<D>, pick: (draft: D) => T): T;
export function useSelectedDraft<D, T>(source: DraftSource<D>, pick: (draft: D) => T = whole as (draft: D) => T): T {
  const { drafts, draftScope } = source;
  const read = () => pick(drafts.selected(draftScope));
  return useSyncExternalStore(drafts.subscribe, read, read);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the store is invariant in its draft; any keeps V's own
type AnyDraftSource = DraftSource<any>;
type DraftOf<V> = V extends DraftSource<infer D> ? D : never;

/** The view model with its selected draft, for the composer that shows it (the lifted composer reads `selectedDraft`). */
export function useWithSelectedDraft<V extends AnyDraftSource>(vm: V): V & { selectedDraft: DraftOf<V> } {
  const selectedDraft = useSelectedDraft(vm) as DraftOf<V>;
  return useMemo(() => ({ ...vm, selectedDraft }), [vm, selectedDraft]);
}
