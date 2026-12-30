// stage.sh and verify-mac.sh on a scratch repository with stub builders: what refuses before a builder runs, and what a
// failing target leaves behind. No real builder, signer, key or network.
// usage: node --test tools/release/tests/stage.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');

const here = path.resolve(__dirname, '..');
const roots = [];
test.after(() => { for (const r of roots) fs.rmSync(r, {recursive: true, force: true}); });
const sh = (cwd, cmd, ...a) => execFileSync(cmd, a, {cwd, encoding: 'utf8'}).trim();

// A builder stub with publish-payload.sh's contract: writes the signed files for <target> into FIRE_PUBLISH_OUT.
const BUILDER = `#!/bin/bash
set -eu
echo "$2" >> "$STAGE_TEST_MARKS"; echo "$FIRE_RELEASE" >> "$STAGE_TEST_MARKS.release"
[[ "$2" != "\${STAGE_TEST_FAIL:-}" ]] || { echo "builder failed for $2" >&2; exit 1; }
mkdir -p "$FIRE_PUBLISH_OUT"
if [[ "$2" == mac-arm64 ]]; then m=manifest.json a="payload-$1.tar.gz"; else m="manifest-$2.json" a="payload-$2-$1.tar.gz"; fi
echo "{\\"target\\":\\"$2\\"}" > "$FIRE_PUBLISH_OUT/$m"; tree="$(mktemp -d)"; echo "$2 payload" > "$tree/payload.txt"
[[ "$2" == "\${STAGE_TEST_NO_NOTICES:-}" ]] || cp THIRD-PARTY-NOTICES.md "$tree/"
tar -czf "$FIRE_PUBLISH_OUT/$a" -C "$tree" .; rm -rf "$tree"
`;

function scratch({dataExit = 0, boundaryExit = 0, guards} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-test-')); roots.push(root);
  const r = path.join(root, 'repo');
  const w = (f, s, mode) => { fs.mkdirSync(path.dirname(path.join(r, f)), {recursive: true}); fs.writeFileSync(path.join(r, f), s, {mode}); };
  for (const f of ['stage.sh', 'committed-sources.sh', 'verify-mac.sh', 'check_notices.py']) w(`tools/release/${f}`, fs.readFileSync(path.join(here, f)), 0o755);
  w('tools/release/candidate.cjs', fs.readFileSync(path.join(here, 'candidate.cjs')));
  w('tools/release/guards.json', guards || fs.readFileSync(path.join(here, 'guards.json')));
  w('tools/release/check_platform_data.py', `import sys\nprint("platform data exit ${dataExit}")\nsys.exit(${dataExit})\n`);
  w('tools/release/check_platform_boundary.py', `import sys\nprint("engine/x.py:3:1 os-check" if ${boundaryExit} else "clean")\nsys.exit(${boundaryExit})\n`);
  w('apps/mac/scripts/publish-payload.sh', BUILDER, 0o755);
  w('apps/desktop/payload.cjs', `const keys = [\n  '${'A'.repeat(43)}=',\n];\n`);
  w('THIRD-PARTY-NOTICES.md', '# Third-party notices\n');
  w('apps/mac/project.yml', 'settings:\n  MARKETING_VERSION: 0.1.2\n');
  w('apps/mac/Release.xcconfig', `FIRE_RELEASE_REPO = example/r\n` +
    `FIRE_PAYLOAD_KEY = ${'A'.repeat(43)}=\nFIRE_BACKUP_KEY = ${'B'.repeat(43)}=\n`);
  sh(root, 'git', 'init', '-q', r);
  for (const [k, v] of [['user.email', 'fixture@example.test'], ['user.name', 'fixture'], ['commit.gpgsign', 'false']]) sh(r, 'git', 'config', k, v);
  sh(r, 'git', 'add', '-A'); sh(r, 'git', 'commit', '-qm', 'fixture');
  const native = path.join(root, 'native');
  for (const [t, ...libs] of [['win-x64', 'libparakeet.dll', 'libparakeet-avx2.dll', 'libparakeet-arm64.dll', 'libparakeet-arm64-dotprod.dll', 'libparakeet-vulkan.dll'],
    ['win-arm64', 'libparakeet-arm64.dll', 'libparakeet-arm64-dotprod.dll'], ['linux-x64', 'libparakeet.so', 'libparakeet-avx2.so', 'libparakeet-vulkan.so'], ['linux-arm64', 'libparakeet.so', 'libparakeet-dotprod.so', 'libparakeet-vulkan.so']]) {
    fs.mkdirSync(path.join(native, t), {recursive: true});
    for (const f of [...libs, 'PARAKEET-LICENSE', 'GGML-LICENSE']) fs.writeFileSync(path.join(native, t, f), `${t} ${f}`);
  }
  const marks = path.join(root, 'builder-ran.txt'), outParent = path.join(root, 'gate');
  const stage = (env = {}) => {
    const p = spawnSync(path.join(r, 'tools/release/stage.sh'), ['HEAD', path.join(outParent, 'stage'), native], {cwd: r, encoding: 'utf8',
      env: {...process.env, FIRE_BUILD_PYTHON: 'python3', STAGE_TEST_MARKS: marks, FIRE_RELEASE: '0.2.109', ...env}});
    return {code: p.status, out: p.stdout + p.stderr};
  };
  const ran = () => fs.existsSync(marks) ? fs.readFileSync(marks, 'utf8').trim().split('\n') : [];
  const left = () => fs.existsSync(outParent) ? fs.readdirSync(outParent).sort() : [];
  return {root, repo: r, native, stage, ran, left, outParent};
}

