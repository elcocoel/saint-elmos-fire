// fire: the one way Fire asks for its look: System, Light and Dark as separate buttons, and under them the themes, in two
// columns under their groups' names. The rail's Appearance menu, setup and Settings all draw this. The order, the buttons
// and the list are this piece's; a place gives only its own title line (`head`), with the buttons in it.
'use client';

import type { ReactNode } from 'react';
import { ThemePicker, type PickerTheme } from './ThemePicker';

export type AppearanceModes = readonly { id: string; label: string }[];

export function AppearanceChoice<Mode extends string>({ head, modes, mode, onMode, themes, current, onTheme }: {
  /** The place's own title line, with the three buttons where it wants them on it. */
  head: (modes: ReactNode) => ReactNode;
  modes: readonly { id: Mode; label: string }[]; mode: string; onMode: (mode: Mode) => void;
  themes: readonly PickerTheme[]; current: string; onTheme: (id: string) => void;
}) {
  return <>
    {head(<div className="fm-modes" role="radiogroup" aria-label="Light or dark">
      {modes.map((choice) => <button key={choice.id} type="button" role="radio" aria-checked={choice.id === mode}
        className="fm-overlay-control fm-overlay-control--row" data-mode-choice={choice.id} onClick={() => onMode(choice.id)}>{choice.label}</button>)}
    </div>)}
    <ThemePicker themes={themes} current={current} mode={mode} onTheme={onTheme} />
  </>;
}
