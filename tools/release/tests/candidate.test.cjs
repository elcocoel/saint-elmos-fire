// candidate.cjs on a synthetic repository, synthetic keys and synthetic feeds; plus the public v0.1.90 manifests read only.
// usage: node --test tools/release/tests/candidate.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');

const here = path.resolve(__dirname, '..');
const repoRoot = path.resolve(here, '..', '..');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const TARGETS = ['mac-arm64', 'win-x64', 'win-arm64', 'linux-x64', 'linux-arm64'];
const DESKTOP = TARGETS.slice(1);
const CHECKS = ['install', 'setup', 'first-chat', 'voice', 'update'];
const HOSTS = {'mac-arm64': ['darwin', 'arm64'], 'win-x64': ['win32', 'x64'], 'win-arm64': ['win32', 'arm64'], 'linux-x64': ['linux', 'x64'], 'linux-arm64': ['linux', 'arm64']};
const mname = t => t === 'mac-arm64' ? 'manifest.json' : `manifest-${t}.json`;
const aname = (t, v) => t === 'mac-arm64' ? `payload-${v}.tar.gz` : `payload-${t}-${v}.tar.gz`;
const REPO = 'example/fire-releases';
process.env.FIRE_BUILD_PYTHON = 'python3';
const Z = require(path.join(here, 'candidate.cjs')).sevenZip();   // electron-builder's cached 7zz reads the installers' seeds
if (!Z) test('candidate gate', {skip: 'no 7zz (set FIRE_7ZZ)'}, () => {});
else process.env.FIRE_7ZZ = Z;
// An installer stand-in 7zz reads like the real one: FirstPayload under the path the DMG, AppImage or NSIS file uses.
// Windows' one file holds the app of either chip: packed for win-arm64 it gains that app beside the one it has.
function pack(file, t, seedFiles) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  const inner = t === 'mac-arm64' ? 'Fire/Fire.app/Contents/Resources/FirstPayload' : 'resources/FirstPayload';
  fs.mkdirSync(path.join(tmp, 'tree', inner), {recursive: true});
  for (const f of seedFiles) fs.copyFileSync(f, path.join(tmp, 'tree', inner, path.basename(f)));
  fs.mkdirSync(path.dirname(file), {recursive: true});
  if (t.startsWith('win-')) {
    fs.mkdirSync(path.join(tmp, 'nsis', '$PLUGINSDIR'), {recursive: true});
    execFileSync(Z, ['a', '-t7z', '-bso0', path.join(tmp, 'nsis', '$PLUGINSDIR', t === 'win-x64' ? 'app-64.7z' : 'app-arm64.7z'), '.'], {cwd: path.join(tmp, 'tree')});
    execFileSync(Z, ['a', '-tzip', '-bso0', path.resolve(file), '.'], {cwd: path.join(tmp, 'nsis')});
  } else execFileSync(Z, ['a', '-tzip', '-bso0', path.resolve(file), '.'], {cwd: path.join(tmp, 'tree')});
  fs.rmSync(tmp, {recursive: true, force: true});
  return file;
}   // the guards' {python}; the fixture repository has no .venv

const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
const rawPub = publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64');
const backup = crypto.generateKeyPairSync('ed25519').publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64');
const stranger = crypto.generateKeyPairSync('ed25519').privateKey;
const sign = (bytes, key = privateKey) => crypto.sign(null, bytes, key).toString('base64');

function sh(cwd, cmd, ...a) { return execFileSync(cmd, a, {cwd, encoding: 'utf8'}).trim(); }
function run(cwd, ...a) {
  const r = spawnSync('node', [path.join(cwd, 'tools/release/candidate.cjs'), ...a], {cwd, encoding: 'utf8'});
  return {code: r.status, out: r.stdout + r.stderr};
}

// The Linux packages: [the name that never changes, the numbered twin, target].
const packageNames = v => [['Fire.deb', `fire-desktop_${v}_amd64.deb`, 'linux-x64'], ['Fire.rpm', `fire-desktop-${v}-1.x86_64.rpm`, 'linux-x64'],
  ['Fire-arm64.deb', `fire-desktop_${v}_arm64.deb`, 'linux-arm64'], ['Fire-arm64.rpm', `fire-desktop-${v}-1.aarch64.rpm`, 'linux-arm64']];

// A repository whose commit carries the release configuration, the keys, the gate and its guards.
function makeRepo(root, {guardExit = 0, shell = ['0.1.2', '3'], extraCommits = 6, edit} = {}) {
  const r = path.join(root, 'repo');
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(r, f)), {recursive: true}); fs.writeFileSync(path.join(r, f), s); };
  w('apps/mac/Release.xcconfig', `FIRE_RELEASE_REPO = ${REPO}\nFIRE_MINIMUM_SHELL = 0.1\n` +
    `FIRE_PAYLOAD_KEY = ${rawPub}\nFIRE_BACKUP_KEY = ${backup}\n`);
  w('apps/desktop/payload.cjs', `const keys = [\n  '${rawPub}',\n  '${backup}',\n].map(x => x);\n`);
  w('apps/mac/project.yml', `settings:\n  CURRENT_PROJECT_VERSION: ${shell[1]}\n  MARKETING_VERSION: ${shell[0]}\n`);
  w('apps/desktop/package.json', '{"version": "0.2.9"}\n'); w('apps/desktop/main.cjs', '// the app\n');
  w('tools/release/candidate.cjs', fs.readFileSync(path.join(here, 'candidate.cjs')));
  w('tools/release/guards.json', fs.readFileSync(path.join(here, 'guards.json')));
  w('tools/release/check_platform_data.py', `import sys\nprint("platform data ok" if ${guardExit} == 0 else "platform data: win-x64 lacks chatterbox")\nsys.exit(${guardExit})\n`);
  w('tools/release/check_platform_boundary.py', 'import sys\nprint("clean"); sys.exit(0)\n');
  sh(root, 'git', 'init', '-q', r);
  for (const [k, v] of [['user.email', 'fixture@example.test'], ['user.name', 'fixture'], ['commit.gpgsign', 'false']]) sh(r, 'git', 'config', k, v);
  sh(r, 'git', 'add', '-A'); sh(r, 'git', 'commit', '-qm', 'release tools');
  const first = sh(r, 'git', 'rev-parse', 'HEAD');
  for (let i = 0; i < extraCommits; i++) sh(r, 'git', 'commit', '-q', '--allow-empty', '-m', `change ${i}`);
  if (edit) { edit(w); sh(r, 'git', 'add', '-A'); sh(r, 'git', 'commit', '-qm', 'the change'); }
  return {dir: r, first, commit: sh(r, 'git', 'rev-parse', 'HEAD'), sequence: Number(sh(r, 'git', 'rev-list', '--count', 'HEAD'))};
}

// A payload's archive that says its release number, as assemble-payload.sh writes it.
function saying(release) {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-test-')); roots.push(tree);
  fs.mkdirSync(path.join(tree, 'web'));
  fs.writeFileSync(path.join(tree, 'web/index.html'), crypto.randomBytes(16).toString('hex'));
  if (release) fs.writeFileSync(path.join(tree, 'web/release.json'), JSON.stringify({release}) + '\n');
  return execFileSync('tar', ['-czf', '-', '-C', tree, '.']);
}

// A signed payload in the formats sign-payload.sh / sign-payload.py write.
function payload(dir, t, version, sequence, {key = privateKey, body, archives} = {}) {
  fs.mkdirSync(dir, {recursive: true});
  const name = aname(t, version);
  const bytes = body || saying('0.1.91');
  fs.writeFileSync(path.join(dir, name), bytes);
  const m = {version, sequence, minimumShell: '0.1', archiveSignature: sign(bytes, key), bytes: bytes.length, sha256: sha(bytes),
             archives: archives ? archives(name) : Array(2).fill(`https://github.com/${REPO}/releases/latest/download/${name}`)};
  if (t !== 'mac-arm64') m.target = t;
  const content = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(m).sort())));
  fs.writeFileSync(path.join(dir, mname(t)), JSON.stringify({content: content.toString('base64'), signature: sign(content, key)}) + '\n');
  return {manifest: path.join(dir, mname(t)), archive: path.join(dir, name)};
}

