// The small tools on messages, in any app's chat: an error line can be copied and closed, a message copied. The HUD, which
// has no window around it, draws the rows alone. Another app's message is copied as the page holds it: nothing is asked.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { orcaTranscript } from '../src/orca-transcript.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript.tsx');
const { LifecycleContext } = await import('@elmo/chat-lifecycle/lifecycle-context');

const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
const NODES = {
  createNodeMock: (element: { type: unknown }) =>
    element.type === 'section' ? section : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) },
};
const scope = { kind: 'turn', turnItemId: 't1' };
const said = (itemId: string, sequence: number, role: string, text: string) => ({ itemId, sequence, revision: 1, kind: 'message', role, text, turnItemId: 't1',
  orca: { body: { kind: 'message', role, blocks: [{ type: 'text', text }] }, turnScope: scope } }) as unknown as ItemView;
const items = [
  said('u1', 1, 'user', 'Do it'), said('a1', 2, 'assistant', 'I tried.'),
  { itemId: 'e1', sequence: 3, revision: 1, kind: 'status', role: null, text: 'The model is away.', turnItemId: 't1',
    orca: { body: { kind: 'status', type: 'text', text: 'The model is away.', tone: 'error' }, turnScope: scope } } as unknown as ItemView,
];

function drawn(chatId: string, window: boolean, notes: string[] = []) {
  const turns = orcaTranscript(items, 'ep', { working: false, seenAt: new Map() });
  const pane = <OrcaTranscriptPane turns={turns} items={items} chatId={chatId} labelFor={(e) => e} runtimeBySpeaker={{}} notices={[]}
    progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey={chatId} />;
  const lifecycle = { notify: (text: string) => notes.push(text) } as unknown as ChatLifecycle;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(window ? <LifecycleContext.Provider value={lifecycle}>{pane}</LifecycleContext.Provider> : pane, NODES); });
  return renderer;
}
const buttons = (renderer: TestRenderer.ReactTestRenderer, name: string) =>
  renderer.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === name);

for (const chatId of ['pi~one', 'codex~two', 'claude_code_three']) {
  test(`${chatId}: an error is copied and closed, a message copied`, async () => {
    const copied: string[] = [], notes: string[] = [], asked: string[] = [];
    const before = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), fetch: globalThis.fetch };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text: string) => { copied.push(text); } } } });
    globalThis.fetch = (async (url: string) => { asked.push(String(url)); return new Response('{}', { status: 404 }); }) as typeof fetch;
    try {
      const renderer = drawn(chatId, true, notes);
      await act(async () => { await buttons(renderer, 'Copy error')[0]!.props.onClick(); });
      assert.deepEqual([copied, notes], [['The model is away.'], ['Error copied']]);
      const copies = buttons(renderer, 'Copy message');
      assert.equal(copies.length, 2, "the user's message and the answer");
      await act(async () => { copies[1]!.props.onClick(); await new Promise((done) => setTimeout(done, 5)); });
      assert.equal(copied.at(-1), 'I tried.');
      assert.equal(asked.length, chatId.includes('~') ? 0 : 1, "only Orca's page can hold a message cut short");
      act(() => buttons(renderer, 'Dismiss notice')[0]!.props.onClick());
      assert.equal(buttons(renderer, 'Copy error').length, 0);
      act(() => renderer.unmount());
    } finally {
      if (before.navigator) Object.defineProperty(globalThis, 'navigator', before.navigator);
      globalThis.fetch = before.fetch;
    }
  });
}

test('the HUD draws the rows alone', () => {
  const renderer = drawn('pi~one', false);
  assert.equal(['Copy error', 'Dismiss notice', 'Copy message'].flatMap((name) => buttons(renderer, name)).length, 0);
  act(() => renderer.unmount());
});
