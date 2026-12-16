import { useSyncExternalStore } from 'react';

/** A terminal's bell (BEL) in this window (TerminalEmulator), for the window's notifications to ring as their settings
 *  say (Notifications: Terminal bell). */
export const TERMINAL_BELL_EVENT = 'fire:terminal-bell';
export type TerminalBell = { home: string; handle: string; workspace?: string; title: string };

type Attention = { home: string; workspace: string; host?: string; kind: 'terminalBell' | 'finished'; hidden: boolean };
const marks = new Map<string, Attention>();
const listeners = new Set<() => void>();
const key = (home: string, workspace: string) => JSON.stringify([home, workspace]);

function notify() {
  for (const listener of listeners) listener();
}

export function markTerminalAttention(notice: Attention) {
  const id = key(notice.home, notice.workspace);
  marks.delete(id);
  marks.set(id, notice);
  if (marks.size > 128) marks.delete(marks.keys().next().value!);
  notify();
}

export function clearTerminalAttention(home: string, workspace: string) {
  if (marks.delete(key(home, workspace))) notify();
}

export function filterTerminalAttention(keep: (notice: Attention) => boolean) {
  let changed = false;
  for (const [id, notice] of marks) {
    if (!keep(notice)) changed = marks.delete(id) || changed;
  }
  if (changed) notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTerminalAttention(home: string, workspace?: string) {
  return useSyncExternalStore(subscribe, () => !!workspace && marks.has(key(home, workspace)), () => false);
}
