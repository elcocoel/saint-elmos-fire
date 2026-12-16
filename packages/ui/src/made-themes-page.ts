// fire: the themes the user made, in every door.
//
// A made theme is kept per user by the engine (GET/PUT/DELETE /api/themes, <Fire folder>/themes/<id>.json) and
// compiled here, in the page, by the roster's own code (@elmo/tokens/made-themes.ts). Each door runs
// bootMadeThemes() first thing, before Fire's appearance boot, so:
//   - the made themes join the roster's catalog (the rail's theme menu, the first run's theme page and the appearance
//     controller read the same catalog object), after the roster's five;
//   - their CSS is one <style> after the token layer, so a made theme's blocks win over the shared defaults;
//   - the window's material layer (@elmo/ui/material.css) is in the page, drawn only by a theme that turns it on;
//   - the chosen theme, compiled, is kept in this browser and in the shared settings, so it draws at once on a reload,
//     before the engine answers. Only that one: the engine has every theme's file, and a setting has a size limit that
//     the whole list outgrows. File changes from the engine keep every door current.
// A theme in use that is no longer there falls back to the default, as Fire's appearance boot does for any unknown id.
import { compileMadeTheme, type CatalogEntry, type CompiledTheme } from '@elmo/tokens/made-themes';
import { applyAppearance, readAppearance, subscribeAppearance } from '@/lib/appearance/useAppearanceMode';
import type { SettingsManifest } from '@/settings/manifest';
import './material.css';

import { watchView } from './view-changes';

const KEPT = 'fire:made-themes:v1';
const STYLE_ID = 'me-made-themes';
const LAYER_CLASS = 'me-material';

type Kept = { entry: CatalogEntry; css: string }[];
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

let manifestRef: SettingsManifest | null = null;
/** Every roster theme, as the catalog listed them at boot: the menus are rebuilt from it, so a theme hidden once comes back. */
let fullRoster: unknown[] = [];
let current: Kept = [];
let version = '';
/** The engine's whole list is in `current`. Until then a chosen theme that isn't there may still be on its way. */
let whole = false;
/** The compile under way: a save, a removal or another boot takes its place, so an older list never lands on a newer. */
let run = 0;
/** The roster themes the engine's edition offers (alpha: Fire's own), or null for every one (the engine's `roster`). */
let roster: readonly string[] | null = readRoster();
const ROSTER_KEPT = 'fire:roster-themes:v1';
let stopWatching: (() => void) | undefined;
let stopKeeping: (() => void) | undefined;

function readRoster(): readonly string[] | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem('fire:roster-themes:v1') ?? 'null') as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : null;
  } catch {
    return null;
  }
}

const catalog = (manifest: SettingsManifest) => manifest.themeCatalog as unknown as (CatalogEntry | { id: string; made?: boolean })[];

/** The made themes the catalog lists now. */
export function madeThemes(): readonly CatalogEntry[] {
  return current.map((kept) => kept.entry);
}

function readKept(): Kept {
  try {
    const raw = window.localStorage.getItem(KEPT);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((k) => k && typeof k.css === 'string' && k.entry && typeof k.entry.id === 'string') : [];
  } catch {
    return [];
  }
}

/** The theme the user chose, as stored: also one this page doesn't have (yet). */
function chosenId(): string | null {
  try {
    return manifestRef && window.localStorage.getItem(manifestRef.appearanceProjection.themeSettingsKey);
  } catch {
    return null;
  }
}

/** Keeps the chosen theme's copy, or none when the choice isn't a made theme. */
function keepChosen() {
  const id = chosenId();
  if (!whole && !current.some((kept) => kept.entry.id === id)) return; // its turn may still come
  try {
    window.localStorage.setItem(KEPT, JSON.stringify(current.filter((kept) => kept.entry.id === id)));
  } catch {
    // a browser that keeps nothing draws the made theme once the engine answers
  }
}

/** Another theme was chosen: its copy is kept in the same breath, so both go to the engine together. A choice that
 *  arrives from another device brings its copy with it (in place by the microtask), and that one stays. */
