// A microphone Fire can't use, as the line over the composer: what happened, then what to do, never the browser's own words
// ("NotFoundError: Requested device not found"). Those stay behind the line's Copy, with Fire's version and the system.

export const MICROPHONE = {
  refused: 'Fire isn’t allowed to use the microphone. Allow it in the system’s privacy settings, then press the microphone button again.',
  missing: 'Fire can’t find a microphone. Connect one, then press the microphone button again.',
  silent: 'The microphone isn’t answering. Another app may be using it: close that app, then press the microphone button again.',
  unknown: 'The microphone didn’t start, and Fire doesn’t recognise why. Copy the details and ask your AI.',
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

const details = new Map<string, string>();
let about = '';

/** The line for a failure of the microphone, or null when `words` are about something else. */
export function microphoneFailure(words: string): string | null {
  if (!FROM_THE_MICROPHONE.test(words)) return null;
  const line = KNOWN.find(([mark]) => mark.test(words))?.[1] ?? MICROPHONE.unknown;
  details.set(line, words);
  // Asked now: a browser lets a press write to the clipboard only at once.
  if (!about) void fetch('/api/about').then((answer) => answer.json()).then((said) => { about = typeof said?.about === 'string' ? said.about : ''; }).catch(() => {});
  return line;
}

/** What Copy takes for a line: itself, and the machine's words behind it when there are any. */
export function copyOf(line: string): string {
  const words = details.get(line);
  return words ? [line, [words, about].filter(Boolean).join('\n')].join('\n\n') : line;
}
