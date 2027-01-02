// What the person pointed at, for the chat's message box: its picture, a file as any other there. What the agent reads about
// it goes along when the message is sent (fire_engine/browser/pointed.py).
import type { DraftAttachment } from '@elmo/composer-voice/ComposerAttachments';

export type Pointed = Readonly<{
  /** In the chat's own store. None: it couldn't be put there, and `error` says why. */
  file: DraftAttachment | null;
  name: string;
  error?: string;
  /** The person goes on pointing. */
  more: boolean;
}>;
