// The report about Fire: an agent opens it filled in, never over the person's own words.
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeReport, reportAction, writeReport } from '../src/appearance/report';

const call = (args: Record<string, unknown>) => reportAction.run(args, { origin: 'agent' });

test('an agent opens the report with what happened filled in, and says only the user can send it', async () => {
  const answer = await call({ happened: 'Speech takes ten seconds' });
  assert.ok(answer.ok);
  assert.match((answer.result as { said: string }).said, /Only you can send it/);
  assert.equal((await call({ happened: 'Something else' })).code, 'unavailable', 'words that are there stay');
  writeReport({ happened: ' ' });
  assert.ok((await call({ happened: 'Something else' })).ok, 'an empty field is filled in');
  closeReport();
  assert.ok((await call({})).ok);
  closeReport();
  for (const wrong of [{ happened: 'x'.repeat(8001) }, { happened: 3 }, { answerTo: 'me@example.com' }, { send: true }])
    assert.equal((await call(wrong)).code, 'invalid_arguments');
});
