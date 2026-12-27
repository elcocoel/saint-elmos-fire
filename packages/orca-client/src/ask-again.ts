// "Nothing is installed" is true only of the moment it was asked. While a card, menu or dialog says it, this asks again:
// at once when an app connected to Fire changed (Fire's own Get), and every few seconds, since what is installed outside
// Fire tells nobody. It stops with the answer, and a window out of sight doesn't ask.
import { useEffect, useRef } from 'react';
import { onViewChange } from '@elmo/ui/view-changes';

export const ASK_AGAIN_MS = 5_000;

/** Reads again while `scope` is named (a workspace whose last answer was empty; null: nothing to wait for) and hands on
 *  each answer. One read at a time; an answer for an earlier scope is dropped, and a failed read says nothing new. */
export function useAskAgain<T>(scope: string | null, read: (scope: string) => Promise<T>, answered: (answer: T) => void): void {
  const latest = useRef({ read, answered });
  latest.current = { read, answered };
  useEffect(() => {
    if (scope === null) return;
    let current = true;
    let asking = false;
    const ask = async () => {
      if (asking || (typeof document !== 'undefined' && document.hidden)) return;
      asking = true;
      try {
        const answer = await latest.current.read(scope);
        if (current) latest.current.answered(answer);
      } catch { /* what was said stands until an answer comes */ } finally { asking = false; }
    };
    const off = onViewChange('homes', () => void ask());
    const timer = setInterval(() => void ask(), ASK_AGAIN_MS);
    return () => { current = false; off(); clearInterval(timer); };
  }, [scope]);
}
