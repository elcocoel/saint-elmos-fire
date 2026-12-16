import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoSaveDelay, decodeReadingPreferences, readingDefaults } from '@elmo/ui/reading-preferences';
import { applySourceChanges, diskSignature, sourceEditorText, SourceHistory } from '@elmo/files/workspace-edit';
import { collapseContext, displayRows } from '../../../packages/composer-voice/src/diff-display';
import type { DiffLine } from '../../../packages/composer-voice/lift/src/shared/transcript-widgets/diff';

const entries = (lines: DiffLine[]) => lines.map((line, index) => ({ line, index }));

test('older profiles get the defaults and new settings validate before use', () => {
  assert.deepEqual(decodeReadingPreferences('{}'), readingDefaults);
  const saved = decodeReadingPreferences('{"autoSave":true,"autoSaveDelayMs":1234,"diffView":"side-by-side","gitIgnored":false}');
  assert.equal(saved.autoSave, true);
  assert.equal(saved.autoSaveDelayMs, 1234);
  assert.equal(saved.diffView, 'side-by-side');
  assert.equal(saved.gitIgnored, false);
  assert.equal(autoSaveDelay(200), 250);
  assert.equal(autoSaveDelay(10001), 10000);
  assert.equal(autoSaveDelay(NaN), 1000);
});

test('side by side and whitespace display preserve edit indices for staging', () => {
  const source = entries([
    { kind: 'del', text: 'old', oldNo: 1 }, { kind: 'del', text: '  same', oldNo: 2 },
    { kind: 'add', text: 'new', newNo: 1 }, { kind: 'add', text: 'same ', newNo: 2 },
  ]);
  assert.deepEqual(displayRows(source, true, false), [
    { before: source[0], after: source[2] },
    { entry: { index: 1, line: { kind: 'context', text: 'same ', oldNo: 2, newNo: 2 } } },
  ]);
  assert.deepEqual(displayRows(source, false, true), source.map(entry => ({ entry })));
  assert.equal(source[1].line.kind, 'del');
});

test('collapse hides only unchanged lines and retains context on both sides', () => {
  const source = entries(Array.from({ length: 10 }, (_, index) => ({ kind: 'context', text: `line ${index}` })));
  const rows = displayRows(source, false, true);
  assert.deepEqual(collapseContext(rows), [...rows.slice(0, 2), { hidden: rows.slice(2, 8) }, ...rows.slice(8)]);
});

test('disk saves use the native UTF-16 signature, including BOM and line endings', () => {
  assert.equal(diskSignature(''), '811c9dc5-50c5d1f-0');
  assert.notEqual(diskSignature('\ufeffsame\r\n'), diskSignature('same\n'));
  assert.ok(diskSignature('📝').endsWith('-2'));
});


test('source edits preserve the byte order mark and untouched mixed line endings', () => {
  const original = '\uFEFFfirst\r\nsecond\nthird\r\nfourth';
  assert.equal(sourceEditorText(original), 'first\nsecond\nthird\nfourth');
  assert.equal(applySourceChanges(original, [
    { range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 6 }, text: 'FIRST' },
    { range: { startLineNumber: 3, startColumn: 2, endLineNumber: 3, endColumn: 5 }, text: 'HIR' },
  ]), '\uFEFFFIRST\r\nsecond\ntHIRd\r\nfourth');
  assert.equal(applySourceChanges(original, [
    { range: { startLineNumber: 2, startColumn: 1, endLineNumber: 4, endColumn: 7 }, text: 'new\nthird\nfourth' },
  ]), '\uFEFFfirst\r\nnew\nthird\r\nfourth');
});


test('undo and redo recover the source format even when the normalized text matches another state', () => {
  const original = '\uFEFFfirst\r\nsecond\nthird\r\nfourth';
  const changed = '\uFEFFFIRST\r\nsecond\nthird\r\nfourth';
  const joined = '\uFEFFFIRSTsecond\nthird\r\nfourth';
  const history = new SourceHistory();
  history.remember(1, original);
  history.remember(2, changed);
  history.remember(3, joined);
  assert.equal(history.restore(2, sourceEditorText(changed)), changed);
  assert.equal(history.restore(3, sourceEditorText(joined)), joined);
  assert.equal(history.restore(1, sourceEditorText(original)), original);
  assert.equal(history.restore(2, 'different shape'), undefined);
  assert.equal(history.restore(4, sourceEditorText(changed)), undefined);
});
