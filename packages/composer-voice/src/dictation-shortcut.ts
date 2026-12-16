import { useEffect, useRef } from 'react';
import { surfaceActions } from '@elmo/surface/actions';
import { action, fail, ok } from '@elmo/surface/command-kit';

/** Dictation is a command like every other window change (the window as data), and the user's own: it
 *  turns on the microphone, so an agent is refused. Its key (Orca's Mod+E) runs it through the page's keys. */
export const DICTATE_USER_ONLY = 'Only the user can turn on the microphone.';

function editing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || Boolean(target.closest('input, textarea, select, [role="textbox"], [role="combobox"]'));
}

export function useDictationShortcut(enabled: boolean, active: boolean, toggle: () => boolean): void {
  const latest = useRef({ active, toggle });
  latest.current = { active, toggle };
  useEffect(() => {
    if (!enabled) return;
    return surfaceActions.register(action('voice.dictate', 'Start dictating into the composer, or finish (Dictate). The user’s own: it turns on the microphone.', {}, [], (_args, context) => {
      const { active, toggle } = latest.current;
      if (context.key) {
        // Space and keystrokes in editable fields belong to their own controls; a dictation's final puts the focus in
        // the composer, so its second tap finishes there.
        const field = document.activeElement;
        if ((editing(context.key.target) || editing(field)) && !(active && field?.matches('.se-composer-textarea'))) {
          return fail('unavailable', 'The key is typing in a field.');
        }
      }
      if (!toggle()) return fail('unavailable', 'Dictation can’t start in this chat now.');
      return ok({ said: active ? 'Dictation is finished.' : 'Dictation is on.' });
    }, { userOnly: DICTATE_USER_ONLY }));
  }, [enabled]);
}