function announce(dir, t, version, files, key = privateKey) {
  const content = Buffer.from(JSON.stringify({kind: 'app', target: t, version, files}));
  fs.writeFileSync(path.join(dir, `fire-app-${t}.json`), JSON.stringify({content: content.toString('base64'), signature: sign(content, key)}) + '\n');
}
const announcedIn = (dir, t) => JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, `fire-app-${t}.json`))).content, 'base64'));
// A public file this fixture adds after the digests were written.
function publicToo(ctx) {
  fs.writeFileSync(ctx.digests, JSON.stringify({tagName: 'v0.1.90', assets: fs.readdirSync(ctx.prev).map(n => ({name: n, digest: 'sha256:' + sha(fs.readFileSync(path.join(ctx.prev, n)))}))}));
}

const roots = [];
test.after(() => { for (const r of roots) fs.rmSync(r, {recursive: true, force: true}); });
function fixture(opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-test-'));
  roots.push(root);
  const repo = makeRepo(root, opts);
  const old = opts.previousCommit || repo.first, seedV = 'b'.repeat(40);
  // Previous public release: the active payloads (none for Windows on ARM: this is its first release), an older Mac payload (the DMG's seed), installers, site names.
  const prev = path.join(root, 'previous');
  payload(prev, 'mac-arm64', seedV, 2, opts.seedKey ? {key: opts.seedKey} : {});
  const seedDir = path.join(root, 'seed');
  fs.mkdirSync(seedDir); fs.renameSync(path.join(prev, 'manifest.json'), path.join(seedDir, 'manifest.json'));
  fs.copyFileSync(path.join(prev, aname('mac-arm64', seedV)), path.join(seedDir, aname('mac-arm64', seedV)));
  for (const t of TARGETS) if (t !== 'win-arm64' || opts.previousArm) payload(prev, t, old, opts.previousSequence || 4);
  const asset = (n, s) => fs.writeFileSync(path.join(prev, n), s);
  asset('fire-appcast.xml', `<rss><item><sparkle:version>3</sparkle:version><sparkle:shortVersionString>0.1.2</sparkle:shortVersionString></item></rss>`);
  pack(path.join(prev, 'Fire.dmg'), 'mac-arm64', [path.join(seedDir, 'manifest.json'), path.join(seedDir, aname('mac-arm64', seedV))]);
  fs.copyFileSync(path.join(prev, 'Fire.dmg'), path.join(prev, 'Fire-0.1.2.dmg')); asset('Fire-0.1.2-3.zip', 'zip');
  if (opts.embeddedSeed) fs.rmSync(path.join(prev, aname('mac-arm64', seedV)));   // the seed ships only inside the DMG
  asset('Fire-Setup-x64.exe', 'old exe'); asset('Fire-Setup.exe', 'old exe');
  for (const [name, twin] of packageNames('0.2.9')) { asset(name, `old ${name}`); asset(twin, `old ${name}`); }
  asset('Fire.AppImage', 'old x64'); asset('Fire-arm64.AppImage', 'old arm64');
  const digests = path.join(root, 'public-digests.json');
  fs.writeFileSync(digests, JSON.stringify({tagName: 'v0.1.90', assets: fs.readdirSync(prev).map(n => ({name: n, digest: 'sha256:' + sha(fs.readFileSync(path.join(prev, n)))}))}));

  // Stage (as stage.sh), installers (as package-desktop.sh), guards, evidence.
  const stage = path.join(root, 'stage');
  const staged = {};
  for (const t of TARGETS) staged[t] = payload(stage, t, (opts.versions || {})[t] || repo.commit, (opts.sequences || {})[t] || repo.sequence,
    t === 'win-x64' ? {key: opts.stageKey, archives: opts.stageArchives, body: 'release' in opts ? saying(opts.release) : undefined} : {});
  const prov = {kind: 'stage', edition: opts.edition === undefined ? 'alpha' : opts.edition, commit: repo.commit, tree: sh(repo.dir, 'git', 'rev-parse', 'HEAD^{tree}'), sequence: repo.sequence, targets: {}};
  for (const t of TARGETS) prov.targets[t] = {manifest: mname(t), manifestSha256: sha(fs.readFileSync(staged[t].manifest)),
    archive: path.basename(staged[t].archive), archiveSha256: sha(fs.readFileSync(staged[t].archive))};
  fs.writeFileSync(path.join(stage, 'provenance.json'), JSON.stringify(prov));
  const inst = path.join(root, 'installers');
  const built = {'win-x64': 'win/Fire-Setup-x64.exe', 'win-arm64': 'win/Fire-Setup-x64.exe', 'linux-x64': 'linux-x64/Fire-linux-x86_64.AppImage', 'linux-arm64': 'linux-arm64/Fire-linux-arm64.AppImage'};
  const iprov = {kind: 'installers', commit: repo.commit, targets: {}};
  for (const t of DESKTOP) pack(path.join(inst, built[t]), t, (opts.installerSeeds || {})[t] || [staged[t].manifest, staged[t].archive]);
  for (const t of DESKTOP) {
    iprov.targets[t] = {installer: built[t], sha256: sha(fs.readFileSync(path.join(inst, built[t]))),
      identity: {appId: 'com.elementarycomplexity.fire', productName: 'Fire', installFolder: 'fire-desktop', executableName: 'Fire'},
      seed: {manifest: mname(t), manifestSha256: prov.targets[t].manifestSha256, archive: prov.targets[t].archive, archiveSha256: prov.targets[t].archiveSha256}};
  }
  const version = JSON.parse(fs.readFileSync(path.join(repo.dir, 'apps/desktop/package.json'), 'utf8')).version;
  for (const [name, twin, t] of packageNames(version)) {
    const file = `${t}/${twin}`, kind = path.extname(twin).slice(1);
    fs.writeFileSync(path.join(inst, file), `new ${name}`);
    (iprov.targets[t].packages ||= {})[kind] = {file, sha256: sha(`new ${name}`)};
  }
  fs.writeFileSync(path.join(inst, 'provenance.json'), JSON.stringify(iprov));
  // As announce-app.py: the installers and packages under their public names, and one signed announcement per target.
  const app = path.join(root, 'app');
  fs.mkdirSync(app);
  const names = {'win-x64': {nsis: 'Fire-Setup-x64.exe'}, 'win-arm64': {nsis: 'Fire-Setup.exe'}, 'linux-x64': {appimage: 'Fire.AppImage', deb: 'Fire.deb', rpm: 'Fire.rpm'},
    'linux-arm64': {appimage: 'Fire-arm64.AppImage', deb: 'Fire-arm64.deb', rpm: 'Fire-arm64.rpm'}};
  for (const t of DESKTOP) {
    const files = {};
    for (const [kind, name] of Object.entries(names[t])) {
      if (kind === 'deb' || kind === 'rpm') for (const n of [name, packageNames(version).find(p => p[0] === name)[1]]) fs.writeFileSync(path.join(app, n), `new ${name}`);
      else fs.copyFileSync(path.join(inst, built[t]), path.join(app, name));
      const bytes = fs.readFileSync(path.join(app, name));
      files[kind] = {name, bytes: bytes.length, sha256: sha(bytes)};
    }
    announce(app, t, version, files);
  }
  const guardsDir = path.join(root, 'guards');
  const g = run(repo.dir, 'guards', '--commit', repo.commit, '--out', guardsDir);
  const evidence = path.join(root, 'evidence');
  const ctx = {root, repo, prev, seedDir, digests, stage, staged, inst, built, app, guardsDir, guardsRun: g, evidence, out: path.join(root, 'out')};
  if (opts.evidence !== false) fullEvidence(ctx);
  return ctx;
}

