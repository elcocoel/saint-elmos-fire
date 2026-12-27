// The models meter (src/ModelsMeter.tsx, src/models-view.ts): the chip's count and memory,
// the machine bar, the rows by source with the longest idle first, the idle line, Unload in one press and Quit
// behind its own confirm, the idle policy and pins. A made-up machine: 128 GB, Fire with a voice and its ears, one oMLX model, one big process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
(globalThis as Record<string, unknown>).window = globalThis;

const { formatBytes, formatIdle, machineSegments, summary, sizeNotes, grouped, idleRows, pressureTone, gpuShare, swapLine } = await import('../src/models-view.ts');
const { ModelsPanel } = await import('../src/ModelsMeter.tsx');

type ModelsView = import('../src/models-view.ts').ModelsView;
const GB = 1024 ** 3;
const row = (over: Record<string, unknown>) => ({
  detail: '', bytesKind: 'footprint', pid: 1, idleSeconds: 0, chosen: false, pinned: false, state: 'loaded',
  action: 'unload', actionLabel: 'Unload', confirm: false, catalogGb: null, peakBytes: null, ...over,
});
const VIEW: ModelsView = {
  machine: { totalBytes: 128 * GB, usedBytes: 80 * GB, freePercent: 37, pressure: 'low' as const },
  policy: { idleMinutes: 10, choices: [0, 5, 10, 30, 60], scope: 'fire' },
  sources: [
    { id: 'fire', label: 'Fire', reachable: true, heldBytes: 27 * GB, models: 3 },
    { id: 'omlx', label: 'oMLX', reachable: true, heldBytes: 29 * GB, models: 1 },
    { id: 'process', label: 'Elsewhere on this machine', reachable: true, heldBytes: null, models: 1 },
  ],
  models: [
    row({ id: 'fire:engine', source: 'fire', name: 'Fire engine', bytes: 1 * GB, action: null, actionLabel: '', chosen: true }),
    row({ id: 'fire:fish_tts', source: 'fire', name: 'Fish Audio Drama 3', bytes: 24 * GB, chosen: true, catalogGb: 28, peakBytes: 27 * GB, idleSeconds: 900 }),
    row({ id: 'fire:whisper_pvad', source: 'fire', name: 'Whisper (turbo)', bytes: 2 * GB, catalogGb: 2.2, idleSeconds: 30 }),
    row({ id: 'omlx:8011:coder', source: 'omlx', name: 'coder-35b', bytes: 29 * GB, bytesKind: 'reported' }),
    row({ id: 'process:700', source: 'process', name: 'bench', bytes: 15 * GB, action: 'quit', actionLabel: 'Quit', confirm: true }),
  ],
  unloaded: [{ id: 'fire:voxcpm2_tts', name: 'VoxCPM2', reason: 'idle 10 min', bytes: 5 * GB, at: Date.now() - 120_000 }],
  readAt: Date.now(),
} as unknown as ModelsView;

function text(node: TestRenderer.ReactTestRenderer | TestRenderer.ReactTestInstance): string {
  const root = 'root' in node ? node.root : node;
  return root.findAll(() => true).flatMap((n) => n.children.filter((c) => typeof c === 'string')).join(' ');
}

test('formats sizes and idle times', () => {
  assert.equal(formatBytes(29 * GB), '29 GB');
  assert.equal(formatBytes(4.62 * GB), '4.6 GB');
  assert.equal(formatBytes(850 * 1024 ** 2), '850 MB');
  assert.equal(formatBytes(null), '—');
  assert.equal(formatIdle(30), null);
  assert.equal(formatIdle(12 * 60), 'idle 12 min');
  assert.equal(formatIdle(3 * 3600), 'idle 3 h');
  assert.equal(formatIdle(null), null);
});

test('the chip counts models, not the engine, and sums everything held', () => {
  assert.deepEqual(summary(VIEW), { count: 4, bytes: 71 * GB });
  assert.equal(pressureTone(VIEW), 'calm');
  assert.equal(pressureTone({ ...VIEW, machine: { ...VIEW.machine, pressure: 'high' } }), 'urgent');
});