test('all five targets pass: the folder appears once, with provenance and the guards result', () => {
  const s = scratch();
  const r = s.stage();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.ran(), ['mac-arm64', 'win-x64', 'win-arm64', 'linux-x64', 'linux-arm64']);
  assert.deepEqual(s.left(), ['stage', 'stage.logs']);
  const files = fs.readdirSync(path.join(s.outParent, 'stage')).sort();
  assert.equal(files.filter(f => /^(manifest|payload-)/.test(f)).length, 10);
  assert.ok(files.includes('provenance.json') && files.includes('guards'));
  const g = JSON.parse(fs.readFileSync(path.join(s.outParent, 'stage/guards/guards.json'), 'utf8'));
  assert.deepEqual(g.guards.map(x => [x.name, x.status]), [['platform-data', 'pass'], ['platform-boundary', 'pass']]);
});

test('a missing library of either level stops the stage before any builder', () => {
  for (const [t, lib] of [['win-x64', 'libparakeet-avx2.dll'], ['win-x64', 'libparakeet-arm64-dotprod.dll'], ['win-arm64', 'libparakeet-arm64-dotprod.dll'], ['linux-x64', 'libparakeet-avx2.so'], ['linux-arm64', 'libparakeet-dotprod.so'], ['win-x64', 'libparakeet-vulkan.dll'], ['linux-arm64', 'libparakeet-vulkan.so']]) {
    const s = scratch();
    fs.rmSync(path.join(s.native, t, lib));
    const r = s.stage();
    assert.notEqual(r.code, 0);
    assert.match(r.out, new RegExp(`Missing native input: .*${t}/${lib}`));
    assert.deepEqual(s.ran(), []);
  }
});

test('a failing last target leaves no stage folder and no partial sibling', () => {
  const s = scratch();
  const r = s.stage({STAGE_TEST_FAIL: 'linux-arm64'});
  assert.notEqual(r.code, 0);
  assert.deepEqual(s.ran(), ['mac-arm64', 'win-x64', 'win-arm64', 'linux-x64', 'linux-arm64']);
  assert.deepEqual(s.left(), ['stage.logs']);   // diagnostics only: no manifests, no payloads, no .stage.partial.*
  assert.match(fs.readFileSync(path.join(s.outParent, 'stage.logs/linux-arm64.log'), 'utf8'), /builder failed for linux-arm64/);
});

test('a payload without the third-party notices stops the stage', () => {
  const s = scratch();
  const r = s.stage({STAGE_TEST_NO_NOTICES: 'win-x64'});
  assert.notEqual(r.code, 0);
  assert.match(r.out, /THIRD-PARTY-NOTICES\.md missing: .*payload-win-x64-/);
  assert.deepEqual(s.left(), ['stage.logs']);
});

test('the Windows and Linux apps carry the notices, and the check reads an app folder', () => {
  const builder = path.resolve(here, '..', '..', 'apps/desktop/builder.cjs');
  const p = spawnSync('node', ['-e', 'console.log(JSON.stringify(require(process.argv[1]).extraResources))', builder],
    {encoding: 'utf8', env: {...process.env, FIRE_PACKAGE_INPUT: '/nonexistent'}});
  const entry = JSON.parse(p.stdout).find(x => x.to === 'THIRD-PARTY-NOTICES.md');
  assert.ok(entry && fs.statSync(entry.from).size > 0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-test-')); roots.push(root);
  const check = app => spawnSync('python3', ['-I', path.join(here, 'check_notices.py'), entry.from, path.join(root, app)]).status;
  for (const [app, folder] of [['win-unpacked', 'resources'], ['Fire.app', 'Contents/Resources']]) {
    fs.mkdirSync(path.join(root, app, folder), {recursive: true});
    assert.equal(check(app), 1);
    fs.copyFileSync(entry.from, path.join(root, app, folder, 'THIRD-PARTY-NOTICES.md'));
    assert.equal(check(app), 0);
    fs.appendFileSync(path.join(root, app, folder, 'THIRD-PARTY-NOTICES.md'), 'x');
    assert.equal(check(app), 1);
  }
});

test('the release number is given once: every builder gets it, provenance records it, and without one nothing is built', () => {
  let s = scratch();
  assert.equal(s.stage().code, 0);
  assert.deepEqual(fs.readFileSync(path.join(s.root, 'builder-ran.txt.release'), 'utf8').trim().split('\n'), Array(5).fill('0.2.109'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.outParent, 'stage/provenance.json'), 'utf8')).release, '0.2.109');
  for (const wrong of ['', 'v0.2.109', '0.2']) {
    s = scratch();
    const r = s.stage({FIRE_RELEASE: wrong});
    assert.notEqual(r.code, 0); assert.match(r.out, /Give the number this release goes out under: FIRE_RELEASE=X\.Y\.Z/);
    assert.deepEqual(s.ran(), []);
  }
  s = scratch();
  assert.equal(s.stage({FIRE_RELEASE: '', FIRE_EDITION: 'dev'}).code, 0, 'a dev build may go without');
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.outParent, 'stage/provenance.json'), 'utf8')).release, null);
});

