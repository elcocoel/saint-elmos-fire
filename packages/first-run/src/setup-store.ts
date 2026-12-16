// fire: whether the first run is open, one small store for its three
// ways in: by itself on a fresh Fire, the rail's setup button (so it can run again on an existing
// install), and Voice settings' "Run setup again"; `?first-run` in the address opens it too.
'use client';

import { useSyncExternalStore } from 'react';

let open = false;
/** The line for the person's AI was copied on this page: the setup it runs is shown here, so the page stays (OutsideSetup.tsx). */
let copied = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function openSetup(): void {
  if (open) return;
  open = true;
  emit();
}

export function closeSetup(): void {
  if (!open) return;
  open = false;
  copied = false;
  emit();
}

export function followHere(): void {
  copied = true;
}

export function followingHere(): boolean {
  return open && copied;
}

/** The setup from outside as the engine last told it (GET /api/first-run/outside). */
export type Outside = Readonly<{
  state: 'none' | 'left' | 'going' | 'done';
  /** Done only just now. */ recent?: boolean;
  /** When the command was first run: one setup, one name. */ at?: number;
  pipeline?: string | null;
  app?: Readonly<{ id: string; name: string }>; voice?: string; addOn?: boolean;
}>;
let outside: Outside | null = null;

export function keepOutside(next: Outside | null): void {
  outside = next;
  emit();
}

export function useOutside(): Outside | null {
  return useSyncExternalStore(subscribe, () => outside, () => null);
}

export function setupOpen(): boolean {
  return open;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSetupOpen(): boolean {
  return useSyncExternalStore(subscribe, setupOpen, () => false);
}

export const ADDRESS_FLAG = 'first-run';

/** `?first-run` in the address (any value, or none). */
export function askedInAddress(search: string = typeof window === 'undefined' ? '' : window.location.search): boolean {
  return new URLSearchParams(search).has(ADDRESS_FLAG);
}

/** Take `?first-run` out of the address once it has been answered, so a reload doesn't ask again. */
export function forgetAddressFlag(): void {
  if (typeof window === 'undefined' || !askedInAddress()) return;
  const url = new URL(window.location.href);
  url.searchParams.delete(ADDRESS_FLAG);
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}
