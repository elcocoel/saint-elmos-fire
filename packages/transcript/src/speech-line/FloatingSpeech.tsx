// The floating player: while a reply plays or is paused and its own speech line is out of view, the
// same controls float just above the composer, slightly see-through, wherever the chat is scrolled. The reply's line
// stays where it is; once it is in view again the floating one goes, so only one is ever on screen. It is the same
// component, fed the same playback control and the same SpeechLine (one source of truth: the playback authority).
'use client';

import { useEffect, useRef, useState } from 'react';

import { SpeechPlaybackControls, type TurnPlaybackControl } from '@/shared/transcript-widgets';
import { motionReduced } from '@elmo/ui/reduced-motion';

/** The reply's own line in the chat (the floating copy carries the same key and is left out). */
function ownLine(root: HTMLElement, messageKey: string): Element | null {
  for (const line of root.querySelectorAll('[data-speech-message]')) {
    if (line.getAttribute('data-speech-message') === messageKey && !line.closest('[data-speech-floating]')) return line;
  }
  return null;
}

/** How long the floating player takes to fade in or out (the composer's ease). */
const FADE_MS = 160;

export function FloatingSpeech({ current, viewport }: {
  /** The sounding reply and its controls; null when nothing sounds. */
  current: { messageKey: string; playback: TurnPlaybackControl } | null;
  /** The chat's scroll viewport. */
  viewport: () => HTMLElement | null;
}) {
  const messageKey = current?.messageKey ?? null;
  const [ownInView, setOwnInView] = useState(true);
  useEffect(() => {
    setOwnInView(true);
    const root = viewport();
    if (!messageKey || !root || typeof IntersectionObserver === 'undefined') return;
    let watched: Element | null = null;
    const seen = new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.target === watched) setOwnInView(entry.isIntersecting);
    }, { root });
    const watch = () => {
      const line = ownLine(root, messageKey);
      if (line === watched) return;
      if (watched) seen.unobserve(watched);
      watched = line;
      if (line) seen.observe(line);
      else setOwnInView(false); // folded away, or not drawn yet: the floating one is the way to it
    };
    watch();
    const rows = new MutationObserver(watch);
    rows.observe(root, { childList: true, subtree: true });
    return () => {
      rows.disconnect();
      seen.disconnect();
    };
  }, [messageKey, viewport]);

  // Shown, it fades in; hidden (its line in view, or the reply ended), it fades out with the controls it last had.
  const shown = current !== null && !ownInView;
  const last = useRef(current);
  if (shown) last.current = current;
  const [leaving, setLeaving] = useState(false);
  const [wasShown, setWasShown] = useState(shown);
  if (shown !== wasShown) {
    setWasShown(shown);
    setLeaving(!shown);
  }
  useEffect(() => {
    if (!leaving) return;
    const reduced = motionReduced();
    const timer = setTimeout(() => setLeaving(false), reduced ? 0 : FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const drawn = shown ? current : leaving ? last.current : null;
  if (!drawn) return null;
  return (
    <div className="fm-speech-floating" data-speech-floating="" data-leaving={shown ? undefined : ''}>
      <div className="fm-speech-floating-surface">
        <SpeechPlaybackControls playback={drawn.playback} />
      </div>
    </div>
  );
}
