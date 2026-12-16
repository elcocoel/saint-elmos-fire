// The where-line under the composer follows its width only across Orca's two widths: a
// divider drag or the panel sliding changes the width every frame, and the line was drawn again on every one of them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextLineWidth, workspaceLineParts, workspaceLineTier } from '../src/orca/components/native-chat/ChatWorkspaceLine.tsx';

const where = { sessionId: 's', machine: 'this machine', checkout: 'repo', kind: 'worktree', branch: 'feature', head: 'abc' } as never;

test('the tiers are Orca\'s @sm 24rem and @lg 32rem', () => {
  assert.equal(workspaceLineTier(383.9), 0);
  assert.equal(workspaceLineTier(384), 1);
  assert.equal(workspaceLineTier(511.5), 1);
  assert.equal(workspaceLineTier(512), 2);
});

test('a width inside the same tier keeps the old one, so nothing renders; a new tier takes the new width', () => {
  assert.equal(nextLineWidth(400, 450), 400);
  assert.equal(nextLineWidth(400, 520), 520);
  assert.equal(nextLineWidth(520, 380), 380);
  assert.equal(nextLineWidth(0, 200), 0);
});

test('what the line shows is the same for every width in a tier, so keeping the old width shows the same line', () => {
  for (const [a, b] of [[0, 383], [384, 511], [512, 2000]]) assert.deepEqual(workspaceLineParts(where, a), workspaceLineParts(where, b));
});
