import fire from '../../saint-elmo-contract/world/fire-shortcuts.json';
import orca from '../../saint-elmo-contract/world/orca-1.4.301/keybindings.json';
import { followKeys, keyboardPlatform, keysAtHand, type KeyboardPlatform } from './client-platform';

export type ShortcutPlatform = KeyboardPlatform;
export type TerminalShortcutPolicy = 'fire-first' | 'terminal-first';
export type ShortcutOverrides = Readonly<Record<string, readonly string[]>>;
export type ShortcutState = { platformBindings: Partial<Record<ShortcutPlatform, ShortcutOverrides>>; terminalPolicy: TerminalShortcutPolicy; revision: number };
export type ShortcutDefinition = {
  id: string; label: string; scope: string; reference?: string; indexed?: boolean;
  keys?: string[]; mac?: string[]; legacy?: string[]; legacyMac?: string[]; new?: boolean; fixed?: boolean; unavailable?: boolean;
  /** The window's command this key runs (the window as data), and its arguments; an indexed row adds `index` (1–9). */
  command?: string; args?: Record<string, unknown>;
  /** The moments the key leaves alone (keys.ts WHEN), and whether a held key runs it again. */
  when?: string[]; repeat?: boolean;
  /** Tried before the place the key was pressed in (keys.ts). */
  early?: boolean;
};

export const shortcutsEnabled = import.meta.env?.VITE_FIRE_SHORTCUTS !== 'off';
export const shortcuts: readonly ShortcutDefinition[] = fire;
export const shortcutById = new Map(shortcuts.map(row => [row.id, row]));
const references = new Map(orca.keybindings.map(row => [row.id, row.defaultBindings]));
const modifiers = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
const empty: ShortcutState = { platformBindings: {}, terminalPolicy: 'fire-first', revision: 0 };
let state = empty;
let loaded = false;
let recording = false;
const listeners = new Set<() => void>();

/** Whose chords apply on this page (client-platform.ts reads the browser). */
export function shortcutPlatform(platform?: string): ShortcutPlatform {
  return keyboardPlatform(platform);
}

const punctuation: Record<string, string> = {
  ',': 'Comma', '.': 'Period', '/': 'Slash', ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft',
  ']': 'BracketRight', '\\': 'Backslash', '`': 'Backquote', '-': 'Minus', _: 'Minus', '=': 'Equal',
  '+': 'Equal', ' ': 'Space', ')': 'Digit0',
};
const keyPattern = /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter)|Arrow(?:Up|Down|Left|Right)|Escape|Backspace|Delete|Enter|Tab|Space|Home|End|PageUp|PageDown|Insert|ContextMenu|Backquote|Backslash|BracketLeft|BracketRight|Comma|Equal|Minus|Period|Quote|Semicolon|Slash)$/;

function keyCode(key: string): string {
  if (/^[a-z]$/i.test(key)) return 'Key' + key.toUpperCase();
  if (/^[0-9]$/.test(key)) return 'Digit' + key;
  return punctuation[key] ?? (key === 'Plus' ? 'Equal' : key);
}

export function nativeShortcutChord(chord: string, platform: ShortcutPlatform): string | undefined {
  const parts = chord.split('+').map(value => value.trim());
  const key = keyCode(parts.pop() ?? '');
  if (!keyPattern.test(key) || parts.some(part => part !== 'Mod' && !(modifiers as readonly string[]).includes(part))) return undefined;
  return canonical(chord, platform);
}

function canonical(chord: string, platform: ShortcutPlatform): string {
  const parts = chord.split('+').map(value => value.trim());
  const code = keyCode(parts.pop() ?? '');
  const keys = new Set(parts.map(part => part === 'Mod' ? platform === 'darwin' ? 'Meta' : 'Ctrl' : part));
  return [...modifiers.filter(modifier => keys.has(modifier)), code].join('+');
}

