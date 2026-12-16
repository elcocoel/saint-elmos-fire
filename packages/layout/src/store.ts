// fire: which layout a door shows, and keeping it safe.
//   - Shipped layouts are in this package (layouts/<name>.json), bundled: Fire's `fire` draws on the first frame, with no
//     request. They are read-only: an agent clones one (layout.clone) and edits the copy.
//   - Personal layouts are files in the Fire folder, <FIRE_DIR>/layouts/<name>.json, kept by the engine
//     (engine/fire_engine/layout_routes.py); the engine only keeps bytes, this page checks them (schema.ts).
//   - A personal layout on screen follows file changes from the engine, so an edit shows by itself (Herdr: "Edits apply at once"). A broken file never draws: the last
//     good version stays on screen, the person is told why in one line, layout.read says why, and the engine writes the
//     reason to <name>.error beside the file (Herdr's habit; gone once the file is good again).
//   - The fixed key back, Herdr's chord ctrl-alt-shift-escape, always shows the door's own layout
//     again; nothing can rebind it. The personal file is kept.
//   - The shown name and the last good copy of a personal layout are kept in this browser (a convenience: a reload draws
//     it at once, before the engine answers; the file stays the truth).
//   - The person's arrangement (arrange.ts: sizes a sash or an agent set, blocks closed, moved or put in a stack) is kept
//     per door and layout in this browser, apart from the file, as the panel's width is; `layout` is the file with it
//     on, `file` the file alone. Reset (layout.reset) drops it; the fixed key drops the door's own layout's too.
//   - Wireframe mode, where the door turns it on (free-actions.ts): every block a flat box. Saving writes
//     the arrangement as a layout file of the person's own (the shown one's file, or <name>-mine for a shipped one) and
//     shows it, its edits folded in; exporting writes it to another file and shows nothing new.
import { watchView } from '@elmo/ui/view-changes';
import { surfaceActions } from '@elmo/surface/actions';
import { action, ok } from '@elmo/surface/command-kit';
import fireFile from '../layouts/fire.json';
import { addEdits, applyEdit, applyEdits, checkEdits, type Edit } from './arrange';
import { setPageArranger, type Arranger, type EditAnswer } from './arranger';
import { checkLayout, LAYOUT_NAME, parseLayout, reasonLine, type Layout } from './schema';

/** Herdr's escape chord (src/keys.rs:25): back to the door's own layout. */
export const BACK_KEY = 'ctrl-alt-shift-escape';
export const BACK_KEY_WORDS = 'Control-Option-Shift-Escape (Ctrl+Alt+Shift+Esc)';

/** The shipped layouts' files, as they are on disk: Fire's here, and each door's own (registerShippedLayout). */
const shippedFiles: Record<string, unknown> = { fire: fireFile };
export const SHIPPED_FILES: Readonly<Record<string, unknown>> = shippedFiles;

/** A door ships a layout of its own (its file, bundled with its page), read-only as Fire's: an agent clones it to change
 *  it, and it can be the door's home (layoutStore's `home`), which the escape key brings back. Its blocks are registered
 *  first (schema.ts registerBlocks). A shipped name is never replaced. */
export function registerShippedLayout(name: string, file: unknown): void {
  if (!LAYOUT_NAME.test(name)) throw new Error(`A layout's name is lower case letters, digits and dashes: not “${name}”.`);
  if (Object.prototype.hasOwnProperty.call(shippedFiles, name) && shippedFiles[name] !== file) throw new Error(`“${name}” is already a shipped layout.`);
  const checked = checkLayout(file);
  if (!checked.ok) throw new Error(`The shipped layout ${name} is broken: ${reasonLine(checked)}`);
  shippedFiles[name] = file;
}

/** A shipped layout, checked (it always passes: a unit test holds every shipped file to the schema). */
export function shippedLayout(name: string): Layout | null {
  const file = SHIPPED_FILES[name];
  if (!file) return null;
  const checked = checkLayout(file);
  if (!checked.ok) throw new Error(`The shipped layout ${name} is broken: ${reasonLine(checked)}`);
  return checked.layout;
}