// One native pass per target and check, as candidate.cjs record (or the hosted runner) writes it, plus a supporting row.
function evidenceRow(ctx, t, c, {mode = 'native', status = 'pass', fixtures = [], from, artifact, label = '', host = HOSTS[t]} = {}) {
  const dir = ctx.evidence; fs.mkdirSync(path.join(dir, 'logs'), {recursive: true});
  const id = `${t}.${c}.${mode}${label ? '.' + label : ''}`;
  fs.writeFileSync(path.join(dir, 'logs', `${id}.log`), `${t} ${c} ${status}\n`);
  const art = artifact || (DESKTOP.includes(t) && c !== 'update' ? path.join(ctx.inst, ctx.built[t]) : ctx.staged[t].archive);
  const row = {schema: 1, commit: ctx.repo.commit, sequence: ctx.repo.sequence, target: t, check: c, mode, status,
    host: {platform: host[0], arch: host[1], release: 'fixture'}, runner: t === 'mac-arm64' ? 'local' : 'native-host:fixture', fixtures,
    artifact: {name: path.basename(art), sha256: sha(fs.readFileSync(art))},
    log: {path: `logs/${id}.log`, sha256: sha(fs.readFileSync(path.join(dir, 'logs', `${id}.log`)))}, recordedAt: '2026-12-01T00:00:00Z'};
  if (from) { const b = fs.readFileSync(from); row.from = {manifestSha256: sha(b), sequence: 0, version: 'x'}; }
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(row));
  return path.join(dir, `${id}.json`);
}
// What a target updates from: its own public payload, or on Windows on ARM's first release the x64 one people have there.
const cameFrom = (ctx, t) => { const own = path.join(ctx.prev, mname(t)); return fs.existsSync(own) ? own : path.join(ctx.prev, 'manifest-win-x64.json'); };
function fullEvidence(ctx) {
  for (const t of TARGETS) for (const c of CHECKS) {
    const fixtures = c === 'first-chat' ? ['fixture-agent', 'first-launch-downloads-off'] : c === 'voice' ? ['audio-source', 'small-model']
      : c === 'update' ? ['controlled-feed'] : t === 'mac-arm64' ? [] : ['first-launch-downloads-off'];
    if (c !== 'update') evidenceRow(ctx, t, c, {fixtures});
    else {
      evidenceRow(ctx, t, c, {fixtures, from: cameFrom(ctx, t), label: 'from-public'});
      if (t === 'mac-arm64') evidenceRow(ctx, t, c, {fixtures, from: path.join(ctx.seedDir, 'manifest.json'), label: 'from-seed'});
    }
    evidenceRow(ctx, t, c, {mode: 'simulated', fixtures: ['runtime-stub'], from: c === 'update' ? cameFrom(ctx, t) : undefined});
  }
}
function assemble(ctx, ...extra) {
  return run(ctx.repo.dir, 'assemble', '--commit', ctx.repo.commit, '--tag', 'v0.1.91', '--previous', ctx.prev, '--previous-tag', 'v0.1.90',
    '--public-digests', ctx.digests, '--stage', ctx.stage, '--installers', ctx.inst, '--app', ctx.app, '--guards', ctx.guardsDir,
    '--evidence', ctx.evidence, '--seed', `mac-arm64=${ctx.seedDir}`, '--out', ctx.out, ...extra);
}
const blocked = (r, re) => { assert.equal(r.code, 1, r.out); assert.match(r.out, /BLOCKED/); assert.match(r.out, re); };

test('clean fixture: approved, upload assembled, publish command generated, served copy verified', async () => {
  const ctx = fixture();
  assert.equal(ctx.guardsRun.code, 0, ctx.guardsRun.out);
  assert.match(ctx.guardsRun.out, /pass platform-data/);
  assert.match(ctx.guardsRun.out, /pass platform-boundary/);
  const r = assemble(ctx);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /APPROVED v0\.1\.91/);
  const plan = JSON.parse(fs.readFileSync(path.join(ctx.out, 'release.json'), 'utf8'));
  assert.equal(plan.verdict, 'approved');
  assert.equal(plan.sequence, ctx.repo.sequence);
  const prevNames = fs.readdirSync(ctx.prev);
  const byKind = k => plan.assets.filter(a => a.kind === k).map(a => a.name).sort();
  assert.deepEqual(byKind('replaced'), ['Fire-Setup-x64.exe', 'Fire-Setup.exe', 'Fire-arm64.AppImage', 'Fire.AppImage',
    ...packageNames('0.2.9').flatMap(([name, twin]) => [name, twin])].sort());
  for (const [name, twin] of packageNames('0.2.9')) for (const n of [name, twin]) assert.equal(plan.assets.find(a => a.name === n).sha256, sha(`new ${name}`), n);
  for (const t of TARGETS.filter(t => t !== 'win-arm64')) assert.equal(plan.assets.find(a => a.name === mname(t)).kind, 'kept');
  assert.equal(plan.targets['win-arm64'].installer.sha256, plan.targets['win-x64'].installer.sha256, 'one Windows installer');
  assert.deepEqual(byKind('added'), [...TARGETS.flatMap(t => [aname(t, ctx.repo.commit), 'fire-' + mname(t)]),
    ...DESKTOP.map(t => `fire-app-${t}.json`)].sort());
  assert.equal(plan.assets.length, prevNames.length + 14);
  for (const a of plan.assets.filter(a => a.kind === 'kept')) assert.equal(a.sha256, sha(fs.readFileSync(path.join(ctx.prev, a.name))));
  const exe = plan.assets.filter(a => ['Fire-Setup-x64.exe', 'Fire-Setup.exe'].includes(a.name));
  assert.equal(exe[0].sha256, exe[1].sha256);
  assert.equal(plan.targets['mac-arm64'].installer.kept, true);
  assert.match(plan.targets['win-x64'].evidence.voice.native[0], /fixtures audio-source\+small-model; win32\/x64; native-host:fixture/);
  assert.match(plan.targets['win-x64'].evidence.voice.supporting[0], /simulated, stand-in runtime-stub/);
  const publish = fs.readFileSync(path.join(ctx.out, 'publish.sh'), 'utf8');
  assert.match(publish, /candidate\.cjs' check --plan release\.json/);
  assert.match(publish, /gh release create 'v0\.1\.91' -R 'example\/fire-releases' --latest --title 'Fire v0\.1\.91' --notes-file notes\.txt upload\/\*/);
  assert.match(publish, /served --plan release\.json --assets-json served-assets\.json/);
  assert.ok(publish.indexOf(' latest --plan release.json') > 0 && publish.indexOf(' latest --plan') < publish.indexOf('gh release create'));
  const latest = (tagName, edit = a => a) => {
    const f = path.join(ctx.root, `latest-${tagName}.json`);
    fs.writeFileSync(f, JSON.stringify({tagName, assets: JSON.parse(fs.readFileSync(ctx.digests, 'utf8')).assets.map(edit)}));
    return run(ctx.repo.dir, 'latest', '--plan', path.join(ctx.out, 'release.json'), '--release-json', f);
  };
  let l = latest('v0.1.90');
  assert.equal(l.code, 0, l.out);
  l = latest('v0.1.92');
  assert.equal(l.code, 1); assert.match(l.out, /the public latest is v0\.1\.92, not v0\.1\.90 \(assembled from\); reassemble on it/);
  l = latest('v0.1.90', a => a.name === 'manifest-linux-x64.json' ? {...a, digest: 'sha256:' + 'e'.repeat(64)} : a);
  assert.equal(l.code, 1); assert.match(l.out, /latest manifest-linux-x64\.json is eeeeeeeeeeee, assembled from/);
  assert.equal(run(ctx.repo.dir, 'check', '--plan', path.join(ctx.out, 'release.json')).code, 0);

  // served: a loopback copy of the published release (tag and latest alias) and its asset list.
  const upload = path.join(ctx.out, 'upload');
  let tamper = null;
  const server = http.createServer((q, s) => {
    const name = decodeURIComponent(q.url.split('/').pop());
    const file = path.join(upload, name);
    if (!fs.existsSync(file)) { s.writeHead(404).end(); return; }
    s.end(tamper === name && q.url.startsWith('/releases/latest/') ? Buffer.from('stale') : fs.readFileSync(file));
  });
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  const base = `http://127.0.0.1:${server.address().port}`;
  const listed = path.join(ctx.root, 'served-assets.json');
  fs.writeFileSync(listed, JSON.stringify({assets: plan.assets.map(a => ({name: a.name, digest: 'sha256:' + a.sha256}))}));
  const servedArgs = ['served', '--plan', path.join(ctx.out, 'release.json'), '--assets-json', listed, '--base', `${base}/releases`];
  const srv = (...a) => new Promise(res => {
    const p = require('node:child_process').spawn('node', [path.join(ctx.repo.dir, 'tools/release/candidate.cjs'), ...a], {cwd: ctx.repo.dir});
    let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('close', code => res({code, out}));
  });
  try {
    const ok = await srv(...servedArgs);
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /served v0\.1\.91 matches the signed plan on GitHub \(tag and latest\)/);
    tamper = 'manifest-win-x64.json';
    const stale = await srv(...servedArgs);
    assert.equal(stale.code, 1, stale.out);
    assert.match(stale.out, /win-x64 legacy manifest \(latest\).*served [0-9a-f]{12}, signed/);
  } finally { server.close(); }

  // check refuses an upload changed after assembly.
  const kept = plan.assets.find(a => a.kind === 'kept').name;
  fs.rmSync(path.join(upload, kept)); fs.writeFileSync(path.join(upload, kept), 'changed');
  assert.equal(run(ctx.repo.dir, 'check', '--plan', path.join(ctx.out, 'release.json')).code, 1);
});

