import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { createDictationLedger, DictationClaimsContext, wordsAfter } from '../../src/dictation-claims.ts';
import { useComposerController } from '../src/viewmodels/useComposerController.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The hook only listens on window/document; a bare event target is enough.
const g = globalThis as Record<string, unknown>;
if (!g.window) g.window = new EventTarget();
if (!g.document) Object.assign(g, { document: Object.assign(new EventTarget(), { visibilityState: 'visible', activeElement: null, querySelector: () => null }) });

type Ctl = ReturnType<typeof useComposerController>;
type Stream = { preview: string | null; final: { id: number; text: string } | null };

// The real composer controller, fed by a fake dictation stream through the ledger, as the window's view model feeds it
// (the whole window: ../../test/dictation-release.test.tsx). An utterance ends with its final.
function mount() {
  const sent: string[] = [];
  const ledger = createDictationLedger();
  let spoken = 1;
  let ctl!: Ctl;
  let setStream!: (s: Stream) => void;
  function Harness() {
    const [stream, set] = React.useState<Stream>({ preview: null, final: null });
    setStream = set;
    ctl = useComposerController({
      target: { id: 't1', label: 'T', endpoint: 'e' } as never,
      voiceAgent: null,
      floorAgent: null,
      sending: false,
      onSend: (content: string) => { sent.push(content); return true; },
      steerTarget: false,
      voiceSupported: true,
      isListening: true,
      agentLiveState: null,
      onStartListening: () => {},
      onStopListening: () => {},
      micMuted: false,
      outputMuted: false,
      onToggleMicMuted: () => {},
      voiceMode: 'dictation',
      dictationPreview: stream.preview,
      dictationFinal: stream.final,
      voiceIdStatus: null,
    } as never);
    return null;
  }
  let r!: TestRenderer.ReactTestRenderer;
  const claims = { get utterance() { return `u${spoken}`; }, tentative: '', take: (utterance: string, shown: string, tail: string) => { ledger.take(utterance, shown, tail); }, untaken: ledger.untaken };
  act(() => { r = TestRenderer.create(<DictationClaimsContext.Provider value={claims}><Harness /></DictationClaimsContext.Provider>); });
  let last = 0;
  return {
    sent,
    get value() { return ctl.value; },
    feed: (s: Stream) => {
      const rest = (text: string) => ledger.hear(`u${spoken}`, 'chat', text).rest;
      const isNew = !!s.final && s.final.id !== last;
      const final = isNew ? { ...s.final!, text: rest(s.final!.text), utterance: `u${spoken}` } : null;
      act(() => { setStream({ preview: !isNew && s.preview ? rest(s.preview) || null : null, final: final?.text ? final : null }); });
      if (isNew) { last = s.final!.id; spoken += 1; }
    },
    typed: (text: string) => act(() => {
      ctl.handleValueChange({ currentTarget: { value: text, selectionStart: text.length, selectionEnd: text.length } } as never);
    }),
    clickSend: () => act(async () => { await ctl.handleSubmit({ preventDefault() {} } as never); }),
    pressEnter: () => act(async () => {
      ctl.handleKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} } as never);
      await Promise.resolve();
    }),
    unmount: () => act(() => r.unmount()),
  };
}

for (const how of ['clickSend', 'pressEnter'] as const) {
  test(`dictation then ${how}: the sent words do not come back, what was said after them is kept`, async () => {
    const c = mount();
    c.feed({ preview: 'hello', final: null });
    c.feed({ preview: 'hello there', final: null });
    assert.equal(c.value, 'hello there');
    await c[how]();
    assert.deepEqual(c.sent, ['hello there']);
    assert.equal(c.value, '');
    // the same utterance arrives again, then goes on, cumulatively, then finalizes
    c.feed({ preview: 'hello there', final: null });
    assert.equal(c.value, '');
    c.feed({ preview: 'hello there how', final: null });
    assert.equal(c.value, 'how');
    c.feed({ preview: null, final: { id: 1, text: 'hello there how are you' } });
    assert.equal(c.value, 'how are you');
    await c[how]();
    // the next utterance starts clean
    c.feed({ preview: 'next one', final: { id: 1, text: 'hello there how are you' } });
    assert.equal(c.value, 'next one');
    c.unmount();
  });
}

test('typed text, and typed plus dictated, clear on send; a finished utterance is kept', async () => {
  const c = mount();
  c.typed('typed only');
  await c.clickSend();
  assert.equal(c.value, '');

  c.typed('typed ');
  c.feed({ preview: 'and spoken', final: null });
  assert.equal(c.value, 'typed and spoken');
  await c.pressEnter();
  assert.deepEqual(c.sent, ['typed only', 'typed and spoken']);
  assert.equal(c.value, '');

  // the sent utterance's final adds nothing; a finished utterance sent afterwards leaves nothing behind
  c.feed({ preview: null, final: { id: 1, text: 'and spoken' } });
  c.feed({ preview: null, final: { id: 2, text: 'whole sentence' } });
  assert.equal(c.value, 'whole sentence');
  await c.clickSend();
  assert.equal(c.value, '');
  c.feed({ preview: 'fresh', final: { id: 2, text: 'whole sentence' } });
  assert.equal(c.value, 'fresh');
  c.unmount();
});

test('the words after the ones already taken, as a partial goes on and as the final cleans it', () => {
  assert.equal(wordsAfter('One two.', ''), 'One two.');
  assert.equal(wordsAfter('One two. Three', 'One two.'), 'Three');
  assert.equal(wordsAfter('One two', 'One two'), '');
  assert.equal(wordsAfter('It is', 'It'), 'is');
  assert.equal(wordsAfter('Items are here', 'It'), 'are here', 'never from the middle of a word');
  // the engine folds a word said twice in a row into one, and puts a stray mark back on its word
  assert.equal(wordsAfter('Look at the tests. Then run', 'Look at at the the tests .'), 'Then run');
  assert.equal(wordsAfter('no, do it', 'no no no'), 'do it');
  assert.equal(wordsAfter('¿Qué? ¿Cómo estás?', '¿Qué?'), '¿Cómo estás?');
  assert.equal(wordsAfter('यह एक है और यह', 'यह एक है'), 'और यह');
});
