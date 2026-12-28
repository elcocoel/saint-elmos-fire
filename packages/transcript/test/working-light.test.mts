// The working light's model (working-light/working-light-model.ts, ported from the reference the user tuned) and its
// settings: the centre lift, the flashes and their waves, the soft decay, the steady glow, and ?tune's kept values.
import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkingLightModel } from '../src/orca/working-light/working-light-model.ts';
import { drawnByProcessor } from '../src/orca/working-light/working-light-gl.ts';
import { WORKING_LIGHT_DEFAULTS, WORKING_LIGHT_RANGES } from '../src/orca/working-light/working-light-params.ts';

const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const P = () => ({ ...WORKING_LIGHT_DEFAULTS });

test('the user\'s picks are the defaults, and every one has a slider', () => {
  assert.deepEqual({ ...WORKING_LIGHT_DEFAULTS }, { activity: 6, reach: 0.27, bright: 0.2, grain: 0.45, grainStrength: 0.8, count: 330,
    chain: 0.995, turbulence: 0, turbulenceSpeed: 2.9, below: 0.08, centre: 0.75, blur: 3, z: 1, fade: 6000, attack: 600 });
  assert.deepEqual(WORKING_LIGHT_RANGES.map(([k]) => k).sort(), Object.keys(WORKING_LIGHT_DEFAULTS).sort());
  for (const [k, min, max] of WORKING_LIGHT_RANGES) assert.ok(WORKING_LIGHT_DEFAULTS[k] >= min && WORKING_LIGHT_DEFAULTS[k] <= max, k);
});

test('a roll of emitters along the whole bottom: a little stronger in the middle (the centre lift), never dark at the ends', () => {
  const m = new WorkingLightModel(() => ({ ...WORKING_LIGHT_DEFAULTS, count: 40, centre: 0.3 }), 0, seeded(1));
  assert.equal(m.N, 40);
  assert.ok(m.w[20] > 0.99 && m.w[19] > 0.99);
  assert.ok(m.w[0] > 0.69 && m.w[0] < 0.72 && m.w[39] > 0.69 && m.w[39] < 0.72);
  for (let i = 1; i < 20; i++) assert.ok(m.w[i] >= m.w[i - 1], `rises gently to the middle at ${i}`);
  const even = new WorkingLightModel(() => ({ ...WORKING_LIGHT_DEFAULTS, centre: 0 }), 0, seeded(1));
  for (let i = 0; i < 40; i++) assert.equal(even.w[i], 1);
});

test('the same randomness and clock give the same light, frame for frame', () => {
  const run = () => {
    const m = new WorkingLightModel(P, 1000, seeded(7));
    let bytes: Uint8Array = new Uint8Array(0);
    const out: number[] = [];
    for (let f = 1; f <= 600; f++) { m.step(1000 + f * 16.7, 0.0167); bytes = m.bytes(bytes); out.push(bytes.reduce((a, b) => a + b, 0)); }
    return out;
  };
  assert.deepEqual(run(), run());
});

test('flashes come and go: the light is alive, and every level fades softly back', () => {
  const m = new WorkingLightModel(P, 0, seeded(3));
  let peak = 0;
  for (let f = 1; f <= 1200; f++) { m.step(f * 16.7, 0.0167); peak = Math.max(peak, ...m.lv); }
  assert.ok(peak > 0.5, 'flashes reach high');
  const before = Float32Array.from(m.lv);
  const quiet = new WorkingLightModel(P, 0, seeded(3));
  quiet.lv.set(before);
  // with no new flashes for a frame, each level decays by e^(-dt/0.32)
  const k = Math.exp(-0.0167 / 0.32);
  (quiet as unknown as { next: Float64Array }).next.fill(Infinity);
  (quiet as unknown as { until: Float64Array }).until.fill(Infinity);
  quiet.step(1, 0.0167);
  for (let i = 0; i < quiet.N; i++) assert.ok(Math.abs(quiet.lv[i] - before[i] * k) < 1e-6);
});