test('the number a person sees is the tag\'s: a payload that says another, or none, is refused', () => {
  blocked(assemble(fixture({release: '0.1.90'})), /win-x64: the payload says it is release 0\.1\.90, not 0\.1\.91/);
  blocked(assemble(fixture({release: null})), /win-x64: the payload says it is release nothing, not 0\.1\.91/);
});

test('the Windows and Linux apps\' announcements: signed, complete, for these very files, and never older', () => {
  let ctx = fixture();
  fs.rmSync(path.join(ctx.app, 'fire-app-linux-x64.json'));
  blocked(assemble(ctx), /linux-x64: no fire-app-linux-x64\.json \(announce-app\.py writes it\)/);

  ctx = fixture();
  announce(ctx.app, 'win-x64', '0.2.9', announcedIn(ctx.app, 'win-x64').files, stranger);
  blocked(assemble(ctx), /fire-app-win-x64\.json: manifest signature does not verify/);

  ctx = fixture();
  fs.writeFileSync(path.join(ctx.app, 'Fire.deb'), 'rebuilt');
  blocked(assemble(ctx), /fire-app-linux-x64\.json: Fire\.deb is not in the release with the announced bytes/);

  // The fixed name and the package's own hold the same file.
  ctx = fixture();
  fs.writeFileSync(path.join(ctx.app, 'fire-desktop-0.2.9-1.aarch64.rpm'), 'another');
  blocked(assemble(ctx), /fire-desktop-0\.2\.9-1\.aarch64\.rpm is not in the release with Fire-arm64\.rpm's bytes/);

  ctx = fixture();
  announce(ctx.prev, 'linux-arm64', '0.3.0', announcedIn(ctx.app, 'linux-arm64').files);
  announce(ctx.prev, 'win-x64', '0.2.9', {nsis: {name: 'Fire-Setup-x64.exe', bytes: 1, sha256: 'f'.repeat(64)}});
  publicToo(ctx);
  const r = assemble(ctx);
  blocked(r, /fire-app-linux-arm64\.json: 0\.2\.9 is older than the public 0\.3\.0/);
  blocked(r, /fire-app-win-x64\.json: 0\.2\.9 is already public with other files/);

  // A payload-only release: what is about to go up holds the announcements and all they name.
  for (const t of TARGETS) { fs.copyFileSync(path.join(ctx.stage, mname(t)), path.join(ctx.app, 'fire-' + mname(t))); fs.copyFileSync(path.join(ctx.stage, aname(t, ctx.repo.commit)), path.join(ctx.app, aname(t, ctx.repo.commit))); }
  const app = (...a) => run(ctx.repo.dir, 'app', '--tag', 'v0.1.91', '--commit', ctx.repo.commit, '--dir', ctx.app, ...a);
  assert.equal(app().code, 0, app().out);
  fs.rmSync(path.join(ctx.app, 'Fire.AppImage'));
  assert.match(app().out, /Fire\.AppImage is not in the release/);
  assert.equal(app().code, 1);
});

// A finished upload folder from another script: every site name, every twin.
function uploadFolder(repo, version) {
  const dir = path.join(path.dirname(repo.dir), `upload-${version}`); fs.mkdirSync(dir);
  const put = (n, s) => fs.writeFileSync(path.join(dir, n), s);
  for (const n of require(path.join(here, 'candidate.cjs')).SITE_NAMES) put(n, n);
  put('Fire-Setup-x64.exe', 'exe'); put('Fire-Setup.exe', 'exe');
  for (const [name, twin] of packageNames(version)) put(twin, name);
  for (const t of TARGETS) {
    payload(dir, t, repo.commit, repo.sequence);
    fs.renameSync(path.join(dir, mname(t)), path.join(dir, 'fire-' + mname(t)));
  }
  const named = n => ({name: n, bytes: fs.statSync(path.join(dir, n)).size, sha256: sha(fs.readFileSync(path.join(dir, n)))});
  announce(dir, 'win-x64', version, {nsis: named('Fire-Setup-x64.exe')});
  announce(dir, 'win-arm64', version, {nsis: named('Fire-Setup.exe')});
  announce(dir, 'linux-x64', version, {appimage: named('Fire.AppImage'), deb: named('Fire.deb'), rpm: named('Fire.rpm')});
  announce(dir, 'linux-arm64', version, {appimage: named('Fire-arm64.AppImage'), deb: named('Fire-arm64.deb'), rpm: named('Fire-arm64.rpm')});
  return dir;
}
function repoOnly(edit) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-test-')); roots.push(root);
  return makeRepo(root, {extraCommits: 1, edit});
}

