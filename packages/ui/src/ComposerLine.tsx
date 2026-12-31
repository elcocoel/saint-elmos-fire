// fire host file: the one place for a message, error or status sentence of the message box: the line above it
// (NoticeLine, fm-attention-line). What is drawn inside the box says it with useComposerLine; ComposerLine shows it.
'use client';

import { createContext, useCallback, useContext, useEffect, useId, useState, type ReactNode } from 'react';
import { NoticeLine } from './NoticeLine';

type Said = Readonly<{ text: string; tone?: 'error' }>;
type Say = (from: string, said: Said | null) => void;

const SayContext = createContext<Say>(() => undefined);
const SaidContext = createContext<Readonly<Record<string, Said>>>({});

/** Around a message box and the line above it. */
export function ComposerLines({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<Readonly<Record<string, Said>>>({});
  const say = useCallback<Say>((from, said) => setLines((now) => {
    if (!said && !(from in now)) return now;
    const { [from]: _, ...others } = now;
    return said ? { ...others, [from]: said } : others;
  }), []);
  return <SayContext.Provider value={say}><SaidContext.Provider value={lines}>{children}</SaidContext.Provider></SayContext.Provider>;
}

/** Says `text` on the line above the message box while it stands; its × closes it until there is another. */
export function useComposerLine(text: string | null | undefined, tone?: 'error') {
  const from = useId();
  const say = useContext(SayContext);
  useEffect(() => {
    if (!text) return;
    say(from, { text, tone });
    return () => say(from, null);
  }, [say, from, text, tone]);
}

/** `onCopy`: an error's Copy (NoticeBox). */
export function ComposerLine({ onCopy }: { onCopy?: (text: string) => void }) {
  const lines = useContext(SaidContext);
  const say = useContext(SayContext);
  return Object.entries(lines).map(([from, { text, tone }]) => (
    <NoticeLine key={from} tone={tone} className="fm-attention-line" onCopy={onCopy && tone === 'error' ? () => onCopy(text) : undefined} onClose={() => say(from, null)}>{text}</NoticeLine>
  ));
}
