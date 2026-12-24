// The stored files an operator message names are Orca's buttons after its words (SpeakerTurn's
// attachments slot), "Pasted text" for a long paste, a button for any stored file (a HEIC photo too);
// the shown words lose those @paths; agent rows and rows without a stored file are as before; a message of files
// alone has no "— no text —"; SpeakerTurn without the slot is Fire's.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { orcaTranscript } from '../src/orca-transcript.ts';

// The pane imports stylesheets; ESM has no CSS, so they load as empty modules here.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript.tsx');
const { SpeakerTurn } = await import('@/shared/transcript-widgets/SpeakerTurn.tsx');

const CHAT = 'codex_542c9df4_2a03_4681_957d_491bf043aa2b';
const EP = `http://127.0.0.1:8848/runtime-doors/${CHAT}`;
const STORE = '/Users/someone/Library/Application Support/orca/agent-session-attachments/1f2f7ee5-5282-4153-8cda-babeec0885dd';
const NOTES = `${STORE}/a6-notes.txt`;
const PASTE = `${STORE}/orca-paste-1763500000000-0b1c.txt`;
const PHOTO = '/Users/someone/Library/Application Support/orca/agent-session-attachments/2a2f7ee5-5282-4153-8cda-babeec0885dd/IMG_2688.HEIC';
const seenAt = new Map<string, string>();
const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
const NODES = {
  createNodeMock: (element: { type: unknown; props: Record<string, unknown> }) =>
    element.type === 'section' ? section : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) },
};

function message(itemId: string, sequence: number, role: string, text: string): ItemView {
  return { itemId, sequence, kind: 'message', role, text, turnItemId: null, orca: { body: { kind: 'message', role, blocks: [{ type: 'text', text }] } } } as ItemView;
}

test('in the pane: an operator message\'s stored files are buttons after its words, and the words lose their @paths', () => {
  const words = `A6 check: the first word of each. @"${NOTES}" @"${PASTE}" @"${PHOTO}"`;
  const items = [message('u1', 1, 'user', words), message('a1', 2, 'assistant', `I read @"${NOTES}".`), message('u2', 3, 'user', 'plain'),
    message('u3', 4, 'user', `@"${PHOTO}"`)];
  const turns = orcaTranscript(items, EP, { working: false, seenAt });
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <OrcaTranscriptPane turns={turns} items={items} chatId={CHAT} labelFor={(e) => e} runtimeBySpeaker={{}} notices={[]}
        progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey="chat-1" />,
      NODES,
    );
  });
  const rows = renderer.root.findAll((n) => n.props['data-text-attachments'] === true);
  assert.equal(rows.length, 2, 'rows of file cards for the operator messages with stored files only');
  const cards = rows[0]!.findAll((n) => n.props['data-text-attachment'] === '' && typeof n.type === 'string');
  const names = cards.map((card) => card.findAll((n) => n.props.className === 'fm-file-card-name')[0]!.children.join(''));
  assert.deepEqual(names, ['a6-notes.txt', 'Pasted text', 'IMG_2688.HEIC']);
  const opens = cards.map((card) => card.findAll((n) => n.props.className === 'fm-file-card-open')[0]!.props['aria-label']);
  assert.deepEqual(opens, ['Open a6-notes.txt', 'Open Pasted text', 'Open IMG_2688.HEIC'], 'the card opens the file');
  const types = cards.map((card) => card.findAll((n) => n.props.className === 'fm-file-card-type')[0]!.children.join(''));
  assert.deepEqual(types, ['TXT', 'TXT', 'HEIC'], 'the kind of file in the quiet line');
  const userRow = renderer.root.findAll((n) => n.props['data-rail-item'] === 'u1')[0]!;
  const flat = (node: TestRenderer.ReactTestInstance): string[] =>
    node.children.flatMap((c) => (typeof c === 'string' ? [c] : flat(c)));
  const text = flat(userRow).join('');
  assert.ok(text.indexOf('A6 check') < text.indexOf('a6-notes.txt'), 'the cards come after the words');
  assert.ok(text.includes('A6 check: the first word of each.'), 'the words are shown');
  const shown = text.slice(0, text.indexOf('a6-notes.txt'));
  assert.equal(shown.includes('agent-session-attachments'), false, 'the words without the store paths ("ugly paths as text")');
  const agentText = flat(renderer.root).join('');
  assert.ok(agentText.includes(`I read @"${NOTES}".`), "an agent's words are as written");
  const filesOnly = flat(renderer.root.findAll((n) => n.props['data-rail-item'] === 'u3')[0]!).join('');
  assert.equal(filesOnly.includes('— no text —'), false, 'a message of files alone shows its buttons, no "— no text —"');
  assert.ok(filesOnly.includes('IMG_2688.HEIC'));
});

test("SpeakerTurn's attachments slot: after an operator's words; ignored on an agent's row; absent, the row is Fire's", () => {
  const turn = { id: 'u', createdAt: new Date(0).toISOString(), speaker: 'operator' as const, content: 'hello', complete: true };
  let withSlot!: TestRenderer.ReactTestRenderer;
  act(() => {
    withSlot = TestRenderer.create(<SpeakerTurn turn={turn} labelFor={(e) => e} attachments={<span data-files="">F</span>} />);
  });
  const box = withSlot.toJSON() as TestRenderer.ReactTestRendererJSON;
  const kinds = (box.children ?? []).map((child) => (typeof child === 'string' ? 'text' : child.props['data-files'] !== undefined ? 'files' : 'other'));
  assert.equal(kinds.at(-1), 'files', 'last in the row, after the words');
  assert.ok(kinds.indexOf('files') > 1);
  const agent = { ...turn, speaker: { endpoint: EP } } as never;
  let agentRow!: TestRenderer.ReactTestRenderer;
  act(() => {
    agentRow = TestRenderer.create(<SpeakerTurn turn={agent} labelFor={(e) => e} attachments={<span data-files="">F</span>} />);
  });
  assert.equal(agentRow.root.findAll((n) => n.props['data-files'] === '').length, 0);
  assert.equal(JSON.stringify(TestRenderer.create(<SpeakerTurn turn={turn} labelFor={(e) => e} />).toJSON()),
    JSON.stringify(TestRenderer.create(<SpeakerTurn turn={turn} labelFor={(e) => e} attachments={null} />).toJSON()));
});

test("one card for every app's file: its name and its type, and no location on it; the menu has the location", async () => {
  const { NativeChatTextAttachments, nativeChatFileType } = await import('../src/orca/components/native-chat/media/text/NativeChatTextAttachments.tsx');
  const id = '4e710a34-0590-43e3-b4c9-bca8ada43d7a';
  const files = [`${STORE}/tide-times.md`, `/data/Fire/state/copilot/attachments/${id}/tide times.pdf`,
    `C:\\Users\\someone\\AppData\\Roaming\\Fire\\state\\pi\\attachments\\${id}\\tide-times.md`, '/work/garden/Makefile'];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<NativeChatTextAttachments content="Read it" files={files} sessionId="copilot:1" />); });
  const cards = renderer.root.findAll((n) => n.props['data-text-attachment'] === '');
  const words = (node: TestRenderer.ReactTestInstance): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : words(child)));
  assert.deepEqual(cards.map(words), [['tide-times.md', 'MD'], ['tide times.pdf', 'PDF'], ['tide-times.md', 'MD'], ['Makefile', 'FILE']]);
  assert.deepEqual(['.gitignore', 'a.', 'b.tar.gz'].map(nativeChatFileType), ['FILE', 'FILE', 'GZ']);
});