/** A short, stable version of a shipped file (FNV-1a over its JSON), recorded in a clone's cloned_from. */
export function shippedVersion(name: string): string {
  const text = JSON.stringify(SHIPPED_FILES[name] ?? null);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `shipped-${hash.toString(16).padStart(8, '0')}`;
}

export type Shown = {
  readonly name: string;
  /** What is drawn: the file with the person's arrangement on it. */
  readonly layout: Layout;
  /** The file's own layout (the shipped one, or the personal file as last read good). */
  readonly file: Layout;
  /** The person's arrangement of it (arrange.ts), oldest first; empty: as the file says. */
  readonly edits: readonly Edit[];
  /** Arrange mode is on. */
  readonly arranging: boolean;
  /** Wireframe mode is on (every block a flat box with its name and its one line). */
  readonly wireframe: boolean;
  readonly source: 'shipped' | 'personal';
  /** A personal file's version as last read good (the engine's content hash). */
  readonly version: string | null;
  /** Why the file on disk can't be drawn now (the screen keeps the last good `layout`), or null. */
  readonly error: string | null;
};

/** What `undo` needs to put the frame back: the layout shown before, its arrangement then, and copies a clone made
 *  (removed if unchanged). */
export type FrameSnap = {
  readonly shown: string;
  readonly edits?: readonly Edit[];
  readonly made?: readonly { readonly name: string; readonly version: string }[];
};

/** The shown layout as the file says (the store's own record; `Shown` adds the arrangement). */
type Base = Omit<Shown, 'file' | 'edits' | 'arranging' | 'wireframe'>;

export type Answer<T = Record<string, never>> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly code: string; readonly reason: string };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem?(key: string): void };
type FileAnswer = { name: string; text: string; version: string; file: string };
export type Listed = { name: string; file: string; version: string; error?: string | null };

export type StoreOptions = {
  door: string;
  /** The door's own layout: what the fixed key brings back. */
  home: string;
  /** The door's name in a sentence ("Fire"). */
  label: string;
  fetch?: Fetch;
  storage?: Storage | null;
};

const kept = (door: string) => `fire:layout:${door}`;
const arrangedKey = (door: string, name: string) => `fire:layout-arranged:${door}:${name}`;

