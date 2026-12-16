// The words of each spoken phrase of a turn, by its sequence, read once from the
// engine (GET /api/sessions/{chat}/speech-text?turn=T, the speech list's phrases with their text) and kept for the
// page's life. A turn still being spoken is read again when it has more phrases than the words known.
'use client';

import { useEffect, useState } from 'react';

type Words = ReadonlyMap<number, string>;
const known = new Map<string, Words>();

export async function readPhraseTexts(chatId: string, turnId: string): Promise<Words | null> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(chatId)}/speech-text?turn=${encodeURIComponent(turnId)}`);
  if (!response.ok) return null;
  const body = (await response.json()) as { phrases?: { sequence: number; text: string }[] };
  return new Map((body.phrases ?? []).map((phrase) => [phrase.sequence, phrase.text]));
}

/** The words of `turnId`'s phrases, by sequence; null until read (or if the engine can't say). */
export function usePhraseTexts(chatId: string | null, turnId: string | undefined, phrases: number): Words | null {
  const key = chatId && turnId ? `${chatId}\u0000${turnId}` : null;
  const [words, setWords] = useState<{ key: string | null; words: Words | null }>(() => ({ key, words: key ? known.get(key) ?? null : null }));
  useEffect(() => {
    if (!chatId || !turnId || !key) return;
    const held = known.get(key);
    if (held) setWords({ key, words: held });
    if (held && held.size >= phrases) return;
    let live = true;
    readPhraseTexts(chatId, turnId)
      .then((read) => {
        if (!read) return;
        known.set(key, read);
        if (live) setWords({ key, words: read });
      })
      .catch(() => {});
    return () => { live = false; };
  }, [chatId, turnId, key, phrases]);
  return words.key === key ? words.words : null;
}
