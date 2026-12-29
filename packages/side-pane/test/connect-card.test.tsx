// An app's own card, from the rail: its Install button says what comes along before the press.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { actionLabel, APP_STEPS, type Home } from '@elmo/orca-client/homes';
import { testAppSteps } from '../../orca-client/test/app-steps.fixture';
import { BuiltInRow } from '../src/ConnectCard';

const words = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(words).join(' '));
const card = (more: Partial<Home>) => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<BuiltInRow titled onDone={() => {}} home={{ id: 'made-up', name: 'Made Up', agent: 'made-up', state: 'available', action: 'install', reason: 'Install it.', ...more }} />); });
  const said = words(view.root).replaceAll('\u00a0', ' ');
  act(() => view.unmount());
  return said;
};

test('Install says what comes along, and nothing more where nothing does', () => {
  assert.equal(card({ with: ['Node.js', 'Git Bash'], bytes: 671e6 }), 'Install it. With Node.js and Git Bash · 671 MB Get');
  assert.equal(card({ reason: 'Needs its command-line tool', bytes: 2.107e9 }), 'Needs its command-line tool · 2.1 GB Get');
  assert.equal(card({}), 'Install it. Get');
});

test('the rail card and both lists use the shared steps and name each app before its reason or in the title', (t) => {
  const home = { id: 'example', name: 'Example', agent: 'example', state: 'unreachable', reason: 'Reason' };
  for (const { key, label, action, step } of testAppSteps(t)) {
    const full = actionLabel(action, home.name, step);
    for (const props of [{ titled: true }, {}, { quiet: true }]) {
      let view!: TestRenderer.ReactTestRenderer;
      act(() => { view = TestRenderer.create(<BuiltInRow {...props} onDone={() => {}}
        home={{ ...home, action, step, secondaryAction: 'open-orca' }} />); });
      try {
        const [button, secondary] = view.root.findAllByType('button');
        assert.deepEqual(view.root.findAllByType('p').map(words), props.titled ? [home.reason] : [home.name, home.reason]);
        assert.equal(words(button), label, key);
        assert.equal(words(secondary), APP_STEPS['open-orca']);
        assert.equal(button.props['aria-label'], full);
        assert.equal(secondary.props['aria-label'], 'Open Orca');
      } finally { act(() => view.unmount()); }
    }
  }
});