export function createLayoutStore(options: StoreOptions) {
  const { door, home, label } = options;
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const storage = options.storage === undefined ? safeStorage() : options.storage;
  const homeLayout = shippedLayout(home);
  if (!homeLayout) throw new Error(`No shipped layout called ${home}.`);

  const listeners = new Set<() => void>();
  const noticeListeners = new Set<(text: string) => void>();
  /** Personal layouts read good in this page: a switch back to one draws at once (undo). */
  const good = new Map<string, { layout: Layout; version: string }>();
  let badVersion: string | null = null;
  let shown: Base = { name: home, layout: homeLayout, source: 'shipped', version: null, error: null };
  /** The person's arrangement per layout name, read from this browser once. */
  const arrangements = new Map<string, Edit[]>();
  let arranging = false;
  let wireframe = false;
  let view: Shown | null = null;

  // The kept choice, drawn at once; the engine's file replaces it on the first refresh.
  try {
    const raw = storage?.getItem(kept(door));
    const saved = raw ? (JSON.parse(raw) as { name?: unknown; layout?: unknown; version?: unknown }) : null;
    if (saved && typeof saved.name === 'string' && saved.name !== home) {
      const shipped = shippedLayout(saved.name);
      if (shipped) shown = { name: saved.name, layout: shipped, source: 'shipped', version: null, error: null };
      else if (LAYOUT_NAME.test(saved.name)) {
        const checked = checkLayout(saved.layout);
        if (checked.ok) {
          const version = typeof saved.version === 'string' ? saved.version : '';
          shown = { name: saved.name, layout: checked.layout, source: 'personal', version, error: null };
          good.set(saved.name, { layout: checked.layout, version });
        }
      }
    }
  } catch {
    // a browser that keeps nothing starts on the door's own layout
  }

  const emit = () => { view = null; for (const listener of listeners) listener(); };
  const notify = (text: string) => { for (const listener of noticeListeners) listener(text); };

  // ── the person's arrangement ──
  function editsOf(name: string): Edit[] {
    let edits = arrangements.get(name);
    if (!edits) {
      try {
        const raw = storage?.getItem(arrangedKey(door, name));
        edits = raw ? checkEdits(JSON.parse(raw)) : [];
      } catch {
        edits = [];
      }
      arrangements.set(name, edits);
    }
    return edits;
  }
  function keepEdits(name: string, edits: Edit[]) {
    arrangements.set(name, edits);
    try {
      if (!edits.length) storage?.removeItem?.(arrangedKey(door, name));
      else storage?.setItem(arrangedKey(door, name), JSON.stringify(edits));
    } catch {
      // kept only while the page lives
    }
  }
  /** What is drawn now: memoised, so the same object comes back until something changes (useSyncExternalStore). */
  /** The last arranged layout, kept while neither the file nor the edits change (arrange mode leaves it the same). */
  let drawn: { base: Layout; edits: Edit[]; layout: Layout; kept: Edit[] } | null = null;
  function current(): Shown {
    if (view) return view;
    const edits = editsOf(shown.name);
    if (!drawn || drawn.base !== shown.layout || drawn.edits !== edits) {
      const { layout, kept: still } = applyEdits(shown.layout, edits);
      drawn = { base: shown.layout, edits, layout, kept: still };
    }
    view = { ...shown, layout: drawn.layout, file: shown.layout, edits: drawn.kept, arranging, wireframe };
    return view;
  }
  function editShown(more: readonly Edit[]): EditAnswer {
    const now = current();
    let layout = now.layout;
    for (const edit of more) {
      const applied = applyEdit(layout, edit, now.file);
      if (!applied.ok) return { ok: false, code: applied.code, reason: applied.reason };
      layout = applied.layout;
    }
    if (JSON.stringify(layout) === JSON.stringify(now.layout)) return { ok: true, changed: false };
    keepEdits(shown.name, applyEdits(now.file, addEdits(now.edits, more)).kept);
    emit();
    return { ok: true, changed: true };
  }
  function setEdits(edits: readonly Edit[]) {
    keepEdits(shown.name, [...edits]);
    emit();
  }
  function resetArrangement(): boolean {
    if (!current().edits.length) return false;
    keepEdits(shown.name, []);
    emit();
    return true;
  }
  function setArranging(on: boolean) {
    if (arranging === on) return;
    arranging = on;
    if (!on) wireframe = false;
    emit();
  }
  /** Wireframe mode: arrange mode with every block a flat box. Off leaves arrange mode as it was before. */
  function setWireframe(on: boolean) {
    if (wireframe === on) return;
    wireframe = on;
    emit();
  }

  function set(next: Base) {
    shown = next;
    try {
      storage?.setItem(kept(door), JSON.stringify(next.source === 'personal' ? { name: next.name, layout: next.layout, version: next.version } : { name: next.name }));
    } catch {
      // kept only while the page lives
    }
    emit();
  }

  // ── the engine's files ──
  const path = (name: string) => `/api/layouts/${encodeURIComponent(name)}`;
  async function readFile(name: string): Promise<FileAnswer | null> {
    const response = await doFetch(path(name));
    if (response.status === 404) return null;
    const body = (await response.json().catch(() => ({}))) as Partial<FileAnswer> & { error?: string };
    if (!response.ok || typeof body.text !== 'string') throw new Error(body.error || `The engine answered ${response.status}.`);
    return { name, text: body.text, version: String(body.version ?? ''), file: String(body.file ?? '') };
  }
  async function reportError(name: string, reason: string | null) {
    try {
      await doFetch(`${path(name)}/error`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) });
    } catch {
      // the reason is still on screen and in layout.read
    }
  }
  async function list(): Promise<{ folder: string; layouts: Listed[] }> {
    try {
      const response = await doFetch('/api/layouts');
      if (!response.ok) return { folder: '', layouts: [] };
      const body = (await response.json().catch(() => ({}))) as { folder?: string; layouts?: Listed[] };
      return { folder: String(body.folder ?? ''), layouts: Array.isArray(body.layouts) ? body.layouts : [] };
    } catch {
      return { folder: '', layouts: [] };
    }
  }

  function showShipped(name: string, layout: Layout) {
    badVersion = null;
    set({ name, layout, source: 'shipped', version: null, error: null });
  }
  function showPersonal(name: string, layout: Layout, version: string) {
    const wasBad = shown.name === name && shown.error !== null;
    good.set(name, { layout, version });
    badVersion = null;
    set({ name, layout, source: 'personal', version, error: null });
    if (wasBad) void reportError(name, null);
  }

  /** Read the shown personal file again; draw it if it changed and is good, else keep the last good and say why. */
  async function refresh(): Promise<void> {
    const now = shown;
    if (now.source !== 'personal') return;
    let file: FileAnswer | null;
    try {
      file = await readFile(now.name);
    } catch {
      return; // the engine is away: keep what's on screen
    }
    if (shown !== now) return; // something else changed it meanwhile
    if (!file) {
      showShipped(home, homeLayout!);
      notify(`Your layout “${now.name}” is gone, so ${label} shows its own again.`);
      return;
    }
    if (file.version === now.version && !now.error) return;
    if (file.version === badVersion) return;
    const checked = parseLayout(file.text);
    if (checked.ok) {
      showPersonal(now.name, checked.layout, file.version);
      return;
    }
    badVersion = file.version;
    const reason = reasonLine(checked);
    set({ ...now, error: reason });
    void reportError(now.name, reason);
    notify(`Your layout “${now.name}” has a problem, so ${label} kept the last good one: ${reason}`);
  }

  /** Show a layout by name: a shipped one, or a personal file read now and checked. A broken file is refused. */
  async function switchTo(name: string): Promise<Answer<{ changed: boolean; file?: string }>> {
    const shipped = shippedLayout(name);
    if (shipped) {
      const changed = shown.name !== name || shown.error !== null;
      if (changed) showShipped(name, shipped);
      return { ok: true, changed };
    }
    if (!LAYOUT_NAME.test(name)) return { ok: false, code: 'layout_unavailable', reason: `No layout is called “${name}”.` };
    let file: FileAnswer | null;
    try {
      file = await readFile(name);
    } catch (error) {
      return { ok: false, code: 'layout_unavailable', reason: `The layouts can't be read now: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!file) return { ok: false, code: 'layout_unavailable', reason: `No layout is called “${name}”.` };
    const checked = parseLayout(file.text);
    if (!checked.ok) {
      const reason = reasonLine(checked);
      void reportError(name, reason);
      if (shown.name === name) {
        badVersion = file.version;
        set({ ...shown, error: reason });
      }
      return { ok: false, code: 'layout_broken', reason };
    }
    const changed = shown.name !== name || shown.version !== file.version || shown.error !== null;
    if (changed) showPersonal(name, checked.layout, file.version);
    return { ok: true, changed, file: file.file };
  }

  /** Copy a layout to a new personal file (Herdr's layout.clone: default <name>-copy, an existing name refused) and show it. */
  async function clone(name: string, as?: string): Promise<Answer<{ name: string; file: string; version: string }>> {
    const target = as ?? `${name}-copy`;
    if (!LAYOUT_NAME.test(target)) return { ok: false, code: 'invalid_arguments', reason: 'as is lower case letters, digits and dashes (at most 48), e.g. "panel-right".' };
    if (SHIPPED_FILES[target]) return { ok: false, code: 'layout_shipped', reason: `“${target}” is a shipped layout's name; pick another.` };
    let source: Record<string, unknown>;
    let version: string;
    const shipped = SHIPPED_FILES[name];
    if (shipped) {
      source = shipped as Record<string, unknown>;
      version = shippedVersion(name);
    } else {
      let file: FileAnswer | null = null;
      try {
        file = LAYOUT_NAME.test(name) ? await readFile(name) : null;
      } catch (error) {
        return { ok: false, code: 'layout_unavailable', reason: `The layouts can't be read now: ${error instanceof Error ? error.message : String(error)}` };
      }
      if (!file) return { ok: false, code: 'layout_unavailable', reason: `No layout is called “${name}”.` };
      const checked = parseLayout(file.text);
      if (!checked.ok) return { ok: false, code: 'layout_broken', reason: `${name} can't be copied until it is fixed: ${reasonLine(checked)}` };
      source = JSON.parse(file.text) as Record<string, unknown>;
      version = file.version;
    }
    const { id, type, title, cloned_from: _was, ...rest } = source;
    const body = { id, type, ...(title === undefined ? {} : { title }), cloned_from: { name, version }, ...rest };
    const checked = checkLayout(body);
    if (!checked.ok) return { ok: false, code: 'layout_broken', reason: reasonLine(checked) };
    let answer: { ok?: boolean; error?: string; file?: string; version?: string; exists?: boolean };
    let status: number;
    try {
      const response = await doFetch(`${path(target)}?create=1`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body, null, 2) });
      status = response.status;
      answer = (await response.json().catch(() => ({}))) as typeof answer;
    } catch (error) {
      return { ok: false, code: 'layout_not_saved', reason: `The copy wasn't saved: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (status === 409) return { ok: false, code: 'layout_exists', reason: `There is already a layout called “${target}”; pick another name with "as".` };
    if (status >= 400 || answer.ok === false) return { ok: false, code: 'layout_not_saved', reason: answer.error || `The engine answered ${status}.` };
    const made = String(answer.version ?? '');
    showPersonal(target, checked.layout, made);
    return { ok: true, name: target, file: String(answer.file ?? ''), version: made };
  }

  /** The arranged layout as a file of its own: the shown one with the person's edits folded in, the same shape as a
   *  shipped file, with where it came from. */
  function arrangedFile(): Record<string, unknown> {
    const now = current();
    const { cloned_from: was, ...layout } = JSON.parse(JSON.stringify(now.layout)) as Record<string, unknown>;
    const from = now.source === 'shipped' ? { name: now.name, version: shippedVersion(now.name) } : (was ?? undefined);
    return { ...layout, ...(from ? { cloned_from: from } : {}) };
  }
  async function writeFile(name: string, body: Record<string, unknown>): Promise<Answer<{ file: string; version: string }>> {
    if (!LAYOUT_NAME.test(name)) return { ok: false, code: 'invalid_arguments', reason: 'A layout\'s name is lower case letters, digits and dashes (at most 48).' };
    if (SHIPPED_FILES[name]) return { ok: false, code: 'layout_shipped', reason: `“${name}” is a shipped layout's name; pick another.` };
    const checked = checkLayout(body);
    if (!checked.ok) return { ok: false, code: 'layout_broken', reason: reasonLine(checked) };
    let answer: { ok?: boolean; error?: string; file?: string; version?: string };
    let status: number;
    try {
      const response = await doFetch(path(name), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body, null, 2) });
      status = response.status;
      answer = (await response.json().catch(() => ({}))) as typeof answer;
    } catch (error) {
      return { ok: false, code: 'layout_not_saved', reason: `It wasn't saved: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (status >= 400 || answer.ok === false) return { ok: false, code: 'layout_not_saved', reason: answer.error || `The engine answered ${status}.` };
    return { ok: true, file: String(answer.file ?? ''), version: String(answer.version ?? '') };
  }
  /** Where saving writes: the shown layout's own file, or <name>-mine for a shipped one. */
  const saveName = () => (shown.source === 'personal' ? shown.name : `${shown.name}-mine`.slice(0, 48));

  /** Save the arrangement as layout data: the shown file with its edits folded in, written to the person's own file
   *  (saveName) and shown, with no edits left over. */
  async function saveArranged(as?: string): Promise<Answer<{ name: string; file: string; version: string; was: FrameSnap }>> {
    const was = { shown: shown.name, edits: current().edits };
    const name = as ?? saveName();
    const body = arrangedFile();
    const written = await writeFile(name, body);
    if (!written.ok) return written;
    const checked = checkLayout(body);
    keepEdits(name, []);
    if (checked.ok) showPersonal(name, checked.layout, written.version);
    notify(`Saved as “${name}”.`);
    return { ok: true, name, file: written.file, version: written.version, was };
  }

  /** Export the arrangement to a file (default <door>-export), as saving writes it; nothing on screen changes. */
  async function exportArranged(as?: string): Promise<Answer<{ name: string; file: string; layout: Record<string, unknown> }>> {
    const name = as ?? `${door}-export`;
    const body = arrangedFile();
    const written = await writeFile(name, body);
    if (!written.ok) return written;
    notify(`Exported to ${written.file || name}.`);
    return { ok: true, name, file: written.file, layout: body };
  }

  /** undo: the layout shown before comes back (at once when this page has drawn it) with its arrangement then, and an
   *  unchanged copy goes. */
  function restore(frame: FrameSnap) {
    if (frame.edits) {
      keepEdits(frame.shown, [...frame.edits]);
      if (frame.shown === shown.name) emit();
    }
    if (frame.shown !== shown.name || shown.error) {
      const shipped = shippedLayout(frame.shown);
      const cached = good.get(frame.shown);
      if (shipped) showShipped(frame.shown, shipped);
      else if (cached) showPersonal(frame.shown, cached.layout, cached.version);
      else void switchTo(frame.shown);
    }
    for (const made of frame.made ?? []) {
      if (made.name === shown.name) continue;
      good.delete(made.name);
      // The engine removes it only if it is still the copy that was made; an edited file stays.
      void doFetch(`${path(made.name)}?version=${encodeURIComponent(made.version)}`, { method: 'DELETE' }).catch(() => undefined);
    }
  }

  /** The fixed key: the door's own layout, whatever is on screen. */
  function backHome() {
    const was = shown;
    const arranged = editsOf(home).length > 0;
    if (arranged) keepEdits(home, []);
    wireframe = false;
    setArranging(false);
    if (was.name === home && was.source === 'shipped') {
      if (arranged) emit();
      return arranged;
    }
    showShipped(home, homeLayout!);
    notify(was.source === 'personal'
      ? `${label}'s own layout is back. Yours is kept: “${was.name}”.`
      : `${label}'s own layout is back.`);
    return true;
  }

  return {
    door,
    home,
    get: current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onNotice(listener: (text: string) => void) {
      noticeListeners.add(listener);
      return () => { noticeListeners.delete(listener); };
    },
    snapshot: (): FrameSnap => ({ shown: shown.name, edits: current().edits }),
    shipped: () => Object.keys(SHIPPED_FILES),
    readFile,
    list,
    refresh,
    switchTo,
    clone,
    restore,
    backHome,
    edit: editShown,
    setEdits,
    resetArrangement,
    setArranging,
    setWireframe,
    saveName,
    saveArranged,
    exportArranged,
  } satisfies Arranger & Record<string, unknown>;
}

export type LayoutStore = ReturnType<typeof createLayoutStore>;

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}


const stores = new Map<string, LayoutStore>();

/**
 * The page's store for a door, made once: it follows changes to the shown personal file, and it
 * takes the fixed key (on the window, before anything else can) for as long as the page lives.
 */
export function layoutStore(door: string, home: string, label: string): LayoutStore {
  let store = stores.get(door);
  if (store) return store;
  store = createLayoutStore({ door, home, label });
  stores.set(door, store);
  setPageArranger(store);
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const made = store;
    watchView('layouts', made.refresh, () => {});
    // The fixed key (layout.recover, Herdr's ctrl-alt-shift-escape) runs this, from the page's keys: the door's own layout
    // back, the user's file kept. Registered with the store, so it is there before anything else is drawn.
    surfaceActions.register(action('app.reset', `The escape hatch (Herdr's app.reset; Control-Option-Shift-Escape): ${label}'s own layout comes back. The user's layout files are kept.`, {}, [], () =>
      ok({ said: made.backHome() ? `${label}'s own layout is back.` : `${label} already shows its own layout.` })));
  }
  return store;
}
