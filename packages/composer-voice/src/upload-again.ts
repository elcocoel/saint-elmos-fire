// fire host file: a file whose upload the line cut off goes up by itself once the line is back.
//
// Signal lost, the computer briefly away, the phone locked, the page covered: the file is fine and still here, so its chip
// stays the uploading one and the same upload (web-agent-session-attachment-upload.ts) runs again. The engine's staged
// count and a waiting send see an upload still running, so the words beside it, spoken or typed, wait for it and go once,
// with it. A refusal (too big, a kind the app doesn't take, a chat that is gone) fails at once, as before, with Retry.
//
// The line is back when the page's feed says so (view-changes.ts, on every reconnect), when the page or the network
// returns (phone-voice-recovery.ts's hints), or at the next try, every few seconds while the file waits. While nothing gets
// through it waits as long as it takes; tries that did get through and still broke are counted, and the last one fails
// the upload with its reason.
'use client';

import { AttachmentLineError, uploadAgentSessionAttachment, type AgentSessionAttachmentUploadCommitResult } from '@elmo/orca-client/orca/web-agent-session-attachment-upload';
import { onViewChange } from '@elmo/ui/view-changes';
import { browserRouteWake, ROUTE_WATCH_EVERY_MS } from './phone-voice-recovery';

/** Tries in a row that reached the engine and still broke. */
const BROKEN_TRIES = 5;
/** A call unanswered this long as the feed reconnects went out on the line that was lost. */
const STALE_CALL_MS = 10_000;

/** The next moment worth a try. Resolves early when `signal` aborts. */
function lineBack(signal: AbortSignal, everyMs: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      offFeed();
      offWake();
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, everyMs);
    const offFeed = onViewChange('attachments', done);
    const offWake = browserRouteWake(done);
    signal.addEventListener('abort', done);
  });
}

/** One try, given up when the feed reconnects while a call of it hangs on the old line. */
async function once(sessionId: string, file: Blob, name: string, signal: AbortSignal): Promise<AgentSessionAttachmentUploadCommitResult> {
  const own = new AbortController();
  const stop = () => own.abort();
  signal.addEventListener('abort', stop);
  let asked = Date.now();
  const offFeed = onViewChange('attachments', () => { if (Date.now() - asked > STALE_CALL_MS) stop(); });
  try {
    return await uploadAgentSessionAttachment(sessionId, file, name, {
      signal: own.signal,
      fetchImpl: (...call) => { asked = Date.now(); return fetch(...call); },
    });
  } catch (error) {
    if (own.signal.aborted && !signal.aborted) throw new AttachmentLineError('The connection was lost.', true);
    throw error;
  } finally {
    offFeed();
    signal.removeEventListener('abort', stop);
  }
}

/** Uploads `file`, again each time the line cut it off. `waiting`: it waits for the line, or goes on. */
export async function uploadUntilStored(
  sessionId: string,
  file: Blob,
  name: string,
  signal: AbortSignal,
  waiting: (waits: boolean) => void,
  everyMs = ROUTE_WATCH_EVERY_MS,
): Promise<AgentSessionAttachmentUploadCommitResult> {
  for (let broken = 0; ;) {
    try {
      return await once(sessionId, file, name, signal);
    } catch (error) {
      if (signal.aborted || !(error instanceof AttachmentLineError)) throw error;
      broken = error.reached ? broken + 1 : 0;
      if (broken >= BROKEN_TRIES) throw error;
      waiting(true);
      await lineBack(signal, everyMs);
      signal.throwIfAborted();
      waiting(false);
    }
  }
}
