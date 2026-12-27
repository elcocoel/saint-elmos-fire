// The machine's own words behind a line over the composer: the line says what happened and what to do, its Copy takes these too.

const details = new Map<string, string>();
let about = '';

export function keepDetails(line: string, words: string): void {
  details.set(line, words);
  // Asked now: a browser lets a press write to the clipboard only at once.
  if (!about) void fetch('/api/about').then((answer) => answer.json()).then((said) => { about = typeof said?.about === 'string' ? said.about : ''; }).catch(() => {});
}

/** What Copy takes for a line: itself, and the machine's words behind it when there are any. */
export function copyOf(line: string): string {
  const words = details.get(line);
  return words ? [line, [words, about].filter(Boolean).join('\n')].join('\n\n') : line;
}

/** Names a browser gives a failure ("TimeoutError: signal timed out", "TypeError: Failed to fetch"). A plain Error carries
 *  a sentence somebody wrote. */
const BROWSERS_OWN = /^(TypeError|SyntaxError|RangeError|ReferenceError|[A-Za-z]*(Timeout|Abort|Network|NotAllowed|InvalidState|Security|DataClone|Encoding|NotSupported|Operation)Error)$/;

/** A failure as one line: the sentence it carries, or `line` when it is only the browser's name for it, which Copy keeps. */
export function failureLine(error: unknown, line: string): string {
  if (typeof error === 'string') return error.trim() || line;
  const { name, message } = (error ?? {}) as { name?: unknown; message?: unknown };
  const words = typeof message === 'string' ? message.trim() : '';
  if (typeof name === 'string' && BROWSERS_OWN.test(name)) {
    keepDetails(line, words ? `${name}: ${words}` : name);
    return line;
  }
  return words || line;
}
