// A message's images draw as Orca's strip (NativeChatImageAttachments @ ccd4592): 80 px squares above
// the words in operator and agent rows (SpeakerTurn's media slot) and at the top of an inter-agent card's body, each
// a button "View image: <label>" opening Orca's viewer, read through the engine's image route for the chat. An
// image-only turn no longer reads "— no text —". Rows without images are exactly as before.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import { imagesOfItem, orcaTranscript } from '../src/orca-transcript.ts';
import { nativeChatImageLabel } from '../src/orca/components/native-chat/media/images/native-chat-image-label.ts';

// The pane and the strip import stylesheets; ESM has no CSS, so they load as empty modules here.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript.tsx');
const { NativeChatImageAttachments } = await import('../src/orca/components/native-chat/media/images/NativeChatImageAttachments.tsx');
const { SpeakerTurn } = await import('@/shared/transcript-widgets/SpeakerTurn.tsx');

const CHAT = 'codex_542c9df4_2a03_4681_957d_491bf043aa2b';
const EP = `http://127.0.0.1:8848/runtime-doors/${CHAT}`;
const STORE = '/Users/someone/Library/Application Support/orca/agent-session-attachments';
const PASTE = `${STORE}/7f332695-af00-41c1-b264-85292543a847/orca-paste-1795019000000-abc.png`;
const SHOT = `${STORE}/bf06cb8b-0396-4045-adca-9fe0d0e45fda/screen shot.png`;
const seenAt = new Map<string, string>();
// The test renderer has no DOM: refs need a stand-in node, or the strip's visibility observer never starts. The pane's
// scroller and content get the fields Fire's follow policy reads (as older-history-autoload.test.tsx mocks them).
const section = { scrollHeight: 2000, scrollTop: 0, clientHeight: 800, addEventListener() {}, removeEventListener() {}, scrollTo() {} };
const NODES = {
  createNodeMock: (element: { type: unknown; props: Record<string, unknown> }) =>
    element.type === 'section' ? section : { parentElement: section, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) },
};

function message(itemId: string, sequence: number, role: string, text: string, images: string[] = [], extra: object = {}): ItemView {
  const blocks = [...(text ? [{ type: 'text', text }] : []), ...images.map((path) => ({ type: 'image-ref', path }))];
  return { itemId, sequence, kind: 'message', role, text, turnItemId: null, orca: { body: { kind: 'message', role, blocks, ...extra } } } as ItemView;
}

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.children?.[0] === 'string').map((n) => n.children.join('')).join(' | ');
}

test('a message’s images ride on its row; rows without images are as before', () => {
  const items = [message('u1', 1, 'user', 'what is this', [PASTE, SHOT]), message('a1', 2, 'assistant', 'A square.'), message('u2', 3, 'user', 'plain')];
  const rows = orcaTranscript(items, EP, { working: false, seenAt });
  assert.deepEqual(rows[0].images, [{ type: 'image-ref', path: PASTE }, { type: 'image-ref', path: SHOT }]);
  assert.equal('images' in rows[1], false);
  assert.equal('images' in rows[2], false);
  assert.deepEqual(imagesOfItem({ itemId: 'x', kind: 'message', orca: { body: { blocks: [{ type: 'image-ref', url: ' https://e/x.png ', alt: 'Chart' }, { type: 'image-ref' }] } } } as ItemView),
    [{ type: 'image-ref', url: 'https://e/x.png', alt: 'Chart' }]);
});

test('Orca’s labels: alt, then "Pasted image", then the file’s name, then "Image"', () => {
  assert.equal(nativeChatImageLabel({ type: 'image-ref', path: PASTE, alt: ' Diagram ' }), 'Diagram');
  assert.equal(nativeChatImageLabel({ type: 'image-ref', path: PASTE }), 'Pasted image');
  assert.equal(nativeChatImageLabel({ type: 'image-ref', path: SHOT }), 'screen shot.png');
  assert.equal(nativeChatImageLabel({ type: 'image-ref', url: 'https://e/x.png' }), 'Image');
});

test('the strip: one 80 px button per image, read through the engine for this chat', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <NativeChatImageAttachments
        blocks={[{ type: 'image-ref', path: PASTE }, { type: 'image-ref', path: SHOT }, { type: 'image-ref', url: 'https://example.com/x.png' }, { type: 'image-ref', url: 'https://example.com/y.png', alt: 'A chart' }]}
        imageSrc={(block) => (block.path ? `/api/chats/${CHAT}/image?path=${encodeURIComponent(block.path)}` : null)}
      />,
      NODES,
    );
  });
  // No IntersectionObserver here: Orca counts everything as visible.
  const buttons = renderer.root.findAll((n) => n.type === 'button');
  assert.deepEqual(buttons.map((b) => b.props['aria-label']), ['View image: Pasted image', 'View image: screen shot.png']);
  const images = renderer.root.findAll((n) => n.type === 'img').map((img) => String(img.props.src));
  assert.equal(images[0], `/api/chats/${CHAT}/image?path=${encodeURIComponent(PASTE)}`);
  assert.equal(images.length, 2);
  // A picture from the web is the chat's own link, never drawn.
  const links = renderer.root.findAll((n) => n.type === 'a');
  assert.deepEqual(links.map((a) => [a.props.href, a.children.join('')]), [['https://example.com/x.png', 'example.com'], ['https://example.com/y.png', 'A chart']]);
  assert.ok(renderer.root.findAll((n) => n.props.className === 'fm-media-square fm-media-slot').length === 2);
});