test('the machine bar: each source, then everything else, then free', () => {
  const segs = machineSegments(VIEW);
  assert.deepEqual(segs.map((s) => [s.id, s.bytes / GB]), [['fire', 27], ['omlx', 29], ['process', 15], ['other', 9], ['free', 48]]);
});

test('size notes: the peak here, the catalog, and how it was measured', () => {
  assert.deepEqual(sizeNotes(VIEW.models[1] as never), ['peak 27 GB']);
  assert.deepEqual(sizeNotes(VIEW.models[3] as never), ['as reported']);
});

test('rows group by source in a fixed order, longest idle first; the idle line counts what can go', () => {
  assert.deepEqual(grouped(VIEW).map((g) => [g.source.id, g.rows.length]), [['fire', 3], ['omlx', 1], ['process', 1]]);
  assert.deepEqual(grouped(VIEW)[0].rows.map((r) => r.id), ['fire:fish_tts', 'fire:whisper_pvad', 'fire:engine']);
  assert.deepEqual(idleRows(VIEW).map((r) => r.id), ['fire:fish_tts']);
});

test('the panel: Unload in one press, Quit asks first, pins and the idle policy', async () => {
  const unloads: string[] = [];
  const policies: unknown[] = [];
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    r = TestRenderer.create(
      <ModelsPanel view={VIEW as never} onRefresh={() => {}} onUnload={async (id) => { unloads.push(id); return null; }}
        onPolicy={(c) => policies.push(c)} />,
    );
  });
  const all = text(r);
  assert.match(all, /80 GB of 128 GB in use/);
  assert.match(all, /current voice/);
  assert.match(all, /1 idle over 10 min · 24 GB/);
  assert.match(all, /idle 15 min/);
  assert.match(all, /VoxCPM2 unloaded \(idle 10 min\)/);
  const rowOf = (id: string) => r.root.find((n) => n.props['data-model'] === id);
  const button = (scope: TestRenderer.ReactTestInstance, label: string) =>
    scope.find((n) => n.type === 'button' && n.children.includes(label));

  // The engine itself offers nothing to press.
  assert.equal(rowOf('fire:engine').findAll((n) => n.type === 'button').length, 0);
  // Unload: one press.
  await act(async () => { button(rowOf('fire:whisper_pvad'), 'Unload').props.onClick(); });
  assert.deepEqual(unloads, ['fire:whisper_pvad']);
  // Quit: the first press only asks; "Keep" backs out; "Quit it" quits.
  await act(async () => { button(rowOf('process:700'), 'Quit').props.onClick(); });
  assert.deepEqual(unloads, ['fire:whisper_pvad']);
  assert.match(text(rowOf('process:700')), /Quit bench\?/);
  await act(async () => { button(rowOf('process:700'), 'Keep').props.onClick(); });
  await act(async () => { button(rowOf('process:700'), 'Quit').props.onClick(); });
  await act(async () => { button(rowOf('process:700'), 'Quit it').props.onClick(); });
  assert.deepEqual(unloads, ['fire:whisper_pvad', 'process:700']);
  // Pins only on Fire's rows; the policy's choices.
  assert.equal(rowOf('omlx:8011:coder').findAll((n) => n.props['aria-pressed'] !== undefined).length, 0);
  await act(async () => { rowOf('fire:fish_tts').find((n) => n.props['aria-pressed'] === false).props.onClick(); });
  await act(async () => { r.root.find((n) => n.props.role === 'radio' && n.children.includes('30 min')).props.onClick(); });
  assert.deepEqual(policies, [{ pin: 'fire:fish_tts' }, { idleMinutes: 30 }]);
});