function choiceChanged() {
  queueMicrotask(() => {
    const id = chosenId();
    if (current.some((kept) => kept.entry.id === id) && !readKept().some((kept) => kept.entry.id === id)) keepChosen();
  });
}

function ensureLayer() {
  if (document.querySelector(`.${LAYER_CLASS}`)) return;
  const layer = document.createElement('div');
  layer.className = LAYER_CLASS;
  layer.setAttribute('aria-hidden', 'true');
  for (const part of ['grain', 'brushed', 'sheen']) {
    const piece = document.createElement('i');
    piece.className = `${LAYER_CLASS}-${part}`;
    layer.appendChild(piece);
  }
  (document.body ?? document.documentElement).appendChild(layer);
}

/** The catalog and the style, as `list` says. Tells the appearance controller's listeners. `every` is false until
 *  the engine's whole list is in: a chosen theme `list` lacks may still be among the rest, so the choice stands. */
function install(list: Kept, every: boolean) {
  current = list;
  const manifest = manifestRef;
  if (manifest) {
    const themes = catalog(manifest);
    // The roster themes this edition offers, then the made themes: rebuilt in place, so every reader sees one list.
    const offered = fullRoster.filter((theme) => !roster || roster.includes((theme as { id: string }).id));
    themes.splice(0, themes.length, ...(offered as typeof themes), ...list.map((kept) => kept.entry));
  }
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
  }
  style.textContent = list.map((kept) => kept.css).join('\n\n');
  document.head.appendChild(style); // (again) last in <head>: after the token layer, whatever loaded since
  ensureLayer();
  // The appearance controller listens to `storage` (useAppearanceMode.ts subscribeAppearance): its menus re-read the
  // catalog. A theme in use that is gone falls back to the default.
  if (manifest && typeof window !== 'undefined') {
    const shown = document.documentElement.getAttribute('data-constellation-theme');
    if (every && shown && !catalog(manifest).some((t) => t.id === shown)) applyAppearance(manifest, { themeId: manifest.appearanceProjection.defaultThemeId });
    window.dispatchEvent(new StorageEvent('storage', { key: KEPT }));
  }
}

const compiledToKept = (compiled: CompiledTheme, shipped = false) => ({ entry: shipped ? { ...compiled.entry, shipped } : compiled.entry, css: compiled.css });

/** The page's other work (a press, a frame) goes first. Not a timer: a window behind others gets those once a second. */
const turn = () => new Promise<void>((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); resolve(); };
  port2.postMessage(null);
});

/** The engine's list, compiled. Themes are compiled in the page (the engine only keeps the files): the chosen one at
 *  once, then the others one at a time, with a turn for the page between; what was in the menu stays until all are in. */
export async function refreshMadeThemes(fetcher: Fetch = fetch): Promise<readonly CatalogEntry[]> {
  const response = await fetcher('/api/themes');
  if (!response.ok) return madeThemes();
  const body = (await response.json().catch(() => ({}))) as { themes?: unknown[]; version?: string; roster?: unknown; shipped?: unknown };
  const was = JSON.stringify(roster);
  if (Array.isArray(body.roster)) {
    roster = body.roster.filter((id): id is string => typeof id === 'string');
    try { window.localStorage.setItem(ROSTER_KEPT, JSON.stringify(roster)); } catch { /* the engine's answer still applies */ }
  } else if (body.roster === null && roster) {
    roster = null; // every roster theme again
    try { window.localStorage.removeItem(ROSTER_KEPT); } catch { /* nothing kept */ }
  }
  if (JSON.stringify(roster) !== was) version = ''; // the roster changed: rebuild the menus now, not on the next reload
  const files = Array.isArray(body.themes) ? body.themes : [];
  const stamp = typeof body.version === 'string' ? body.version : JSON.stringify(files);
  if (stamp === version) return madeThemes();
  version = stamp;
  const shipped = Array.isArray(body.shipped) ? body.shipped : [];
  const compile = (file: unknown): Kept => {
    try {
      const compiled = compileMadeTheme(file);
      return [compiledToKept(compiled, shipped.includes(compiled.entry.id))];
    } catch {
      return []; // a file that can't be compiled at all is left out of the menu; the others still show
    }
  };
  run += 1;
  const mine = run;
  whole = false;
  const id = chosenId();
  const chosen = files.find((file) => (file as { id?: unknown } | null)?.id === id);
  const first = chosen ? compile(chosen) : [];
  install([...current.filter((had) => !first.some((k) => k.entry.id === had.entry.id)), ...first], false);
  keepChosen();
  const list: Kept = [];
  for (const file of files) {
    if (file !== chosen) await turn();
    if (mine !== run) return madeThemes();
    for (const kept of file === chosen ? first : compile(file)) if (!list.some((k) => k.entry.id === kept.entry.id)) list.push(kept);
  }
  await turn();
  if (mine !== run) return madeThemes();
  whole = true;
  install(list, true);
  keepChosen();
  return madeThemes();
}

