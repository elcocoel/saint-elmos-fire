// fire: the last words of a dictation that ends, for the iPhone's own message box.
//
// Finishing a dictation asks the engine for the last words and then stops listening. When both land in one render the
// composer sees a voice that is off, leaves the words where they are, and writes them the next time dictation starts
// (useComposerController's dictation effect: `!listening` returns before the final is marked as seen). Today's box can
// do this too with the dictation shortcut; here a tap on the orb finishes, so it would happen often. The composer is
// told the voice is on for that one render, takes the words, and then that it is off.
import { useEffect, useRef, useState } from 'react';

interface DictationFacts { isListening: boolean; dictationFinal: { id: number } | null }

export function useLastWords(vm: DictationFacts, on: boolean): boolean {
  const before = useRef({ listening: vm.isListening, final: vm.dictationFinal?.id });
  const [, again] = useState(0);
  const listening = vm.isListening, final = vm.dictationFinal?.id;
  const late = on && !listening && before.current.listening && final !== before.current.final;
  useEffect(() => { // after the composer's own effects, which are this one's children's
    before.current = { listening, final };
    if (late) again((n) => n + 1);
  }, [listening, final, late]);
  return late;
}
