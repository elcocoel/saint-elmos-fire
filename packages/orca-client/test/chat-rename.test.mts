// Rename by hand: the name Orca would store (its
// normalizeAgentSessionConversationName), the engine's rename route, and the name shown at once while the app answers.
import assert from 'node:assert/strict';
import test from 'node:test';

const { normalizeChatName, renameChat, holdTitle, settleTitle, dropTitle, shownTitle, CHAT_NAME_MAX_LENGTH } =
  await import('../src/chat-rename.ts');

test("a name is Orca's: runs of spaces, newlines and controls collapse, ends trimmed, blank is no name", () => {
  assert.equal(normalizeChatName('  Voice\n\tbugs   round 2 '), 'Voice bugs round 2');
  assert.equal(normalizeChatName('   '), null);
  assert.equal(normalizeChatName('‍ ‌'), null, 'joiners alone are blank');
  assert.equal(normalizeChatName(''), null);
  assert.equal(normalizeChatName(42), null);
  const long = 'a'.repeat(CHAT_NAME_MAX_LENGTH + 30);
  assert.equal(normalizeChatName(long)?.length, CHAT_NAME_MAX_LENGTH, 'a pasted essay is cut, not refused');
  assert.equal(normalizeChatName(`${'a'.repeat(CHAT_NAME_MAX_LENGTH - 1)}😀`), 'a'.repeat(CHAT_NAME_MAX_LENGTH - 1),
    'cut at a character, never half an emoji');
});

test('renameChat posts the name to the engine and says its words when the app says no', async () => {
  const calls: string[] = [];
  const ok = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url} ${init?.body}`);
    return new Response(JSON.stringify({ ok: true, sessionId: 'codex~t1', title: 'New' }));
  }) as typeof fetch;
  await renameChat('codex~t1', 'New', ok);
  assert.deepEqual(calls, ['POST /api/chats/codex~t1/rename {"title":"New"}']);
  const no = (async () => new Response(JSON.stringify({ ok: false, error: 'Hermes keeps its own names.' }), { status: 503 })) as typeof fetch;
  await assert.rejects(renameChat('hermes~t1', 'New', no), /^Error: Hermes keeps its own names\.$/);
  const bare = (async () => new Response('', { status: 502 })) as typeof fetch;
  await assert.rejects(renameChat('claude_a', 'New', bare), /That did not work\. Try again\./);
});

test('the new name shows at once, until the list shows it; a refusal brings the old one back', () => {
  const token = holdTitle('claude_a', 'Fresh name');
  assert.equal(shownTitle('claude_a', 'Old name'), 'Fresh name', 'at once, before any answer');
  assert.equal(shownTitle('claude_b', 'Other'), 'Other', 'only that chat');
  settleTitle('claude_a', token, 0);
  assert.equal(shownTitle('claude_a', 'Old name', 5_000), 'Fresh name', 'the app said yes; the list has not caught up');
  assert.equal(shownTitle('claude_a', 'Fresh name', 5_000), 'Fresh name', 'the list caught up');
  assert.equal(shownTitle('claude_a', 'Renamed by its agent', 6_000), 'Renamed by its agent', 'from then on the list leads');

  const late = holdTitle('claude_c', 'Second try');
  assert.equal(shownTitle('claude_c', 'Old'), 'Second try');
  dropTitle('claude_c', late);
  assert.equal(shownTitle('claude_c', 'Old'), 'Old', 'refused: the old name is back');

  const first = holdTitle('claude_d', 'One');
  const second = holdTitle('claude_d', 'Two');
  dropTitle('claude_d', first);
  assert.equal(shownTitle('claude_d', 'Old'), 'Two', "an earlier rename's refusal never undoes a later one");
  settleTitle('claude_d', second, 0);
  assert.equal(shownTitle('claude_d', 'Old', 60_000), 'Old', 'a yes the list never shows gives way to what the list says');
});
