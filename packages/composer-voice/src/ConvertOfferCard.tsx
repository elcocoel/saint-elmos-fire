// fire host file: the line that offers to convert a file the agent can't see
// (attachment-convert.ts), right above the composer's chips. A line (@elmo/ui/NoticeLine): its
// words, Keep as file and Convert, and its ×; Escape, a press outside and the × keep the file as it is.
'use client';

import { NoticeLine } from '@elmo/ui/NoticeLine';
import { convertOfferWords, type ConvertFile } from './attachment-convert';

export function ConvertOfferCard({
  chatId,
  files,
  onConvert,
  onKeep,
}: {
  chatId: string;
  files: readonly ConvertFile[];
  onConvert: () => void;
  onKeep: () => void;
}) {
  return (
    <NoticeLine className="fm-convert-offer" onClose={onKeep} actions={
      <span className="fm-convert-offer-actions">
        <button type="button" className="fm-overlay-control fm-overlay-control--primary" onClick={onConvert}>
          Convert
        </button>
      </span>
    }>
      {convertOfferWords(files)}
    </NoticeLine>
  );
}
