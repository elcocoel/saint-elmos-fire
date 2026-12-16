// The voice requests name what Fire was doing and keep the engine's reason; the queue's writes say the same in the
// answer they return (the card shows it), and "gone" for a card that left the queue is unchanged.
import assert from 'node:assert/strict';
import test from 'node:test';

const { fetchVoices, fetchChatVoice, setChatVoice, fetchChatSpeech, setChatSpeech } = await import('../src/voice-per-chat.ts');
const { fetchVoiceBoxes } = await import('../src/VoiceBoxes.tsx');
const { queueWrite } = await import('../src/queue-writes.ts');

const reply = (status: number, body: unknown) => (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as never;
const offline = (async () => { throw new TypeError('Failed to fetch'); }) as never;

test('voices: the request is named, the engine\'s {error} and FastAPI detail are kept, an opaque 500 points at the log', async () => {
  await assert.rejects(fetchVoices(reply(500, 'Internal Server Error'), 'kokoro'), (e: Error) => {
    assert.equal(e.message, 'Reading the voices (GET /api/voices): the engine answered 500 and gave no reason. Its log has the details.');
    return true;
  });
  await assert.rejects(fetchChatVoice('codex~a b', reply(404, { error: 'No such chat.' })), /Reading this chat’s voice \(GET \/api\/chats\/codex~a%20b\/voice\): No such chat\./);
  await assert.rejects(setChatVoice('c1', 'af_x', reply(422, { detail: [{ loc: ['body', 'voice'], msg: 'Input should be a valid string', input: 3 }] })), /Choosing this chat’s voice \(POST \/api\/chats\/c1\/voice\): voice: Input should be a valid string$/);
  await assert.rejects(setChatVoice('c1', 'af_x', reply(200, { ok: false, error: 'That voice needs the Fish box.' })), /: That voice needs the Fish box\.$/);
});

test('speech and the voice boxes read the same way, offline and unreadable included', async () => {
  await assert.rejects(fetchChatSpeech('c1', reply(502, ''), 'fish'), /Reading this chat’s speech \(GET \/api\/chats\/c1\/speech\): the engine answered 502/);
  await assert.rejects(setChatSpeech('c1', { scope: 'chat', language: 'en' }, offline), /Choosing this chat’s speech \(POST \/api\/chats\/c1\/speech\): couldn't reach the engine\./);
  await assert.rejects(fetchVoiceBoxes('fish', reply(500, '')), /Reading the voice boxes \(GET \/api\/voice-boxes\): the engine answered 500/);
  await assert.rejects(fetchVoiceBoxes(null, reply(200, '<html>')), /Reading the voice boxes .*wasn't in a form Fire could read/);
  const ok = await fetchVoices(reply(200, { default: 'a', voices: [{ id: 'a' }] }));
  assert.equal(ok.default, 'a');
});

test('queue writes: a refusal carries the request and the reason, a 404 is still gone, a dead engine is an answer', async () => {
  const answer = await queueWrite('c1', 'm1', 'move', {}, reply(409, { ok: false, error: 'The queue changed.' }));
  assert.deepEqual(answer, { ok: false, status: 409, error: 'Moving the queued message (POST /api/chats/c1/queue/m1/move): The queue changed.' });
  const opaque = await queueWrite('c1', 'm1', 'update', { text: 'secret words' }, reply(500, ''));
  assert.equal(opaque.ok, false);
  assert.match((opaque as { error: string }).error, /^Saving the queued message \(PUT \/api\/chats\/c1\/queue\/m1\): the engine answered 500 and gave no reason/);
  assert.doesNotMatch((opaque as { error: string }).error, /secret words/);
  assert.deepEqual(await queueWrite('c1', 'm1', 'edit', {}, reply(404, '')), { ok: true, value: { status: 'gone' } });
  const down = await queueWrite('c1', 'm1', 'edit', {}, offline);
  assert.deepEqual(down, { ok: false, status: 0, error: "Editing the queued message (POST /api/chats/c1/queue/m1/edit): couldn't reach the engine." });
  await assert.rejects(queueWrite('c1', 'm1', 'move', {}, (async () => { throw new DOMException('x', 'AbortError'); }) as never), (e: Error) => e.name === 'AbortError');
});
