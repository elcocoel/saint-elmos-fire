// fire: why a download failed, wherever one is listed (setup's list, Voice settings): the engine's sentence, and Copy, which
// takes the machine's text with it for whoever has to diagnose it (engine/fire_engine/boxes/said.py). It is the transcript's
// line for a failed reply with other words in it, unboxed.
'use client';

import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { OrcaNoticeRow } from '@elmo/transcript/orca/components/native-chat/OrcaNoticeRow';
import { shortOf, type Failure } from './downloads';

/** What Copy puts on the clipboard: the whole sentence, then the machine's text (Fire's version last). */
export const copyText = (sentence: string, details: string): string => [sentence, details].filter(Boolean).join('\n\n');

export function FailedLine({ failure, press, card, quiet, className, id }: {
  failure: Failure;
  /** The button beside it that fetches again, where it isn't called Retry. */ press?: string;
  /** In a card, beside its button: the short sentence. Copy takes the whole one. */ card?: boolean;
  /** It works, but for one thing: in the words' own colour, not a failure's. */ quiet?: boolean;
  className?: string; id?: string;
}) {
  const notify = useChatLifecycle()?.notify;
  const named = (words: string) => (press ? words.replace(/\b([Pp]ress) Retry\b/g, `$1 ${press}`) : words);
  const sentence = named(failure.error);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText(sentence, failure.errorDetails));
      notify?.('Error copied');
    } catch {
      notify?.('Couldn’t copy');
    }
  };
  return <div id={id} className={['fr-failed-line', quiet && 'fr-failed-line--quiet', className].filter(Boolean).join(' ')} role="status">
    <OrcaNoticeRow notice={{ look: 'line', tone: null, text: card ? named(shortOf(failure)) : sentence }} onCopy={() => void copy()} />
  </div>;
}
