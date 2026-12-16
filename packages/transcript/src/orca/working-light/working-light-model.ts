// The working light's model, ported from a reference page (its `build`,
// `fire`, `step`, `attention`, the 46 ms beat), one per working pane. Unchanged apart from living in an object: the
// reference kept one light in globals.
//
// Many weak emitters sit just below the pane's bottom edge, all along it, so no single LED reads as a dot. Each one's
// weight is a gentle centre lift (it was the reference's wedge): a little stronger in the middle, never
// dark at the ends. Each emitter flickers on its own; a flash may
// set off its neighbour after a syncopated delay, so bursts travel as waves that grow, wander and die out.
// The user's next pass adds two things, both off at the reference's values: an attack (a flash rises over a few
// milliseconds instead of at once) and a vigour (0..1): the chance an emitter flashes when due, and how far waves carry,
// so the light can wake and settle gently.
import type { WorkingLightParams } from './working-light-params';

const BEAT = 46; // ms: the wave's pulse; delays are 1-3 beats with a little swing, so it syncopates

type Wave = { at: number; i: number; amp: number; dir: number; depth: number };

export class WorkingLightModel {
  N = 0;
  lv = new Float32Array(0); // each emitter's level, 0..1
  private rise = new Float32Array(0); // a flash on its way up (attack > 0): the level it rises to
  w = new Float32Array(0); // each emitter's weight: 1 in the middle, 1 - centre lift at the ends
  private busy = new Uint8Array(0);
  private until = new Float64Array(0);
  private next = new Float64Array(0);
  private events: Wave[] = [];
  private phase: { doing: boolean; until: number };

  constructor(private readonly P: () => WorkingLightParams, now: number, private readonly random: () => number = Math.random) {
    this.build(P().count, now);
    this.phase = { doing: true, until: now + 2500 };
  }

  private rnd(a: number, b: number): number {
    return a + this.random() * (b - a);
  }

  build(n: number, now: number): void {
    const N = Math.max(1, Math.round(n));
    this.N = N;
    this.lv = new Float32Array(N); this.rise = new Float32Array(N); this.w = new Float32Array(N); this.busy = new Uint8Array(N);
    this.until = new Float64Array(N); this.next = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const c = Math.abs((i + 0.5) / N - 0.5) / 0.5; // 0 in the middle, 1 at the ends
      this.w[i] = 1 - this.P().centre * c * c; // the centre lift
      this.until[i] = now + this.rnd(300, 3000); this.next[i] = now + this.rnd(0, 2000);
    }
  }

  private attention(x: number, t: number): number {
    return 0.55 + 0.45 * (0.5 * Math.sin(x * 5.1 + t * 0.00041) + 0.3 * Math.sin(x * 11.3 - t * 0.00073 + 1.7) + 0.2 * Math.sin(x * 2.3 + t * 0.00023 + 4.1));
  }

  private vigour = 1;

  private fire(i: number, amp: number, dir: number, now: number, depth: number): void {
    if (i < 0 || i >= this.N) return;
    if (this.P().attack > 0) this.rise[i] = Math.min(1, Math.max(this.rise[i], amp));
    else this.lv[i] = Math.min(1, Math.max(this.lv[i], amp));
    // a flash may pass on to its neighbour: keep the direction mostly, sometimes split
    const pass = this.P().chain * this.vigour * (0.55 + 0.45 * this.w[i]) * (this.phase.doing ? 1 : 0.75) * Math.pow(0.985, depth);
    for (const d of (this.random() < 0.12 ? [-1, 1] : [dir || (this.random() < 0.5 ? -1 : 1)])) {
      if (this.random() > pass) continue;
      const j = i + d; if (j < 0 || j >= this.N) continue;
      const beats = this.random() < 0.6 ? 1 : (this.random() < 0.7 ? 2 : 3);
      this.events.push({ at: now + beats * BEAT * this.rnd(0.82, 1.22), i: j, amp: amp * this.rnd(0.86, 1.04), dir: d, depth: depth + 1 });
    }
  }

  /** One frame. `vigour` (0..1): the chance an emitter flashes when due, and how far waves carry; 1 is the reference. */
  step(now: number, dt: number, vigour = 1): void {
    const P = this.P();
    this.vigour = vigour;
    if (now > this.phase.until) {
      this.phase = this.phase.doing ? { doing: false, until: now + this.rnd(900, 2600) } : { doing: true, until: now + this.rnd(1500, 4500) };
    }
    const busyness = (this.phase.doing ? 1 : 0.4) * P.activity;
    for (let i = 0; i < this.N; i++) {
      if (now > this.until[i]) {
        this.busy[i] = !this.busy[i] && this.random() < 0.5 * this.w[i] + 0.1 ? 1 : 0;
        this.until[i] = now + (this.busy[i] ? this.rnd(250, 1800) : this.rnd(500, 4000));
      }
      if (now > this.next[i]) {
        const a = this.attention(i / this.N, now);
        const rate = (this.busy[i] ? this.rnd(2, 7) : this.rnd(0.05, 0.4)) * busyness * a * (0.3 + 0.7 * this.w[i]);
        // waking or settling: an emitter flashes only with the vigour's chance (its next look is due all the same)
        if (vigour >= 1 || this.random() < vigour) this.fire(i, this.rnd(0.35, 1) * (0.6 + 0.4 * a), 0, now, 0);
        this.next[i] = now + Math.min(6000, -Math.log(1 - this.random()) * 1000 / Math.max(0.02, rate));
      }
    }
    if (this.events.length) {
      this.events.sort((a, b) => a.at - b.at);
      while (this.events.length && this.events[0].at <= now) {
        const e = this.events.shift()!;
        this.fire(e.i, e.amp, e.dir, now, e.depth);
      }
      if (this.events.length > 4000) this.events.length = 4000;
    }
    if (P.attack > 0) {
      // a flash rises towards its level over its attack (about 95% of the way in that time), then lets go and decays
      const up = 1 - Math.exp(-3 * dt * 1000 / P.attack);
      for (let i = 0; i < this.N; i++) {
        if (this.rise[i] <= this.lv[i]) { this.rise[i] = 0; continue; }
        this.lv[i] += (this.rise[i] - this.lv[i]) * up;
        if (this.lv[i] >= this.rise[i] * 0.97) this.rise[i] = 0;
      }
    }
    const k = Math.exp(-dt / 0.32);
    for (let i = 0; i < this.N; i++) if (!this.rise[i]) this.lv[i] *= k; // soft decay
  }

  /** Every emitter held at one level (reduced motion: a steady glow, no flashes). */
  hold(level: number): void {
    this.lv.fill(level);
  }

  /** The levels the shader reads, one byte per emitter (the reference's mapping). */
  bytes(out: Uint8Array): Uint8Array {
    const bytes = out.length === this.N ? out : new Uint8Array(this.N);
    for (let i = 0; i < this.N; i++) bytes[i] = Math.round(255 * Math.min(1, this.lv[i] * (0.25 + 0.75 * this.w[i]) + 0.04 * this.w[i]));
    return bytes;
  }
}
