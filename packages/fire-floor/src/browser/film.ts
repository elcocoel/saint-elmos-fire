// The page's film in this window: video, decoded by the system, and the page's sound (fire_engine/browser/film.py).
//   - Each picture is drawn as it comes, and the engine hears which: that is what keeps it from sending late ones.
//   - A video goes on from the picture before. A decoder that stopped (the system takes it back after a long rest, or a
//     sleep) asks for a whole picture and goes on from there.
type Head =
  | { t: 'picture'; n: number; key: boolean; codec: string; w: number; h: number; dots: number }
  | { t: 'sound'; rate: number; channels: number };

/** H.264 first: every system decodes it itself. The others are for a picture larger than its encoders take (4096 x 2304). */
const KINDS = ['avc1.640034', 'hvc1.1.6.L186.B0', 'vp09.00.62.08'];
export const videoKinds: Promise<string[]> = Promise.all(KINDS.map(async (codec) => {
  try { return (await VideoDecoder.isConfigSupported({ codec })).supported ? codec : ''; } catch { return ''; }
})).then((found) => found.filter(Boolean));

/** How far ahead sound is laid, so that it has no gaps; later than LATE_S it is let go. */
const AHEAD_S = 0.04;
const LATE_S = 0.2;
/** After so long without sound the speaker rests. */
const REST_MS = 5000;

export type Film = { show: (piece: ArrayBuffer) => void; pressed: () => void; close: () => void };

export function projector({ draw, say }: { draw: (picture: VideoFrame, dots: number) => void; say: (what: Record<string, unknown>) => void }): Film {
  let decoder: VideoDecoder | undefined;
  let set = '';
  const stopped = (which: VideoDecoder) => {
    if (decoder !== which) return;
    decoder = undefined;
    say({ t: 'look', away: false }); // from the start: a whole picture
  };
  const picture = (head: Extract<Head, { t: 'picture' }>, data: Uint8Array) => {
    if (head.key) {
      const wanted = `${head.codec} ${head.w} ${head.h} ${head.dots}`;
      if (!decoder || set !== wanted) {
        if (decoder && decoder.state !== 'closed') decoder.close();
        const made: VideoDecoder = new VideoDecoder({
          output: (drawn) => { draw(drawn, head.dots); say({ t: 'drawn', n: drawn.timestamp }); drawn.close(); },
          error: () => stopped(made),
        });
        made.configure({ codec: head.codec, codedWidth: head.w, codedHeight: head.h, optimizeForLatency: true });
        decoder = made;
        set = wanted;
      }
    }
    if (!decoder) return;
    try {
      decoder.decode(new EncodedVideoChunk({ type: head.key ? 'key' : 'delta', timestamp: head.n, data }));
    } catch { stopped(decoder); }
  };

  let speaker: AudioContext | undefined;
  let next = 0;
  let heardAt = 0;
  let resting: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    const quiet = performance.now() - heardAt;
    resting = quiet < REST_MS ? setTimeout(rest, REST_MS - quiet) : undefined;
    if (!resting) void speaker?.suspend().catch(() => {});
  };
  const sound = ({ rate, channels }: Extract<Head, { t: 'sound' }>, data: Uint8Array) => {
    speaker ??= new AudioContext({ latencyHint: 'interactive' });
    heardAt = performance.now();
    resting ??= setTimeout(rest, REST_MS);
    if (speaker.state !== 'running') { void speaker.resume().catch(() => {}); return; }
    const heard = new Int16Array(data.buffer, data.byteOffset, data.byteLength / 2);
    const now = speaker.currentTime;
    if (next - now > LATE_S) return;
    if (next < now) next = now + AHEAD_S;
    const buffer = speaker.createBuffer(channels, heard.length / channels, rate);
    for (let channel = 0; channel < channels; channel += 1) {
      const into = buffer.getChannelData(channel);
      for (let at = 0; at < into.length; at += 1) into[at] = heard[at * channels + channel] / 32768;
    }
    const source = speaker.createBufferSource();
    source.buffer = buffer;
    source.connect(speaker.destination);
    source.start(next);
    next += buffer.duration;
  };

  return {
    show: (piece) => {
      const from = 2 + new DataView(piece).getUint16(0, true);
      const head = JSON.parse(new TextDecoder().decode(new Uint8Array(piece, 2, from - 2))) as Head;
      if (head.t === 'picture') picture(head, new Uint8Array(piece, from));
      else sound(head, new Uint8Array(piece.slice(from)));
    },
    /** A window may make sound only after a press in it. */
    pressed: () => { if (resting && speaker?.state === 'suspended') void speaker.resume().catch(() => {}); },
    close: () => {
      const last = decoder;
      decoder = undefined;
      clearTimeout(resting);
      if (last && last.state !== 'closed') last.close();
      void speaker?.close();
    },
  };
}
