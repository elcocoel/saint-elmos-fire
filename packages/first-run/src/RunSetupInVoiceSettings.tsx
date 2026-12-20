// fire: "Run setup again" in Voice settings. Fire's
// settings section is lifted, so nothing in its markup changes: like the voice boxes list (VoiceBoxes.tsx), this card
// is portalled into Fire's settings stack whenever Voice settings is open, after the microphone and playback (beside
// them on a wide window, the layout approved 20 Dec: voice-boxes.css), in the stack's own card language. Mounted by the
// first run, so it shows only in a door that has one.
'use client';

import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const STACK = '.se-voice-settings-surface .voice-settings-card-stack';
const HOST = 'fm-setup-again-host';

export const RUN_SETUP_COPY = { title: 'Setup', run: 'Run setup again' } as const;

/** The card, given what its button does. Exported for tests. */
export function RunSetupCard({ onRun }: { onRun: () => void }) {
  return (
    <section className="settings-card fm-setup-again" aria-label={RUN_SETUP_COPY.title}>
      <div className="settings-card__header">
        <div className="settings-card__title"><span>{RUN_SETUP_COPY.title}</span></div>
      </div>
      <div className="settings-card__body fm-setup-again-body">
        <button type="button" className="fm-overlay-control" data-run-setup="" onClick={onRun}>{RUN_SETUP_COPY.run}</button>
      </div>
    </section>
  );
}

export function RunSetupInVoiceSettings({ onRun }: { onRun: () => void }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let frame = 0;
    const attach = () => {
      frame = 0;
      const stack = document.querySelector(STACK);
      // After the microphone and playback; a stack without them: after the voice boxes, else last.
      const after = stack?.querySelector(':scope > .voice-device-settings') ?? stack?.querySelector(':scope > .fm-voice-boxes-host') ?? null;
      setHost((current) => {
        if (current && stack && current.parentElement === stack && (!after || current.previousElementSibling === after)) return current;
        current?.remove();
        if (!stack) return null;
        const next = document.createElement('div');
        next.className = HOST;
        if (after) after.after(next);
        else stack.appendChild(next);
        return next;
      });
    };
    attach();
    const watcher = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(attach);
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    return () => {
      watcher.disconnect();
      if (frame) cancelAnimationFrame(frame);
      setHost((current) => {
        current?.remove();
        return null;
      });
    };
  }, []);
  return host ? createPortal(<RunSetupCard onRun={onRun} />, host) : null;
}
