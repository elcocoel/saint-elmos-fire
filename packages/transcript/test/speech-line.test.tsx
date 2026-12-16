// The speech line on the real playback authority. 1: a phrase's segment is drawn only
// once its clip is decoded, at its real duration on the line's time scale, from its first frame (nothing grows in).
// 2: when the voice moves from one phrase to the next, no segment re-mounts and none changes how it is drawn but for
// its heard fraction; before, the sounding segment's `background` shorthand reset its colour to transparent and the
// colour faded back over 160 ms when it became heard, a blink at every boundary. 3: the phrase lit in the text is the
// one the voice is saying, only while it says it (a paused reply lit its phrase on and on), and clearing never waits on
// finding the reply's text.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const authority = await import('../../composer-voice/lift/src/shared/voice-web/playback-authority.ts');
const { SpeakerTurn } = await import('../../composer-voice/lift/src/shared/transcript-widgets/SpeakerTurn.tsx');
const { SpeechLine, litPhrase, lightSentence, litSentence } = await import('../src/speech-line/SpeechLine.tsx');

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  stopped = false;
  connect() {}
  start() { started.push(this); }
  stop() { if (!this.stopped) { this.stopped = true; setTimeout(() => this.onended?.(), 0); } }
  end() { this.stopped = true; this.onended?.(); }
}
let started: FakeSource[] = [];
const context = {
  state: 'running',
  currentTime: 10,
  createBufferSource: () => new FakeSource(),
  createGain: () => ({ gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  // A clip's first byte is its duration in seconds.
  decodeAudioData: async (bytes: ArrayBuffer) => ({ duration: new Uint8Array(bytes)[0] }),
  destination: {},
  resume: async () => {},
} as unknown as AudioContext;
const KEY = 'door::chat';
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

(globalThis as Record<string, unknown>).ResizeObserver = class { observe() {} disconnect() {} };
(globalThis as Record<string, unknown>).requestAnimationFrame = () => 0;
(globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};

let mounts = 0;
const node = () => ({ clientWidth: 300, querySelectorAll: () => [], style: { setProperty() {} }, closest: () => null });
function mount() {
  __reset();
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<SpeechLine conversationKey={KEY} chatId={null} messageKey="m1" />, {
      createNodeMock: (element) => { if ((element.props as Record<string, unknown>)['data-speech-segment'] !== undefined) mounts += 1; return node(); },
    });
  });
  return renderer;
}
function __reset() {
  authority.__resetPlaybackAuthorityForTests();
  authority.__setAudioContextForTests(context);
  authority.setFocusResolver((key: string) => key === KEY);
  started = [];
  mounts = 0;
}
const segments = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root.findAll((n) => typeof n.type === 'string' && n.props['data-speech-segment'] !== undefined);
function admit(n: number, seconds: number) {
  return authority.admitSpeech({
    conversationKey: KEY,
    identity: { sequence: n, speechId: `t1#${n}`, turnId: 't1', messageId: 'm1' },
    audio: Buffer.from([seconds]).toString('base64'),
    source: 'live',
    terminal: true,
  });
}

test('a segment appears only once its clip is decoded, at its duration on the minute-wide scale', async () => {
  const renderer = mount();
  const widths: number[][] = [];
  const watch = () => widths.push(segments(renderer).map((s) => s.props.style.width));
  let admitted!: Promise<unknown>;
  await act(async () => { admitted = admit(1, 6); watch(); await admitted; await settle(); });
  watch();
  await act(async () => { await admit(2, 12); await settle(); });
  watch();
  // 300 px stand for 60 s: 6 s is 30 px, 12 s is 60 px; no frame drew another size.
  assert.deepEqual(widths.filter((w) => w.length > 0), [[30], [30, 60]]);
  act(() => renderer.unmount());
});

test('at a phrase boundary no segment re-mounts or changes how it is drawn but for its heard fraction', async () => {
  const renderer = mount();
  await act(async () => { await admit(1, 4); await admit(2, 8); await settle(); });
  assert.equal(started.length, 1, 'the first phrase did not start');
  const before = segments(renderer).map((s) => ({ className: s.props.className, width: s.props.style.width }));
  const mountsBefore = mounts;
  await act(async () => { started[0]!.end(); await settle(); });
  assert.equal(started.length, 2, 'the second phrase did not start');
  const after = segments(renderer);
  assert.equal(mounts, mountsBefore, 'a segment re-mounted at the boundary');
  assert.deepEqual(after.map((s) => ({ className: s.props.className, width: s.props.style.width })), before);
  assert.equal(after[0]!.props.style['--fm-progress'], 1, 'the heard segment is not fully heard');
  assert.equal(after[1]!.props['data-sounding'], '');
  act(() => renderer.unmount());
});

