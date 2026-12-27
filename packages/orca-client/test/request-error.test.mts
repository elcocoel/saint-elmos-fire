// A failed request names what Fire was doing and the route, and gives the engine's reason when it supplied one. An
// opaque 5xx points at the engine's log; a traceback, a query string and a request header never reach the line.
import assert from 'node:assert/strict';
import test from 'node:test';

const { engineRequest, engineFetch, failedRequest, reasonFromBody, RequestError, routeOf } = await import('../src/request-error.ts');

const json = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as never;
const text = (status: number, body: string) => (async () => new Response(body, { status })) as never;

test("the route's own {error} is its reason, with the request named", async () => {
  await assert.rejects(
    engineRequest('Saving the languages', json(400, { ok: false, error: 'Pick at least one language.' }), '/api/first-run/language', { method: 'POST' }),
    (e: Error) => e instanceof RequestError && e.message === 'Pick at least one language.' && (e as InstanceType<typeof RequestError>).status === 400,
  );
});

test("FastAPI's string detail is a reason too", async () => {
  await assert.rejects(engineRequest('Reading the voices', json(404, { detail: 'No such voice box.' }), '/api/voices'), /^RequestError: No such voice box\.$/);
});

test("FastAPI's 422 list reads as field: message, never the value sent", async () => {
  const detail = [
    { type: 'missing', loc: ['body', 'need'], msg: 'Field required', input: { token: 'sk-secret' } },
    { type: 'int_parsing', loc: ['query', 'memoryGb'], msg: 'Input should be a valid integer', input: 'abc', ctx: { error: 'x' } },
  ];
  await assert.rejects(engineRequest('Reading the setup plan', json(422, { detail }), '/api/first-run?memoryGb=abc'), (e: Error) => {
    assert.equal(e.message, 'need: Field required; memoryGb: Input should be a valid integer');
    assert.doesNotMatch(e.message, /sk-secret|abc/);
    return true;
  });
});

test('an opaque 500 says so plainly: no number, no body, no path, no query', async () => {
  await assert.rejects(engineRequest('Reading the setup plan', text(500, 'Internal Server Error'), '/api/first-run?pipeline=x&token=abc'), (e: Error) => {
    assert.equal(e.message, 'That didn’t work');
    return true;
  });
});

test('a traceback in the error field is never shown', async () => {
  const error = 'Traceback (most recent call last):\n  File "/srv/engine/app.py", line 3, in route\nValueError: x';
  await assert.rejects(engineRequest('Choosing the voice', json(500, { error }), '/api/voices'), (e: Error) => {
    assert.doesNotMatch(e.message, /Traceback|srv|app\.py/);
    assert.match(e.message, /^That didn’t work$/);
    return true;
  });
});

test('a 4xx with no reason says so in the same words, never its number', async () => {
  await assert.rejects(engineRequest('Reading the voices', text(403, ''), '/api/voices'), /That didn’t work$/);
});

test('a fetch that fails names the request and keeps the cause (and its URL) out', async () => {
  const down = (async () => { throw new TypeError('Failed to fetch https://127.0.0.1:1/api/x?token=abc'); }) as never;
  await assert.rejects(engineRequest('Reading the downloads', down, '/api/voice-boxes/downloads'), (e: Error) => {
    assert.equal(e.message, "Fire isn’t answering");
    assert.equal((e as InstanceType<typeof RequestError>).status, 0);
    return true;
  });
});

test('a timeout reads as no answer in time; an abort the page asked for passes through unchanged', async () => {
  const timeout = (async () => { throw new DOMException('signal timed out', 'TimeoutError'); }) as never;
  await assert.rejects(engineFetch('Reading the setup plan', timeout, '/api/first-run'), /didn’t answer/);
  const aborted = (async () => { throw new DOMException('aborted', 'AbortError'); }) as never;
  await assert.rejects(engineFetch('Reading the setup plan', aborted, '/api/first-run'), (e: Error) => e.name === 'AbortError' && !(e instanceof RequestError));
});

test('an ok answer that is not JSON is a failure that names the request, not a parse error', async () => {
  await assert.rejects(engineRequest('Reading the voices', text(200, '<html>proxy</html>'), '/api/voices'), /That didn’t work/);
});

test('{ok:false} on a 200 is a failure with its own reason, or a plain line without one', async () => {
  await assert.rejects(engineRequest('Connecting the app', json(200, { ok: false, error: 'Orca is not running.' }), '/api/homes/orca/connect', { method: 'POST' }), /: Orca is not running\.$/);
  await assert.rejects(engineRequest('Connecting the app', json(200, { ok: false }), '/api/homes/orca/connect', { method: 'POST' }), /That didn’t work$/);
});

test('needsOk wants {ok:true}, and long reasons are cut', async () => {
  await assert.rejects(engineRequest('Saving the languages', json(200, {}), '/api/first-run/language', { method: 'POST' }, { needsOk: true }), /didn’t work/);
  assert.ok((reasonFromBody({ error: 'x'.repeat(1000) }) ?? '').length <= 240);
  assert.equal(routeOf('/api/a/b?c=d#e'), '/api/a/b');
});

test('failedRequest reads a body passed in without reading the response twice', async () => {
  const response = new Response('{"error":"nope"}', { status: 409 });
  const failed = await failedRequest('Moving it', 'POST /x', response, { error: 'nope' });
  assert.equal(failed.message, 'nope');
});

test('a line in the window takes plain words, and nothing a log is for', async () => {
  const { reasonForPeople } = await import('../src/request-error.ts');
  for (const plain of ['Enter the absolute path of an existing folder.', 'This folder doesn’t exist', 'Codex didn’t answer. It may still finish',
    'No folder at /home/me/my_site/src.', 'Can’t open "~/code/my_app": it is gone.', 'Update OpenCode on this iPhone or macOS.', 'Choose Git and/or a folder.'.replace('and/or', 'or')]) {
    assert.equal(reasonForPeople(plain), plain);
  }
  for (const raw of ['Internal error', 'internal server error', 'Not Found', 'Invalid request: unknown variant `project/create`, expected one of `initialize`',
    'RuntimeError: closed', 'project/create failed', 'thread/start: refused', 'missing field cwd', 'The app didn’t answer createSession in time.', '{"code":-32600}', 'outcome_unknown',
    'no chat 01a2a491-11fd-7810-aefe-1e3de58ebc00', 'Traceback (most recent call last):\n  File "x"', '', null, 7]) {
    assert.equal(reasonForPeople(raw), null, String(raw));
  }
});

test('a reason that belongs in a log is not on screen: the line stays plain, and a caller still reads the code', async () => {
  const said = async (error: string) => engineRequest('Choosing the voice', json(500, { error }), '/api/voices').then(() => null, (e: Error & { reason: string }) => e);
  for (const raw of ["ValueError: 'x' is not a voice", 'optionRejected', '[Errno 28] No space left on device', 'fire_engine.boxes failed']) {
    const e = (await said(raw))!;
    assert.equal(e.message, 'That didn’t work', raw);
    assert.equal(e.reason, raw);
  }
  assert.equal((await said('This computer’s disk is full. Free some space, then try again.'))!.message, 'This computer’s disk is full. Free some space, then try again.');
});
