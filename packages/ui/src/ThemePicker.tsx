// fire: the themes to pick from, in groups, in a space of their own that scrolls. The list in Fire's one
// appearance choice (AppearanceChoice.tsx), which alone draws it. It takes the room its container gives it and never asks
// for more: more themes mean more to scroll, in two columns. The chosen one is in view when it opens and whenever it changes. A theme says
// its group in its catalogue entry. How one theme is drawn is ThemeFace's alone (and its block in theme-picker.css), from
// that theme's own tokens in the mode shown, so a new theme needs nothing here.
'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { useScrollEnds } from './ScrollArea';
import './theme-picker.css';

/** A theme as the picker lists it. `own`: the person made or added it themselves (made-themes.ts). */
export type PickerTheme = Readonly<{ id: string; name: string; group?: string; own?: boolean }>;
export type ThemeGroup = Readonly<{ label: string; themes: readonly PickerTheme[] }>;

/** The app's groups and the person's, in the order the list shows them: groups a person named for themes of their own
 *  stand between the app's and "Yours". */
export const THEME_GROUPS = { builtIn: 'Fire', classics: 'Classics', own: 'Yours' } as const;

/** The window's theme catalogue (the settings manifest's, with the made themes in it), as the picker lists it. */
export const pickerThemes = (catalog: readonly unknown[]): PickerTheme[] => (catalog as readonly (PickerTheme & { made?: boolean; shipped?: boolean })[])
  .map(({ id, name, group, made, shipped }) => ({ id, name: name ?? id, group, own: Boolean(made && !shipped) }));

/** The themes under their groups' names, the app's groups first and "Yours" last, the themes in the catalogue's order. One
 *  that names no group is under Fire's or the person's own; a person's own never stands under one of the app's. */
export function groupThemes(themes: readonly PickerTheme[]): ThemeGroup[] {
  const { builtIn, classics, own } = THEME_GROUPS;
  const groups = new Map<string, PickerTheme[]>([[builtIn, []], [classics, []]]);
  for (const theme of themes) {
    const named = theme.group?.trim();
    const label = theme.own ? (named && named !== builtIn && named !== classics ? named : own) : named || builtIn;
    groups.set(label, [...(groups.get(label) ?? []), theme]);
  }
  return [...groups].filter(([, list]) => list.length).sort(([a], [b]) => Number(a === own) - Number(b === own))
    .map(([label, list]) => ({ label, themes: list }));
}

type Box = Readonly<{ left: number; top: number; width: number; height: number }>;
/** Where an arrow goes from `from`: left and right follow the order; up and down the nearest row, then the nearest tile
 *  on it, across groups. -1: nowhere to go. */
export function nextTile(boxes: readonly Box[], from: number, key: string): number {
  if (key === 'Home') return 0;
  if (key === 'End') return boxes.length - 1;
  if (key === 'ArrowRight') return from + 1 < boxes.length ? from + 1 : -1;
  if (key === 'ArrowLeft') return from - 1;
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return -1;
  const here = boxes[from];
  if (!here) return -1;
  const down = key === 'ArrowDown' ? 1 : -1;
  const beyond = boxes.map((box, index) => ({ index, row: (box.top - here.top) * down, aside: Math.abs(box.left + box.width / 2 - here.left - here.width / 2) }))
    .filter(({ row }) => row > here.height / 2);
  const row = Math.min(...beyond.map((item) => item.row));
  return beyond.filter((item) => item.row - row < here.height / 2).sort((a, b) => a.aside - b.aside)[0]?.index ?? -1;
}

/** One theme's own drawing: a tiny window in its colours (its sidebar, two lines of a chat, the composer and its accent),
 *  then its name. 48 by 32, every part on whole pixels. The picker around it depends on no size of it. */
function ThemeFace({ theme, mode }: { theme: PickerTheme; mode: string }) {
  return <span className="fm-theme-face">
    <svg className="fm-theme-face-window" width="48" height="32" viewBox="0 0 48 32" aria-hidden="true">
      <g data-constellation-theme={theme.id} data-constellation-mode={mode}>
        <path data-paint="background" d="M14 0H41A7 7 0 0 1 48 7V25A7 7 0 0 1 41 32H14Z" />
        <path data-paint="side" d="M14 0H7A7 7 0 0 0 0 7V25A7 7 0 0 0 7 32H14Z" />
        <rect data-paint="text" x="4" y="5" width="6" height="2" rx="1" />
        <rect data-paint="quiet" x="4" y="9" width="6" height="2" rx="1" />
        <rect data-paint="quiet" x="4" y="13" width="4" height="2" rx="1" />
        <rect data-paint="text" x="18" y="5" width="13" height="2" rx="1" />
        <rect data-paint="line" x="18" y="9" width="25" height="2" rx="1" />
        <rect data-paint="line" x="18" y="13" width="18" height="2" rx="1" />
        <rect data-paint="field" x="18" y="18" width="25" height="9" rx="3" />
        <rect data-paint="edge" x="18.25" y="18.25" width="24.5" height="8.5" rx="2.75" strokeWidth=".5" />
        <circle data-paint="accent" cx="38.5" cy="22.5" r="3" />
      </g>
      <rect data-paint="outline" x=".5" y=".5" width="47" height="31" rx="6.5" />
    </svg>
    <span className="fm-theme-face-name">{theme.name}</span>
  </span>;
}

