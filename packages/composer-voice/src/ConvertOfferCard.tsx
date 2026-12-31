// fire host file: the offer to convert a file the agent can't see (attachment-convert.ts), on the line above the
// message box (@elmo/ui/NoticeLine, fm-attention-line): its words, Convert, and its ×; Escape, a press outside and the ×
// keep the file as it is. One line per chat, whatever came in.
'use client';

import { NoticeLine } from '@elmo/ui/NoticeLine';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { convertOffered, convertOfferWords, dismissConversion, useOfferedFiles, type ConvertFile, type ConvertHost } from './attachment-convert';

export function ConvertOfferCard({ files, onConvert, onKeep }: {
  files: readonly ConvertFile[];
  onConvert: () => void;
  onKeep: () => void;
}) {
  return (
    <NoticeLine tone="notice" className="fm-attention-line" onClose={onKeep} actions={
      <button type="button" className="fm-overlay-control fm-overlay-control--primary" onClick={onConvert}>
        Convert
      </button>
    }>
      {convertOfferWords(files)}
    </NoticeLine>
  );
}

/** The open chat's offer, while its files are in the draft. */
export function ConvertOfferLine({ sessionId, attachments, onRemove, onSettled }: {
  sessionId: string | null;
  attachments: readonly ConvertFile[];
  onRemove: ConvertHost['remove'];
  onSettled: ConvertHost['settle'];
}) {
  const files = useOfferedFiles(sessionId, attachments);
  const notify = useChatLifecycle()?.notify;
  if (!sessionId || !files.length) return null;
  return <ConvertOfferCard files={files} onKeep={() => dismissConversion(sessionId)}
    onConvert={() => convertOffered(sessionId, { remove: onRemove, settle: onSettled, notify: (text) => notify?.(text) })} />;
}
