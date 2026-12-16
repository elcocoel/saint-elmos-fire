// The design: the empty speech line is a fixed scale of time, the
// full width about a minute of audio. Each phrase's segment comes in at its real length (its clip's duration, known
// once the clip is decoded; a phrase whose clip isn't here isn't drawn), one after the other, and the head walks at
// the real speed of the sound. Nothing animates into place, and no placeholder size is ever drawn. Only once the
// segments fill the line do all of them compress, by one factor, eased. And the sounding phrase is lit in the reply's
// text the whole time it sounds, from the same phrase ranges the scrub uses. The setter is for trying values.

export type SpeechLineSettings = {
  /** Seconds of audio the line's full width stands for, until the segments fill it. */
  secondsAcross: number;
  /** How long the compression eases once the line is full, and its curve. */
  easeMs: number;
  easing: string;
  /** Light the sounding phrase in the text whenever a reply sounds (false: only once the line has been used). */
  followVoice: boolean;
};

export const SPEECH_LINE_SETTINGS_DEFAULTS: SpeechLineSettings = {
  secondsAcross: 60,
  easeMs: 600,
  easing: 'ease-in-out',
  followVoice: true,
};

/** The space between two segments, px. */
export const SPEECH_SEGMENT_GAP = 2;

let settings: SpeechLineSettings = SPEECH_LINE_SETTINGS_DEFAULTS;
const listeners = new Set<() => void>();

export const speechLineSettings = (): SpeechLineSettings => settings;
export function setSpeechLineSettings(next: Partial<SpeechLineSettings>): void {
  settings = { ...settings, ...next };
  for (const listener of listeners) listener();
}
export function subscribeSpeechLineSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Each segment's width, px: its clip's duration at the line's time scale while they all fit in `width`; past that,
 *  all scaled by one factor so they fill it exactly. */
export function segmentWidths(durations: readonly number[], width: number, s: SpeechLineSettings = settings): number[] {
  const perSecond = width > 0 ? width / s.secondsAcross : 0;
  const sizes = durations.map((seconds) => Math.max(0, seconds) * perSecond);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const room = width - SPEECH_SEGMENT_GAP * Math.max(0, sizes.length - 1);
  const factor = total > room ? Math.max(0, room) / total : 1;
  return sizes.map((size) => Math.max(2, size * factor));
}