const tilesIn = (root: HTMLElement | null) => [...(root?.querySelectorAll<HTMLElement>('[data-theme-choice]') ?? [])];

export function ThemePicker({ themes, current, mode, onTheme, label = 'Theme' }: {
  themes: readonly PickerTheme[]; current: string;
  /** Light, dark or system: every tile shows its theme in it. */
  mode: string;
  onTheme: (id: string) => void; label?: string;
}) {
  const ids = useId();
  const { scroller, top, bottom, more } = useScrollEnds();
  const groups = useMemo(() => groupThemes(themes), [themes]);
  const shown = groups.flatMap((group) => group.themes);
  const stop = shown.some((theme) => theme.id === current) ? current : shown[0]?.id;

  /** The chosen tile into view, by its own scroller alone: the page behind never moves. Its group's name comes with it. */
  const reveal = useCallback(() => {
    const box = scroller.current;
    const tile = box?.querySelector<HTMLElement>('[data-theme-choice][aria-checked="true"]');
    if (!box || !tile?.getBoundingClientRect) return;
    const frame = box.getBoundingClientRect();
    const at = tile.getBoundingClientRect();
    const room = at.height / 2;
    if (at.top - room < frame.top) box.scrollTop += at.top - room - frame.top;
    else if (at.bottom + room > frame.bottom) box.scrollTop += at.bottom + room - frame.bottom;
  }, [scroller]);
  useLayoutEffect(reveal, [reveal, current, themes.length]);
  // A picker that gets less room (the panel made smaller, the downloads opened) keeps the chosen one in view, until the
  // person has scrolled somewhere else themselves.
  const theirs = useRef(false);
  useEffect(() => { theirs.current = false; }, [current]);
  useEffect(() => {
    const box = scroller.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => { if (!theirs.current) reveal(); });
    watch.observe(box);
    return () => watch.disconnect();
  }, [reveal, scroller]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const tiles = tilesIn(event.currentTarget);
    const from = tiles.indexOf((event.target as HTMLElement).closest('[data-theme-choice]') as HTMLElement);
    if (from < 0) return;
    const to = nextTile(tiles.map((tile) => tile.getBoundingClientRect()), from, event.key);
    if (!/^(Arrow|Home|End)/.test(event.key)) return;
    event.preventDefault(); // at an end too: the page behind never scrolls instead
    const next = tiles[to];
    if (!next) return;
    theirs.current = false;
    next.focus({ preventScroll: true });
    const box = scroller.current; // where the list doesn't scroll itself (setup in a narrow panel), what holds it does
    if (box && box.scrollHeight <= box.clientHeight) next.scrollIntoView?.({ block: 'nearest' });
    onTheme(next.dataset.themeChoice!);
  };

  return <div className="fm-themes" role="radiogroup" aria-label={label}>
    <div ref={scroller} className="fm-scroll fm-themes-scroll" data-more-above={more.above || undefined} data-more-below={more.below || undefined} onKeyDown={onKeyDown} onWheel={() => { theirs.current = true; }} onTouchStart={() => { theirs.current = true; }}>
      <div className="fm-themes-list">
      <span ref={top} className="fm-scroll-end" data-end="top" aria-hidden="true" />
      {groups.map((group, index) => <div key={group.label} className="fm-themes-group" role="group" aria-labelledby={`${ids}-${index}`}>
        <span id={`${ids}-${index}`} className="fm-themes-label">{group.label}</span>
        <div className="fm-themes-row">
          {group.themes.map((theme) => <button key={theme.id} type="button" role="radio" aria-checked={theme.id === current} tabIndex={theme.id === stop ? 0 : -1}
            className="fm-themes-choice" data-theme-choice={theme.id} onClick={() => onTheme(theme.id)}>
            <ThemeFace theme={theme} mode={mode} />
          </button>)}
        </div>
      </div>)}
      <span ref={bottom} className="fm-scroll-end" data-end="bottom" aria-hidden="true" />
      </div>
    </div>
  </div>;
}
