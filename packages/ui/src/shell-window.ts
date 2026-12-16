// Which of Fire's windows this page is in. The app frames (apps/mac FireWindows.swift, apps/desktop windows.cjs) can
// open more than one window on the same engine page; each window has a key, "main" for the first one and a UUID for
// every window New Window opens, and a number (the main window is 1, the others 2, 3… as their title says). The
// frame gives both to the page as `fireShell.window`, and keeps a window's key across launches when it reopens it.
// The frame's window messages, for the work that builds on this: `window.open` (answers {key, number}),
// `window.focus {key}`, `window.close {key}` (a window New Window opened), `window.list`, and the `fire:windows`
// event with every window when one opens or closes.

export type ShellWindow = Readonly<{
  /** "main", a window New Window opened (its UUID), or "hud" for the HUD. */
  key: string;
  /** 1 for the main window, 2 and up for the others, 0 for the HUD. */
  number: number;
  /** True in the main window, and in any page the frame doesn't name (a browser, the phone, an older app). */
  main: boolean;
}>;

export const MAIN_WINDOW: ShellWindow = Object.freeze({ key: 'main', number: 1, main: true });

/** This page's window, from the frame's bridge; the main window wherever the frame doesn't say. */
export function shellWindow(
  shell: unknown = typeof window === 'undefined' ? undefined : (window as { fireShell?: unknown }).fireShell,
): ShellWindow {
  const named = (shell as { window?: { key?: unknown; number?: unknown } } | null | undefined)?.window;
  const key = named?.key, number = named?.number;
  if (typeof key !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(key)) return MAIN_WINDOW;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 0) return MAIN_WINDOW;
  if (key === MAIN_WINDOW.key) return MAIN_WINDOW;
  return Object.freeze({ key, number, main: false });
}
