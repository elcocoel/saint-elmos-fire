import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyProjectionDelta, type ProjectionSnapshot } from '../src/companion-projection';

test('a delta changes only the named homes, and a gap requires another snapshot', () => {
  const snapshot: ProjectionSnapshot = {
    type: 'snapshot', revision: 10, orcaLive: true,
    trees: { orca: { capturedAt: 1, selected: null, projects: [] }, echo: { capturedAt: 1, selected: null, projects: [] } },
    crew: {}, liveCrew: {}, errors: {},
  };
  const next = applyProjectionDelta(snapshot, { type: 'delta', from: 10, revision: 11, trees: { echo: null } });
  assert.equal(next?.trees.orca, snapshot.trees.orca);
  assert.equal(next?.trees.echo, undefined);
  assert.equal(applyProjectionDelta(snapshot, { type: 'delta', from: 11, revision: 12 }), null);
});
