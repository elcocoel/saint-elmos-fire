// The voice requests say the engine's reason, or that it didn't work, and keep what Fire was doing for Copy; the queue's writes say the same in the
// answer they return (the card shows it), and "gone" for a card that left the queue is unchanged.
import assert from 'node:assert/strict';
import test from 'node:test';

const { fetchVoices, fetchChatVoice, setChatVoice, fetchChatSpeech, setChatSpeech } = await import('../src/voice-per-chat.ts');
const { fetchVoiceBoxes } = await import('../src/VoiceBoxes.tsx');
const { queueWrite } = await import('../src/queue-writes.ts');

const reply = (status: number, body: unknown) => (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as never;
const offline = (async () => { throw new TypeError('Failed to fetch'); }) as never;

test('voices: the engine\'s {error} and FastAPI detail are said, an opaque 500 is a short line with the request behind Copy', async () => {
  await assert.rejects(fetchVoices(reply(500, 'Internal Server Error'), 'kokoro'), (e: Error) => {
    assert.equal(e.message, 'That didn’t work');
    assert.equal((e as { details?: string }).details, 'Reading the voices (GET /api/voices): 500: That didn’t work');
    return true;
  });
  await assert.rejects(fetchChatVoice('codex~a b', reply(404, { error: 'No such chat.' })), { message: 'No such chat.' });
  await assert.rejects(setChatVoice('c1', 'af_x', reply(422, { detail: [{ loc: ['body', 'voice'], msg: 'Input should be a valid string', input: 3 }] })), { message: 'voice: Input should be a valid string' });
  await assert.rejects(setChatVoice('c1', 'af_x', reply(200, { ok: false, error: 'That voice needs the Fish box.' })), { message: 'That voice needs the Fish box.' });
});

test('speech and the voice boxes read the same way, offline and unreadable included', async () => {
  await assert.rejects(fetchChatSpeech('c1', reply(502, ''), 'fish'), { message: 'That didn’t work', details: 'Reading this chat’s speech (GET /api/chats/c1/speech): 502: That didn’t work' });
  await assert.rejects(setChatSpeech('c1', { scope: 'chat', language: 'en' }, offline), { message: 'Fire isn’t answering', details: 'Choosing this chat’s speech (POST /api/chats/c1/speech): no answer: Fire isn’t answering' });
  await assert.rejects(fetchVoiceBoxes('fish', reply(500, '')), { message: 'That didn’t work', details: 'Reading the voice boxes (GET /api/voice-boxes): 500: That didn’t work' });
  await assert.rejects(fetchVoiceBoxes(null, reply(200, '<html>')), { message: 'That didn’t work' });
  const ok = await fetchVoices(reply(200, { default: 'a', voices: [{ id: 'a' }] }));
  assert.equal(ok.default, 'a');
});

test('queue writes: a refusal carries its reason, a 404 is still gone, a dead engine is an answer', async () => {
  const answer = await queueWrite('c1', 'm1', 'move', {}, reply(409, { ok: false, error: 'The queue changed.' }));
  assert.deepEqual(answer, { ok: false, status: 409, error: 'The queue changed.' });
  const opaque = await queueWrite('c1', 'm1', 'update', { text: 'secret words' }, reply(500, ''));
  assert.equal(opaque.ok, false);
  assert.equal((opaque as { error: string }).error, 'That didn’t work');
  assert.doesNotMatch((opaque as { error: string }).error, /secret words/);
  assert.deepEqual(await queueWrite('c1', 'm1', 'edit', {}, reply(404, '')), { ok: true, value: { status: 'gone' } });
  const down = await queueWrite('c1', 'm1', 'edit', {}, offline);
  assert.deepEqual(down, { ok: false, status: 0, error: 'Fire isn’t answering' });
  await assert.rejects(queueWrite('c1', 'm1', 'move', {}, (async () => { throw new DOMException('x', 'AbortError'); }) as never), (e: Error) => e.name === 'AbortError');
});