const defaults = new Map(shortcuts.map(row => [row.id, Object.fromEntries(
  (['darwin', 'linux', 'win32'] as const).map(platform => {
    const declared = (platform === 'darwin' ? row.mac : undefined) ?? row.keys
      ?? (row.reference ? references.get(row.reference)?.[platform] : undefined) ?? [];
    return [platform, [...new Set(declared.map(chord => canonical(chord, platform)))]] as const;
  }),
) as Record<ShortcutPlatform, string[]>]));

export function defaultBindings(id: string, platform: ShortcutPlatform): readonly string[] {
  return defaults.get(id)?.[platform] ?? [];
}

export function effectiveBindings(id: string, platform: ShortcutPlatform, overrides = state.platformBindings[platform]): readonly string[] {
  const row = shortcutById.get(id);
  if (!row || row.unavailable) return [];
  if (!shortcutsEnabled) {
    if (row.new) return [];
    const legacy = (platform === 'darwin' ? row.legacyMac : undefined) ?? row.legacy;
    if (legacy) return legacy.map(chord => canonical(chord, platform));
  }
  return (shortcutsEnabled && !row.fixed ? overrides?.[id] : undefined) ?? defaultBindings(id, platform);
}

type ShortcutEvent = Partial<Pick<KeyboardEvent,
  'target' | 'code' | 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'isComposing' | 'defaultPrevented' | 'repeat' | 'getModifierState'>>;

export function chordFromEvent(event: ShortcutEvent): string | undefined {
  if (event.isComposing || event.getModifierState?.('AltGraph')) return;
  const reported = event.code && event.code !== 'Unidentified' ? event.code : undefined;
  const code = reported ?? keyCode(event.key ?? '');
  const shifted = event.shiftKey ?? (!reported && ['+', '_', ')'].includes(event.key ?? ''));
  if (!keyPattern.test(code)) return;
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', shifted && 'Shift', event.metaKey && 'Meta', code].filter(Boolean).join('+');
}

export function shouldCaptureShortcut(id: string, inTerminal: boolean, policy: TerminalShortcutPolicy): boolean {
  const scope = shortcutById.get(id)?.scope;
  return !inTerminal || scope === 'terminal' || (policy === 'fire-first' && (scope === 'global' || scope === 'tabs' || scope === 'agent'));
}

export function matchShortcut(id: string, event: ShortcutEvent, platform = shortcutPlatform(),
  overrides?: ShortcutOverrides): { chord: string; index?: number } | undefined {
  if (event.defaultPrevented || recording) return;
  const chord = chordFromEvent(event);
  if (!chord) return;
  const row = shortcutById.get(id);
  if (!row) return;
  const target = event.target;
  if (typeof Element !== 'undefined' && target instanceof Element) {
    const inTerminal = !!target.closest('[data-fire-terminal]');
    if (!row.fixed && !shouldCaptureShortcut(id, inTerminal, state.terminalPolicy)) return;
    if (row.scope === 'terminal' && !inTerminal && id !== 'terminal.toggleNativeChat') return;
  }
  const digit = row.indexed ? /Digit([1-9])$/.exec(chord) : null;
  const primary = digit ? chord.replace(/Digit[1-9]$/, 'Digit1') : chord;
  if (effectiveBindings(id, platform, overrides).includes(primary)) {
    return { chord, ...(digit ? { index: Number(digit[1]) - 1 } : {}) };
  }
}

export function bindingConflicts(id: string, bindings: readonly string[], platform: ShortcutPlatform, overrides: ShortcutOverrides): string[] {
  const row = shortcutById.get(id);
  if (!row) return [];
  const scopeOf = (definition: ShortcutDefinition) => definition.scope === 'agent' ? 'tabs' : definition.scope;
  const scope = scopeOf(row);
  const overlaps = (other: ShortcutDefinition) => scopeOf(other) === scope
    || ((scope === 'global' || scopeOf(other) === 'global')
      && ![scope, scopeOf(other)].some(scope => ['settings', 'comment', 'viewer', 'hud'].includes(scope)))
    || ([scope, scopeOf(other)].includes('tabs')
      && [scope, scopeOf(other)].some(scope => ['chat', 'editor', 'explorer'].includes(scope))
      && !([row.id, other.id].includes('pane.expand') && [row.id, other.id].includes('chat.steerQueue')));
  const expand = (definition: ShortcutDefinition, chords: readonly string[]) => definition.indexed
    ? chords.flatMap(chord => Array.from({ length: 9 }, (_, index) => chord.replace(/Digit1$/, 'Digit' + (index + 1))))
    : chords;
  const keys = new Set(expand(row, bindings));
  return shortcuts.filter(other => other.id !== id && overlaps(other)
    && expand(other, effectiveBindings(other.id, platform, overrides)).some(chord => keys.has(chord))).map(other => other.id);
}

