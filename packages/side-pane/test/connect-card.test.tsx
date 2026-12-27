// An app's own card, from the rail: its Install button says what comes along before the press.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { Home } from '@elmo/orca-client/homes';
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
  assert.equal(card({ with: ['Node.js', 'Git Bash'], bytes: 671e6 }), 'Install it. With Node.js and Git Bash · 671 MB Install Made Up');
  assert.equal(card({ reason: 'Needs its command-line tool', bytes: 2.107e9 }), 'Needs its command-line tool · 2.1 GB Install Made Up');
  assert.equal(card({}), 'Install it. Install Made Up');
});
