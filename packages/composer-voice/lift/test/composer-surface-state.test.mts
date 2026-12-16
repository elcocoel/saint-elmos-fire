import assert from 'node:assert/strict';
import test from 'node:test';

import {
  deriveComposerSendPresentation,
  isComposerSubmitKey,
} from '../src/components/composer/composer-surface-state.ts';

test('empty and controlled text drafts derive production Send behavior', () => {
  assert.deepEqual(deriveComposerSendPresentation({
    uploading: false,
    sending: false,
    canSteer: true,
    steerTarget: false,
    value: '',
    attachmentCount: 0,
  }), { disabled: true, state: 'idle' });

  assert.deepEqual(deriveComposerSendPresentation({
    uploading: false,
    sending: false,
    canSteer: true,
    steerTarget: false,
    value: 'hello',
    attachmentCount: 0,
  }), { disabled: false, state: 'ready' });
});

test('sending, queue, and upload states preserve production semantics', () => {
  assert.deepEqual(deriveComposerSendPresentation({
    uploading: false,
    sending: true,
    canSteer: false,
    steerTarget: false,
    value: 'hello',
    attachmentCount: 0,
  }), { disabled: true, state: 'sending' });

  assert.deepEqual(deriveComposerSendPresentation({
    uploading: false,
    sending: true,
    canSteer: true,
    steerTarget: true,
    value: 'steer',
    attachmentCount: 0,
  }), { disabled: false, state: 'queue' });

  // BUSY, steerable in principle, but nothing engine-issued to queue into —
  // this door's own unanswered gesture. A live Queue affordance here is an
  // accepted-looking gesture with nowhere to land.
  assert.deepEqual(deriveComposerSendPresentation({
    uploading: false,
    sending: true,
    canSteer: true,
    steerTarget: false,
    value: 'steer',
    attachmentCount: 0,
  }), { disabled: true, state: 'sending' });

  assert.deepEqual(deriveComposerSendPresentation({
    uploading: true,
    sending: false,
    canSteer: true,
    steerTarget: false,
    value: 'hello',
    attachmentCount: 0,
  }), { disabled: true, state: 'uploading' });
});

test('Enter submits through the event host while Shift+Enter remains editable', () => {
  assert.equal(isComposerSubmitKey({ key: 'Enter', shiftKey: false }), true);
  assert.equal(isComposerSubmitKey({ key: 'Enter', shiftKey: true }), false);
  assert.equal(isComposerSubmitKey({ key: 'a', shiftKey: false }), false);
});

// ── AN ATTACHMENT IS CONTENT WHILE A TURN IS RUNNING ────────────────────────
//
// The dock ignored attachments on the busy branch because the carrier beneath
// it was text alone. A person who pasted an image into a live turn saw a dead
// control over a draft that would not move — Fire's own limit wearing a
// runtime's face. Each runtime renders an attachment in its own shape (Codex
// `localImage`, a Claude image block, Hermes's own `image.attach` before its
// busy submit), and none of them needed Fire to decide that first.

test('an attachment alone can be sent into a running turn', () => {
  const presentation = deriveComposerSendPresentation({
    uploading: false,
    sending: true,
    canSteer: true,
    steerTarget: true,
    value: '',
    attachmentCount: 1,
  });
  assert.equal(presentation.state, 'queue');
  assert.equal(presentation.disabled, false);
});

test('a live turn with nothing to send is still refused', () => {
  const presentation = deriveComposerSendPresentation({
    uploading: false,
    sending: true,
    canSteer: true,
    steerTarget: true,
    value: '   ',
    attachmentCount: 0,
  });
  assert.equal(presentation.state, 'sending');
  assert.equal(presentation.disabled, true);
});

test('no engine-issued turn means no queue affordance, payload or not', () => {
  // `sending` alone is also true of this door's own unanswered gesture, which
  // has nowhere to land. Unchanged by attachments crossing.
  const presentation = deriveComposerSendPresentation({
    uploading: false,
    sending: true,
    canSteer: true,
    steerTarget: false,
    value: 'words',
    attachmentCount: 2,
  });
  assert.equal(presentation.state, 'sending');
  assert.equal(presentation.disabled, true);
});
