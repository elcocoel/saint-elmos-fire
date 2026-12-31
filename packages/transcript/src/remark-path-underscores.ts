// Fire's own: the `_` in a path written in an agent's words is part of its name. Markdown reads `/src/__init__.py` and
// `src/__tests__/a.ts` as bold words, so the path lost its underscores and no longer linked. An underscore that opens or
// closes emphasis around a path (`_src/a.ts_`), and any word that is no path (`_yes_/_no_`), stays Markdown's.
import type { Construct, State } from 'micromark-util-types';
import type { Processor } from 'unified';

const UNDERSCORE = 95;
/** No path in a sentence is longer; it keeps a line full of underscores cheap. */
const LONGEST = 1024;

const ROOTED = /^(?:~|\.{1,2})?[\\/][^\\/]|^[A-Za-z]:[\\/]/;
const FILE_END = /\.[A-Za-z]\w*(?::\d+){0,2}$/;

/** Whether the underscores between `before` and `after` (one word's two halves) are part of a path's name. */
export function underscoresOfPath(before: string, run: string, after: string): boolean {
  // The word ends here: a path's own last underscore reads the same either way, and a closing one stays one.
  if (!/^[.-]*[\p{L}\p{N}\\/]/u.test(after)) return false;
  const start = before.replace(/^[([{'"*]+/, '');
  const end = after.replace(/[)\]}'"*_.,;:!?]+$/, '');
  if (/[\\/]/.test(start)) return ROOTED.test(start) || FILE_END.test(end) || /[\\/]$/.test(end);
  // A path that starts with its underscores (`__tests__/a.ts`), or its first folder's last ones.
  return FILE_END.test(end) && (start === '' ? run === '__' && /^[\w-]*?__[\\/]/.test(after) : /^__[^_]/.test(start) && /^[\\/]/.test(after));
}

const pathUnderscores: Construct = {
  name: 'pathUnderscores',
  tokenize(effects, ok, nok) {
    let before = '';
    const now = this.now();
    for (let at = this.events.length - 1; at >= 0 && before.length < LONGEST; at -= 1) {
      before = this.sliceSerialize({ start: this.events[at][1].start, end: now });
      if (/\s/.test(before)) break;
    }
    before = before.slice(before.search(/\S*$/));
    let run = '';
    let after = '';
    let left = 0;
    const word: Construct = {
      partial: true,
      tokenize(ahead, _found, done) {
        const read: State = (code) => {
          if (code === null || code <= 32 || after.length === LONGEST) return done(code);
          if (code === UNDERSCORE && after === '') run += '_';
          else after += String.fromCharCode(code);
          ahead.consume(code);
          return read;
        };
        return (code) => { ahead.enter('data'); return read(code); };
      },
    };
    const name: State = (code) => {
      if (left === 0) { effects.exit('data'); return ok(code); }
      left -= 1;
      effects.consume(code);
      return name;
    };
    return effects.check(word, nok, (code) => {
      if (!underscoresOfPath(before, run, after)) return nok(code);
      left = run.length;
      effects.enter('data');
      return name(code);
    });
  },
};

export function remarkPathUnderscores(this: Processor): void {
  ((this.data() as { micromarkExtensions?: object[] }).micromarkExtensions ??= []).push({ text: { [UNDERSCORE]: pathUnderscores } });
}
