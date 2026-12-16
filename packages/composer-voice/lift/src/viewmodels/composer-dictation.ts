// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
export type ComposerSelection = Readonly<{
  start: number;
  end: number;
}>;

export type ActiveDictationEdit = Readonly<{
  start: number;
  end: number;
  prefix: string;
  suffix: string;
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
    const selected = clampSelection(value, selection);
    return {
      start: selected.start,
      end: selected.end,
      prefix: needsLeadingSpace(value, selected.start, transcript) ? ' ' : '',
      suffix: needsTrailingSpace(value, selected.end, transcript) ? ' ' : '',
    };
  })();
  const replacement = range.prefix + transcript + range.suffix;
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