const keyLabels: Record<string, string> = {
  Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Backquote: '`', Minus: '−', Equal: '=', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
};
export function shortcutKeys(chord: string, platform = shortcutPlatform()): string[] {
  const keys = chord.split('+');
  const code = keys.pop() ?? '';
  const labels: Record<string, string> = platform === 'darwin'
    ? { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' }
    : { Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: platform === 'win32' ? 'Win' : 'Super' };
  const order: readonly string[] = platform === 'darwin' ? ['Meta', 'Ctrl', 'Alt', 'Shift'] : modifiers;
  return [...order.filter(key => keys.includes(key)).map(key => labels[key]),
    platform === 'darwin' && code === 'Enter' ? '⏎' : keyLabels[code] ?? code.replace(/^(Key|Digit)/, '')];
}

/** The key held for a second way to click ("⌘ Click", "Ctrl-click"), as Orca names it (LinkActionPopover.tsx). */
export function clickKey(platform = shortcutPlatform()): string { return platform === 'darwin' ? '⌘' : 'Ctrl'; }

// What the page shows of a shortcut comes from here or carries `data-key-hint`; both are nothing where there are no keys
// (client-platform.ts, keysAtHand). The keys themselves work as they are set, there too.
/** A shortcut's keys as written on the page, or '' where there are none to press. */
export function keyHint(keys: string): string { return keysAtHand() ? keys : ''; }

export function shortcutLabel(id: string, platform = shortcutPlatform()): string {
  if (!keysAtHand()) return '';
  const first = effectiveBindings(id, platform)[0];
  return first ? shortcutKeys(first, platform).join(platform === 'darwin' ? '' : '+') : '';
}

export function ariaShortcut(id: string, platform = shortcutPlatform()): string | undefined {
  if (!keysAtHand()) return undefined;
  return effectiveBindings(id, platform).map(chord => chord
    .replace('Ctrl+', 'Control+').replace(/(Key|Digit)/g, '')).join(' ') || undefined;
}

export function getShortcutState(): ShortcutState { return state; }
export function subscribeToShortcuts(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
followKeys(() => {
  state = { ...state };
  for (const fn of listeners) fn();
});
export function setShortcutRecording(value: boolean) { recording = value; }
export function isShortcutRecording() { return recording; }

export async function loadShortcutState(force = false): Promise<void> {
  if (!shortcutsEnabled) return;
  const response = await fetch('/api/world?home=fire&kind=shortcutPreferences');
  const body = await response.json();
  const saved = body.entities?.[0]?.entity;
  if (!response.ok || !saved) throw new Error('Shortcuts didn’t load');
  receiveShortcutState(saved, force);
}

function receiveShortcutState(saved: ShortcutState, force = false) {
  if (!force && loaded && saved.revision <= state.revision) return;
  loaded = true;
  state = saved;
  for (const fn of listeners) fn();
}

export async function saveShortcut(change: { platform: ShortcutPlatform; action: string; bindings: string[] | null }
  | { terminalPolicy: TerminalShortcutPolicy }
  | { platform: ShortcutPlatform; expectedRevision: number; imported: Record<string, string[]>; confirmed: true }): Promise<void> {
  const response = await fetch('/api/commands', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'invoke', action: 'settings.shortcuts.update', arguments: change }),
  });
  const answer = await response.json();
  if (!response.ok || !answer.ok || !answer.result?.view) throw new Error('Shortcut not saved');
  receiveShortcutState(answer.result.view);
}
