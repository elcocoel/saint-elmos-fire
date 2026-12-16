// The commit a UI check compares with when none is given: where this branch left main (as tools/check.sh), else HEAD.
import { spawnSync } from 'node:child_process';

export function defaultBase(repo) {
  for (const main of ['main', 'origin/main']) {
    const r = spawnSync('git', ['-C', repo, 'merge-base', 'HEAD', main], { encoding: 'utf8' });
    if (!r.status && r.stdout.trim()) return r.stdout.trim();
  }
  return 'HEAD';
}