test('with no host to read the chat’s images, each is a label-only chip', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<NativeChatImageAttachments blocks={[{ type: 'image-ref', path: PASTE }]} imageSrc={null} />);
  });
  assert.equal(renderer.root.findAll((n) => n.type === 'button').length, 0);
  assert.match(texts(renderer.root), /Pasted image/);
});

test('in the pane: the strip sits in the operator row above its words, and an image-only turn has no "— no text —"', () => {
  const items = [message('u1', 1, 'user', 'what colour', [PASTE]), message('u2', 2, 'user', '', [SHOT]), message('a1', 3, 'assistant', 'Blue.')];
  const turns = orcaTranscript(items, EP, { working: false, seenAt });
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <OrcaTranscriptPane turns={turns} items={items} chatId={CHAT} labelFor={(e) => e} runtimeBySpeaker={{}} notices={[]}
        progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey="chat-1" />,
      NODES,
    );
  });
  const strips = renderer.root.findAll((n) => n.props['data-image-strip'] === '');
  assert.equal(strips.length, 2);
  const all = texts(renderer.root);
  assert.equal(all.includes('— no text —'), false);
  assert.ok(all.indexOf('what colour') > -1);
  const src = renderer.root.findAll((n) => n.type === 'img').map((img) => String(img.props.src));
  assert.deepEqual(src, [`/api/chats/${CHAT}/image?path=${encodeURIComponent(PASTE)}`, `/api/chats/${CHAT}/image?path=${encodeURIComponent(SHOT)}`]);
});

test('SpeakerTurn’s media slot: drawn after the eyebrow, before the words; absent, the row is Fire’s', () => {
  const turn = { id: 'u', createdAt: new Date(0).toISOString(), speaker: 'operator' as const, content: 'hello', complete: true };
  let withMedia!: TestRenderer.ReactTestRenderer;
  let without!: TestRenderer.ReactTestRenderer;
  act(() => {
    withMedia = TestRenderer.create(<SpeakerTurn turn={turn} labelFor={(e) => e} media={<span data-media="">M</span>} />);
    without = TestRenderer.create(<SpeakerTurn turn={turn} labelFor={(e) => e} />);
  });
  const row = withMedia.root.findByProps({ 'data-media': '' });
  const box = withMedia.toJSON() as TestRenderer.ReactTestRendererJSON;
  const order = (box.children ?? []).map((child) => (typeof child === 'string' ? child : child.props['data-media'] !== undefined ? 'media' : child.type));
  assert.ok(row);
  assert.deepEqual(order.slice(0, 2), ['div', 'media']);
  const empty = { ...turn, content: '' };
  act(() => {
    without.update(<SpeakerTurn turn={empty} labelFor={(e) => e} />);
    withMedia.update(<SpeakerTurn turn={empty} labelFor={(e) => e} media={<span data-media="">M</span>} />);
  });
  assert.match(texts(without.root), /— no text —/);
  assert.equal(texts(withMedia.root).includes('— no text —'), false);
  assert.equal(JSON.stringify(TestRenderer.create(<SpeakerTurn turn={turn} labelFor={(e) => e} />).toJSON()),
    JSON.stringify(TestRenderer.create(<SpeakerTurn turn={turn} labelFor={(e) => e} media={null} />).toJSON()));
});

test('an inter-agent card draws its images at the top of its open body', async () => {
  const { OrcaAgentMessageCard } = await import('../src/orca/components/native-chat/OrcaAgentMessageCard.tsx');
  const { agentMessageOfItem } = await import('../src/orca/shared/agent-message-presentation.ts');
  const item = message('m1', 1, 'user', 'Here is the chart.', [SHOT], { from: { kind: 'agent', senders: [{ agent: 'claude', title: 'Planner' }] } });
  const card = agentMessageOfItem(item);
  assert.ok(card && card.hasImages);
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaAgentMessageCard message={card!} defaultOpen media={<span data-media="">M</span>} />);
  });
  const body = renderer.root.findByProps({ className: 'fm-agent-card-body' });
  const kids = body.children as TestRenderer.ReactTestInstance[];
  assert.equal(kids[0]!.props['data-media'], '');
});