test('the GPU section on the Mac: busy, clock, power, memory traffic, the busiest programs, a row\'s share; swap under memory', async () => {
  const gpu = { available: true, busyPercent: 99, memoryUsedBytes: null, memoryTotalBytes: null, freqMhz: 1611, powerW: 34.5,
    memoryTrafficGBs: 272.1, thermal: 'Nominal', top: [{ pid: 700, name: 'bench', percent: 95.1 }] };
  const models = VIEW.models.map((m) => (m.id === 'process:700' ? { ...m, gpuPercent: 95.1 } : m));
  const machine = { ...VIEW.machine, swap: { usedBytes: 15 * GB, totalBytes: 16 * GB } };
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    r = TestRenderer.create(<ModelsPanel view={{ ...VIEW, machine, models, gpu } as never} onRefresh={() => {}} onUnload={async () => null} onPolicy={() => {}} />);
  });
  const all = text(r);
  assert.match(all, /GPU 99% busy · 1611 MHz · 35 W · memory traffic 272 GB\/s/);
  assert.match(all, /Busiest: bench 95%/);
  const [memoryLegend, gpuLegend] = r.root.findAll((n) => n.props.className === 'fm-models-legend');
  assert.match(text(memoryLegend), /swap 15 GB of 16 GB/);  // swap is memory: under the memory bar, on every system
  assert.doesNotMatch(text(gpuLegend), /swap/);
  assert.match(text(r.root.find((n) => n.props['data-model'] === 'process:700')), /GPU 95%/);
  // Without mactop: one plain line, no section.
  await act(async () => {
    r.update(<ModelsPanel view={{ ...VIEW, gpu: { available: false, reason: 'GPU readings need mactop on an Apple Silicon Mac.' } } as never}
      onRefresh={() => {}} onUnload={async () => null} onPolicy={() => {}} />);
  });
  assert.match(text(r), /need mactop/);
});

test('the GPU section on Windows or Linux: its memory, a model\'s memory on the card, only the figures it gives', async () => {
  const gpu = { available: true, busyPercent: 62, memoryUsedBytes: 10 * GB, memoryTotalBytes: null, top: [{ pid: 4321, name: 'serve', percent: 62 }] };
  const card = row({ id: 'process:4321', source: 'process', name: 'serve', bytes: 0.3 * GB, bytesKind: 'rss', action: 'quit', actionLabel: 'Quit', confirm: true, gpuPercent: 62, gpuBytes: 9 * GB });
  const sources = VIEW.sources.map((s) => (s.id === 'omlx' ? { ...s, gpuPercent: 4, gpuBytes: 2 * GB } : s));
  const view = { ...VIEW, sources, models: [...VIEW.models, card], gpu, machine: { ...VIEW.machine, swap: { usedBytes: 0, totalBytes: 0 } } };
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    r = TestRenderer.create(<ModelsPanel view={view as never} onRefresh={() => {}} onUnload={async () => null} onPolicy={() => {}} />);
  });
  const all = text(r);
  assert.match(all, /GPU 62% busy · memory 10 GB(?! of)/);
  assert.doesNotMatch(all, /MHz|traffic|swap/);  // no clock or traffic figures here; no swap set up, nothing said
  assert.match(text(r.root.find((n) => n.props['data-model'] === 'process:4321')), /GPU 62% · 9 GB/);
  assert.match(all, /29 GB in all · GPU 4% · 2 GB/);
  // No reading here (a VM): one plain line, never another system's tool.
  await act(async () => {
    r.update(<ModelsPanel view={{ ...VIEW, gpu: { available: false, reason: 'No GPU reading on this machine.' }, machine: { ...VIEW.machine, swap: { reason: "Swap can't be read now." } } } as never}
      onRefresh={() => {}} onUnload={async () => null} onPolicy={() => {}} />);
  });
  assert.match(text(r), /No GPU reading on this machine\./);
  assert.match(text(r), /Swap can't be read now\./);
  assert.doesNotMatch(text(r), /mactop|Mac/);
});

test('a row\'s GPU: its share, its memory on the card, or nothing worth saying', () => {
  assert.equal(gpuShare({ gpuPercent: 95.1 }), 'GPU 95%');
  assert.equal(gpuShare({ gpuPercent: 40, gpuBytes: 7.8 * GB }), 'GPU 40% · 7.8 GB');
  assert.equal(gpuShare({ gpuPercent: 0.4, gpuBytes: 9 * GB }), 'GPU 9 GB');
  assert.equal(gpuShare({ gpuPercent: 0.4, gpuBytes: 1024 }), null);
  assert.equal(gpuShare({}), null);
  assert.equal(swapLine(undefined), null);
  assert.deepEqual(swapLine({ usedBytes: 9 * GB, totalBytes: 16 * GB }), { text: 'swap 9 GB of 16 GB', tone: 'warning' });
});

