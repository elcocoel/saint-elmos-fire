// fire (~21: 35): a button on the rail that opens the setup any time, beside the "+", in the
// rail's own icon language (a 32px .fm-icon with a Phosphor glyph, as the panel toggle, the "+" and Appearance), so it
// can be run on an install that already has things: it shows what's there and changes only what is picked. It may go
// later; Voice settings' "Run setup again" and `?first-run` stay.
'use client';

import { useEffect } from 'react';
import { MagicWand } from '@phosphor-icons/react';
import { surfaceActions } from '@elmo/surface/actions';
import { beginChange, commandButton } from '@elmo/surface/commands';
import { action, ok } from '@elmo/surface/command-kit';
import { closeSetup, openSetup, setupOpen, useSetupOpen } from './setup-store';

export const SETUP_BUTTON = { label: 'Run setup', title: 'Setup: your agent apps and voice' } as const;

export function SetupRailButton() {
  const open = useSetupOpen();
  // The button as a command (the window as data): setup.open.
  useEffect(() => surfaceActions.register(action('setup.open', 'Open Setup (the rail’s setup button): the agent apps and the voice; it shows what is there and changes only what the user picks. undo closes it.', {}, [], (_args, context) => {
    if (setupOpen()) return ok({ said: 'Setup is already open.' });
    const done = beginChange(context);
    openSetup();
    done('opening Setup', () => closeSetup());
    return ok({ said: 'Setup is open.', undo: 'undo' });
  })), []);
  return (
    <button type="button" className="fm-icon" aria-label={SETUP_BUTTON.label} title={SETUP_BUTTON.title} aria-haspopup="dialog"
      aria-expanded={open} data-setup-trigger="" {...commandButton('setup.open')}>
      <MagicWand aria-hidden="true" focusable="false" />
    </button>
  );
}
