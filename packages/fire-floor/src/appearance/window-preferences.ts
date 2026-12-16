import { useEffect, useState, useSyncExternalStore } from 'react';

export const statusIndicators = {
  host: 'Execution host', ssh: 'SSH', ports: 'Ports', resources: 'Resource usage',
  attention: 'Agent attention', usage: 'Usage',
};
export const awakeModes = { always: 'Always', working: 'While agents work', off: 'Off' };
export type StatusIndicator = keyof typeof statusIndicators;
export type AwakeMode = keyof typeof awakeModes;
type Preferences = {
  indicators: Record<StatusIndicator, boolean>;
  floatingEnabled: boolean;
  floatingDirectory: string;
  buttonLocation: 'floating' | 'status';
  dashboard: 'in-window' | 'pop-out';
  /** The Mac shell's menu bar icon (its own `menuBar` call); the shell keeps it too, this is what the row shows. */
  menuBar: boolean;
};
type NativePreferences = { menuBar: boolean; mode: AwakeMode; active: boolean };

const preferencesKey = 'fire.window.preferences';
const changed = 'fire:window.preferences';
let memory = '';
const fallback: Preferences = {
  indicators: { host: false, ssh: false, ports: false, resources: true, attention: false, usage: true },
  // The floating workspace is on unless the user turned it off.
  floatingEnabled: true, floatingDirectory: '', buttonLocation: 'floating', dashboard: 'in-window', menuBar: false,
};

export function normalizeWindowPreferences(raw: unknown): Preferences {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fallback;
  const row = raw as Partial<Preferences>;
  const indicators = { ...fallback.indicators };
  for (const key of Object.keys(indicators) as StatusIndicator[]) {
    if (typeof row.indicators?.[key] === 'boolean') indicators[key] = row.indicators[key];
  }
  return { indicators, floatingEnabled: row.floatingEnabled !== false,
    floatingDirectory: typeof row.floatingDirectory === 'string' && row.floatingDirectory.length <= 4096
      && row.floatingDirectory.startsWith('/') && !row.floatingDirectory.includes('\0') ? row.floatingDirectory : '',
    buttonLocation: row.buttonLocation === 'status' ? 'status' : 'floating',
    dashboard: row.dashboard === 'pop-out' ? 'pop-out' : 'in-window', menuBar: row.menuBar === true };
}
function snapshot(): string {
  try { return localStorage.getItem(preferencesKey) ?? memory; } catch { return memory; }
}
function read(raw = snapshot()) {
  try { return normalizeWindowPreferences(JSON.parse(raw)); } catch { return fallback; }
}
function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener('storage', notify);
  return () => { window.removeEventListener(changed, notify); window.removeEventListener('storage', notify); };
}
export function saveWindowPreferences(change: Partial<Preferences>) {
  memory = JSON.stringify(normalizeWindowPreferences({ ...read(), ...change }));
  try { localStorage.setItem(preferencesKey, memory); } catch { /* This window retains the change. */ }
  window.dispatchEvent(new Event(changed));
}
/** The menu bar icon through the shell's own `menuBar` call (the Mac shell), kept here so the row shows it. */
export async function setMenuBarIcon(visible: boolean) {
  if (!windowCapability('menuBar')) return false;
  await window.fireShell?.send({ type: 'menuBar', visible });
  saveWindowPreferences({ menuBar: visible });
  return true;
}
export function useWindowPreferences() {
  return read(useSyncExternalStore(subscribe, snapshot, () => ''));
}
export function windowCapability(method: string) {
  return typeof window !== 'undefined' && window.fireShell?.capabilities.includes(method) === true;
}
export async function windowCall(method: string, fields: Record<string, unknown> = {}): Promise<unknown> {
  if (!windowCapability(method)) return undefined;
  return window.fireShell?.send({ type: method, ...fields });
}
export async function confirmWindowAction<T>(action: 'terminal' | 'stop-session', fields: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/window/' + action, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...fields, confirmed: true }) });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Window action unavailable.');
  return result;
}

function nativePreferences(raw: unknown): NativePreferences | undefined {
  if (typeof raw !== 'object' || raw === null) return;
  const row = raw as Partial<NativePreferences>;
  if (typeof row.menuBar === 'boolean' && typeof row.active === 'boolean' && row.mode && Object.hasOwn(awakeModes, row.mode)) {
    return { menuBar: row.menuBar, active: row.active, mode: row.mode };
  }
}
export function useNativeWindowPreferences() {
  const [value, setValue] = useState<NativePreferences>();
  useEffect(() => {
    let live = true;
    function update(raw: unknown) {
      const row = nativePreferences(raw);
      if (row && live) setValue(row);
    }
    const event = (change: Event) => update((change as CustomEvent).detail);
    window.addEventListener('fire:window.preferences', event);
    void windowCall('window.preferences').then(update, () => {});
    return () => { live = false; window.removeEventListener('fire:window.preferences', event); };
  }, []);
  return [value, async (fields: Record<string, unknown>) => {
    await windowCall('window.preferences', { ...fields, confirmed: true });
    const saved = nativePreferences(await windowCall('window.preferences'));
    if (saved) setValue(saved);
    return saved;
  }] as const;
}
