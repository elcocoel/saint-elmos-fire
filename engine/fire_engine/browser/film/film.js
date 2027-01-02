// Runs in a page of Fire's own in the chats' Chromium (film.html, put there by film.py): films a chat's page as Chromium
// does for a Chromecast, with the system's own video encoder, and its sound. A page that holds still sends nothing.
//   - A pane says which pictures it drew. With MOST on their way the newest waits here, so a slow line gets fewer pictures
//     and never late ones; the last one always comes.
//   - Less sharp while a slow line can't keep up. Once the page holds still, its picture is sent again at full quality.
globalThis.__film = (() => {
  const MOST = 3;
  const STILL_MS = 300;
  const MISSED_MS = 40;
  const FULL = 40e6, LEAST = 2e6; // bits a second
  const LATE_MS = 200, SOON_MS = 120, BETTER_MS = 4000;
  const SHARPER = 12, NOTHING = 12000; // goes at most, and the bytes of a picture that added next to nothing
  const SILENT = 20; // pieces of silence after which none is sent
  const AGAIN_MS = 500, TRIES = 10;
  const films = new Map();
  let count = 0;
  const tell = (head, bytes) => fireFilm(JSON.stringify(head) + '\n' + (bytes ? bytes.toBase64() : ''));

  class Film {
    constructor(target) { this.target = target; this.out = []; this.rate = FULL; this.tries = 0; this.at = 0; }

    /** What to film from now on; null: nothing. Only the newest wish counts. */
    async want(next) {
      this.wanted = next;
      if (this.turning) return;
      this.turning = true;
      while (this.wanted !== this.now) {
        this.end();
        const now = this.now = this.wanted;
        if (!now) continue;
        try {
          await this.open(now);
          this.tries = 0;
        } catch (error) {
          this.end();
          if (++this.tries > TRIES) { tell({ t: 'failed', target: this.target, why: String(error) }); this.tries = 0; break; }
          await new Promise((done) => setTimeout(done, AGAIN_MS));
          if (this.wanted === now) this.now = null;
        }
      }
      this.turning = false;
    }

    async open(now) {
      const { sharp, plain, can } = now;
      // Video holds colour at half the sharpness: coloured words on an ordinary screen are as crisp as the page's own only
      // in a picture twice as sharp. That is for a system that has an encoder of its own for it.
      const kinds = [[sharp, can[0], 'prefer-hardware'], ...can.map((codec) => [plain, codec, 'no-preference'])];
      for (const [[width, height, dots], codec, hardwareAcceleration] of kinds) {
        const set = { codec, width, height, framerate: 60, latencyMode: 'realtime', hardwareAcceleration,
          ...(codec.startsWith('avc1') ? { avc: { format: 'annexb' } } : codec.startsWith('hvc1') ? { hevc: { format: 'annexb' } } : {}) };
        if ((await VideoEncoder.isConfigSupported({ ...set, bitrate: FULL })).supported) { Object.assign(now, { set, dots }); break; }
      }
      if (!now.set) throw new Error(`no encoder for ${plain}`);
      const { width, height } = now.set;
      const tab = (await chrome.debugger.getTargets()).find(({ id }) => id === this.target)?.tabId;
      if (tab === undefined) throw new Error('no such page');
      this.tab = tab;
      await chrome.tabs.update(tab, { muted: false });
      const from = { chromeMediaSource: 'tab', chromeMediaSourceId: await chrome.tabCapture.getMediaStreamId({ targetTabId: tab }) };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: from },
        video: { mandatory: { ...from, minWidth: width, maxWidth: width, minHeight: height, maxHeight: height, maxFrameRate: 60 } } });
      this.stream = stream;
      const [picture] = stream.getVideoTracks();
      picture.onended = () => { if (this.now === now) { this.now = null; void this.want(this.wanted); } };
      void this.pictures(picture, now);
      void this.sound(stream.getAudioTracks()[0], now);
    }

    end() {
      clearTimeout(this.still);
      for (const track of this.stream?.getTracks() ?? []) { track.onended = null; track.stop(); }
      this.last?.close();
      this.stream = this.last = undefined;
      this.forget();
    }

    forget() {
      if (this.encoder && this.encoder.state !== 'closed') this.encoder.close();
      this.encoder = undefined;
    }

    async pictures(track, now) {
      const frames = new MediaStreamTrackProcessor({ track }).readable.getReader();
      // A page that holds still can miss its first picture: another reader asks Chromium for it again.
      const missed = setTimeout(() => { void frames.cancel(); if (this.now === now) void this.pictures(track, now); }, MISSED_MS);
      for (;;) {
        const { value: frame, done } = await frames.read();
        clearTimeout(missed);
        if (done) return;
        if (this.now !== now) { frame.close(); continue; }
        this.last?.close();
        this.last = frame;
        this.waits = true;
        this.draw();
      }
    }

    /** The newest picture goes, if a pane has room for it; else it waits for `seen` or the encoder. */
    draw() {
      const full = this.encoder && this.encoder.encodeQueueSize > 1;
      if (!this.waits || !this.last || this.out.length >= MOST || full) return;
      this.waits = false;
      this.set(this.rate);
      this.encode();
      clearTimeout(this.still);
      this.still = setTimeout(() => this.sharpen(SHARPER), STILL_MS);
    }

    /** It holds still: a picture a slow line made less sharp, or one the encoder left out, goes again at full quality, whole
     *  first and then until that adds nothing. */
    sharpen(goes) {
      if (!goes || this.waits || !this.last || (goes === SHARPER ? !this.blurred && !this.encoding : this.made < NOTHING)) return;
      if (!this.out.length) {
        if (this.blurred) this.whole = true;
        this.blurred = false;
        this.set(FULL);
        this.encode();
        goes -= 1;
      }
      this.still = setTimeout(() => this.sharpen(goes), STILL_MS);
    }

    encode() {
      const { set, dots } = this.now;
      if (!this.encoder) {
        const encoder = this.encoder = new VideoEncoder({
          output: (chunk) => {
            if (this.encoder !== encoder) return;
            this.encoding = 0;
            this.made = chunk.byteLength;
            if (this.bitrate < FULL && this.made > NOTHING) this.blurred = true;
            const bytes = new Uint8Array(chunk.byteLength);
            chunk.copyTo(bytes);
            const n = ++count;
            this.out.push({ n, at: performance.now(), bits: 8 * bytes.length });
            tell({ t: 'picture', target: this.target, n, key: chunk.type === 'key', codec: set.codec, w: set.width, h: set.height, dots }, bytes);
          },
          error: () => { if (this.encoder === encoder) { this.encoder = undefined; this.waits = true; setTimeout(() => this.draw(), STILL_MS); } },
        });
        this.encoding = 0;
        encoder.ondequeue = () => this.draw();
        encoder.configure({ ...set, bitrate: this.rate });
        this.bitrate = this.rate;
        this.whole = true;
      }
      this.at = Math.max(this.at + 1000, Math.round(performance.now() * 1000));
      const frame = new VideoFrame(this.last, { timestamp: this.at });
      this.encoding += 1;
      this.encoder.encode(frame, { keyFrame: !!this.whole });
      this.whole = false;
      frame.close();
    }

    set(bitrate) {
      if (!this.encoder || this.bitrate === bitrate) return;
      this.bitrate = bitrate;
      this.encoder.configure({ ...this.now.set, bitrate });
    }

    seen(n) {
      const drawn = this.out.filter((one) => one.n <= n);
      if (!drawn.length) return;
      this.out = this.out.filter((one) => one.n > n);
      const now = performance.now();
      const { at, bits } = drawn.at(-1);
      const took = now - at;
      if (took > LATE_MS) { // what the line carried, a little less
        const carried = bits / (now - Math.max(at, this.drawnAt ?? 0)) * 1000;
        if (!(n <= this.paced)) { this.rate = Math.round(Math.max(LEAST, Math.min(this.rate, carried * 0.8))); this.paced = count; }
        this.good = now;
      } else if (took > SOON_MS) this.good = now;
      else if (this.rate < FULL && now - this.good > BETTER_MS) { this.rate = Math.round(Math.min(FULL, this.rate * 1.5)); this.good = now; }
      this.drawnAt = now;
      this.draw();
    }

    /** A pane that begins, or lost its place: one whole picture, now. */
    begin() {
      this.out = [];
      this.whole = this.waits = true;
      this.draw();
    }

    async sound(track, now) {
      const pieces = new MediaStreamTrackProcessor({ track }).readable.getReader();
      let silent = SILENT;
      for (;;) {
        const { value: piece, done } = await pieces.read();
        if (done) return;
        if (this.now === now) {
          const heard = new Int16Array(piece.numberOfFrames * piece.numberOfChannels);
          piece.copyTo(heard, { planeIndex: 0, format: 's16' });
          silent = heard.some((one) => one) ? 0 : silent + 1;
          if (silent < SILENT) tell({ t: 'sound', target: this.target, rate: piece.sampleRate, channels: piece.numberOfChannels }, new Uint8Array(heard.buffer));
        }
        piece.close();
      }
    }
  }

  const of = (target) => films.get(target) ?? films.set(target, new Film(target)).get(target);
  return {
    /** `sharp`, `plain`: width, height and dots a point; `can`: what the panes show, the best first. */
    start: (target, sharp, plain, can) => void of(target).want({ sharp, plain, can }),
    /** `hush`: the page's sound doesn't go on, out of the computer it runs on. */
    stop: (target, hush) => {
      const film = films.get(target);
      if (!film) return;
      if (hush && film.tab !== undefined) void chrome.tabs.update(film.tab, { muted: true }).catch(() => {});
      void film.want(null);
    },
    gone: (target) => { void films.get(target)?.want(null); films.delete(target); },
    begin: (target) => films.get(target)?.begin(),
    seen: (target, n) => films.get(target)?.seen(n),
  };
})();
