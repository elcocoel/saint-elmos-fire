// fire host file: Copy on a line that says what went wrong, over the message box: the words, with what the line leaves out
// (failure-details.ts). In the window only; the HUD has the line alone.
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { copyError } from '@elmo/ui/copy-error';
import { copyOf } from './failure-details';

/** Copy for any line above the message box (ComposerLine). */
export function useCopyFailures(): ((line: string) => void) | undefined {
  const lifecycle = useChatLifecycle();
  if (!lifecycle) return undefined;
  return (line) => void copyError(copyOf(line), lifecycle.notify);
}

export function useCopyFailure(line: string | null | undefined): (() => void) | undefined {
  const copy = useCopyFailures();
  return copy && line ? () => copy(line) : undefined;
}
