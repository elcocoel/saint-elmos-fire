// Reading what a chat has said aloud so far, so every reply's Play works. It is a background read nobody pressed for.
//
// The engine answers it once the chat's app has: an app still starting (right after an update, on a slow machine) takes
// longer than one read waits (speech-transport.ts). So a read that fails is asked again before the window says anything,
// and goes on being asked while the chat is open: what the window says leaves as soon as one gets through.

import { keepDetails } from './failure-details.ts';

export const MISSED_SPEECH = 'Some replies can’t play yet';
/** How long after each failed read the next one goes out; the last one again and again, once the window has said it. */
export const READ_AGAIN_MS: readonly number[] = [3_000, 10_000, 30_000];

export type MissedSpeechReader = Readonly<{
  /** Read one chat's speech. A read of the same chat that is still waiting for its next try gives way to this one. */
  read: (chat: string, ask: () => Promise<unknown>, show: (line: string | null) => void) => void;
  /** Stop asking for this chat (it was left), or for all of them. What is on its way is not reported. */
  stop: (chat?: string) => void;
}>;

export function createMissedSpeechReader(describe: (error: unknown) => string, waits: readonly number[] = READ_AGAIN_MS): MissedSpeechReader {
  const asking = new Map<string, { timer?: ReturnType<typeof setTimeout> }>();
  const stopOne = (chat: string) => {
    clearTimeout(asking.get(chat)?.timer);
    asking.delete(chat);
  };
  return {
    read(chat, ask, show) {
      stopOne(chat);
      const mine: { timer?: ReturnType<typeof setTimeout> } = {};
      asking.set(chat, mine);
      const attempt = (failures: number) => {
        void ask().then(
          () => {
            if (asking.get(chat) !== mine) return;
            asking.delete(chat);
            show(null);
          },
          (error: unknown) => {
            if (asking.get(chat) !== mine) return;
            if (failures === waits.length) {
              keepDetails(MISSED_SPEECH, describe(error));
              show(MISSED_SPEECH);
            }
            mine.timer = setTimeout(() => attempt(failures + 1), waits[Math.min(failures, waits.length - 1)]);
          },
        );
      };
      attempt(0);
    },
    stop(chat) {
      if (chat !== undefined) stopOne(chat);
      else for (const each of [...asking.keys()]) stopOne(each);
    },
  };
}
