import assert from 'node:assert/strict';
import test from 'node:test';

type DictationModule = typeof import('../src/viewmodels/composer-dictation.ts');

async function loadDictationModule(): Promise<Partial<DictationModule>> {
  return import('../src/viewmodels/composer-dictation.ts').catch(() => ({}));
}

test('live dictation writes at the cursor and replaces its own evolving preview', async () => {
  const module = await loadDictationModule();
  assert.equal(typeof module.applyDictationTranscript, 'function');

  const apply = module.applyDictationTranscript!;
  const initial = 'Check the build there.';
  const cursor = initial.indexOf('build');
  const first = apply(initial, { start: cursor, end: cursor }, null, 'new', false);

  assert.equal(first.value, 'Check the new build there.');
  assert.deepEqual(first.selection, { start: 14, end: 14 });

  const evolved = apply(first.value, first.selection, first.activeEdit, 'new production', false);
  assert.equal(evolved.value, 'Check the new production build there.');
  assert.deepEqual(evolved.selection, { start: 25, end: 25 });
});

test('a finalized utterance replaces the live preview instead of appending a duplicate', async () => {
  const module = await loadDictationModule();
  assert.equal(typeof module.applyDictationTranscript, 'function');

  const apply = module.applyDictationTranscript!;
  const initial = 'Check the build there.';
  const cursor = initial.indexOf('build');
  const preview = apply(initial, { start: cursor, end: cursor }, null, 'new product', false);
  const final = apply(
    preview.value,
    preview.selection,
    preview.activeEdit,
    'new production',
    true,
  );

  assert.equal(final.value, 'Check the new production build there.');
  assert.equal(final.activeEdit, null);
  assert.deepEqual(final.selection, { start: 25, end: 25 });
});

test('dictation replaces the selected text and leaves the caret at the dictated change', async () => {
  const module = await loadDictationModule();
  assert.equal(typeof module.applyDictationTranscript, 'function');

  const apply = module.applyDictationTranscript!;
  const initial = 'Use the dangerous placeholder today.';
  const start = initial.indexOf('dangerous');
  const end = initial.indexOf(' today');
  const preview = apply(initial, { start, end }, null, 'actual draft', false);

  assert.equal(preview.value, 'Use the actual draft today.');

  const final = apply(
    preview.value,
    preview.selection,
    preview.activeEdit,
    'actual dictated draft',
    true,
  );
  assert.equal(final.value, 'Use the actual dictated draft today.');
  assert.deepEqual(final.selection, { start: 29, end: 29 });
});

test('a new utterance at the end of a sentence is separated from existing prose', async () => {
  const module = await loadDictationModule();
  assert.equal(typeof module.applyDictationTranscript, 'function');

  const apply = module.applyDictationTranscript!;
  const initial = 'Use the actual draft today.';
  const result = apply(
    initial,
    { start: initial.length, end: initial.length },
    null,
    'Check the build',
    false,
  );

  assert.equal(result.value, 'Use the actual draft today. Check the build');
});
