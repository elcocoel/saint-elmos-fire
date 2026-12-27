// A microphone Fire can't use, as the line over the composer: what happened, then what to do, never the browser's own words
// ("NotFoundError: Requested device not found"). Those stay behind the line's Copy, with Fire's version and the system.

import { keepDetails } from './failure-details.ts';

export const MICROPHONE = {
  refused: 'Allow the microphone in system settings',
  missing: 'Connect a microphone',
  silent: 'Microphone busy? Close other apps',
  unknown: 'Microphone didn’t start. Ask your AI why',
} as const;

/** How the voice session begins its words when the microphone is what failed (conversation-session.ts, start). */
const FROM_THE_MICROPHONE = /^Microphone setup failed: /;
/** The browser's names for it (DOMException, older ones too). OverconstrainedError is "no microphone": the session asks a
 *  last time for any microphone at all, and Safari on a Mac without one answers that with it. */
const KNOWN: readonly (readonly [RegExp, string])[] = [
  [/\b(NotAllowedError|PermissionDeniedError|SecurityError)\b/, MICROPHONE.refused],
  [/\b(NotFoundError|DevicesNotFoundError|OverconstrainedError|ConstraintNotSatisfiedError)\b/, MICROPHONE.missing],
  [/\b(NotReadableError|TrackStartError|AbortError)\b/, MICROPHONE.silent],
];

/** The line for a failure of the microphone, or null when `words` are about something else. */
export function microphoneFailure(words: string): string | null {
  if (!FROM_THE_MICROPHONE.test(words)) return null;
  const line = KNOWN.find(([mark]) => mark.test(words))?.[1] ?? MICROPHONE.unknown;
  keepDetails(line, words);
  return line;
}