test('upload: a finished folder passes, and each missing or different public name is one line', () => {
  const repo = repoOnly(), dir = uploadFolder(repo, '0.2.9');
  const upload = (...a) => run(repo.dir, 'upload', '--tag', 'v0.1.91', '--dir', dir, '--commit', repo.commit, '--previous-commit', repo.first, ...a);
  let r = upload();
  assert.equal(r.code, 0, r.out);
  // The tag is the number inside: another one is refused, and so is a folder whose apps nobody would hear of.
  r = upload('--tag', 'v0.1.92');
  assert.equal(r.code, 1);
  assert.deepEqual(r.out.trim().split('\n'), TARGETS.map(t => `FAIL: ${t}: the payload says it is release 0.1.91, not 0.1.92 (stage.sh with FIRE_RELEASE=0.1.92)`));
  const kept = fs.readFileSync(path.join(dir, 'fire-app-win-x64.json'));
  fs.rmSync(path.join(dir, 'fire-app-win-x64.json'));
  assert.match(upload().out, /^FAIL: win-x64: no fire-app-win-x64\.json/m);
  fs.writeFileSync(path.join(dir, 'fire-app-win-x64.json'), kept);
  fs.rmSync(path.join(dir, 'Fire-arm64.deb')); fs.rmSync(path.join(dir, 'fire-desktop-0.2.9-1.x86_64.rpm'));
  fs.writeFileSync(path.join(dir, 'Fire-arm64.rpm'), 'another build');
  r = upload();
  assert.equal(r.code, 1);
  assert.deepEqual(r.out.trim().split('\n').filter(l => !l.includes('fire-app-') && !/announced|is not in the release with/.test(l)), [
    'FAIL: upload lacks the site file Fire-arm64.deb',
    'FAIL: upload lacks fire-desktop-0.2.9-1.x86_64.rpm, the numbered twin of Fire.rpm',
    'FAIL: Fire-arm64.rpm and fire-desktop-0.2.9-1.aarch64.rpm differ: they are one file under two names']);
  r = run(repo.dir, 'upload', '--tag', 'v0.1.91', '--dir', dir, '--commit', repo.commit, '--previous-commit', repo.commit);
  assert.equal(r.code, 1); assert.match(r.out, /is the release's own commit/);
  r = run(repo.dir, 'upload', '--tag', 'v0.1.91', '--dir', dir, '--commit', repo.commit, '--previous-commit', 'c'.repeat(40));
  assert.equal(r.code, 1); assert.match(r.out, /c{40} can't be read/);
});

test('a changed Windows or Linux app needs a new version; the payload, tests and docs do not', () => {
  const upload = (edit, version = '0.2.9') => {
    const repo = repoOnly(edit);
    return run(repo.dir, 'upload', '--tag', 'v0.1.91', '--dir', uploadFolder(repo, version), '--commit', repo.commit, '--previous-commit', repo.first);
  };
  const pkg = v => `{"version": "${v}"}\n`;
  for (const file of ['apps/desktop/main.cjs', 'apps/desktop/new.cjs', 'apps/desktop/packaging/linux/after-install.sh', 'apps/desktop/scripts/package.sh',
    'apps/mac/Resources/fire-splash/index.html', 'THIRD-PARTY-NOTICES.md', 'engine/fire_engine/boxes/uv-desktop.json']) {
    const r = upload(w => w(file, 'changed'));
    assert.equal(r.code, 1, file);
    assert.equal(r.out.trim(), `FAIL: the Windows and Linux app changed but its version 0.2.9 is not above the public 0.2.9 (apps/desktop/package.json): ${file}`);
  }
  let r = upload(w => { w('apps/desktop/main.cjs', 'changed'); w('apps/desktop/package.json', pkg('0.2.10')); }, '0.2.10');
  assert.equal(r.code, 0, r.out);
  r = upload(w => w('apps/desktop/package.json', pkg('0.2.8')), '0.2.8');
  assert.equal(r.code, 1); assert.match(r.out, /0\.2\.8 is not above the public 0\.2\.9/);
  r = upload(w => { for (const f of ['engine/fire_engine/x.py', 'apps/desktop/test/a.mts', 'apps/desktop/packaging/README.md', 'apps/desktop/scripts/target-payload.sh', 'apps/mac/project.yml']) w(f, 'changed'); });
  assert.equal(r.code, 0, r.out);
  // assemble makes the same comparison, from the public payload's own commit.
  blocked(assemble(fixture({edit: w => w('apps/desktop/main.cjs', 'changed')})), /the Windows and Linux app changed but its version 0\.2\.9 is not above the public 0\.2\.9/);
  blocked(assemble(fixture({previousCommit: 'a'.repeat(40)})), /the previous release's commit a{40} can't be read/);
});

test('the list of what the app is built from covers builder.cjs, and its package names are the builder\'s', () => {
  const gate = require(path.join(here, 'candidate.cjs')), desktop = path.join(repoRoot, 'apps/desktop');
  const load = flag => JSON.parse(execFileSync(process.execPath, ['-e', 'console.log(JSON.stringify(require(process.argv[1])))', path.join(desktop, 'builder.cjs'), flag],
    {encoding: 'utf8', env: {PATH: process.env.PATH, FIRE_PACKAGE_INPUT: '/input'}}));
  const counts = f => gate.DESKTOP_APP.some(p => f === p || f.startsWith(p + '/')) && !gate.NOT_THE_APP.test(f);
  for (const flag of ['--win', '--linux']) {
    const b = load(flag);
    for (const f of b.files) assert(counts(`apps/desktop/${f}`), f);
    const text = JSON.stringify(b);
    for (const [, f] of text.matchAll(new RegExp(`${repoRoot}/([^"=]+)`, 'g'))) assert(counts(f), f);
  }
  const b = load('--linux');
  for (const [t, arch] of [['linux-x64', {deb: 'amd64', rpm: 'x86_64'}], ['linux-arm64', {deb: 'arm64', rpm: 'aarch64'}]]) for (const k of ['deb', 'rpm']) {
    assert.equal(gate.PACKAGES[t][k].built('1.2.3'), b[k].artifactName.replace('${name}', b[k].packageName).replace('${version}', '1.2.3').replace('${arch}', arch[k]).replace('${ext}', k));
  }
});

test('assemble refuses a package its provenance does not name', () => {
  const ctx = fixture();
  fs.appendFileSync(path.join(ctx.inst, 'linux-x64/fire-desktop_0.2.9_amd64.deb'), 'x');
  blocked(assemble(ctx), /linux-x64\/fire-desktop_0\.2\.9_amd64\.deb is not the deb in the installers' provenance/);
});

test('mixed hashes: one payload from another commit', () => {
  const ctx = fixture({versions: {'linux-x64': 'c'.repeat(40)}});
  const r = assemble(ctx);
  blocked(r, /linux-x64: payload commit c{40} is not/);
  blocked(r, /payloads come from different commits/);
  assert.ok(!fs.existsSync(path.join(ctx.out, 'publish.sh')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.out, 'release.json'), 'utf8')).verdict, 'blocked');
});

test('unequal sequences across targets', () => {
  const ctx = fixture({sequences: {'win-x64': 6}});
  blocked(assemble(ctx), /payloads carry different sequences/);
});

test('sequence not above every published sequence', () => {
  const ctx = fixture({previousSequence: 9});   // every previous target at 9; the candidate is the commit count, 7
  blocked(assemble(ctx), /mac-arm64: sequence 7 is not above every published sequence \(9\)/);
  const ctx2 = fixture();
  const hist = path.join(ctx2.root, 'history'); payload(hist, 'win-x64', 'd'.repeat(40), 50);
  blocked(assemble(ctx2, '--history', hist), /is not above every published sequence \(50\)/);
});

test('a dev stage, or one that names no edition, never becomes a release', () => {
  blocked(assemble(fixture({edition: 'dev'})), /stage is the dev edition; a release is built only from an alpha stage/);
  blocked(assemble(fixture({edition: null})), /stage is the unnamed edition/);
});

test('a target\'s first release has no earlier manifest; once anything of it is public, one must be there', () => {
  let ctx = fixture({previousArm: true});
  let r = assemble(ctx);
  assert.equal(r.code, 0, r.out);
  fs.rmSync(ctx.out, {recursive: true});
  fs.rmSync(path.join(ctx.prev, 'manifest-win-arm64.json')); publicToo(ctx);   // its archive is still there
  blocked(assemble(ctx), /previous release has no manifest-win-arm64\.json/);
  ctx = fixture();
  fs.rmSync(path.join(ctx.prev, 'manifest-linux-arm64.json')); publicToo(ctx);
  blocked(assemble(ctx), /previous release has no manifest-linux-arm64\.json/);
});

test('the one Windows installer holds each chip\'s own payload', () => {
  const ctx = fixture();
  const swapped = fixture({installerSeeds: {'win-arm64': [ctx.staged['win-x64'].manifest, ctx.staged['win-x64'].archive]}});
  blocked(assemble(swapped), /win-arm64 installer Fire-Setup-x64\.exe: its FirstPayload is /);
});

test('missing target', () => {
  const ctx = fixture();
  fs.rmSync(path.join(ctx.stage, 'manifest-linux-arm64.json'));
  blocked(assemble(ctx), /stage lacks manifest-linux-arm64\.json \(target linux-arm64\)/);
});

test('bad digest, foreign key and changed stage', () => {
  const ctx = fixture();
  const a = ctx.staged['win-x64'].archive; const b = fs.readFileSync(a); b[10] ^= 1; fs.writeFileSync(a, b);
  const r = assemble(ctx);
  blocked(r, /win-x64: sha256 [0-9a-f]{64} is not the signed/);
  blocked(r, /win-x64: archive signature does not verify/);
  blocked(r, /win-x64: staged files changed after stage\.sh/);
  blocked(r, /win-x64: the installer's FirstPayload is not the staged/);
  const ctx2 = fixture({stageKey: stranger});
  blocked(assemble(ctx2), /win-x64: manifest signature does not verify with the commit's keys/);
});

test('a stage whose manifests still name the old mirror is refused: GitHub only, twice', () => {
  const old = name => [`https://github.com/${REPO}/releases/latest/download/${name}`, `https://api.elementarycomplexity.dev/mini-elmo/${name}`];
  blocked(assemble(fixture({stageArchives: old})), /win-x64: archive URLs .*mini-elmo.* are not the release hosts/);
  const once = name => [`https://github.com/${REPO}/releases/latest/download/${name}`];   // every Mac shell needs exactly two
  blocked(assemble(fixture({stageArchives: once})), /win-x64: archive URLs .* are not the release hosts/);
});

test('missing native evidence, stubbed subject, warning and stale rows', () => {
  let ctx = fixture();
  fs.rmSync(path.join(ctx.evidence, 'win-x64.voice.native.json'));
  blocked(assemble(ctx), /win-x64 voice: no native pass \(only simulated with stand-in runtime-stub\)/);

  ctx = fixture();
  fs.rmSync(path.join(ctx.evidence, 'linux-arm64.voice.native.json'));
  evidenceRow(ctx, 'linux-arm64', 'voice', {fixtures: ['voice-stub'], label: 'stub'});
  blocked(assemble(ctx), /linux-arm64 voice: no native pass \(only native with stand-in voice-stub, simulated/);

  ctx = fixture();   // a native row recorded on the wrong host
  fs.rmSync(path.join(ctx.evidence, 'linux-x64.install.native.json'));
  evidenceRow(ctx, 'linux-x64', 'install', {host: ['darwin', 'arm64'], label: 'mac'});
  blocked(assemble(ctx), /linux-x64\.install\.native\.mac\.json: native on darwin\/arm64/);

  ctx = fixture();
  evidenceRow(ctx, 'mac-arm64', 'setup', {status: 'warn', label: 'warned'});
  blocked(assemble(ctx), /mac-arm64\.setup\.native\.warned\.json: warn \(a warning is a failure\)/);

  ctx = fixture();
  fs.rmSync(path.join(ctx.evidence, 'mac-arm64.update.native.from-seed.json'));
  blocked(assemble(ctx), /mac-arm64 update: no native pass from the kept installer's seed/);

  ctx = fixture();   // a changed model-loading path needs a real row
  blocked(assemble(ctx, '--real', 'win-x64:voice'), /win-x64 voice: no native pass \(only native with stand-in audio-source\+small-model/);

  ctx = fixture();   // a row that names no known target
  fs.writeFileSync(path.join(ctx.evidence, 'stray.json'), JSON.stringify({target: 'mac-x64', check: 'voice', status: 'pass'}));
  blocked(assemble(ctx), /stray\.json: not an evidence row/);

  ctx = fixture();   // evidence about some other artifact
  fs.rmSync(path.join(ctx.evidence, 'win-x64.install.native.json'));
  evidenceRow(ctx, 'win-x64', 'install', {artifact: path.join(ctx.prev, 'Fire-Setup-x64.exe'), label: 'old'});
  blocked(assemble(ctx), /win-x64\.install\.native\.old\.json: tested Fire-Setup-x64\.exe/);
});

test('guards, historical assets, seeds, shell and identity', () => {
  let ctx = fixture({guardExit: 1});
  assert.equal(ctx.guardsRun.code, 1);
  assert.match(ctx.guardsRun.out, /fail platform-data \(exit 1\)/);
  blocked(assemble(ctx), /guard platform-data failed \(exit 1\)/);

  ctx = fixture();   // the boundary guard is strict: findings (1) or cannot run (2) block
  fs.rmSync(ctx.guardsDir, {recursive: true});
  fs.writeFileSync(path.join(ctx.repo.dir, 'tools/release/check_platform_boundary.py'), 'import sys\nprint("no typescript", file=sys.stderr); sys.exit(2)\n');
  sh(ctx.repo.dir, 'git', 'commit', '-qam', 'boundary cannot run');
  const g2 = run(ctx.repo.dir, 'guards', '--commit', 'HEAD', '--out', ctx.guardsDir);
  assert.equal(g2.code, 1); assert.match(g2.out, /fail platform-boundary \(exit 2\)/);
  fs.rmSync(ctx.guardsDir, {recursive: true});
  fs.writeFileSync(path.join(ctx.repo.dir, 'tools/release/check_platform_boundary.py'), 'import sys\nprint("engine/a.py:1:1 os-check"); sys.exit(1)\n');
  sh(ctx.repo.dir, 'git', 'commit', '-qam', 'boundary finding');
  const g3 = run(ctx.repo.dir, 'guards', '--commit', 'HEAD', '--out', ctx.guardsDir);
  assert.equal(g3.code, 1); assert.match(g3.out, /fail platform-boundary \(exit 1\)/);

  ctx = fixture();   // the local previous folder is not the public release
  fs.appendFileSync(path.join(ctx.prev, 'Fire-0.1.2-3.zip'), 'x');
  blocked(assemble(ctx), /previous Fire-0\.1\.2-3\.zip: local [0-9a-f]{12} is not the public/);

  ctx = fixture();   // a site file missing from the previous release
  fs.rmSync(path.join(ctx.prev, 'Fire-arm64.AppImage'));
  blocked(assemble(ctx), /public asset Fire-arm64\.AppImage is missing/);

  ctx = fixture();   // the kept DMG's seed must be given and be a published payload
  const r = run(ctx.repo.dir, 'assemble', '--commit', ctx.repo.commit, '--tag', 'v0.1.91', '--previous', ctx.prev, '--previous-tag', 'v0.1.90', '--public-digests', ctx.digests,
    '--stage', ctx.stage, '--installers', ctx.inst, '--app', ctx.app, '--guards', ctx.guardsDir, '--evidence', ctx.evidence, '--out', ctx.out);
  blocked(r, /the kept Fire\.dmg needs its seed/);

  ctx = fixture({shell: ['0.1.3', '4']});
  blocked(assemble(ctx), /Mac shell 0\.1\.3 \(4\) is not the public 0\.1\.2 \(3\): a shell change needs release-frame\.sh/);

  ctx = fixture();
  const p = JSON.parse(fs.readFileSync(path.join(ctx.inst, 'provenance.json'), 'utf8'));
  p.targets['win-x64'].identity.appId = 'com.example.other';
  fs.writeFileSync(path.join(ctx.inst, 'provenance.json'), JSON.stringify(p));
  blocked(assemble(ctx), /win-x64: install identity appId is com\.example\.other/);
});

test('record writes a native row only on the target host', () => {
  const ctx = fixture({evidence: false});
  const log = path.join(ctx.root, 'run.log'); fs.writeFileSync(log, 'ok\n');
  const base = ['record', '--evidence', ctx.evidence, '--commit', ctx.repo.commit, '--status', 'pass', '--log', log];
  const here = Object.keys(HOSTS).find(t => HOSTS[t][0] === process.platform && HOSTS[t][1] === process.arch);
  const away = TARGETS.find(t => t !== here);
  let r = run(ctx.repo.dir, ...base, '--target', away, '--check', 'install', '--mode', 'native', '--artifact', ctx.staged[away].archive);
  assert.equal(r.code, 1); assert.match(r.out, /must be recorded on/);
  r = run(ctx.repo.dir, ...base, '--target', away, '--check', 'install', '--mode', 'simulated', '--fixtures', 'runtime-stub', '--artifact', ctx.staged[away].archive);
  assert.equal(r.code, 0, r.out);
  r = run(ctx.repo.dir, ...base, '--target', away, '--check', 'update', '--mode', 'simulated', '--artifact', ctx.staged[away].archive);
  assert.match(r.out, /names the manifest it updated from/);
  r = run(ctx.repo.dir, ...base, '--target', away, '--check', 'voice', '--mode', 'automated', '--fixtures', 'tts-mock', '--artifact', ctx.staged[away].archive);
  assert.match(r.out, /unknown fixture tts-mock/);
  r = run(ctx.repo.dir, ...base, '--target', away, '--check', 'setup', '--mode', 'automated', '--sequence', '99', '--artifact', ctx.staged[away].archive);
  assert.match(r.out, /--sequence 99 is not/);
  if (here) {
    r = run(ctx.repo.dir, ...base, '--target', here, '--check', 'setup', '--mode', 'native', '--artifact', ctx.staged[here].archive);
    assert.equal(r.code, 0, r.out);
    const row = JSON.parse(fs.readFileSync(path.join(ctx.evidence, `${here}.setup.native.json`), 'utf8'));
    assert.equal(row.sequence, ctx.repo.sequence);
    assert.equal(row.log.sha256, sha(fs.readFileSync(path.join(ctx.evidence, row.log.path))));
  }
});

test('public v0.1.90 manifests verify with the committed keys (read only)', {skip: !fs.existsSync(path.join(process.env.FIRE_PUBLIC_RELEASE || '/nonexistent', 'manifest.json')) && 'set FIRE_PUBLIC_RELEASE to a published assets folder'}, () => {
  const dir = process.env.FIRE_PUBLIC_RELEASE;
  const gate = require(path.join(here, 'candidate.cjs'));
  const xc = fs.readFileSync(path.join(repoRoot, 'apps/mac/Release.xcconfig'), 'utf8');
  const keys = ['FIRE_PAYLOAD_KEY', 'FIRE_BACKUP_KEY'].map(k => gate.publicKey(xc.match(new RegExp(`^${k} = (\\S+)`, 'm'))[1]));
  const seen = {};
  for (const t of TARGETS.filter(t => t !== 'win-arm64' || fs.existsSync(path.join(dir, gate.manifestName(t))))) {
    const m = gate.openManifest(fs.readFileSync(path.join(dir, gate.manifestName(t))), keys);
    seen[t] = m.sequence;
    assert.deepEqual(gate.verifyArchive(m, path.join(dir, gate.archiveName(t, m.version)), keys), []);
  }
  if (process.env.FIRE_PUBLIC_SEQUENCES) assert.deepEqual(Object.values(seen).join('/'), process.env.FIRE_PUBLIC_SEQUENCES);
  console.log(`public sequences ${JSON.stringify(seen)}`);
  if (Z) {   // the seeds inside the public installers, read from their bytes, are signed payloads too
    for (const [t, installer] of [['mac-arm64', 'Fire.dmg'], ['win-x64', 'Fire-Setup-x64.exe'], ...fs.existsSync(path.join(dir, gate.manifestName('win-arm64'))) ? [['win-arm64', 'Fire-Setup.exe']] : [], ['linux-x64', 'Fire.AppImage'], ['linux-arm64', 'Fire-arm64.AppImage']]) {
      const x = gate.installerSeed(Z, path.join(dir, installer), t);
      try {
        const m = gate.openManifest(fs.readFileSync(path.join(x.dir, gate.manifestName(t))), keys);
        assert.deepEqual(gate.verifyArchive(m, path.join(x.dir, gate.archiveName(t, m.version)), keys), []);
        console.log(`public ${installer} seed: ${t} sequence ${m.sequence} ${m.version}`);
      } finally { fs.rmSync(x.work, {recursive: true, force: true}); }
    }
  }
  const forged = JSON.parse(fs.readFileSync(path.join(dir, 'manifest-win-x64.json'), 'utf8'));
  const c = JSON.parse(Buffer.from(forged.content, 'base64')); c.sequence += 1;
  forged.content = Buffer.from(JSON.stringify(c)).toString('base64');
  assert.throws(() => gate.openManifest(Buffer.from(JSON.stringify(forged)), keys), /signature/);
});

test('hosted native results (fire-native-proof/1) import as rows and satisfy the gate', () => {
  const ctx = fixture();
  for (const c of CHECKS) for (const f of fs.readdirSync(ctx.evidence)) if (f.startsWith(`win-x64.${c}.native`)) fs.rmSync(path.join(ctx.evidence, f));
  const art = path.join(ctx.root, 'artifact'); fs.mkdirSync(path.join(art, 'logs'), {recursive: true});
  const file = (n, s) => { fs.writeFileSync(path.join(art, n), s); return {path: n, sha256: sha(Buffer.from(s))}; };
  const inst = fs.readFileSync(path.join(ctx.inst, ctx.built['win-x64'])), pay = fs.readFileSync(ctx.staged['win-x64'].archive);
  const oldm = fs.readFileSync(path.join(ctx.prev, 'manifest-win-x64.json'));
  const check = (fixtures, n) => ({status: 'pass', mode: fixtures.length ? 'native-fixture' : 'native', fixtures, exercised: [`${n} ran`], evidence: [file(`logs/${n}.log`, `${n} ok`)]});
  const result = {schema: 'fire-native-proof/1', target: 'win-x64', candidate: {sha: ctx.repo.commit, sequence: ctx.repo.sequence, version: ctx.repo.commit},
    plan: {sha256: 'f'.repeat(64), tag: 'proof-x'}, run: {repository: 'example/fire', runId: 42, runAttempt: 1, job: 'win-x64', image: {os: 'windows', version: '2025'}, arch: 'X64'},
    assets: [{role: 'candidate-installer', name: 'Fire-Setup-x64.exe', bytes: inst.length, sha256: sha(inst), verified: true},
             {role: 'candidate-payload', name: path.basename(ctx.staged['win-x64'].archive), bytes: pay.length, sha256: sha(pay), verified: true},
             {role: 'old-manifest', name: 'manifest-win-x64.json', bytes: oldm.length, sha256: sha(oldm), verified: true},
             {role: 'voice-fixture', name: 'silero_vad.onnx', bytes: 2327524, sha256: '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f', verified: true}],
    checks: {install: check([], 'install'), setup: check([], 'setup'), firstChat: check(['fixture-agent'], 'chat'),
             voice: check(['audio-source', 'small-model'], 'voice'), update: check(['controlled-feed'], 'update')},
    outsideHosted: ['physical GPU', 'microphone capture', 'display scaling (DPI)']};
  const rfile = path.join(ctx.root, 'native-result-win-x64.json'); fs.writeFileSync(rfile, JSON.stringify(result));
  let r = run(ctx.repo.dir, 'import-native', '--result', rfile, '--dir', art, '--evidence', ctx.evidence);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /win-x64\.voice\.native\.hosted-42-1: pass \(fixtures audio-source\+small-model\)/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.evidence, 'win-x64.voice.native.hosted-42-1.json'), 'utf8')).fixtureAssets[0].name, 'silero_vad.onnx');
  r = assemble(ctx);
  assert.equal(r.code, 0, r.out);
  const plan = JSON.parse(fs.readFileSync(path.join(ctx.out, 'release.json'), 'utf8'));
  assert.match(plan.targets['win-x64'].evidence['first-chat'].native[0], /hosted-42-1.*fixtures fixture-agent; win32\/x64; native-host:example\/fire\/42\/1\/win-x64/);

  // A screenshot changed after import, a stubbed voice, and a not-run check.
  fs.appendFileSync(path.join(ctx.evidence, 'logs', 'win-x64.hosted.42.1', 'logs', 'voice.log'), 'x');
  fs.rmSync(ctx.out, {recursive: true});
  blocked(assemble(ctx), /win-x64\.voice\.native\.hosted-42-1\.json: an attached log or screenshot is missing or changed/);
  const ctx2 = fixture();
  for (const f of fs.readdirSync(ctx2.evidence)) if (f.startsWith('win-x64.') && f.includes('.native')) fs.rmSync(path.join(ctx2.evidence, f));
  const art2 = path.join(ctx2.root, 'artifact'); fs.cpSync(art, art2, {recursive: true});
  fs.writeFileSync(path.join(art2, 'logs/voice.log'), 'voice ok');
  const r2 = JSON.parse(JSON.stringify(result));
  r2.assets[0].sha256 = sha(fs.readFileSync(path.join(ctx2.inst, ctx2.built['win-x64'])));
  r2.assets[1].sha256 = sha(fs.readFileSync(ctx2.staged['win-x64'].archive));
  r2.assets[2].sha256 = sha(fs.readFileSync(path.join(ctx2.prev, 'manifest-win-x64.json')));
  Object.assign(r2.candidate, {sha: ctx2.repo.commit});
  r2.checks.voice.fixtures = ['voice-stub']; r2.checks.setup.status = 'not-run';
  const rfile2 = path.join(ctx2.root, 'native-result-win-x64.json'); fs.writeFileSync(rfile2, JSON.stringify(r2));
  r = run(ctx2.repo.dir, 'import-native', '--result', rfile2, '--dir', art2, '--evidence', ctx2.evidence);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /win-x64 setup: not run/);
  const b = assemble(ctx2);
  blocked(b, /win-x64 setup: no native pass \(only simulated/);
  blocked(b, /win-x64 voice: no native pass \(only native with stand-in voice-stub/);
  // A tampered evidence file is refused at import.
  fs.writeFileSync(path.join(art2, 'logs/install.log'), 'edited');
  r = run(ctx2.repo.dir, 'import-native', '--result', rfile2, '--dir', art2, '--evidence', path.join(ctx2.root, 'ev2'));
  assert.equal(r.code, 1); assert.match(r.out, /evidence logs\/install\.log does not match its sha256/);
});

test('a shell change ships a new Mac app through release-frame output', () => {
  const ctx = fixture({shell: ['0.1.3', '4']});
  const frame = path.join(ctx.root, 'frame'), upd = path.join(frame, 'updates-4');
  fs.mkdirSync(upd, {recursive: true});
  pack(path.join(frame, 'Fire-0.1.3.dmg'), 'mac-arm64', [ctx.staged['mac-arm64'].manifest, ctx.staged['mac-arm64'].archive]);
  fs.writeFileSync(path.join(upd, 'Fire-0.1.3-4.zip'), 'zip 0.1.3');
  fs.writeFileSync(path.join(upd, 'fire-appcast.xml'), '<rss>0.1.3</rss>');
  fs.copyFileSync(ctx.staged['mac-arm64'].manifest, path.join(upd, 'manifest.json'));
  const r = assemble(ctx, '--frame', frame);
  assert.equal(r.code, 0, r.out);
  const plan = JSON.parse(fs.readFileSync(path.join(ctx.out, 'release.json'), 'utf8'));
  const kind = n => plan.assets.find(a => a.name === n).kind;
  assert.equal(kind('Fire.dmg'), 'replaced'); assert.equal(kind('fire-appcast.xml'), 'replaced');
  assert.equal(kind('Fire-0.1.3.dmg'), 'added'); assert.equal(kind('Fire-0.1.3-4.zip'), 'added');
  assert.equal(kind('Fire-0.1.2.dmg'), 'kept');
  const dmg = plan.assets.filter(a => a.name === 'Fire.dmg' || a.name === 'Fire-0.1.3.dmg');
  assert.equal(dmg[0].sha256, dmg[1].sha256);
  // The new app's seed must be the staged payload.
  const ctx2 = fixture({shell: ['0.1.3', '4']});
  fs.cpSync(frame, path.join(ctx2.root, 'frame'), {recursive: true});
  blocked(assemble(ctx2, '--frame', path.join(ctx2.root, 'frame')), /the new Mac app's FirstPayload is not the staged manifest\.json/);
});

test('import-native refuses bad run ids and evidence outside its artifact, and writes nothing then', () => {
  const ctx = fixture({evidence: false});
  const art = path.join(ctx.root, 'artifact'); fs.mkdirSync(path.join(art, 'logs'), {recursive: true});
  fs.writeFileSync(path.join(art, 'logs/a.log'), 'a');
  const outside = path.join(ctx.root, 'secret.txt'); fs.writeFileSync(outside, 'outside');
  fs.symlinkSync(outside, path.join(art, 'logs/link.log'));
  fs.symlinkSync(ctx.root, path.join(art, 'up'));
  const inst = fs.readFileSync(path.join(ctx.inst, ctx.built['win-x64']));
  const base = path => ({schema: 'fire-native-proof/1', target: 'win-x64', candidate: {sha: ctx.repo.commit, sequence: ctx.repo.sequence},
    run: {repository: 'example/fire', runId: 7, runAttempt: 1, job: 'win', image: {os: 'windows'}, arch: 'x64'},
    assets: [{role: 'candidate-installer', name: 'i.exe', sha256: sha(inst), verified: true}],
    checks: {install: {status: 'pass', mode: 'native', fixtures: [], evidence: [{path: 'logs/a.log', sha256: sha(Buffer.from('a'))}]},
             setup: {status: 'pass', mode: 'native', fixtures: [], evidence: [{path, sha256: sha(Buffer.from('outside'))}]}}});
  const tryImport = (result, label) => {
    const f = path.join(ctx.root, `result-${label}.json`); fs.writeFileSync(f, JSON.stringify(result));
    return run(ctx.repo.dir, 'import-native', '--result', f, '--dir', art, '--evidence', ctx.evidence);
  };
  for (const [label, p] of [['dotdot', '../secret.txt'], ['absolute', outside], ['symlink', 'logs/link.log'], ['dir-link', 'up/secret.txt'], ['backslash', 'logs\\..\\..\\secret.txt']]) {
    const r = tryImport(base(p), label);
    assert.equal(r.code, 1, `${label}: ${r.out}`); assert.match(r.out, /is not a file inside/, label);
  }
  for (const [label, edit] of [['runid', x => { x.run.runId = '../../x'; }], ['attempt', x => { x.run.runAttempt = '1/..'; }], ['zero', x => { x.run.runId = 0; }]]) {
    const x = base('logs/a.log'); x.checks.setup.evidence[0].sha256 = sha(Buffer.from('a')); edit(x);
    const r = tryImport(x, label);
    assert.equal(r.code, 1, `${label}: ${r.out}`); assert.match(r.out, /must be positive integers/, label);
  }
  // A failure in the second check leaves no row from the first.
  const x = base('logs/a.log'); x.checks.setup.evidence[0].sha256 = 'f'.repeat(64);
  const r = tryImport(x, 'late');
  assert.equal(r.code, 1); assert.match(r.out, /setup: evidence logs\/a\.log does not match its sha256/);
  assert.ok(!fs.existsSync(ctx.evidence) || fs.readdirSync(ctx.evidence).length === 0, 'a refused import left files behind');
});

test('first-launch-downloads-off is descriptive, but not under a changed-path gate', () => {
  let ctx = fixture();
  let r = assemble(ctx);
  assert.equal(r.code, 0, r.out);
  ctx = fixture();
  blocked(assemble(ctx, '--real', 'linux-x64:setup'), /linux-x64 setup: no native pass \(only native with stand-in first-launch-downloads-off/);
});

test('seeds are read from the installers themselves', {skip: !Z && 'no 7zz'}, () => {
  // The public DMG's seed ships only inside the DMG: bound to its bytes, signature and archive checked.
  let ctx = fixture({embeddedSeed: true});
  let r = assemble(ctx);
  assert.equal(r.code, 0, r.out);
  const plan = JSON.parse(fs.readFileSync(path.join(ctx.out, 'release.json'), 'utf8'));
  assert.equal(plan.seeds['mac-arm64'].embeddedOnly, true);
  assert.equal(plan.seeds['mac-arm64'].readFromInstaller, true);
  assert.equal(plan.seeds['mac-arm64'].installer.sha256, sha(fs.readFileSync(path.join(ctx.prev, 'Fire.dmg'))));
  for (const t of DESKTOP) assert.equal(plan.targets[t].installer.seedReadFromInstaller, true);
  assert.match(plan.extractor.version, /7-Zip/);

  // A seed folder that is not what the public DMG holds.
  ctx = fixture({embeddedSeed: true});
  const other = path.join(ctx.root, 'other-seed');
  payload(other, 'mac-arm64', 'c'.repeat(40), 3);
  r = run(ctx.repo.dir, 'assemble', '--commit', ctx.repo.commit, '--tag', 'v0.1.91', '--previous', ctx.prev, '--previous-tag', 'v0.1.90',
    '--public-digests', ctx.digests, '--stage', ctx.stage, '--installers', ctx.inst, '--app', ctx.app, '--guards', ctx.guardsDir, '--evidence', ctx.evidence,
    '--seed', `mac-arm64=${other}`, '--out', ctx.out);
  blocked(r, /mac-arm64 seed from public Fire\.dmg: its FirstPayload is manifest\.json [0-9a-f]{12}, payload-b{40}\.tar\.gz/);

  // A seed signed with another key, even though the DMG really holds it.
  ctx = fixture({embeddedSeed: true, seedKey: crypto.generateKeyPairSync('ed25519').privateKey});
  blocked(assemble(ctx), /mac-arm64 seed: manifest signature does not verify with the commit's keys/);

  // A seed whose archive name is published with other bytes.
  ctx = fixture();
  const seedArchive = fs.readdirSync(ctx.seedDir).find(n => n.startsWith('payload-'));
  fs.writeFileSync(path.join(ctx.prev, seedArchive), 'other bytes');
  const d = JSON.parse(fs.readFileSync(ctx.digests, 'utf8'));
  d.assets.find(a => a.name === seedArchive).digest = 'sha256:' + sha(Buffer.from('other bytes'));
  fs.writeFileSync(ctx.digests, JSON.stringify(d));
  blocked(assemble(ctx), /seed archive payload-b{40}\.tar\.gz differs from the published asset of that name/);

  // A new installer whose compressed bytes hold another payload than its provenance claims.
  ctx = fixture({installerSeeds: {'linux-arm64': null}});
  const wrong = path.join(ctx.root, 'wrong'); payload(wrong, 'linux-arm64', ctx.repo.commit, ctx.repo.sequence);
  const built = path.join(ctx.inst, ctx.built['linux-arm64']);
  fs.rmSync(built); pack(built, 'linux-arm64', [path.join(wrong, 'manifest-linux-arm64.json'), path.join(wrong, `payload-linux-arm64-${ctx.repo.commit}.tar.gz`)]);
  const ip = JSON.parse(fs.readFileSync(path.join(ctx.inst, 'provenance.json'), 'utf8'));
  ip.targets['linux-arm64'].sha256 = sha(fs.readFileSync(built));
  fs.writeFileSync(path.join(ctx.inst, 'provenance.json'), JSON.stringify(ip));
  blocked(assemble(ctx), /linux-arm64 installer Fire-linux-arm64\.AppImage: its FirstPayload is /);

  // No extractor: refused, not skipped.
  ctx = fixture();
  const saved = process.env.FIRE_7ZZ; process.env.FIRE_7ZZ = path.join(ctx.root, 'no-7zz');
  try { blocked(assemble(ctx), /no 7zz to read the installers' seeds/); } finally { process.env.FIRE_7ZZ = saved; }

  // seed: the command that copies a FirstPayload out of an installer file.
  ctx = fixture();
  r = run(ctx.repo.dir, 'seed', '--installer', path.join(ctx.prev, 'Fire.dmg'), '--target', 'mac-arm64', '--out', path.join(ctx.root, 'extracted'));
  assert.equal(r.code, 0, r.out);
  const x = JSON.parse(fs.readFileSync(path.join(ctx.root, 'extracted/seed-extraction.json'), 'utf8'));
  assert.equal(x.installer.sha256, sha(fs.readFileSync(path.join(ctx.prev, 'Fire.dmg'))));
  assert.deepEqual(Object.keys(x.files), fs.readdirSync(ctx.seedDir).sort());
  for (const n of Object.keys(x.files)) assert.equal(x.files[n], sha(fs.readFileSync(path.join(ctx.seedDir, n))));

  // A bad previous tag never reaches publish.sh.
  ctx = fixture();
  r = run(ctx.repo.dir, 'assemble', '--commit', ctx.repo.commit, '--tag', 'v0.1.91', '--previous', ctx.prev, '--previous-tag', 'v0.1.90; rm -rf x',
    '--public-digests', ctx.digests, '--stage', ctx.stage, '--installers', ctx.inst, '--app', ctx.app, '--guards', ctx.guardsDir, '--evidence', ctx.evidence,
    '--seed', `mac-arm64=${ctx.seedDir}`, '--out', ctx.out);
  blocked(r, /previous tag v0\.1\.90; rm -rf x is not vX\.Y\.Z/);
  assert.ok(!fs.existsSync(path.join(ctx.out, 'publish.sh')));
});
