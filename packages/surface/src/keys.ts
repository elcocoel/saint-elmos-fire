// Fire (new; the window as data): keys run commands. One listener for the whole page
// (capture, on the window, before any element) reads the key, finds the shortcut rows it presses
// (packages/saint-elmo-contract/world/fire-shortcuts.json: each row names its command, its arguments and `when` it
// applies) and runs the row's command from the window's one list, the same command a button runs and an agent calls.
// No component reads keys for these any more.
//   - Rows marked `early` are tried first (the window's own keys that always came before any place's: the panes' keys,
//     the fixed layout key, the image zoom, the composer's chords). Then from the most particular place to the window: a
//     terminal, a comment, the explorer, a file, an image viewer, Settings, the chat, then the tabs, an agent's own new tab
//     and the window. A command that has nothing to do where the key was pressed answers so, and the next row is tried, as
//     a component's handler used to leave the key to the next one.
//   - A row with no command runs nothing here: `unavailable` rows (listed for Orca's reference) and `lifted` rows, whose
//     key the lifted code (packages/composer-voice/lift, kept byte for byte) answers itself.
//   - `when` names the moments a key leaves alone (a dialog open, typing in a field, a menu…), as each component's
//     handler did; a command an agent calls is not held to them.
//   - The key's own place (its target) and number (Select 1–9) go to the command; a key the command took is not passed
//     on to anything else.
// Widgets that can be on screen more than once (terminals, files, comments, speech lines) register their commands per
// instance (useScopedCommands): the command acts on the instance that holds the key, or for an agent the one that has
// the keyboard, or the only one there is.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { dismissLayerOpen } from '@elmo/ui/dismiss';
import { matchShortcut, shortcuts, type ShortcutDefinition } from '@elmo/ui/shortcuts';
import { surfaceActions, type CallContext, type CapabilityAnswer, type SurfaceAction } from './actions';
import { action, fail, type Prop } from './command-kit';

/** The order rows are tried in: the most particular place first. */
const SCOPES = ['terminal', 'comment', 'explorer', 'editor', 'viewer', 'settings', 'chat', 'tabs', 'agent', 'global'] as const;

/** The moments a key leaves alone, by name (a row's `when`): each true while the key should run. */
export const WHEN: Record<string, (event: KeyboardEvent) => boolean> = {
  /** No open <dialog>. */
  noDialog: () => !document.querySelector('dialog[open]'),
  /** No modal (a dialog that holds the page). */
  noModal: () => !document.querySelector('[aria-modal="true"]'),
  /** Fire's connected Settings window is not open. */
  noSettings: () => !document.querySelector('.fm-connected-settings'),
  /** No menu, listbox or modal held open by a dismiss layer. */
  noOverlay: () => !(dismissLayerOpen() && document.querySelector('[role="dialog"],[role="menu"],[role="listbox"],[aria-modal="true"]')),
  /** Not typing in a field. */
  notEditing: (event) => !(event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])'),
  /** Not in a browser's page, where this key is back or forward, as in any browser. */
  notBrowser: (event) => !(event.target as Element | null)?.closest?.('.fm-browser'),
  /** Not in a menu, nor renaming a tab or a row. */
  notMenu: (event) => !(event.target as Element | null)?.closest?.('[role="menu"], [data-tab-rename-input], [data-row-rename-input]'),
};

type Row = ShortcutDefinition & { command: string; args?: Record<string, unknown>; when?: readonly string[]; repeat?: boolean; early?: boolean };

export type KeyContext = { event: KeyboardEvent; target: Element | null };

/** The rows this page answers: Fire's window, or the HUD's own. */
function rowsFor(page: 'window' | 'hud', all: readonly ShortcutDefinition[] = shortcuts): Row[] {
  const place = (row: ShortcutDefinition) => SCOPES.indexOf(row.scope as typeof SCOPES[number]);
  const order = (row: ShortcutDefinition) => ((row as Row).early ? -1 : place(row));
  return (all.filter((row) => row.command && (page === 'hud' ? row.scope === 'hud' : row.scope !== 'hud')) as Row[])
    .sort((a, b) => order(a) - order(b));
}

/** Runs a key: the first row it presses whose command takes it. True when one did (the key goes no further). */
export function runKey(event: KeyboardEvent, rows: readonly Row[], execute = surfaceActions.executeNow): boolean {
  if (event.isComposing) return false;
  for (const row of rows) {
    if (event.repeat && !row.repeat) continue;
    const pressed = matchShortcut(row.id, event);
    if (!pressed) continue;
    if (row.when?.some((name) => !WHEN[name]?.(event))) continue;
    const args = { ...row.args, ...(pressed.index !== undefined ? { index: pressed.index + 1 } : {}) };
    const answer = execute({ operation: 'invoke', action: row.command, arguments: args, origin: 'page',
      key: { event, target: typeof Element !== 'undefined' && event.target instanceof Element ? event.target : null } });
    // A command that runs on (a fetch, a wait) took the key; one that answered "not here" leaves it to the next row; one
    // that did its part and passes the key on (the composer's Enter still sends) leaves it to the page.
    if (!(answer instanceof Promise) && answer.ok && (answer.result as { passKey?: boolean } | undefined)?.passKey) return false;
    if (answer instanceof Promise || answer.ok) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return true;
    }
  }
  return false;
}

