import assert from 'node:assert/strict';
import test from 'node:test';
import { takesLine } from '../src/size.ts';

const said = (app: Parameters<typeof takesLine>[0]) => takesLine(app)?.replaceAll('\u00a0', ' ');

test('what an app’s Get adds: what comes along by name, and one size; the size alone where nothing is missing', () => {
  assert.equal(said({ with: ['Node.js', 'Git Bash'], bytes: 671e6 }), 'With Node.js and Git Bash · 671 MB');
  assert.equal(said({ with: ['Node.js'], bytes: 349e6 }), 'With Node.js · 349 MB');
  assert.equal(said({ with: ['A', 'B', 'C'], bytes: 2.1e9 }), 'With A, B and C · 2.1 GB');
  assert.equal(said({ bytes: 126e6 }), '126 MB');
  assert.equal(said({ with: ['Node.js'] }), 'With Node.js', 'a size nobody measured is left out');
  assert.equal(takesLine({}), undefined);
  assert.match(takesLine({ with: ['Git Bash'], bytes: 446e6 })!, /Git\u00a0Bash\u00a0· 446\u00a0MB/, 'no short name or size breaks in two');
  assert.equal(takesLine({ with: ['Microsoft Visual C++'] }), 'With Microsoft Visual\u00a0C++');
});
