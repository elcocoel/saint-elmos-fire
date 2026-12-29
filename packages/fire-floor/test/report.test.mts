// The report about Fire: an agent opens it filled in, never over the person's own words, and its text shows every fact.
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeReport, factsText, reportAction, writeReport } from '../src/appearance/report';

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

test('every fact is in the text the person reads, one Fire has no words for too', () => {
  const facts = {
    format: 2, computer: { memoryFreeGb: 119.5, instructions: ['neon', 'sme'], graphics: 'unknown' },
    speech: { lastHeard: [{ soundSeconds: 2.31, wordsSeconds: 0.17 }], lastSpokenSeconds: [] },
    apps: [{ name: 'Codex', chats: 41 }, { name: 'another app' }], trouble: [], somethingNew: { deep: [{ deeper: { deepest: 'leaf-7' } }] },
  };
  const text = factsText(facts);
  const leaves = (value: unknown): string[] => value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [String(value)];
  for (const leaf of leaves(facts)) assert.ok(text.includes(leaf), leaf);
  assert.match(text, /memory free GB: 119\.5\n/);
  assert.match(text, /\n    sound seconds 2\.31, words seconds 0\.17\n/);
  assert.match(text, /last spoken seconds: none/);
  assert.match(text, /\ntrouble: none/);
});