test('Unload on a model still loading: the row says it unloads after the load; a failure says why, and stays', async () => {
  const loading = row({ id: 'omlx:8011:big', source: 'omlx', name: 'big-397b', bytes: 106 * GB, state: 'loading' });
  const view = (over: Record<string, unknown>) =>
    ({ ...VIEW, models: [...VIEW.models.filter((m) => m.source !== 'omlx'), { ...loading, ...over }] }) as never;
  const reasons: (string | null)[] = [null, "oMLX isn't running."];
  const unloads: string[] = [];
  const panel = (v: never) => (
    <ModelsPanel view={v} onRefresh={() => {}} onUnload={async (id) => { unloads.push(id); return reasons.shift() ?? null; }} onPolicy={() => {}} />
  );
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => { r = TestRenderer.create(panel(view({}))); });
  const rowOf = () => r.root.find((n) => n.props['data-model'] === 'omlx:8011:big');
  const unloadButton = () => rowOf().find((n) => n.type === 'button' && n.children.includes('Unload'));
  const badges = () => rowOf().findAll((n) => n.props.className === 'fm-models-badge').map((n) => n.children.join(''));
  assert.deepEqual(badges(), ['loading']);
  await act(async () => { unloadButton().props.onClick(); });
  // The engine kept the press: the row says so and the button waits.
  await act(async () => { r.update(panel(view({ unloadPending: true }))); });
  assert.deepEqual(badges(), ['unloading after it loads']);
  assert.equal(unloadButton().props.disabled, true);
  // After the load the engine couldn't unload it: its reason, in its words, on the row.
  await act(async () => { r.update(panel(view({ state: 'loaded', unloadError: 'oMLX said: Failed to unload: Metal device busy' }))); });
  assert.match(text(rowOf()), /oMLX said: Failed to unload: Metal device busy/);
  assert.equal(unloadButton().props.disabled, false);
  // A press refused at once says why under the row, and the next reading doesn't wipe it.
  await act(async () => { unloadButton().props.onClick(); });
  await act(async () => { r.update(panel(view({ state: 'loaded' }))); });
  assert.match(text(rowOf()), /oMLX isn't running\./);
  assert.deepEqual(unloads, ['omlx:8011:big', 'omlx:8011:big']);
});

test('an iPhone’s or iPad’s own message box makes way for the open panel: it is drawn in the body, and looks the same there', () => {
  // The app's box lies over the page just above the strip and looks for something over it when the body's children
  // change (native-box/AppBox.tsx). Inside the strip the panel's lower half stood under the box (iPad, 27 December).
  const meter = fs.readFileSync(new URL('../src/ModelsMeter.tsx', import.meta.url), 'utf8');
  assert.match(meter, /anchor \? createPortal\(panel, document\.body\) : panel/, 'drawn in the body, where the box looks');
  assert.match(meter, /useDismiss\(open, close, \[root, PANEL\]\)/, 'a press in the panel is not a press outside');
  const css = fs.readFileSync(new URL('../src/models.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /^\.fm-models \[/m, 'no colour of the panel’s hangs on the strip it opened from');
  assert.equal((css.match(/^:is\(\.fm-models, \.fm-models-panel\) \[data-(tone|seg)=/gm) ?? []).length, 12, 'the tones and the bar’s segments, in the chip and the panel');
  const own = /\.fm-models-panel \{[^}]*\}/.exec(css)![0];
  for (const kept of ['font: var(--type-caption);', 'white-space: normal;', 'user-select: text;', 'color: var(--type-item-tone);']) {
    assert.ok(own.includes(kept), `what the strip would have handed down, the panel says itself: ${kept}`);
  }
});
