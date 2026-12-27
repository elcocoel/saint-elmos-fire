// The page's platform layer: the one place the page reads which system its browser runs on
// (tools/release/check_platform_boundary.py). Everything else asks these.

export type KeyboardPlatform = 'darwin' | 'linux' | 'win32';

/** The browser's platform name (navigator.platform), or '' outside a browser. */
export function browserPlatform(): string {
  return typeof navigator === 'undefined' ? '' : navigator.platform;
}

/** The browser's user agent, or '' outside a browser. */
export function browserAgent(): string {
  return typeof navigator === 'undefined' ? '' : navigator.userAgent ?? '';
}

/** Whose keyboard chords apply: Apple's (Mac, iPhone, iPad), Windows' or the rest's. */
export function keyboardPlatform(platform = browserPlatform()): KeyboardPlatform {
  if (/Mac|iPhone|iPad/i.test(platform)) return 'darwin';
  return /Win/i.test(platform) ? 'win32' : 'linux';
}

/** Orca's name for the computer it runs on (shared/execution-host/execution-host.ts getLocalExecutionHostLabel, Orca
 *  1.4.309): "Local Mac", "Local Windows", "Local Linux", else "This computer". The page sits on that computer or on a
 *  phone paired with it; a phone's own name is never the host's. */
export function localHostLabel(platform = browserPlatform()): string {
  if (/Mac/i.test(platform)) return 'Local Mac';
  if (/Win/i.test(platform)) return 'Local Windows';
  if (/Linux/i.test(platform) && !/Android/i.test(platform)) return 'Local Linux';
  return 'This computer';
}

/** Apple's keyboard (⌘ chords): a Mac, iPhone or iPad. ``orAgent``: when the platform name is empty, the user agent
 *  says. */
export function appleKeyboard(orAgent = false): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad/.test(orAgent ? navigator.platform || navigator.userAgent || '' : navigator.platform);
}

/** Fire's own iPhone and iPad app (apps/ios), from its web view's user agent: `FirePhone/1 FireBuild/<n>`
 *  (FireScreen.swift). `build` is the app's build number, or null for an app from before it said (build 5 or
 *  earlier); the whole answer is null outside the app (a Mac, a desktop, a browser). */
export function fireApp(agent = browserAgent()): { build: string | null } | null {
  if (!/\bFirePhone\/\d/.test(agent)) return null;
  return { build: /\bFireBuild\/(\d{1,9})\b/.exec(agent)?.[1] ?? null };
}

/** Whether this system's scroll bars stand in the page and take room (Windows, Linux), rather than float over it and
 *  hide at rest (Apple's systems, Android). False outside a browser. */
export function classicScrollbars(platform = browserPlatform(), agent = browserAgent()): boolean {
  return /Win|Linux/i.test(platform) && !/Android/i.test(agent);
}

/** Marks the page `html[data-scrollbars="classic"]` where classicScrollbars says so; stylesheets key on the mark, never
 *  on the system. Returns whether it is set. */
export function markScrollbars(root: Element | null = typeof document === 'undefined' ? null : document.documentElement,
  platform = browserPlatform(), agent = browserAgent()): boolean {
  const classic = classicScrollbars(platform, agent);
  if (classic) root?.setAttribute('data-scrollbars', 'classic');
  return classic;
}

/** The phone and tablet keep their touch sheets even in a wide window. */
export const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';
export function touchLayout(): boolean {
  return !!fireApp() || (typeof window !== 'undefined' && !!window.matchMedia?.(TOUCH_QUERY).matches);
}

/** Whether there are keys here to press, for every shortcut the page shows (shortcuts.ts): always at a computer; on touch
 *  only on an iPad whose app says a real keyboard is attached (apps/ios, Keys.swift: `html[data-real-keyboard="attached"]`). */
export function keysAtHand(): boolean {
  return !touchLayout() || (!!fireApp() && document.documentElement.getAttribute('data-real-keyboard') === 'attached');
}

/** Marks the page `html[data-keys="none"]` where there are none, now and as that changes: overlay.css then leaves out
 *  whatever is drawn with `data-key-hint`. `changed` hears of each change after the first. */
export function followKeys(changed: () => void): void {
  if (typeof document === 'undefined' || typeof window === 'undefined' || !document.documentElement?.getAttribute) return;
  let last = true;
  const mark = () => {
    const now = keysAtHand();
    if (now === last) return;
    last = now;
    if (now) document.documentElement.removeAttribute('data-keys');
    else document.documentElement.setAttribute('data-keys', 'none');
    changed();
  };
  mark();
  window.addEventListener?.('fire:real-keyboard', mark);
  window.matchMedia?.(TOUCH_QUERY)?.addEventListener?.('change', mark);
}
