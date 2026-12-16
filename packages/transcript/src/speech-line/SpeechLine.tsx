// The playback line under a sounding reply, between its pause/play and stop buttons.
// A line the pointer can drag anywhere along: clicking and dragging moves the cursor and highlights the sentence in the
// text, so a message can be scanned quickly.
//
// One segment per spoken phrase (a sentence, as the voice says it). The line is
// a fixed scale of time (speech-line-settings.ts: the full width about a minute of audio); each phrase's segment comes
// in at its real length, its clip's duration, once the clip is decoded (a phrase whose clip isn't here isn't drawn),
// one after the other, and nothing animates into place. Once they fill the line, all compress by one factor, eased.
// The head sits in the sounding phrase and walks through it at the speed of the sound; when the voice is ahead of the
// generation it waits at the end of the last heard segment. Every segment draws its fill the same one way, a heard
// fraction (0 ahead, 1 heard, the sound's progress while sounding), so a phrase boundary changes nothing but that
// number (a gradient shorthand on the sounding segment would reset its background colour to transparent, a blink at
// every boundary). Press anywhere and drag: the head follows the pointer, and the phrase under it is lit in
// the reply's text (a band drawn behind the words: nothing in the page moves); release, or a click, plays from that phrase's start.
// Left and Right step a phrase while the line has focus (a paused reply moves and stays paused). The light follows the
// phrase the voice is saying (like subtitles), and only while it is saying it: nothing is lit while
// the reply is paused, waiting for its next phrase, stopped or finished, unless the line is being dragged.
// A muted reply counts as not playing: no lit phrase and a still head, both back if it's unmuted mid-reply.
'use client';

import { useScopedCommands } from '@elmo/surface/keys';
import { useFrameLatest } from '@elmo/ui/frame-latest';
import { ok } from '@elmo/surface/command-kit';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';

import {
  ensureAudioContext,
  isEndpointOutputMuted,
  messagePhrases,
  seekMessage,
  soundingProgress,
  stepMessage,
  subscribeOutputMuted,
  subscribePlaybackObservers,
} from '@/shared/voice-web/playback-authority';
import { usePhraseTexts } from './phrase-texts';
import { drawSentenceBand } from './sentence-band';
import { sentenceRanges } from './sentence-ranges';
import { segmentWidths, speechLineSettings, subscribeSpeechLineSettings } from './speech-line-settings';
import './speech-line.css';

/** The phrase lit in the text: the dragged one while dragging, else the one the voice is saying right now (playing,
 *  not paused or waiting), when the light follows the voice; -1 for none. */
export function litPhrase({ dragged, current, playing, follows }: { dragged: number | null; current: number; playing: boolean; follows: boolean }): number {
  if (dragged !== null) return dragged;
  return follows && playing ? current : -1;
}

/** The one lit sentence on the page, and the line that lit it: a line sets it, and clears only its own (one reply's
 *  line going quiet never clears another's). The band is drawn from the text's geometry (sentence-band.ts). */
let litBy: object | null = null;
let litRange: Range | null = null;
export const litSentence = (): Range | null => litRange;
export function lightSentence(owner: object, range: Range | null, root: HTMLElement | null = null): void {
  if (range) {
    litBy = owner;
    litRange = range;
    drawSentenceBand(root, range);
  } else if (litBy === owner || litBy === null) {
    litBy = null;
    litRange = null;
    drawSentenceBand(null, null);
  }
}

/** Each phrase's clip duration, kept once seen: the authority drops a heard phrase's audio, its segment stays. */
const clipSeconds = new WeakMap<object, number>();
function durationOf(phrase: { readonly buffer: { readonly duration: number } | null }): number | undefined {
  if (phrase.buffer) clipSeconds.set(phrase, phrase.buffer.duration);
  return clipSeconds.get(phrase);
}

/** The last phrase (of the drawn ones) the voice has finished: completed or skipped; -1 for none. */
function lastHeard(phrases: readonly { state: string }[], drawn: number): number {
  for (let index = drawn - 1; index >= 0; index -= 1) {
    if (phrases[index]!.state === 'completed' || phrases[index]!.state === 'skipped') return index;
  }
  return -1;
}

/** Not the reply's words: its eyebrow, its controls, a code block's buttons. */
const notWords = (root: Element) => (element: Element) =>
  element.parentElement === root && element === root.firstElementChild
    || element.getAttribute('aria-label') === 'Message speech controls'
    || element.tagName === 'BUTTON';

