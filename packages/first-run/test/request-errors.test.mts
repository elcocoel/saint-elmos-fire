// The setup requests say which request failed and why (never "The companion answered 500."), keep the engine's own
// words, keep an abort an abort (the page cancels stale reads), and leave the downloads list's offline polling alone.
import assert from 'node:assert/strict';
import test from 'node:test';

const { fetchFirstRun } = await import('../src/voice-set.ts');
const { fetchChooser, saveLanguages } = await import('../src/chooser.ts');
const { fetchDownloads, startDownload, cancelDownload, removeBox, NOT_HERE } = await import('../src/downloads.ts');
const { fetchHomes, disconnectHome, connectHome, downloadApp, actOnHome } = await import('@elmo/orca-client/homes');

const reply = (status: number, body: unknown) => (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as never;
const offline = (async () => { throw new TypeError('Failed to fetch'); }) as never;

test('an opaque 500 on the setup plan names the request, hides the query and points at the log', async () => {
  await assert.rejects(fetchFirstRun({ pipeline: 'secret-box', memoryGb: 16 }, reply(500, 'Internal Server Error')), (e: Error) => {
    assert.equal(e.message, 'Reading the setup plan (GET /api/first-run): the engine answered 500 and gave no reason. Its log has the details.');
    return true;
  });
});

test('the chooser keeps FastAPI validation detail, the language save keeps the engine\'s {error}', async () => {
  const detail = [{ loc: ['query', 'level'], msg: 'Input should be a valid string', input: 7 }];
  await assert.rejects(fetchChooser({ level: 'x', need: ['en'] }, reply(422, { detail })), /^RequestError: Reading the language choices: level: Input should be a valid string$/);
  await assert.rejects(saveLanguages({ need: [], nice: [] }, reply(400, { ok: false, error: 'Pick at least one language.' })),
    /Saving the languages: Pick at least one language\./);
  await assert.rejects(saveLanguages({ need: [], nice: [] }, reply(200, {})), /Saving the languages .*: the engine said no/);
});

test('a request that cannot reach the engine, and an answer that is not JSON, are both named', async () => {
  await assert.rejects(fetchFirstRun({}, offline), /^RequestError: Reading the setup plan \(GET \/api\/first-run\): couldn't reach the engine\.$/);
  await assert.rejects(fetchChooser({}, reply(200, 'not json')), /Reading the language choices .*wasn't in a form Fire could read/);
});

test('an abort stays an AbortError (the page ignores its own cancels) and a timeout says it timed out', async () => {
  const controller = new AbortController();
  const seen: (AbortSignal | undefined)[] = [];
  const fetcher = (async (_url: string, init?: RequestInit) => {
    seen.push(init?.signal ?? undefined);
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return new Response('{}');
  }) as never;
  controller.abort();
  await assert.rejects(fetchChooser({}, fetcher, controller.signal), (e: Error) => e.name === 'AbortError');
  assert.equal(seen[0], controller.signal, 'the caller\'s signal reaches fetch');
  const slow = (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as never;
  await assert.rejects(fetchFirstRun({}, slow, AbortSignal.timeout(5)), /didn't answer in time/);
});

test('downloads: each action names itself; the engine\'s words and the not-here line are kept', async () => {
  await assert.rejects(startDownload('chatterbox', reply(500, 'oops')), /^RequestError: Starting the download \(POST \/api\/voice-boxes\/chatterbox\/download\): the engine answered 500 and gave no reason/);
  assert.equal(await cancelDownload('chatterbox', reply(200, { id: 'chatterbox', cancelled: true })), true);
  assert.equal(await cancelDownload('chatterbox', reply(200, { id: 'chatterbox', cancelled: false })), false, 'its check had passed: nothing stopped');
  await assert.rejects(cancelDownload('chatterbox', reply(409, { error: 'Nothing is downloading.' })), /Stopping the download: Nothing is downloading\./);
  await assert.rejects(removeBox('chatterbox', reply(400, { error: 'Confirm first.' })), /Removing the voice box: Confirm first\./);
  await assert.rejects(startDownload('chatterbox', reply(404, '')), (e: Error) => e.message === NOT_HERE);
  await assert.rejects(startDownload('chatterbox', reply(405, { detail: 'Method Not Allowed' })), (e: Error) => e.message === NOT_HERE);
  await assert.rejects(startDownload('chatterbox', reply(409, { detail: 'Already removed.' })), /Already removed\./, 'a route\'s own detail is kept');
  await assert.rejects(startDownload('chatterbox', offline), /Starting the download .*couldn't reach the engine/);
});

test('the downloads read fails in words, and a good list still reads (the poll tries again later)', async () => {
  await assert.rejects(fetchDownloads(reply(503, '')), /Reading the downloads \(GET \/api\/voice-boxes\/downloads\): the engine answered 503/);
  await assert.rejects(fetchDownloads(reply(200, 'nope')), /Reading the downloads .*wasn't in a form Fire could read/);
  const rows = await fetchDownloads(reply(200, { downloads: [{ id: 'a', state: 'ready', bytesDone: 1, bytesTotal: 1 }, { nope: 1 }] }));
  assert.deepEqual(rows.map((row) => row.id), ['a']);
});

test('apps: the list, connect and disconnect name themselves and keep the engine\'s words', async () => {
  await assert.rejects(fetchHomes(reply(500, 'x')), /Reading the connected apps \(GET \/api\/homes\): .*Its log has the details/);
  assert.deepEqual(await fetchHomes(reply(404, '')), { homes: [], setup: null }, 'an engine from before homes still reads');
  await assert.rejects(connectHome('orca', reply(200, { ok: false, error: 'Orca is not running.' })), /Connecting the app: Orca is not running\./);
  await assert.rejects(disconnectHome('orca', reply(500, '')), /Disconnecting the app \(POST \/api\/homes\/orca\/disconnect\)/);
});

test('installing an app and its setup steps name themselves; Open Orca needs no confirmation header', async () => {
  await assert.rejects(downloadApp('codex', reply(500, '')), /Installing the app \(POST \/api\/homes\/codex\/download\): the engine answered 500 and gave no reason/);
  await assert.rejects(downloadApp('codex', reply(200, { ok: false, error: 'Not enough space.' })), /: Not enough space\.$/);
  const sent: Array<Record<string, string>> = [];
  const fetcher = (async (_url: string, init?: RequestInit) => { sent.push(init?.headers as Record<string, string>); return new Response('{"ok":true}'); }) as never;
  await actOnHome('orca', 'open-orca', fetcher);
  assert.deepEqual(sent[0], { 'X-Fire-Action': '1' });
  await assert.rejects(actOnHome('orca', 'retry', reply(500, 'x')), /Setting up the app \(POST \/api\/homes\/orca\/action\/retry\): the engine answered 500/);
});
