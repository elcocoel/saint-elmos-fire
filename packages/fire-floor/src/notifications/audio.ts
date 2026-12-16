import { ensureAudioContext } from '@/shared/voice-web/playback-authority';

// Share the page's voice output: notification contexts and HTMLAudioElement
// playback must not compete with the microphone for WebKit's audio session.
const notes: Record<string, readonly number[]> = {
  system: [784, 1047], 'two-tone': [659, 880], bong: [294], thump: [147], blip: [988],
  sonar: [523, 440], blop: [392, 330], ding: [1175], clack: [196, 659], beep: [880],
};

export function playTone(preset: string, volume: number) {
  const context = ensureAudioContext();
  if (!context) return;
  const at = context.currentTime;
  const pitches = notes[preset] ?? notes.system;
  pitches.forEach((pitch, index) => {
    const tone = context.createOscillator();
    const gain = context.createGain();
    const start = at + index * .13;
    tone.frequency.value = pitch;
    gain.gain.setValueAtTime(.125 * volume / 100, start);
    gain.gain.exponentialRampToValueAtTime(.0001, start + .22);
    tone.connect(gain).connect(context.destination);
    tone.start(start);
    tone.stop(start + .22);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
  });
}

export async function playAudio(path: string, volume = 100) {
  try {
    const response = await fetch(path);
    if (!response.ok) return false;
    const context = ensureAudioContext();
    if (!context) return false;
    const buffer = await context.decodeAudioData(await response.arrayBuffer());
    // The route may have changed during the fetch/decode. Buffers are portable.
    const output = ensureAudioContext();
    if (!output || output.state !== 'running') return false;
    const source = output.createBufferSource();
    const gain = output.createGain();
    source.buffer = buffer;
    gain.gain.value = volume / 100;
    source.connect(gain);
    gain.connect(output.destination);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start();
    return true;
  }
  catch { return false; }
}
