// What the walk puts into Fire's page to time a spoken turn. It runs inside the page, before the microphone is first
// opened. A made-up microphone plays a recording, so the moment its last sound ends is known on the page's own clock;
// the words are timed where they reach the page, the answer where its sound starts to play. Fire's files stay as they are.
export function instruments(recordings) {
  if (window.__speed) return;
  const realStart = AudioBufferSourceNode.prototype.start;
  const ctx = new AudioContext();
  const microphone = ctx.createMediaStreamDestination();
  const speed = window.__speed = {clips: {}, words: [], sounds: []};

  /** The first and the last moment of a recording that can be heard, in seconds. */
  const edges = (buffer, from = 0) => {
    const data = buffer.getChannelData(0);
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    let first = Math.floor(from * buffer.sampleRate), last = data.length - 1;
    while (first < last && Math.abs(data[first]) < peak * 0.03) first++;
    while (last > first && Math.abs(data[last]) < peak * 0.03) last--;
    return {first: first / buffer.sampleRate, last: last / buffer.sampleRate, peak};
  };

  // The room: a very soft hiss, as every real microphone has.
  const room = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  room.getChannelData(0).forEach((_, i, all) => { all[i] = (Math.random() - 0.5) * 0.0006; });
  const hiss = ctx.createBufferSource();
  hiss.buffer = room;
  hiss.loop = true;
  hiss.connect(microphone);
  realStart.call(hiss);
  speed.ready = Promise.all(Object.entries(recordings).map(async ([name, base64]) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const buffer = await ctx.decodeAudioData(bytes.buffer);
    speed.clips[name] = {buffer, ...edges(buffer)};
  })).then(() => ctx.state);

  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (wanted) => (wanted?.audio && !wanted.video ? microphone.stream.clone() : real(wanted));

  /** Say a recording; the answer is when its last sound ends. */
  speed.say = (name) => {
    const {buffer, first, last} = speed.clips[name];
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(microphone);
    const at = ctx.currentTime + 0.1;
    const now = performance.now();
    realStart.call(source, at);
    speed.words = [];
    speed.sounds = [];
    return {began: now + 100 + first * 1000, ended: now + 100 + last * 1000, speech: last - first, origin: performance.timeOrigin};
  };

  // The settled words of a turn, as the engine sends them to the page: when they came, and the frame that shows them.
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(...given) {
      super(...given);
      this.addEventListener('message', (message) => {
        if (typeof message.data !== 'string' || !message.data.includes('"role"')) return;
        let frame;
        try { frame = JSON.parse(message.data); } catch { return; }
        if (frame.event !== 'text' || frame.role !== 'user' || !frame.complete) return;
        const row = {text: frame.text, came: performance.now(), shown: null};
        speed.words.push(row);
        requestAnimationFrame(() => requestAnimationFrame(() => { row.shown = performance.now(); }));
      });
    }
  };

  // Every sound Fire plays, with the moment its first audible sample is due.
  AudioBufferSourceNode.prototype.start = function start(when = 0, offset = 0, ...rest) {
    if (this.context !== ctx && this.buffer) {
      const edge = edges(this.buffer, offset);
      const wait = Math.max(0, when - this.context.currentTime);
      speed.sounds.push({at: performance.now() + (wait + edge.first - offset) * 1000, seconds: this.buffer.duration - offset, peak: edge.peak, state: this.context.state});
    }
    return realStart.call(this, when, offset, ...rest);
  };
}
