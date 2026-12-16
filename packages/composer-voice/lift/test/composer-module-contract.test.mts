import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createCandidateComposerModule,
  incumbentComposerModule,
} from '../src/components/composer/composer-module-contract.ts';

test('the incumbent preserves the canonical production presentation defaults', () => {
  assert.deepEqual(incumbentComposerModule, {
    className: undefined,
    placeholder: undefined,
  });
});

test('candidate presentation carries its own styling and copy as one module', () => {
  const candidate = createCandidateComposerModule('candidate-owned-class');

  assert.deepEqual(candidate, {
    className: 'candidate-owned-class',
    placeholder: 'Write a message…',
  });
});

test('composer modules are immutable presentation values, not alternate event hosts', () => {
  const candidate = createCandidateComposerModule('candidate-owned-class');

  assert.equal(Object.isFrozen(candidate), true);
  assert.deepEqual(Object.keys(candidate).sort(), ['className', 'placeholder']);
});
