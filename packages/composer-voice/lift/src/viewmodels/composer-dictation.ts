// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import { changeBetween, movePlace } from '../../../src/native-box/text-change';

export type ComposerSelection = Readonly<{
  start: number;
  end: number;
}>;

export type ActiveDictationEdit = Readonly<{
  start: number;
  end: number;
  prefix: string;
  suffix: string;
  /** The selected words this edit replaced: they come back if the transcript turns out to be no words. */
  replaced: string;
}>;

export type DictationEditResult = Readonly<{
  value: string;
  selection: ComposerSelection;
  activeEdit: ActiveDictationEdit | null;
}>;

function clampSelection(value: string, selection: ComposerSelection): ComposerSelection {
  const start = Math.max(0, Math.min(value.length, selection.start));
  const end = Math.max(start, Math.min(value.length, selection.end));
  return { start, end };
}

/** A caret inside a word the user is correcting: what was said goes after that word, never into it. */
function wholeWord(value: string, selected: ComposerSelection): ComposerSelection {
  if (selected.start !== selected.end || !/[\p{L}\p{M}\p{N}]$/u.test(value.slice(0, selected.start))) return selected;
  const end = selected.end + /^[\p{L}\p{M}\p{N}]*/u.exec(value.slice(selected.end))![0].length;
  return { start: end, end };
}

function needsLeadingSpace(value: string, start: number, transcript: string): boolean {
  if (start === 0 || !transcript || /^\s|^[,.;:!?)}\]]/.test(transcript)) return false;
  return !/[\s([{\/]/.test(value.charAt(start - 1));
}

function needsTrailingSpace(value: string, end: number, transcript: string): boolean {
  if (end === value.length || !transcript || /\s$/.test(transcript)) return false;
  if (/\s|[,.;:!?)}\]]/.test(value.charAt(end))) return false;
  return !/[(\[{/]$/.test(transcript);
}

/**
 * Materialize one evolving speech transcript into the real Composer draft.
 * Interim updates replace the range owned by the current utterance; a final
 * update releases that range so the next utterance begins at the resulting
 * caret position.
 */
export function applyDictationTranscript(
  value: string,
  selection: ComposerSelection,
  activeEdit: ActiveDictationEdit | null,
  transcript: string,
  complete: boolean,
): DictationEditResult {
  const range = activeEdit ?? (() => {
    const selected = wholeWord(value, clampSelection(value, selection));
    return {
      start: selected.start,
      end: selected.end,
      prefix: needsLeadingSpace(value, selected.start, transcript) ? ' ' : '',
      suffix: needsTrailingSpace(value, selected.end, transcript) ? ' ' : '',
      replaced: value.slice(selected.start, selected.end),
    };
  })();
  const replacement = transcript ? range.prefix + transcript + range.suffix : range.replaced;
  const nextValue = value.slice(0, range.start) + replacement + value.slice(range.end);
  const caret = range.start + replacement.length;
  const nextRange: ActiveDictationEdit = {
    ...range,
    end: caret,
  };

  return {
    value: nextValue,
    selection: { start: caret, end: caret },
    activeEdit: complete ? null : nextRange,
  };
}

/**
 * Live words: the range of a tentative tail after the user changed the text around it. The tail goes on being heard in
 * its place; the words before it are the user's. Null when the change touches the tail itself, a letter added to its
 * last word included.
 */
export function tailRangeAfterEdit(
  before: string,
  after: string,
  caret: number,
  tail: ComposerSelection,
): ActiveDictationEdit | null {
  const change = changeBetween(before, after, caret);
  let at = 0;
  for (const step of change) {
    if (typeof step === 'string') {
      if (at > tail.start && (at < tail.end || (at === tail.end && /^[\p{L}\p{M}\p{N}]/u.test(step)))) return null;
    } else {
      if (step < 0 && at < tail.end && at - step > tail.start) return null;
      at += Math.abs(step);
    }
  }
  const start = movePlace(tail.start, change, true);
  return { start, end: start + tail.end - tail.start, prefix: '', suffix: '', replaced: '' };
}

/** Where the user's own caret goes when the dictated range before or around it changes length. */
export function caretAfterRewrite(caret: ComposerSelection, range: ComposerSelection, end: number): ComposerSelection {
  const place = (at: number) => (at <= range.start ? at : at >= range.end ? at + end - range.end : Math.min(at, end));
  return { start: place(caret.start), end: place(caret.end) };
}
