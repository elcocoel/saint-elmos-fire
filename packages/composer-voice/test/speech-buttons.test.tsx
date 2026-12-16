// The speech controls under a reply: small round icon buttons, the voice mode rail's,
// each named by its word. At rest one button (Play, Queued, Loading, Replay or Retry); while the reply sounds: pause or
// resume, the host's playback line and stop, which ease out together when it stops. The row keeps the height the
// worded buttons gave it, and a speaker's stroke is 1px with the words where they were.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { TurnPlaybackControl } from '../lift/src/shared/transcript-widgets/SpeakerTurn.tsx';
import type { Turn } from '../lift/src/shared/transcript-widgets/types.ts';

// MarkdownView brings KaTeX's stylesheet; a test has no use for it (as packages/transcript's tests do).
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { SpeakerTurn } = await import('../lift/src/shared/transcript-widgets/SpeakerTurn.tsx');

const reply: Turn = { id: 'r1', content: 'The build is fast again.', speaker: { endpoint: 'codex' }, createdAt: '2026-11-20T00:00:00Z', complete: true } as Turn;

function draw(playback: Partial<TurnPlaybackControl> & Pick<TurnPlaybackControl, 'state'>, calls: string[] = []) {
  const control: TurnPlaybackControl = {
    play: () => calls.push('play'), pause: () => calls.push('pause'), resume: () => calls.push('resume'), skip: () => calls.push('skip'),
    ...playback,
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<SpeakerTurn turn={reply} labelFor={() => 'Codex'} playback={control} />); });
  const row = renderer.root.find((node) => node.type === 'div' && node.props['aria-label'] === 'Message speech controls');
  const buttons = row.findAllByType('button');
  return { renderer, row, buttons, names: buttons.map((b) => b.props['aria-label'] as string) };
}

const line = <span data-test-line="" />;

test('while it sounds: pause or resume, the line, stop', () => {
  const calls: string[] = [];
  const playing = draw({ state: 'playing', line }, calls);
  assert.deepEqual(playing.names, ['Pause', 'Stop']);
  assert.equal(playing.buttons[0]!.props['data-sounding'], '', 'the sounding button is not sunk');
  const order = playing.row.findAll((node) => node.type === 'button' || node.props['data-test-line'] === '').map((node) => node.type === 'button' ? node.props['aria-label'] : 'line');
  assert.deepEqual(order, ['Pause', 'line', 'Stop'], 'the line is not between pause and stop');
  for (const button of playing.buttons) act(() => button.props.onClick());
  assert.deepEqual(calls, ['pause', 'skip']);
  const paused = draw({ state: 'paused', line });
  assert.deepEqual(paused.names, ['Resume', 'Stop']);
  assert.equal(paused.buttons[0]!.props['data-sounding'], undefined);
});

test('a host without a line shows pause and stop only', () => {
  assert.deepEqual(draw({ state: 'playing' }).names, ['Pause', 'Stop']);
});

test('at rest the line is not drawn', () => {
  const rest = draw({ state: 'played', line });
  assert.equal(rest.row.findAll((node) => node.props['data-test-line'] === '').length, 0);
});

test('when it stops, the line and stop stay a moment, fading, then go', async () => {
  const calls: string[] = [];
  const control = (state: TurnPlaybackControl['state']): TurnPlaybackControl => ({
    state, line, play: () => calls.push('play'), pause: () => {}, resume: () => {}, skip: () => calls.push('skip'),
  });
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<SpeakerTurn turn={reply} labelFor={() => 'Codex'} playback={control('playing')} />); });
  act(() => { renderer.update(<SpeakerTurn turn={reply} labelFor={() => 'Codex'} playback={control('played')} />); });
  const row = () => renderer.root.find((node) => node.type === 'div' && node.props['aria-label'] === 'Message speech controls');
  assert.equal(row().props['data-leaving'], '', 'the row did not ease out');
  assert.deepEqual(row().findAllByType('button').map((b) => b.props['aria-label']), ['Replay', 'Stop']);
  assert.equal(row().findAll((node) => node.props['data-test-line'] === '').length, 1, 'the line went at once');
  await act(() => new Promise((resolve) => setTimeout(resolve, 220)));
  assert.equal(row().props['data-leaving'], undefined);
  assert.deepEqual(row().findAllByType('button').map((b) => b.props['aria-label']), ['Replay']);
  act(() => renderer.unmount());
});

test('each button is the mode rail round button, its word its name and tooltip', () => {
  for (const button of draw({ state: 'playing', line }).buttons) {
    const name = button.props.className as string;
    for (const part of ['h-[var(--s6)]', 'w-[var(--s6)]', 'rounded-[var(--radius-full)]', 'border-[var(--border)]', 'bg-[var(--surface-card)]']) {
      assert.ok(name.includes(part), `${button.props['aria-label']} lacks ${part}`);
    }
    assert.equal(button.props.title, button.props['aria-label']);
    assert.equal(button.children.length, 1, `${button.props['aria-label']} is not one glyph`);
    assert.equal(typeof (button.children[0] as ReactTestInstance).type, 'object', `${button.props['aria-label']} has words, not a glyph`);
  }
});

test('the failure words stay beside Retry', () => {
  const failed = draw({ state: 'failed', failure: 'speech fetch failed' });
  const status = failed.row.find((node) => node.props.role === 'status');
  assert.equal(status.children.join(''), 'speech fetch failed');
});

test("the row keeps the worded buttons' height: a strut of a label line with their padding and hairlines", () => {
  const strut = draw({ state: 'played' }).row.find((node) => node.type === 'span' && node.props['aria-hidden'] === 'true');
  for (const part of ['w-0', 'border-y', 'py-1', 'font-display', 'text-label']) assert.ok((strut.props.className as string).includes(part), part);
});

test("a speaker's stroke is 1px, and the words keep their place", () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<SpeakerTurn turn={reply} labelFor={() => 'Codex'} />); });
  const row = renderer.root.findAll((node) => node.type === 'div' && typeof node.props.className === 'string' && node.props.className.includes('border-l'))[0]!;
  const cls = row.props.className as string;
  assert.ok(/(^|\s)border-l(\s|$)/.test(cls) && !cls.includes('border-l-2'), cls);
  assert.ok(cls.includes('pl-[calc(1rem+1px)]'), 'the stroke lost a pixel and the words moved');
});
