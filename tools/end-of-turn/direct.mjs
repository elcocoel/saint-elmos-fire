// Where a machine is too slow for Chromium's own sound (GitHub's Macs lost a third of it), the page's frames are thrown away
// and the same frames go to the engine from the recording, on the machine's clock: nothing is lost and nothing comes early.
// It runs inside the page, after instruments() of tools/speed-check/page.mjs, before the microphone is opened.
export function direct(recordings) {
  const clips = Object.fromEntries(Object.entries(recordings).map(([name, base64]) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const sound = Float32Array.from(new Int16Array(bytes.buffer, 44), (v) => v / 32768); // 16 kHz, one channel, a 44-byte head
    let peak = 0;
    for (const v of sound) peak = Math.max(peak, Math.abs(v));
    const loud = (v) => Math.abs(v) >= peak * 0.03;
    return [name, {sound, first: sound.findIndex(loud), last: sound.findLastIndex(loud)}];
  }));
  const send = WebSocket.prototype.send;
  let line = null, saying = null;
  const pump = () => {
    if (!line || line.socket.readyState !== 1 || performance.now() - line.seen > 2000) { line = null; return; }
    const due = (performance.now() - line.began) * 16;
    while (line.sent + line.size <= due) {
      const piece = new Float32Array(line.size);
      for (let i = 0; i < line.size; i++) {
        const at = saying ? line.sent + i - saying.at : -1;
        piece[i] = (Math.random() - 0.5) * 0.0006 + (at >= 0 && at < saying.sound.length ? saying.sound[at] : 0);
      }
      line.sent += line.size;
      let text = '';
      for (const b of new Uint8Array(piece.buffer)) text += String.fromCharCode(b);
      send.call(line.socket, JSON.stringify({...line.frame, sequence: line.sequence++, audio: btoa(text)}));
    }
  };
  setInterval(pump, 8);
  WebSocket.prototype.send = function (data) {
    if (typeof data !== 'string' || !data.includes('"media"')) return send.call(this, data);
    const frame = JSON.parse(data);
    if (frame.event !== 'media') return send.call(this, data);
    if (!line || line.socket !== this) line = {socket: this, frame, sequence: frame.sequence, size: atob(frame.audio).length / 4, began: performance.now(), sent: 0};
    line.seen = performance.now();
  };
  window.__speed.say = (name) => {
    if (!line) throw new Error('no microphone line');
    const {sound, first, last} = clips[name], now = performance.now();
    const at = Math.round((now + 100 - line.began) * 16);
    saying = {sound, at};
    const when = (sample) => line.began + (at + sample) / 16;
    window.__speed.words = [];
    window.__speed.sounds = [];
    return {began: when(first), ended: when(last), speech: (last - first) / 16000, origin: performance.timeOrigin};
  };
}
