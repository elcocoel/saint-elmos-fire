// Per-message Replay: Replay must play the message it sits under. One Orca turn held two assistant messages (words, a tool call, more words) and the transcript drew
// one speech control, on the last one, which played the whole turn. Now each reply row carries its own message's
// control; phrases named only by their turn keep one control on the turn's last reply row, as before.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaConversationTranscript } = await import('../src/OrcaConversationTranscript.tsx');

const EP = 'http://127.0.0.1:8848/runtime-doors/claude_x';
const ITEMS: ItemView[] = [
  { itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'Is the build green?', turnItemId: 't1' },
  { itemId: 't1', sequence: 2, kind: 'turn', turnItemId: null, turn: { state: 'completed', outcome: 'success' } },
  { itemId: 'a1', sequence: 3, kind: 'message', role: 'assistant', text: 'Let me check the build:', turnItemId: 't1' },
  { itemId: 'c1', sequence: 4, kind: 'tool-call', turnItemId: 't1', tool: { name: 'Bash', state: 'completed' } },
  { itemId: 'a2', sequence: 5, kind: 'message', role: 'assistant', text: 'Found it. The tests pass.', turnItemId: 't1' },
] as ItemView[];

const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
const createNodeMock = (element: { type: unknown }) => (element.type === 'section' ? section : { parentElement: section });

function render(playback: Record<string, { state: 'played'; source: 'recovered' }>) {
  const played: string[] = [];
  const turns = orcaTranscript(ITEMS, EP, { working: false, seenAt: new Map() });
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <OrcaConversationTranscript
        agent={{ endpoint: EP, label: 'Claude' } as never}
        allAgents={[]}
        turns={turns}
        items={ITEMS}
        freshSession={false}
        runtime={{ notices: [], progress: null, subagents: [] } as never}
        missions={[]}
        conversationKey="chat-1"
        speechPlaybackByTurn={playback}
        onPlaySpeech={(key) => played.push(key)}
        onPauseSpeech={() => {}}
        onResumeSpeech={() => {}}
        onSkipSpeech={() => {}}
      />,
      { createNodeMock },
    );
  });
  const controls = renderer.root.findAll((node) => node.type === 'div' && node.props['aria-label'] === 'Message speech controls');
  return { renderer, controls, played };
}

const PLAYED = { state: 'played', source: 'recovered' } as const;

test('each message of a turn has its own Replay, and it plays that message', () => {
  const { renderer, controls, played } = render({ a1: PLAYED, a2: PLAYED });
  assert.equal(controls.length, 2, `${controls.length} speech control(s) for a turn of two messages`);
  for (const control of controls) act(() => control.findByType('button').props.onClick());
  assert.deepEqual(played, ['a1', 'a2']);
  act(() => renderer.unmount());
});

test("phrases named only by their turn keep one Replay, on the turn's last reply", () => {
  const { renderer, controls, played } = render({ t1: PLAYED });
  assert.equal(controls.length, 1);
  act(() => controls[0].findByType('button').props.onClick());
  assert.deepEqual(played, ['t1']);
  act(() => renderer.unmount());
});
