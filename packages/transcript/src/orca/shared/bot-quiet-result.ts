// Ported from Orca v1.4.301:
//   src/shared/bot-quiet-result.ts (the NO_REPLY marker: isQuietBotResult, stripQuietBotMarker, quietBotAnswer)
//   src/shared/native-chat/transcript/turns/native-chat-quiet-turns.ts (nativeChatQuietTurns: a settled turn that
//     ended with only the marker and that no person typed into draws nothing but what opened it)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: reads Fire's rows (a Turn's text) instead of Orca's message blocks; English only. A turn is quiet when its
//   last words are the marker and no other words of the agent's stand in it (Orca walks reply steps for a report
//   before the marker; Fire's rows don't carry those boundaries, so any other prose in the turn keeps it).

/** A bot's whole final reply can be this marker to stay silent. */
export const BOT_QUIET_MARKER = 'NO_REPLY';

export const QUIET_ANSWER_COPY = { nothingToReport: 'Nothing to report' } as const;

/** Markdown dressing, or the few stray characters some models fuse onto the marker (`NO_REPLYgm`, `NO_REPLY志`): one
 *  short glued token is still the marker, but a following word makes it prose and a leading `_` an identifier. */
const MARKER_TAIL = '(?:[`*_.!]*|[^\\s_]\\S{0,15})';
const ONLY_MARKER = new RegExp(`^[\`*_]*${BOT_QUIET_MARKER}${MARKER_TAIL}$`, 'u');

/** A standalone marker, including the model's usual Markdown dressing. */
export function isQuietBotResult(message: string): boolean {
  return ONLY_MARKER.test(message.trim());
}

const INLINE_MARKER_START = new RegExp(`^${BOT_QUIET_MARKER}${MARKER_TAIL}[ \\t]+`, 'u');
const INLINE_MARKER_END = /[.!?][ \t]+([`*_]*N\S*)$/;
const LEADING_MARKER_LINES = new RegExp(
  `^(?:[ \\t]*[\`*_]*${BOT_QUIET_MARKER}${MARKER_TAIL}[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n)*)+`,
  'u',
);

function withoutLeadingMarker(message: string): string {
  const start = message.trimStart();
  const prefix = LEADING_MARKER_LINES.exec(start) ?? INLINE_MARKER_START.exec(start);
  return prefix ? start.slice(prefix[0].length) : message;
}

function withoutTrailingMarker(message: string, matches: (text: string) => boolean): string {
  let end = message.trimEnd().length;
  const lastLineMatches = message.includes('\n', end) ? isQuietBotResult : matches;
  let skippedMarker = false;
  while (end > 0) {
    const start = message.lastIndexOf('\n', end - 1) + 1;
    const line = message.slice(start, end).trimEnd();
    const words = line.trimStart();
    // A partial marker is only possible on the line the model is still writing.
    const matchesMarker = skippedMarker ? isQuietBotResult : lastLineMatches;
    if (matchesMarker(words) || (skippedMarker && !words)) {
      skippedMarker = true;
      end = start - 1;
      continue;
    }
    const inline = INLINE_MARKER_END.exec(line);
    if (inline && matchesMarker(inline[1]!)) return message.slice(0, start + inline.index + 1);
    return skippedMarker ? message.slice(0, start + line.length) : message;
  }
  return skippedMarker ? '' : message;
}

/** Clean mixed replies after the reply's silence is decided. */
export function stripQuietBotMarker(message: string): string {
  if (!message.includes(BOT_QUIET_MARKER)) return message;
  const cleaned = withoutTrailingMarker(withoutLeadingMarker(message), isQuietBotResult);
  return cleaned.trim() && !isQuietBotResult(cleaned) ? cleaned : message;
}

const MARKER_DRESSING = /^[`*_]*/;

/** A possible whole marker while it is still arriving. */
function isGrowingMarker(words: string): boolean {
  const bare = words.replace(MARKER_DRESSING, '');
  return bare.length > 0 && (BOT_QUIET_MARKER.startsWith(bare) || isQuietBotResult(bare));
}

/** A bot chat's answer never draws its marker; streaming, what could still become it is held back. */
export function quietBotAnswer(words: string, { streaming }: { streaming: boolean }): { quiet: boolean; words: string } {
  if (streaming) return { quiet: false, words: withoutTrailingMarker(withoutLeadingMarker(words), isGrowingMarker) };
  if (!isQuietBotResult(words)) return { quiet: false, words: stripQuietBotMarker(words) };
  return { quiet: true, words: '' };
}

/** What a turn left, for nativeChatQuietTurns. */
export type QuietTurnFacts = {
  /** Its last agent words are the marker. */
  markerEnds: boolean;
  /** Other agent words stand in it (a report before the marker). */
  prose: boolean;
  /** A person typed into it. */
  asked: boolean;
  /** Settled cleanly: a failed, interrupted or unconfirmed turn keeps its bar. */
  settledQuietly: boolean;
  /** It left something to see: an image, a diff. */
  keeps: boolean;
};

/** Orca's nativeChatQuietTurns for one turn: its rows, "Worked for" bar and "Nothing to report" don't draw. */
export function isQuietTurn(facts: QuietTurnFacts): boolean {
  return facts.markerEnds && !facts.prose && !facts.asked && facts.settledQuietly && !facts.keeps;
}
