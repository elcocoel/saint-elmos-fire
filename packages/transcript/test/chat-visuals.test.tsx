import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import TestRenderer, { act } from 'react-test-renderer';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { orcaTranscript } from '../src/orca-transcript';
import { visualBlocks } from '../src/orca/components/native-chat/media/visuals/visual-blocks';
import { browserLink, visualDocument } from '../src/orca/components/native-chat/media/visuals/visual-document';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { OrcaTranscriptPane } = await import('../src/OrcaConversationTranscript');
const { BotItemView, QuestionCard } = await import('@elmo/side-pane/bot-page/BotItemView');
const chat = 'codex_test';
const line = '::orca-visual{file="chart.html" title="Weekly totals"}';
const hook = '::orca-webhook{hook="wh_1234567890abcdef"}';

function reply(text: string) {
  const items = [{ itemId: 'message', sequence: 1, kind: 'message', role: 'assistant', text, turnItemId: 'turn',
    orca: { turnScope: { kind: 'turn', turnItemId: 'turn' },
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] } } }] as ItemView[];
  const turns = orcaTranscript(items, '/runtime-doors/' + chat, { working: false, seenAt: new Map() });
  return <OrcaTranscriptPane turns={turns} items={items} chatId={chat} labelFor={() => 'Agent'} runtimeBySpeaker={{}}
    notices={[]} progress={null} missions={[]} emptyState={null} loadEarlier={null} conversationKey={chat} />;
}

async function draw(element: React.ReactElement, present: boolean, item?: unknown) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    if (item && String(input).startsWith('/api/bots/')) return Response.json(item);
    calls.push(String(input));
    return present ? Response.json({ html: '<b>Local chart</b>' }) : new Response('', { status: 404 });
  };
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      view = TestRenderer.create(element);
    });
    const frames = view.root.findAllByType('iframe').map((frame) => frame.props);
    return { calls, frames, drawn: JSON.stringify(view.toJSON()) };
  } finally {
    act(() => view?.unmount());
    globalThis.fetch = original;
  }
}

test('a chat reply draws the scratch page between its words, sandboxed', async () => {
  const { calls, frames, drawn } = await draw(reply('Before\n' + line + '\nAfter'), true);
  assert.deepEqual(calls, ['/api/chats/codex_test/visual?file=chart.html']);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].sandbox, 'allow-scripts');
  assert.equal(frames[0].title, 'Weekly totals');
  assert.match(drawn, /Before.*iframe.*After/);
  assert.doesNotMatch(drawn, /::orca-/);
});

test('a missing page is plain text and a webhook directs the reader to Orca without showing its id', async () => {
  const { frames, drawn, calls } = await draw(reply(line + '\n' + hook), false);
  assert.equal(frames.length, 0);
  assert.equal(calls.length, 1);
  assert.match(drawn, /Weekly totals.*Webhooks/);
  assert.doesNotMatch(drawn, /::orca-|wh_1234/);
});

test('nine directives mount eight frames across the entire message', async () => {
  const { calls, frames, drawn } = await draw(reply(Array(9).fill(line).join('\n\n')), true);
  assert.equal(frames.length, 8);
  assert.equal(calls.length, 8);
  assert.doesNotMatch(drawn, /::orca-/);
});

test('the asking item comment uses the item chat', async () => {
  const question = { eventId: 'e1', text: '', gist: line, decisions: [] };
  const { calls, frames } = await draw(<QuestionCard chat="item" question={question} onAnswer={() => {}} />, true);
  assert.deepEqual(calls, ['/api/chats/item/visual?file=chart.html']);
  assert.equal(frames.length, 1);
});

test('ordinary comments read only their own chat, including a file-bearing webhook', async () => {
  const bot = { id: 'scout', name: 'Scout', agent: 'codex', paused: false, homeChat: 'home',
    avatar: { kind: 'initial' as const, color: '' }, status: 'active' as const, line: null };
  const item = { uid: 'i1', number: 1, title: 'Orders', status: 'working', description: null, doneMeans: null,
    chat: { home: false, id: 'side', title: 'Side' }, createdAt: 1, question: null, owner: { botId: bot.id, name: bot.name },
    madeBy: null, events: [{ id: 'e1', kind: 'commented', at: 1, actor: { kind: 'bot', botId: bot.id },
      data: { text: 'Before\n' + line.replace('orca-visual', 'orca-webhook') + '\nAfter' } }] };
  const view = <BotItemView bot={bot} uid="i1" revision={0} walk={null} onBack={() => {}} onOpenChat={() => {}} onStep={() => {}} />;
  const { calls, drawn } = await draw(view, true, item);
  assert.deepEqual(calls, ['/api/chats/side/visual?file=chart.html']);
  assert.match(drawn, /Before.*iframe.*After/);
  const gone = await draw(view, true, { ...item, chat: { ...item.chat, gone: true } });
  assert.deepEqual(gone.calls, []);
  assert.match(gone.drawn, /Weekly totals/);
});

test('only top-level directive lines mount, and streaming holds an unfinished line', () => {
  for (const text of ['~~~\n' + line + '\n~~~', '> ' + line, '- ' + line, '    ' + line, 'See ' + line]) {
    assert.deepEqual(visualBlocks(text, false), [text]);
  }
  assert.deepEqual(visualBlocks('Ready\n::orca-vis', true), ['Ready\n']);
  assert.deepEqual(visualBlocks('  ' + line + '\r\nNext', false), [{ file: 'chart.html', title: 'Weekly totals' }, 'Next']);
});

test('the sandbox starts offline and only browser links leave it', () => {
  const doc = visualDocument('<b>Draw</b>', { scheme: 'dark', css: '' });
  assert.match(doc, /Content-Security-Policy.*default-src 'none'.*base-uri 'none'/);
  assert.ok(doc.indexOf('Content-Security-Policy') < doc.indexOf('<b>Draw'));
  assert.doesNotMatch(doc, /https?:\/\//);
  assert.equal(browserLink('javascript:void(0)'), null);
  assert.equal(browserLink('file:///chart.html'), null);
  assert.equal(browserLink('https://example.test/'), 'https://example.test/');
});

test('a visual containing local images permits only the bootstrap script', () => {
  const page = '<img src="data:image/png;base64,YWJj"><script>author()</script>';
  const doc = visualDocument(page, { scheme: 'dark', css: '' }, true);
  const nonce = doc.match(/script-src 'nonce-([^']+)'/)?.[1];
  assert.ok(nonce && doc.includes(`<script nonce="${nonce}">`));
  assert.ok(doc.endsWith(page));
  assert.doesNotMatch(doc, /script-src 'unsafe-inline'/);
});
