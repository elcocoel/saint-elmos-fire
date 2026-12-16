// fire host file: which dictated words are already in a message box.
//
// The engine names an utterance whole every time: each partial is everything heard so far, and so is the final, which
// can come seconds after the last word. A composer replaces its own range with each of them. Once that range is gone
// (the message was sent, the user edited the box, the pane was left) the next partial or the final would write all of it
// again, into whichever box is in front. So the window keeps, per utterance, the words a composer wrote and let go of
// (`take`), and hands on only what came after them (`hear`).
'use client';

import { createContext } from 'react';

/** What the composer is told, beside the words: whose they are, and where to say it let go of them. */
export type DictationClaims = Readonly<{
  /** The utterance the current preview belongs to. */
  utterance: string;
  /** The composer let go of `shown`, the last words of `utterance` it wrote ('' for none). `gone`: the composer itself
   *  is going away, so the rest of the utterance is added to its chat's draft instead. */
  take: (utterance: string, shown: string, gone?: boolean) => void;
}>;
export const DictationClaimsContext = createContext<DictationClaims | null>(null);

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;
const same = (a: string | undefined, b: string | undefined) => a?.toLowerCase() === b?.toLowerCase();

/**
 * The words of `whole` after the ones in `taken`. A partial continues the last one letter by letter; the final is
 * cleaned first (a word said twice in a row is folded into one), so there the words are counted off instead.
 */
export function wordsAfter(whole: string, taken: string): string {
  if (!taken.trim()) return whole;
  let end = whole.startsWith(taken) && !/^[\p{L}\p{M}\p{N}]/u.test(whole.slice(taken.length)) ? taken.length : -1;
  if (end < 0) {
    const words = [...whole.matchAll(WORD)];
    let next = 0;
    let before: string | undefined;
    for (const [word] of taken.matchAll(WORD)) {
      if (!(same(word, before) && !same(words[next]?.[0], word))) next += 1;
      before = word;
    }
    const last = words[Math.min(next, words.length) - 1];
    end = last ? last.index + last[0].length : 0;
  }
  return whole.slice(end).replace(/^[\s.,;:!?…]+/u, '');
}

type Utterance = { chat: string; heard: string; taken: string; gone: boolean };
/** Utterances remembered: a socket that dropped mid-sentence says its words again, whole, on the chat's next one. */
const KEPT = 16;

export function createDictationLedger() {
  const utterances = new Map<string, Utterance>();
  const rest = (of: Utterance) => wordsAfter(of.heard, of.taken);
  return {
    /** The engine's words for an utterance, whole. The part no composer has let go of, and whether a composer may still
     *  show it (`gone`: the one that did went away). An empty final adds nothing: the words shown stand. */
    hear(utterance: string, chat: string, text: string): { rest: string; gone: boolean } {
      let of = utterances.get(utterance);
      if (!of) {
        utterances.set(utterance, of = { chat, heard: '', taken: '', gone: false });
        if (utterances.size > KEPT) utterances.delete(utterances.keys().next().value!);
      }
      if (text.trim()) of.heard = text.trim();
      return { rest: rest(of), gone: of.gone };
    },
    /** A composer let go of `shown`, the last rest it wrote. What it had not written yet: still to be handed on. */
    take(utterance: string, shown: string): string {
      const of = utterances.get(utterance);
      if (!of) return '';
      if (shown.trim()) of.taken = of.heard.slice(0, of.heard.length - wordsAfter(rest(of), shown).length).trimEnd();
      return rest(of);
    },
    /** No composer shows this utterance any more. Its chat and the words that chat's draft still lacks, taken now. */
    leave(utterance: string): { chat: string; rest: string } | null {
      const of = utterances.get(utterance);
      if (!of) return null;
      const missing = rest(of);
      of.taken = of.heard;
      of.gone = true;
      return { chat: of.chat, rest: missing };
    },
    forget: (utterance: string): void => { utterances.delete(utterance); },
  };
}
