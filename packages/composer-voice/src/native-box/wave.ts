// fire: the listening wave for the iPhone's own message box: all that the dock's wave (VoiceSignalIndicator.tsx) is drawn
// with, so the app draws that one and none of its own.
import { buildVoiceFlowOpacity, buildVoiceFlowPoints } from '@/shared/control-dock-widgets/VoiceSignalIndicator';

const WAVE = '.se-voice-signal-indicator[data-voice-id-verdict]';

export interface WaveNow {
  /** Where the line is at each sample, in the wave's own box of 160 by 32. */
  wave: number[];
  /** How much of the line is seen: none in silence. */
  part: number;
  /** Its length about the centre, which runs out with a pause (turn-quiet.ts), and how faded it is meanwhile. */
  long: number;
  shade: number;
  /** The colour Voice ID gives it; else the app has the theme's. */
  ink: string | null;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

export function readWave(dock: HTMLElement, trail: readonly number[]): WaveNow {
  const root = dock.matches('.se-control-dock') ? dock : dock.querySelector<HTMLElement>('.se-control-dock');
  const own = (name: string, none: number) => { const value = parseFloat(root?.style.getPropertyValue(name) ?? ''); return Number.isFinite(value) ? value : none; };
  const read = root?.querySelector<HTMLElement>(WAVE);
  const verdict = read?.dataset.voiceIdVerdict;
  return {
    wave: buildVoiceFlowPoints(trail).map(({ y }) => Math.round(y * 100) / 100),
    part: round(buildVoiceFlowOpacity(trail)),
    long: round(Math.max(own('--fm-quiet-length', 1), own('--fm-quiet-end', 0) / 160)),
    shade: own('--fm-quiet-opacity', 1),
    ink: read && (verdict === 'rejecting' || verdict === 'accepted') ? getComputedStyle(read).color : null,
  };
}