test('refusals before any builder runs', () => {
  // A platform-data finding (an OS branch, a missing catalog entry).
  let s = scratch({dataExit: 1});
  let r = s.stage();
  assert.notEqual(r.code, 0); assert.match(r.out, /Guards failed at [0-9a-f]{40}; nothing was built/);
  assert.deepEqual(s.ran(), []); assert.deepEqual(s.left(), ['stage.logs']);
  assert.match(fs.readFileSync(path.join(s.outParent, 'stage.logs/guards.log'), 'utf8'), /fail platform-data \(exit 1\)/);

  // A platform-boundary finding: strict, exit 1 blocks.
  s = scratch({boundaryExit: 1});
  r = s.stage();
  assert.notEqual(r.code, 0); assert.deepEqual(s.ran(), []);
  assert.match(fs.readFileSync(path.join(s.outParent, 'stage.logs/guards.log'), 'utf8'), /fail platform-boundary \(exit 1\)/);

  // An advisory toggle in guards.json is refused, and so is a guards.json that drops a required guard.
  s = scratch({guards: JSON.stringify({guards: [{name: 'platform-data', argv: ['python3', 'tools/release/check_platform_data.py']},
    {name: 'platform-boundary', argv: ['python3', 'tools/release/check_platform_boundary.py'], advisoryExits: [1]}]})});
  r = s.stage();
  assert.notEqual(r.code, 0); assert.deepEqual(s.ran(), []);
  assert.match(fs.readFileSync(path.join(s.outParent, 'stage.logs/guards.log'), 'utf8'), /unknown keys advisoryExits/);
  s = scratch({guards: JSON.stringify({guards: [{name: 'platform-data', argv: ['python3', 'tools/release/check_platform_data.py']}]})});
  r = s.stage();
  assert.notEqual(r.code, 0); assert.deepEqual(s.ran(), []);
  assert.match(fs.readFileSync(path.join(s.outParent, 'stage.logs/guards.log'), 'utf8'), /lacks platform-boundary/);

  // Release tooling in the checkout differs from the commit.
  s = scratch();
  fs.appendFileSync(path.join(s.repo, 'apps/mac/scripts/publish-payload.sh'), '# local edit\n');
  r = s.stage();
  assert.notEqual(r.code, 0); assert.match(r.out, /differs from [0-9a-f]{40}:\s+apps\/mac\/scripts\/publish-payload\.sh/);
  assert.deepEqual(s.ran(), []); assert.deepEqual(s.left(), []);

  // A missing native input, and no native root at all.
  s = scratch();
  fs.rmSync(path.join(s.native, 'linux-arm64/GGML-LICENSE'));
  r = s.stage();
  assert.notEqual(r.code, 0); assert.match(r.out, /Missing native input: .*linux-arm64\/GGML-LICENSE/);
  assert.deepEqual(s.ran(), []); assert.deepEqual(s.left(), []);
  const p = spawnSync(path.join(s.repo, 'tools/release/stage.sh'), ['HEAD', path.join(s.outParent, 'stage')], {encoding: 'utf8'});
  assert.notEqual(p.status, 0); assert.match(p.stderr, /all five targets are required/);
});

test('verify-mac.sh failing before its listener starts signals nothing outside itself', () => {
  const s = scratch();   // the scratch commit has no apps/mac/Sources/Payloads.swift: the script fails after its trap is set
  const folder = path.join(s.root, 'feed'); fs.mkdirSync(folder);
  // The script runs inside a shell that shares its process group; a group-wide kill would stop that shell too.
  const p = spawnSync('bash', ['-c', '"$1" HEAD "$2" "$2"; echo "script exit $?"; echo parent survived', 'sh',
    path.join(s.repo, 'tools/release/verify-mac.sh'), folder], {cwd: s.repo, encoding: 'utf8', detached: true});
  assert.equal(p.signal, null, `the parent shell was killed by ${p.signal}`);
  assert.match(p.stdout, /script exit [1-9]/);
  assert.match(p.stdout, /parent survived/);
});