export function SpeechLine({ conversationKey, chatId, messageKey }: { conversationKey: string; chatId: string | null; messageKey: string }) {
  const lineRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLSpanElement | null>(null);
  const [width, setWidth] = useState(0);
  const settings = useSyncExternalStore(subscribeSpeechLineSettings, speechLineSettings, speechLineSettings);
  const headRef = useRef<HTMLSpanElement | null>(null);
  const [revision, setRevision] = useState(0);
  const [drag, setDrag] = useState<{ index: number; x: number; pointer: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [engaged, setEngaged] = useState(false);

  useEffect(
    () => subscribePlaybackObservers({
      onFloorChange: () => {},
      onQueueChange: () => {},
      onOutputTurnChange: () => {},
      onItemChange: (item) => { if (item.conversationKey === conversationKey) setRevision((n) => n + 1); },
    }),
    [conversationKey],
  );
  const phrases = useMemo(() => { void revision; return messagePhrases(conversationKey, messageKey); }, [conversationKey, messageKey, revision]);
  const current = phrases.findIndex((phrase) => phrase.state === 'playing' || phrase.state === 'paused');
  // A muted reply plays on silently: nobody hears it, so its head stands still and nothing is lit until it's unmuted.
  const muted = useSyncExternalStore(
    (changed) => subscribeOutputMuted((key) => { if (key === conversationKey) changed(); }),
    () => isEndpointOutputMuted(conversationKey),
    () => isEndpointOutputMuted(conversationKey),
  );
  const heard = current !== -1 && phrases[current]!.state === 'playing' && !muted;
  const heardAt = useRef<number | null>(null);
  // Drawn: the phrases in order up to the first whose clip has never been decoded (the sounding one always has).
  const known = phrases.map(durationOf);
  const firstMissing = known.findIndex((seconds) => seconds === undefined);
  const drawn = firstMissing === -1 ? phrases.length : firstMissing;
  const durations = known.slice(0, drawn) as number[];
  const heardUpTo = current !== -1 ? current : lastHeard(phrases, drawn) + 1;
  const words = usePhraseTexts(chatId, phrases[0]?.identity.turnId, phrases.length);
  const texts = phrases.map((phrase) => words?.get(phrase.identity.sequence ?? Number.NaN) ?? null);
  const lit = litPhrase({
    dragged: drag ? drag.index : null,
    current,
    playing: heard,
    follows: settings.followVoice || engaged,
  });
  const widths = segmentWidths(durations, width, settings);

  // The line's width (the time scale, and the point where the segments start to compress), before the first paint.
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    setWidth(track.clientWidth);
    const observer = new ResizeObserver(() => setWidth(track.clientWidth));
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  // The head: in the sounding phrase, as far through it as the sound is (or under the pointer while dragging).
  useEffect(() => {
    const line = lineRef.current;
    const head = headRef.current;
    if (!line || !head) return;
    let frame = 0;
    const place = () => {
      const segments = line.querySelectorAll<HTMLElement>('[data-speech-segment]');
      let x: number | null = null;
      if (drag) x = drag.x;
      else if (current !== -1 && segments[current]) {
        const segment = segments[current]!;
        if (muted && heardAt.current !== null) x = heardAt.current;
        else {
          // The conversation's sounding phrase, only if it is this line's: on the frames after the next reply starts,
          // its progress (about 0) blipped this line's head back to the start of its segment.
          const sounding = soundingProgress(conversationKey);
          const fraction = sounding?.key === phrases[current]?.key ? sounding.fraction : 1;
          segment.style.setProperty('--fm-progress', String(fraction));
          x = segment.offsetLeft + fraction * segment.offsetWidth;
        }
      } else if (heardUpTo > 0 && segments[heardUpTo - 1]) {
        // Waiting for the next phrase's clip: the head stays at the end of the last heard segment.
        const segment = segments[heardUpTo - 1]!;
        x = segment.offsetLeft + segment.offsetWidth;
      }
      // Muted, the head (and the heard fill) hold where the voice was last heard; the sound runs on unheard.
      if (!muted || heardAt.current === null) heardAt.current = x;
      head.style.opacity = x === null ? '0' : '';
      if (x !== null) head.style.transform = `translate(calc(${x}px - 50%), -50%)`;
      if (current !== -1 && !drag) frame = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(frame);
  }, [conversationKey, current, muted, heardUpTo, drag, revision, words, phrases]);

  // The lit sentence in the reply's text; cleared the moment nothing is lit, and when the line goes.
  const owner = useRef({});
  const textsKey = texts.join('\u0000');
  useEffect(() => {
    const root = lineRef.current?.closest('[aria-label="Message speech controls"]')?.parentElement ?? null;
    const text = lit === -1 || !root ? null : texts[lit];
    const range = text && root ? sentenceRanges(root, texts.map((t) => t ?? ''), notWords(root))[lit] ?? null : null;
    lightSentence(owner.current, range, root as HTMLElement | null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lit, textsKey]);
  useEffect(() => { const mine = owner.current; return () => lightSentence(mine, null); }, []);

  const at = (clientX: number): { index: number; x: number } => {
    const line = lineRef.current!;
    const box = line.getBoundingClientRect();
    const segments = [...line.querySelectorAll<HTMLElement>('[data-speech-segment]')];
    const last = segments[segments.length - 1];
    const end = last ? last.offsetLeft + last.offsetWidth : box.width;
    const x = Math.max(0, Math.min(end, clientX - box.left));
    const index = segments.findIndex((segment) => x <= segment.offsetLeft + segment.offsetWidth + 1);
    return { index: index === -1 ? segments.length - 1 : index, x };
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drawn === 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    setEngaged(true);
    setDrag({ ...at(event.clientX), pointer: event.pointerId });
  };
  // A move measures the line and renders once per frame, from its latest position (not once per pointer event).
  const moveFrame = useFrameLatest((move: { x: number; pointer: number; touch: boolean }) => {
    if (drag && move.pointer === drag.pointer) setDrag({ ...at(move.x), pointer: drag.pointer });
    else if (!drag && !move.touch) setHover(at(move.x).index);
  });
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    moveFrame.push({ x: event.clientX, pointer: event.pointerId, touch: event.pointerType === 'touch' });
  };
  const endDrag = () => { moveFrame.cancel(); setDrag(null); };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    moveFrame.cancel();
    const { index } = at(event.clientX);
    setDrag(null);
    ensureAudioContext();
    seekMessage(conversationKey, messageKey, index, true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      endDrag();
      return;
    }
  };
  // speech.step from this line's keys (the window as data), before the sounding reply's own.
  useScopedCommands('speech line', lineRef, {
    'speech.step': { description: 'Step the reply that is sounding to its next phrase (direction 1) or the one before (-1), as → and ← do.',
      properties: { direction: { type: 'number', description: '1: the next phrase; -1: the one before.' } }, required: ['direction'],
      run: (args) => {
        const direction = Number(args.direction) < 0 ? -1 : 1;
        setEngaged(true);
        ensureAudioContext();
        stepMessage(conversationKey, messageKey, direction);
        return ok({ said: direction > 0 ? 'The next phrase.' : 'The phrase before.' });
      } },
  });

  const count = phrases.length;
  return (
    <div
      ref={lineRef}
      className="fm-speech-line"
      data-speech-message={messageKey}
      role="slider"
      tabIndex={0}
      aria-label="Sentence"
      aria-valuemin={1}
      aria-valuemax={Math.max(1, count)}
      aria-valuenow={current === -1 ? undefined : current + 1}
      aria-valuetext={current === -1 ? undefined : `Sentence ${current + 1} of ${count}`}
      data-dragging={drag ? '' : undefined}
      data-muted={muted ? '' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onPointerLeave={() => { if (!drag) moveFrame.cancel(); setHover(null); }}
      onKeyDown={onKeyDown}
    >
      <span
        ref={trackRef}
        className="fm-speech-line-track"
        aria-hidden="true"
        style={{ '--fm-speech-ease': `${settings.easeMs}ms`, '--fm-speech-easing': settings.easing } as CSSProperties}
      >
        {phrases.slice(0, drawn).map((phrase, index) => (
          <span
            key={phrase.key}
            className="fm-speech-line-segment"
            data-speech-segment=""
            data-heard={index < heardUpTo ? '' : undefined}
            data-sounding={index === current ? '' : undefined}
            data-chosen={drag?.index === index ? '' : undefined}
            data-hover={!drag && hover === index ? '' : undefined}
            // The sounding segment's fraction is the head loop's to write; the others are 1 (heard) or 0 (ahead).
            style={(index === current ? { width: widths[index] } : { width: widths[index], '--fm-progress': index < heardUpTo ? 1 : 0 }) as CSSProperties}
          />
        ))}
      </span>
      <span ref={headRef} className="fm-speech-line-head" aria-hidden="true" />
    </div>
  );
}