/** Mounts the page's key listener (once per page). */
export function useKeyCommands(page: 'window' | 'hud' = 'window'): void {
  useEffect(() => {
    const rows = rowsFor(page);
    const onKey = (event: KeyboardEvent) => { runKey(event, rows); };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [page]);
}

// ── commands that live in a widget shown more than once ───────────────────────────────────────────────────────────

export type ScopedRun = (args: Record<string, unknown>, context: CallContext) => CapabilityAnswer | Promise<CapabilityAnswer>;
type Instance = { root: () => Element | null; run: ScopedRun; anywhere?: boolean };
type Scoped = { instances: Set<Instance>; off: () => void };
const scoped = new Map<string, Scoped>();

/** The instances a call may be for, in the order to ask them: those holding the key (or, for an agent, the keyboard),
 *  innermost first; then those that answer anywhere; then (for an agent) the only one there is. */
function instancesFor(entry: Scoped, context: CallContext): Instance[] {
  const at = context.key ? context.key.target : (typeof document === 'undefined' ? null : document.activeElement);
  const all = [...entry.instances];
  const holding = at ? all.filter((instance) => instance.root()?.contains(at))
    .sort((a, b) => (a.root()!.contains(b.root()) ? 1 : b.root()!.contains(a.root()) ? -1 : 0)) : [];
  const anywhere = all.filter((instance) => instance.anywhere && !holding.includes(instance));
  const only = !context.key && !holding.length && !anywhere.length && all.length === 1 ? all : [];
  return [...holding, ...anywhere, ...only];
}

/** Registers one instance's commands while it is mounted; the command (one per name) picks the instance per call. */
export function registerScoped(name: string, describe: { description: string; properties?: Record<string, Prop>; required?: string[]; where: string; userOnly?: string },
  instance: Instance): () => void {
  let entry = scoped.get(name);
  if (!entry) {
    const instances = new Set<Instance>();
    const made: SurfaceAction = action(name, describe.description, describe.properties ?? {}, describe.required ?? [], (args, context) => {
      // Each in turn until one takes it (a file viewer leaves a PDF's find to the PDF viewer inside it).
      let last: CapabilityAnswer = fail('unavailable', `No ${describe.where} has the keyboard.`);
      for (const instance of instancesFor(made_entry, context)) {
        const answer = instance.run(args, context);
        if (answer instanceof Promise || answer.ok) return answer;
        last = answer;
      }
      return last;
    }, describe.userOnly ? { userOnly: describe.userOnly } : {});
    const made_entry: Scoped = { instances, off: surfaceActions.register(made) };
    entry = made_entry;
    scoped.set(name, entry);
  }
  entry.instances.add(instance);
  const mine = entry;
  return () => {
    mine.instances.delete(instance);
    if (!mine.instances.size) {
      mine.off();
      if (scoped.get(name) === mine) scoped.delete(name);
    }
  };
}

export type ScopedCommand = { description: string; properties?: Record<string, Prop>; required?: string[]; userOnly?: string; run: ScopedRun };

/** A widget's commands, for as long as it is mounted, acting on this instance when the call is for it. `root` is the
 *  widget's element; `anywhere`: this instance also answers when the key is pressed outside every instance. */
export function useScopedCommands(where: string, root: RefObject<Element | null> | (() => Element | null),
  commands: Record<string, ScopedCommand>, options: { anywhere?: boolean; enabled?: boolean } = {}): void {
  const latest = useRef(commands);
  latest.current = commands;
  const names = Object.keys(commands).join(',');
  const enabled = options.enabled !== false;
  const anywhere = !!options.anywhere;
  useLayoutEffect(() => {
    if (!enabled) return;
    const rootOf = typeof root === 'function' ? root : () => root.current;
    const offs = names.split(',').filter(Boolean).map((name) => {
      const first = latest.current[name]!;
      return registerScoped(name, { description: first.description, properties: first.properties, required: first.required, userOnly: first.userOnly, where },
        { root: rootOf, anywhere, run: (args, context) => latest.current[name]!.run(args, context) });
    });
    return () => { for (const off of offs) off(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [names, enabled, anywhere, where]);
}

/** Registers a page-wide command while mounted, its run read fresh on every call. */
export function useCommand(name: string, description: string, properties: Record<string, Prop>, required: string[],
  run: (args: Record<string, unknown>, context: CallContext) => CapabilityAnswer | Promise<CapabilityAnswer>,
  options: { userOnly?: string; enabled?: boolean } = {}): void {
  const latest = useRef(run);
  latest.current = run;
  const enabled = options.enabled !== false;
  useLayoutEffect(() => {
    if (!enabled) return;
    return surfaceActions.register(action(name, description, properties, required, (args, context) => latest.current(args, context),
      options.userOnly ? { userOnly: options.userOnly } : {}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, enabled]);
}