test('only the phrase the voice is saying is lit, or the dragged one', () => {
  const at = (o: Partial<Parameters<typeof litPhrase>[0]>) => litPhrase({ dragged: null, current: 2, playing: true, follows: true, ...o });
  assert.equal(at({}), 2, 'the sounding phrase is lit');
  assert.equal(at({ playing: false }), -1, 'a paused reply lights nothing');
  assert.equal(at({ current: -1, playing: false }), -1, 'waiting, stopped or finished lights nothing');
  assert.equal(at({ follows: false }), -1);
  assert.equal(at({ playing: false, dragged: 4 }), 4, 'dragging lights the phrase under the pointer, paused or not');
});

test('the light is cleared without the reply text, and one line never clears another line\'s light', () => {
  const a = {}, b = {};
  const range = {} as Range;
  lightSentence(a, range);
  assert.equal(litSentence(), range);
  lightSentence(b, null);
  assert.equal(litSentence(), range, "another line's quiet cleared the light");
  lightSentence(a, null);
  assert.equal(litSentence(), null, 'the light outlived its phrase');
});

test('a reply turned down (the tab out of focus) is not heard: the authority says so and signals the change, and playback goes on', async () => {
  __reset();
  const changes: string[] = [];
  const off = authority.subscribeOutputMuted((key: string) => changes.push(key));
  await admit(1, 4); await settle();
  assert.equal(started.length, 1);
  assert.equal(authority.isEndpointOutputMuted(KEY), false);
  authority.setEndpointOutputMuted(KEY, true);
  authority.setEndpointOutputMuted(KEY, true);
  assert.equal(authority.isEndpointOutputMuted(KEY), true);
  assert.deepEqual(changes, [KEY], 'one change, one signal');
  assert.equal(authority.messagePhrases(KEY, 'm1')[0]!.state, 'playing', 'muting changed playback');
  authority.setEndpointOutputMuted(KEY, false);
  assert.deepEqual(changes, [KEY, KEY]);
  off();
});

test('the line sees the mute as it changes: nothing lit while muted, the sounding phrase again once unmuted', async () => {
  const renderer = mount();
  await act(async () => { await admit(1, 4); await settle(); });
  const line = () => renderer.root.find((n) => n.props.role === 'slider');
  const lit = () => litPhrase({ dragged: null, current: 0, playing: line().props['data-muted'] === undefined, follows: true });
  assert.equal(line().props['data-muted'], undefined);
  assert.equal(lit(), 0);
  await act(async () => { authority.setEndpointOutputMuted(KEY, true); await settle(); });
  assert.equal(line().props['data-muted'], '', 'the line did not see the mute');
  assert.equal(lit(), -1);
  await act(async () => { authority.setEndpointOutputMuted(KEY, false); await settle(); });
  assert.equal(line().props['data-muted'], undefined, 'the line did not see the unmute');
  assert.equal(lit(), 0);
  act(() => renderer.unmount());
});

test('stop stays put as segments arrive', async () => {
  // Stop: after the line's wrapper, whose width is fixed (60% of the column) and doesn't follow the segments.
  __reset();
  const control = { state: 'playing', play() {}, pause() {}, resume() {}, skip() {}, line: <SpeechLine conversationKey={KEY} chatId={null} messageKey="m1" /> };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <SpeakerTurn turn={{ id: 'm1', content: 'Okay.', speaker: { endpoint: 'claude-code' }, createdAt: '2026-11-24T00:00:00Z', complete: true } as never} labelFor={() => 'Claude Code'} playback={control as never} />,
      { createNodeMock: node },
    );
  });
  const row = () => renderer.root.find((n) => n.props['aria-label'] === 'Message speech controls');
  const wrapperBeforeStop = () => {
    const kids = row().children.filter((c): c is TestRenderer.ReactTestInstance => typeof c !== 'string');
    const stop = kids.findIndex((k) => k.findAll((n) => n.props.label === 'Stop').length > 0);
    return kids[stop - 1]!.props.className as string;
  };
  await act(async () => { await admit(1, 1); await settle(); });
  const one = wrapperBeforeStop();
  await act(async () => { await admit(2, 9); await admit(3, 9); await settle(); });
  assert.equal(segments(renderer).length >= 1, true);
  assert.equal(wrapperBeforeStop(), one, 'the line wrapper changed as segments arrived');
  assert.match(one, /flex-none/);
  assert.match(one, /w-\[calc\(60%-2\*var\(--s6\)\)\]/);
  act(() => renderer.unmount());
});