test('reduced motion: every emitter held at one level, the bytes shaped by the centre lift', () => {
  const m = new WorkingLightModel(P, 0, seeded(5));
  m.hold(0.07);
  const bytes = m.bytes(new Uint8Array(0));
  assert.ok(bytes[20] >= bytes[10] && bytes[10] >= bytes[2] && bytes[2] >= bytes[0]);
  assert.ok(bytes[0] > bytes[20] / 2, 'the ends still glow');
});

test('a new emitter count rebuilds the strip', () => {
  let n = 40;
  const m = new WorkingLightModel(() => ({ ...WORKING_LIGHT_DEFAULTS, count: n }), 0, seeded(9));
  n = 600; m.build(n, 0);
  assert.equal(m.N, 600);
  assert.equal(m.bytes(new Uint8Array(0)).length, 600);
});

test('waking and settling: at vigour 0 nothing new flashes and waves stop; vigour grows the light back', () => {
  const sum = (m: WorkingLightModel) => m.lv.reduce((a, b) => a + b, 0);
  const asleep = new WorkingLightModel(P, 0, seeded(4));
  for (let f = 1; f <= 600; f++) asleep.step(f * 16.7, 0.0167, 0);
  assert.equal(sum(asleep), 0);
  const waking = new WorkingLightModel(P, 0, seeded(4));
  let early = 0, late = 0;
  for (let f = 1; f <= 600; f++) {
    const v = Math.min(1, f / 300); // eases in over 5 s
    waking.step(f * 16.7, 0.0167, v);
    if (f <= 60) early += sum(waking); else if (f > 540) late += sum(waking);
  }
  assert.ok(early < late / 4, `the first second is quiet (${early.toFixed(1)} against ${late.toFixed(1)})`);
});

test('attack: a flash rises over its attack instead of at once, then decays', () => {
  const m = new WorkingLightModel(() => ({ ...WORKING_LIGHT_DEFAULTS, attack: 300 }), 0, seeded(6));
  let first = -1, peak = 0, peakAt = -1;
  for (let f = 1; f <= 120 && peakAt < 0; f++) {
    m.step(f * 16.7, 0.0167);
    const top = Math.max(...m.lv);
    if (first < 0 && top > 0.05) first = f;
    if (first >= 0 && top > peak) { peak = top; } else if (first >= 0 && top < peak) peakAt = f;
  }
  assert.ok(first > 0 && peakAt - first >= 6, `a flash takes frames to rise (${first} to ${peakAt})`);
});

test('a frame sizes the canvas from the kept size, never a layout read of the canvas (waste audit, 10 Dec)', async () => {
  const { canvasPixels } = await import('../src/orca/working-light/working-light-gl.ts');
  let reads = 0;
  const canvas = { get clientWidth() { reads++; return 801; }, get clientHeight() { reads++; return 240; } } as unknown as HTMLCanvasElement;
  assert.deepEqual(canvasPixels({ canvas, size: { width: 800, height: 240 } }, 2), { W: 1600, H: 480 });
  assert.deepEqual(canvasPixels({ canvas, size: { width: 0, height: 0 } }, 1), { W: 1, H: 1 });
  assert.equal(reads, 0, 'the kept size is used as is');
  // before the observer's first answer the canvas is read once, as before
  assert.deepEqual(canvasPixels({ canvas, size: null }, 1.5), { W: 1202, H: 360 });
  assert.equal(reads, 2);
});

test('a driver that draws on the processor is told from a graphics chip by its name', () => {
  for (const name of ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)',
    'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)', 'ANGLE (Mesa, llvmpipe (LLVM 17.0.6, 256 bits), OpenGL 4.5)', 'softpipe'])
    assert.equal(drawnByProcessor(name), true, name);
  for (const name of ['ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1)', 'Apple GPU',
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11)', 'ANGLE (Qualcomm, Qualcomm(R) Adreno(TM) 690 GPU Direct3D11)', 'WebKit WebGL', 'ANGLE (Microsoft, D3D12 (Intel(R) Iris(R) Xe Graphics), OpenGL 4.2)'])
    assert.equal(drawnByProcessor(name), false, name);
});
