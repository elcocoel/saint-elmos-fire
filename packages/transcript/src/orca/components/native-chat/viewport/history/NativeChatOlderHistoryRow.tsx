// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/viewport/history/NativeChatOlderHistoryRow.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's words without its i18n; Fire's skin (the label style and tokens of Fire's
// own "Load earlier" button) in place of Orca's Button and chat colours. Fire's scroller is not positioned, so a
// zero-height wrapper holds the band at the top of the scrolled content, over the transcript's top padding (40 px).
'use client';

import { useEffect, useState } from 'react';
import type { NativeChatOlderHistoryAutoload } from './use-native-chat-older-history-autoload';

/** Pages that land quickly (local reads) should not flash a label. */
const LOADING_LABEL_DELAY_MS = 200;

const LABEL_CLASS = 'font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]';

function DelayedLoadingLabel() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), LOADING_LABEL_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return visible ? <>Loading earlier messages…</> : null;
}

/** Keep the sentinel directly under the scroller; offer manual loading only after auto-loading stops. */
export function NativeChatOlderHistoryRow({
  olderHistory,
  loadingEarlier,
}: {
  olderHistory: NativeChatOlderHistoryAutoload;
  loadingEarlier: boolean;
}) {
  return (
    // Stay out of flow so adding or removing the history row cannot shift the transcript.
    <div className="relative h-0" data-older-history="">
      <div ref={olderHistory.sentinelRef} className="absolute inset-x-0 top-0 flex h-10 items-center justify-center">
        {olderHistory.isAutoLoadEnabled ? (
          <span role="status" aria-live="polite" className={LABEL_CLASS}>
            {loadingEarlier ? <DelayedLoadingLabel /> : null}
          </span>
        ) : (
          <button
            type="button"
            onClick={olderHistory.loadEarlierManually}
            disabled={loadingEarlier}
            className={`${LABEL_CLASS} hover:text-[var(--text-secondary)] disabled:opacity-50`}
          >
            {loadingEarlier ? 'Loading…' : 'Load earlier messages'}
          </button>
        )}
      </div>
    </div>
  );
}
