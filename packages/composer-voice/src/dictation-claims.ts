// fire host file: which dictated words are already in a message box.
//
// The engine names an utterance whole every time: each partial is everything heard so far, and so is the final, which
// can come seconds after the last word. A composer replaces its own range with each of them. Once that range is gone
// (the message was sent, the user edited the box, the pane was left) the next partial or the final would write all of it
// again, into whichever box is in front. So the window keeps, per utterance, the words a composer wrote and let go of
// (`take`), and hands on only what came after them (`hear`).
//
// Live words: the end of a partial may be `tentative`, a guess at the phrase still being spoken. The pause settles it,
// and may hear it in other words, more of them or fewer. One rule: what the box showed when its words were taken is what
// was taken, as it stood. The rest of that phrase waits for its pause; then the settled words are laid beside the ones
// taken (`alongside`), and only those after them are handed on. Nothing is counted: "there for" taken and "therefore we
// go" settled leaves "we go".
'use client';

import { createContext } from 'react';

/** What the composer is told, beside the words: whose they are, and where to say it let go of them. */
export type DictationClaims = Readonly<{
  /** The utterance the current preview belongs to. */
  utterance: string;
  /** Live words: the end of the preview that may still change ('' for none). */
  tentative: string;
  /** The composer let go of `shown`, the last words of `utterance` it wrote ('' for none), whose end `tail` was still
   *  tentative. `gone`: the composer itself is going away, so the rest of the utterance is added to its chat's draft. */
  take: (utterance: string, shown: string, tail: string, gone?: boolean) => void;
  /** What of `utterance` no composer has let go of, asked as its final is written: a key pressed since the final came
   *  has let go of words the final still names. Null for one that isn't known. */
  untaken: (utterance: string) => string | null;
  /** The dictation is finished, its last words are on their way, and Push to Talk is the mode it goes back to: a hold may
   *  begin now, and waits for them. Asked as the user presses. */
  yieldsToHold: () => boolean;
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

/** How unlike two words are, 0 to 1, by their letters (edit distance). A number in figures is half like its words. */
function unlike(a: string, b: string): number {
  if (a === b) return 0;
  if (/\p{N}/u.test(a) !== /\p{N}/u.test(b)) return 0.5;
  let row = Array.from({ length: b.length + 1 }, (_, n) => n);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length]! / Math.max(a.length, b.length);
}

/** Another word in the same place: a little likelier than a word gone there and a new one come. */
const OTHER_WORD = 0.9;
/** "there for" heard as "therefore", and back; a number may take more words ("a hundred and twenty five"). */
const JOINED = 0.1;
const RUN = 2, NUMBER_RUN = 5;
/** How many words longer or shorter the same speech is heard, at most: keeps a long phrase cheap. */
const DRIFT = 12;

/**
 * How many of the words `now` are the ones in `taken`, heard again: the beginning of `now` that lies best beside them,
 * word by word, where a word may be heard otherwise, as two, joined to its neighbour, not at all, or finished since
 * ("par", "parser"). When two answers are as good, the shorter: a word too many can be seen and removed, one too few not.
 */
export function alongside(taken: readonly string[], now: readonly string[]): number {
  const cost = taken.map(() => new Array<number>(now.length + 1).fill(Infinity));
  cost.push(new Array<number>(now.length + 1).fill(Infinity));
  cost[0]![0] = 0;
  for (let i = 0; i <= taken.length; i += 1) {
    for (let j = Math.max(0, i - DRIFT); j <= Math.min(now.length, i + DRIFT); j += 1) {
      let best = cost[i]![j]!;
      if (i) best = Math.min(best, cost[i - 1]![j]! + 1);
      if (j) best = Math.min(best, cost[i]![j - 1]! + 1);
      if (i && j) best = Math.min(best, cost[i - 1]![j - 1]! + OTHER_WORD * unlike(taken[i - 1]!, now[j - 1]!));
      for (let n = 2; n <= NUMBER_RUN; n += 1) {
        for (const [many, at, one, from] of [[taken, i, now[j - 1], cost[i - n]?.[j - 1]], [now, j, taken[i - 1], cost[i - 1]?.[j - n]]] as const) {
          if (at < n || one === undefined || from === undefined) continue;
          const figures = /\p{N}/u.test(one);
          if (n > RUN && !figures) continue;
          const away = unlike(many.slice(at - n, at).join(''), one);
          best = Math.min(best, from + JOINED + (figures ? away : OTHER_WORD * n * away));
        }
      }
      cost[i]![j] = best;
    }
  }
  const last = cost[taken.length]!;
  let end = now.length;
  for (let j = now.length; j >= 0; j -= 1) if (last[j]! < Infinity && last[j]! <= last[end]!) end = j;
  return end;
}