/** This page saved or removed a theme. A compile under way was of the list before it, so it starts again. */
function changed(list: Kept, every: boolean, fetcher: Fetch) {
  version = '';
  run += 1;
  install(list, every);
  keepChosen();
  if (!whole) void refreshMadeThemes(fetcher).catch(() => { /* the next change reads the list again */ });
}

/** Save a theme (compiled, gated and nudged here first), so every door has it; then it is in this page's menu. */
export async function saveMadeTheme(input: unknown, fetcher: Fetch = fetch): Promise<CompiledTheme & { previous: unknown | null }> {
  const compiled = compileMadeTheme(input);
  const id = compiled.theme.id;
  // The version it replaces, for undo (read from the list: asking for one that isn't there would be a 404 in the page).
  const listed = await fetcher('/api/themes');
  const files = listed.ok ? ((await listed.json().catch(() => ({}))) as { themes?: { id?: string }[] }).themes ?? [] : [];
  const previous = files.find((file) => file && file.id === id) ?? null;
  const response = await fetcher(`/api/themes/${encodeURIComponent(id)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(compiled.theme),
  });
  const answer = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || answer.ok === false) throw new Error(answer.error || `The engine answered ${response.status}.`);
  changed([...current.filter((k) => k.entry.id !== id), compiledToKept(compiled)], whole, fetcher);
  return { ...compiled, previous };
}

/** Remove a made theme (the roster's can't be removed). A theme in use falls back to the default. */
export async function removeMadeTheme(id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/themes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const answer = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || answer.ok === false) throw new Error(answer.error || `The engine answered ${response.status}.`);
  const shown = document.documentElement.getAttribute('data-constellation-theme') === id;
  changed(current.filter((k) => k.entry.id !== id), whole || shown, fetcher);
}

/** First thing in a door, before Fire's appearance boot: the kept copy joins the catalog at once (so a made theme in
 *  use draws before the engine answers), then the engine's list replaces it, and keeps doing so. */
export function bootMadeThemes(manifest: unknown, fetcher: Fetch = fetch): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  manifestRef = manifest as SettingsManifest; // the roster's catalog (theme-catalog.ts), the JSON manifest's shape
  fullRoster = catalog(manifestRef).filter((theme) => !(theme as { made?: boolean }).made);
  // The kept copy is only what draws until the engine answers: it may be another page's, put here by the shared settings
  // (fire-boot.ts boots again when they change), compiled by an older page without today's roles (--text-selection). So
  // every boot compiles the engine's list again, even one this page has compiled already; the fresh copy is kept, and
  // goes up to every device.
  version = '';
  run += 1;
  whole = false;
  // A second boot of this page adds to what it has: the settings it boots on hold the chosen theme at most.
  const kept = readKept();
  install([...kept, ...current.filter((had) => !kept.some((k) => k.entry.id === had.entry.id))], false);
  stopKeeping?.();
  stopKeeping = subscribeAppearance(choiceChanged);
  stopWatching?.();
  stopWatching = watchView('themes', () => refreshMadeThemes(fetcher), () => {}).stop;
}

/** The appearance now, for the agent's view. */
export function appearanceNow(manifest: unknown) {
  const { themeId, mode } = readAppearance(manifest as SettingsManifest);
  return { themeId: document.documentElement.getAttribute('data-constellation-theme') ?? themeId, mode: document.documentElement.getAttribute('data-constellation-mode') ?? mode };
}
