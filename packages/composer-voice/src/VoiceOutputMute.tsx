// Fire host file: a button for Fire's own output mute, "the model's voice off,
// text only". It calls the lifted view model's toggleOutputMuted, which turns the session's volume down and
// tells the engine (setReplyMuted → the `output_mute` frame): the reply speaking now stops and no reply is
// rendered while muted; each muted reply keeps its Play, and Play unmutes. Listening and turn-taking carry on.
// The view model resets it when listening stops, so the button is live only while voice is.
//
// Placement: the voice bay's left column (Fire's VoiceControlsWidget, `.se-voice-settings-stack`), above the
// settings gear, with the ID control's footprint (Fire's `.se-voice-id-dock-toggle`): three controls left of
// the orb to match the three modes on its right. VoiceControlsWidget is Fire's generated copy, so the button
// is portalled into that column rather than added to its markup.
'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SpeakerSimpleHigh, SpeakerSimpleSlash } from '@phosphor-icons/react';

export type VoiceOutputMuteProps = Readonly<{
  outputMuted: boolean;
  listening: boolean;
  onToggle: () => void;
}>;

export function voiceOutputMuteCopy(outputMuted: boolean, listening: boolean): { label: string; title: string } {
  if (!listening) {
    return { label: 'Mute the spoken reply', title: 'Mute the spoken reply (when voice is on)' };
  }
  return outputMuted
    ? { label: 'Unmute the spoken reply', title: 'Spoken reply muted: text only. Tap to hear it again.' }
    : { label: 'Mute the spoken reply', title: 'Mute the spoken reply: text only. Listening carries on.' };
}

/** The button itself, in Fire's ID control's shape. Exported for tests. */
export function VoiceOutputMuteButton({ outputMuted, listening, onToggle }: VoiceOutputMuteProps) {
  const muted = listening && outputMuted;
  const copy = voiceOutputMuteCopy(muted, listening);
  return (
    <button
      type="button"
      className="se-voice-id-dock-toggle fm-voice-output-mute"
      aria-pressed={muted}
      aria-label={copy.label}
      title={copy.title}
      disabled={!listening}
      onClick={onToggle}
    >
      {muted ? <SpeakerSimpleSlash aria-hidden="true" /> : <SpeakerSimpleHigh aria-hidden="true" />}
    </button>
  );
}

/**
 * Puts the button at the top of the voice bay's left column, in the dock rendered beside this component
 * (the active pane's foot). Follows the column if Fire's dock re-creates it.
 */
export function VoiceOutputMute(props: VoiceOutputMuteProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);

  const attach = useCallback(() => {
    const scope = anchor.current?.parentElement;
    const stack = scope?.querySelector('[data-widget="control-dock"] .se-voice-settings-stack') as HTMLElement | null;
    setHost((current) => {
      if (current && stack && current.parentElement === stack) return current;
      current?.remove();
      if (!stack) return null;
      const next = document.createElement('span');
      next.className = 'fm-voice-output-mute-host';
      stack.prepend(next);
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    attach();
    const scope = anchor.current?.parentElement;
    if (!scope) return;
    const watcher = new MutationObserver((records) => {
      if (records.every((r) => (r.target as Element).closest?.('.fm-voice-output-mute-host'))) return;
      attach();
    });
    watcher.observe(scope, { childList: true, subtree: true });
    return () => {
      watcher.disconnect();
      setHost((current) => {
        current?.remove();
        return null;
      });
    };
  }, [attach]);

  return (
    <>
      <span ref={anchor} className="fm-voice-output-mute-anchor" aria-hidden="true" />
      {host ? createPortal(<VoiceOutputMuteButton {...props} />, host) : null}
    </>
  );
}