/** The words of `whole` after the tentative ones in `seen`, however they settled. */
export function wordsAfterSeen(whole: string, seen: string): string {
  if (!seen.trim()) return whole;
  const words = [...whole.matchAll(WORD)];
  const plain = (word: string) => word.toLowerCase().replace(/['’]/gu, '');
  const last = words[alongside([...seen.matchAll(WORD)].map(([word]) => plain(word)), words.map(([word]) => plain(word))) - 1];
  return whole.slice(last ? last.index + last[0].length : 0).replace(/^[\s.,;:!?…]+/u, '');
}

/** `heard`: the whole utterance; `tail`: its end that is still tentative. `taken`: the settled words let go of; `seen`:
 *  the tentative ones after them, until the pause. `left`: those same words, still at the end of a draft whose composer
 *  went away, and `settled`, what the pause made of them (null until then). */
type Utterance = {
  chat: string; heard: string; tail: string; taken: string; seen: string; left: string; settled: string | null; gone: boolean;
};
/** What a composer is to show: the words it may write, and their end that may still change. */
export type Shown = Readonly<{ rest: string; tentative: string }>;
/** For the draft of a chat whose composer went away: the words it lacks; `settled` are the words that `left`, the
 *  tentative end of that draft, turned out to be (then they take its place, if the draft still ends with it). */
export type Leftover = Readonly<{ chat: string; rest: string; left: string; settled: string }>;
/** Utterances remembered: a socket that dropped mid-sentence says its words again, whole, on the chat's next one. */
const KEPT = 16;

export function createDictationLedger() {
  const utterances = new Map<string, Utterance>();
  const settledPart = (of: Utterance) => of.heard.slice(0, of.heard.length - of.tail.length).trimEnd();
  const shown = (of: Utterance): Shown => {
    if (of.seen) return { rest: '', tentative: '' }; // the rest of a phrase whose beginning was taken waits for its pause
    const rest = wordsAfter(of.heard, of.taken);
    return { rest, tentative: of.tail.length < rest.length ? of.tail : of.tail && rest };
  };
  return {
    /** The engine's words for an utterance, whole, with their `tentative` end. The part no composer has let go of, and
     *  whether a composer may still show it (`gone`: the one that did went away). No words: the tentative ones were
     *  none after all, the settled ones stand. */
    hear(utterance: string, chat: string, text: string, tentative = ''): Shown & { gone: boolean } {
      let of = utterances.get(utterance);
      if (!of) {
        utterances.set(utterance, of = { chat, heard: '', tail: '', taken: '', seen: '', left: '', settled: null, gone: false });
        if (utterances.size > KEPT) utterances.delete(utterances.keys().next().value!);
      }
      const words = text.trim();
      of.heard = words || settledPart(of);
      of.tail = words && words.endsWith(tentative) ? tentative : '';
      if (of.seen && !of.tail) {
        const settled = wordsAfter(of.heard, of.taken);
        of.taken = of.heard.slice(0, of.heard.length - wordsAfterSeen(settled, of.seen).length).trimEnd();
        of.seen = '';
        if (of.left) of.settled = settled;
      }
      return { ...shown(of), gone: of.gone };
    },
    /** A composer let go of `words`, the last rest it wrote, their end `tail` tentative then. What it had not written
     *  yet: still to be handed on. */
    take(utterance: string, words: string, tail = ''): Shown {
      const of = utterances.get(utterance);
      if (!of) return { rest: '', tentative: '' };
      if (words.trim() && !of.seen) {
        const settled = tail && words.endsWith(tail) ? words.slice(0, -tail.length) : words;
        const after = wordsAfterSeen(wordsAfter(shown(of).rest, settled), tail);
        const sure = settledPart(of).length;
        const end = of.heard.length - after.length;
        of.taken = of.heard.slice(0, Math.min(end, sure)).trimEnd();
        of.seen = of.heard.slice(sure, Math.max(end, sure)).trim();
      }
      return shown(of);
    },
    /** The part of an utterance no composer has let go of, as it is now. */
    untaken(utterance: string): string | null {
      const of = utterances.get(utterance);
      return of ? shown(of).rest : null;
    },
    /** No composer shows this utterance any more. What its chat's draft still lacks, taken now: settled words only, a
     *  guess is never added to a draft. `left`: the tentative words that its composer leaves at its range's end. */
    leave(utterance: string, left = ''): Leftover | null {
      const of = utterances.get(utterance);
      if (!of) return null;
      const { settled } = of;
      const instead = settled === null ? '' : of.left;
      if (settled !== null) Object.assign(of, { left: '', settled: null });
      if (of.seen && left) of.left = left;
      const sure = settledPart(of);
      const rest = wordsAfter(sure, of.taken);
      of.taken = sure;
      of.gone = true;
      return { chat: of.chat, rest, left: instead, settled: settled ?? '' };
    },
    forget: (utterance: string): void => { utterances.delete(utterance); },
  };
}

/** A draft given what it lacks of an utterance whose composer went away. */
export function withLeftover(draft: string, { rest, left, settled }: Leftover): string {
  const words = draft.trimEnd();
  if (left && words.endsWith(left)) return (words.slice(0, words.length - left.length) + settled).trimEnd();
  if (!rest) return draft;
  return words.trim() ? `${words} ${rest}` : rest;
}
