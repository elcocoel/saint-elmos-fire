// The iPad: carrying a chat's tab over a pane scrolled that pane's transcript. While a tab or a chat is carried,
// every transcript holds still (transcript-hold.ts, called by WorkspaceTabDragLayer), and is back where it was after.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { holdTranscripts } from '../src/orca/components/tab-group/transcript-hold.ts';

type Listener = (event: { target: unknown }) => void;
function world(count: number) {
  const listeners = new Set<Listener>();
  const transcripts = Array.from({ length: count }, (_, i) => {
    const attrs = new Map<string, string>();
    return {
      scrollTop: 100 * (i + 1), scrollLeft: 0, isConnected: true,
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      removeAttribute: (name: string) => attrs.delete(name),
      hasAttribute: (name: string) => attrs.has(name),
    };
  });
  const doc = {
    querySelectorAll: (selector: string) => (selector === '.fm-transcript-viewport' ? transcripts : []),
    addEventListener: (type: string, listener: Listener, capture: boolean) => { assert.equal(type, 'scroll'); assert.equal(capture, true); listeners.add(listener); },
    removeEventListener: (_type: string, listener: Listener) => { listeners.delete(listener); },
  };
  const scroll = (target: unknown) => { for (const l of listeners) l({ target }); };
  return { doc: doc as unknown as Document, transcripts, scroll, listeners };
}

test('a carry marks every transcript held and puts back any scroll that reaches one', () => {
  const { doc, transcripts, scroll } = world(2);
  const release = holdTranscripts(doc);
  assert.ok(transcripts.every((t) => t.hasAttribute('data-held')));
  transcripts[0].scrollTop = 40; // a drag or selection scroll near the pane's top edge
  scroll(transcripts[0]);
  assert.equal(transcripts[0].scrollTop, 100);
  transcripts[1].scrollLeft = 12;
  scroll(transcripts[1]);
  assert.equal(transcripts[1].scrollLeft, 0);
  release();
});

test('after the drop each transcript is back exactly where it was, unmarked, and nothing listens', () => {
  const { doc, transcripts, scroll, listeners } = world(2);
  const release = holdTranscripts(doc);
  transcripts[1].scrollTop = 7;
  release();
  assert.deepEqual(transcripts.map((t) => t.scrollTop), [100, 200]);
  assert.ok(transcripts.every((t) => !t.hasAttribute('data-held')));
  assert.equal(listeners.size, 0);
  transcripts[0].scrollTop = 5;
  scroll(transcripts[0]);
  assert.equal(transcripts[0].scrollTop, 5, 'released: the reader scrolls freely again');
  release(); // a second release (drag end after cancel) does nothing
});

test('a held transcript takes no pointer, pan, selection or anchoring', () => {
  const css = readFileSync(new URL('../src/orca/orca-theme.css', import.meta.url), 'utf8');
  const rule = css.match(/\.fm-transcript-viewport\[data-held\]\s*\{([^}]*)\}/)?.[1] ?? '';
  for (const declaration of ['pointer-events: none', 'touch-action: none', 'user-select: none', 'overflow-anchor: none']) {
    assert.ok(rule.includes(declaration), declaration);
  }
});

test('the carry layer holds the transcripts from the lift to the drop or the cancel', () => {
  const layer = readFileSync(new URL('../src/orca/components/tab-group/WorkspaceTabDragLayer.tsx', import.meta.url), 'utf8');
  assert.match(layer, /onDragStart=\{\(event\) => \{\s*release\(\)\s*releaseHold\.current = holdTranscripts\(\)/);
  assert.match(layer, /onDragEnd=\{\(event\) => \{\s*release\(\)/);
  assert.match(layer, /onDragCancel=\{\(\) => \{\s*release\(\)/);
});
