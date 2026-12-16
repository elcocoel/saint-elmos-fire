import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { DiffView } from '../src/shared/transcript-widgets/DiffView';
import { normalizeTextDiff } from '../src/shared/transcript-widgets/diff';

test('text and normalized diffs render read-only by default', () => {
  const path = 'notes.md';
  const oldText = 'first line\n';
  const newText = 'updated line\n';
  const diff = normalizeTextDiff(path, oldText, newText);
  assert.ok(diff);
  for (const view of [<DiffView {...{ path, oldText, newText }} />, <DiffView path={path} diff={diff} />]) {
    const html = renderToStaticMarkup(view);
    assert.match(html, /updated/);
    assert.doesNotMatch(html, /<input\b|role="checkbox"|fm-diff-selection-cell|fm-changes-hunk-tools/);
    const buttons = Array.from(html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs), match => match[1]);
    assert.deepEqual(buttons.sort(), ['Copy patch', 'Copy path']);
  }
});
