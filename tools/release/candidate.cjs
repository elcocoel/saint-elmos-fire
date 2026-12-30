#!/usr/bin/env node
// One release candidate: five payloads (mac-arm64, win-x64, win-arm64, linux-x64, linux-arm64) from one commit and one sequence, checked
// against the last public release, then assembled into an upload folder with a generated publish command. Nothing here
// publishes, signs or writes to GitHub; `served` only reads. No dependencies beyond Node.
//
//   guards   --commit C --out DIR
//       Runs every guard in the commit's tools/release/guards.json from a clean export of the commit. In an argv, {export} is
//       that export, {repo} this checkout and {python} the build Python (FIRE_BUILD_PYTHON or .venv/bin/python).
//       Every guard is strict: any non-zero exit (findings, could not run, missing script, timeout) blocks. Both
//       platform-data and platform-boundary must be declared. stage.sh runs this before any builder.
//   seed     --installer FILE --target T --out DIR
//       Copies the FirstPayload out of an installer file (DMG, AppImage or NSIS) with 7zz, plus seed-extraction.json.
//   record   --evidence DIR --commit C --target T --check K --mode native|automated|simulated --status pass|warn|fail
//            --artifact FILE --log FILE [--from MANIFEST] [--fixtures a,b] [--runner local|native-host:<id>] [--label NAME]
//            [--sequence N]   (with a full 40-hex commit, on a host without the repository)
//       Records one verification result (install, setup, first-chat, voice, update) for one target. --fixtures names every
//       stand-in in that run (see FIXTURES); a stub of the check's own subject keeps the row supporting, never native proof.
//   import-native --result native-result-<target>.json --dir ARTIFACT_DIR --evidence DIR
//       Turns a hosted native run's result (schema fire-native-proof/1) into rows like record's, after checking every
//       evidence file's digest. Its run's OS and arch are the row's host.
//   assemble --commit C --tag vX.Y.Z --previous DIR --previous-tag vP --public-digests FILE --stage DIR --installers DIR --app DIR
//            --guards DIR --evidence DIR --out DIR [--seed TARGET=DIR ...] [--history DIR ...] [--frame DIR] [--real TARGET:CHECK ...]
//       Checks everything and writes OUT/release.json, OUT/upload/, OUT/SHA256SUMS; OUT/publish.sh only when nothing failed.
//   check    --plan OUT/release.json
//       The upload folder still has exactly the planned bytes.
//   upload   --dir UPLOAD --commit C --tag vX.Y.Z --previous-commit P [--previous FOLDER]
//       For a release assembled by another script: a finished upload folder has every public name, each alias has its
//       twin's bytes, and a Windows or Linux app that changed since P (the last public release's commit) has a new
//       version. The same list and comparison as assemble. It makes the `app` checks too. One line per fault, exit 1.
//   app      --commit C --tag vX.Y.Z --dir FOLDER [--previous FOLDER]
//       The folder's announcements of the Windows and Linux apps (fire-app-<target>.json, announce-app.py): signed with
//       the commit's keys, and every file they name is in the folder with those bytes. For a payload-only release, before
//       publishing: an announcement without its files leaves installed apps with an update they can't get.
//       The folder's payloads must carry the tag's number.
//   latest   --plan OUT/release.json [--release-json FILE]
//       Before publication (read only): the public latest release is still the one assembled from (tag and the
//       active manifest digests). --release-json reads `gh release view --json tagName,assets` output from a file.
//   served   --plan OUT/release.json [--assets-json FILE] [--base URL]
//       After publication: the served manifests and new archives (tag and latest alias) match the plan.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');

const repo = path.resolve(__dirname, '..', '..');
const TARGETS = ['mac-arm64', 'win-x64', 'win-arm64', 'linux-x64', 'linux-arm64'];
const DESKTOP = TARGETS.slice(1);
const CHECKS = ['install', 'setup', 'first-chat', 'voice', 'update'];
const MODES = ['native', 'automated', 'simulated'];
const HOSTS = {'mac-arm64': ['darwin', 'arm64'], 'win-x64': ['win32', 'x64'], 'win-arm64': ['win32', 'arm64'], 'linux-x64': ['linux', 'x64'], 'linux-arm64': ['linux', 'arm64']};
const REQUIRED_GUARDS = ['platform-data', 'platform-boundary'];
// What a run may stand in for. Allowed in a native row (the real packaged app on the real OS still runs the path):
// fixture-agent (first chat through the real chat path), audio-source and small-model (the shipped recognition/playback
// path), controlled-feed (the real installer and payload switch fed locally). A stub of the thing a check is about keeps
// the row as supporting evidence only. --real TARGET:CHECK (a changed download, dependency or model-loading path) allows
// no fixture but controlled-feed.
// first-launch-downloads-off (FIRE_BOXES_ADOPT=0, no automatic box download) is descriptive and allowed in every check.
const FIXTURES = ['fixture-agent', 'audio-source', 'small-model', 'controlled-feed', 'first-launch-downloads-off',
                  'voice-stub', 'chat-stub', 'installer-stub', 'payload-stub', 'runtime-stub', 'synthetic-hardware'];
const DISQUALIFY = {install: ['installer-stub', 'payload-stub', 'runtime-stub'], setup: ['runtime-stub', 'synthetic-hardware'],
                    'first-chat': ['chat-stub', 'runtime-stub'], voice: ['voice-stub', 'runtime-stub'],
                    update: ['installer-stub', 'payload-stub', 'runtime-stub']};
// Active Fire downloads and feed names. Older feed assets are carried through byte for byte.
const SITE_NAMES = ['fire-manifest.json', 'fire-manifest-win-x64.json', 'fire-manifest-win-arm64.json', 'fire-manifest-linux-x64.json', 'fire-manifest-linux-arm64.json', 'fire-appcast.xml',
  'Fire.dmg', 'Fire-Setup.exe', 'Fire-Setup-x64.exe', 'Fire.AppImage', 'Fire-arm64.AppImage',
  'Fire.deb', 'Fire-arm64.deb', 'Fire.rpm', 'Fire-arm64.rpm'];
// Builder output -> the public names it is published as (aliases carry identical bytes).
const INSTALLERS = {
  'win-x64': {built: 'win/Fire-Setup-x64.exe', names: ['Fire-Setup-x64.exe', 'Fire-Setup.exe']},   // one file holds both chips' apps
  'win-arm64': {built: 'win/Fire-Setup-x64.exe', names: ['Fire-Setup.exe']},
  'linux-x64': {built: 'linux-x64/Fire-linux-x86_64.AppImage', names: ['Fire.AppImage']},
  'linux-arm64': {built: 'linux-arm64/Fire-linux-arm64.AppImage', names: ['Fire-arm64.AppImage']},
};
// The Linux packages: the name that never changes (the install page links it) and the builder's numbered name (builder.cjs).
const PACKAGES = {
  'linux-x64': {deb: {name: 'Fire.deb', built: v => `fire-desktop_${v}_amd64.deb`}, rpm: {name: 'Fire.rpm', built: v => `fire-desktop-${v}-1.x86_64.rpm`}},
  'linux-arm64': {deb: {name: 'Fire-arm64.deb', built: v => `fire-desktop_${v}_arm64.deb`}, rpm: {name: 'Fire-arm64.rpm', built: v => `fire-desktop-${v}-1.aarch64.rpm`}},
};
// What the Windows and Linux app is built from, besides the payload it carries: all of apps/desktop but its tests, its
// docs, the AUR recipe and the payload's own scripts, plus what builder.cjs and package.sh take from elsewhere. A new
// file in apps/desktop counts until it is listed here as not the app's.
const DESKTOP_APP = ['apps/desktop', 'apps/mac/Resources/fire-splash', 'THIRD-PARTY-NOTICES.md', 'engine/fire_engine/boxes/uv-desktop.json'];
const NOT_THE_APP = /^apps\/desktop\/(tests?\/|packaging\/(README\.md$|aur\/)|scripts\/(build-parakeet\.sh|ggml-barrier\.patch|parakeet-pins\.json|threadpool_oversubscription\.c|fetch-native\.py|lock\.sh|native-pins\.json|publish\.sh|sign-payload\.py|target-payload\.sh|vcrt-LICENSE\.txt)$)/;
// The install identity Windows and Linux installs are found by (apps/desktop/builder.cjs and package.json).
const IDENTITY = {appId: 'com.elementarycomplexity.fire', installFolder: 'fire-desktop', executableName: 'Fire'};

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const shaFile = file => sha(fs.readFileSync(file));
const git = (...a) => execFileSync('git', ['-C', repo, ...a], {encoding: 'utf8', maxBuffer: 64 << 20}).trim();
const gitShow = (commit, file) => execFileSync('git', ['-C', repo, 'show', `${commit}:${file}`], {maxBuffer: 64 << 20});
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 1) + '\n');
const manifestName = t => t === 'mac-arm64' ? 'manifest.json' : `manifest-${t}.json`;
const feedManifestName = t => 'fire-' + manifestName(t);
const archiveName = (t, version) => t === 'mac-arm64' ? `payload-${version}.tar.gz` : `payload-${t}-${version}.tar.gz`;
const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

function args(argv) {
  const o = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { o._.push(a); continue; }
    const key = a.slice(2), next = argv[i + 1];
    const value = next === undefined || next.startsWith('--') ? true : (i++, next);
    if (['seed', 'history', 'real'].includes(key)) (o[key] = o[key] || []).push(value); else o[key] = value;
  }
  return o;
}
function need(o, ...keys) { for (const k of keys) if (o[k] === undefined || o[k] === true) die(`missing --${k}`); }
function die(message) { console.error(`FAIL: ${message}`); process.exit(1); }

// ---- the commit's own release configuration -------------------------------------------------------------------------
function commitInfo(commitArg) {
  const commit = git('rev-parse', '--verify', `${commitArg}^{commit}`);
  const xc = gitShow(commit, 'apps/mac/Release.xcconfig').toString();
  const cfg = k => (xc.match(new RegExp(`^${k} = (\\S+)`, 'm')) || [])[1];
  const macKeys = [cfg('FIRE_PAYLOAD_KEY'), cfg('FIRE_BACKUP_KEY')];
  const cjs = gitShow(commit, 'apps/desktop/payload.cjs').toString();
  const block = (cjs.match(/const keys = \[([\s\S]*?)\]/) || [])[1] || '';
  const desktopKeys = [...block.matchAll(/'([A-Za-z0-9+/=]{44})'/g)].map(m => m[1]);
  const project = gitShow(commit, 'apps/mac/project.yml').toString();
  return {
    commit, tree: git('rev-parse', `${commit}^{tree}`), sequence: Number(git('rev-list', '--count', commit)),
    releaseRepo: cfg('FIRE_RELEASE_REPO'), minimumShell: cfg('FIRE_MINIMUM_SHELL'),
    macKeys, desktopKeys,
    shell: {version: (project.match(/MARKETING_VERSION: (\S+)/) || [])[1], build: (project.match(/CURRENT_PROJECT_VERSION: (\S+)/) || [])[1]},
  };
}
// The Windows and Linux app at a commit: its version, and the git blob of every file it is built from.
function desktopApp(commit) {
  const files = {};
  for (const line of git('ls-tree', '-r', commit, '--', ...DESKTOP_APP).split('\n').filter(Boolean)) {
    const [meta, file] = line.split('\t');
    if (!NOT_THE_APP.test(file)) files[file] = meta;
  }
  return {version: JSON.parse(gitShow(commit, 'apps/desktop/package.json')).version, files};
}
const newer = (a, b) => versionOver(a, b) > 0;
// Faults: the Windows and Linux app changed between two releases' commits, and its version didn't go up.
function desktopVersionFaults(commit, previousCommit) {
  let before;
  try { before = desktopApp(git('rev-parse', '--verify', '--quiet', `${previousCommit}^{commit}`)); }
  catch { return [`the previous release's commit ${previousCommit} can't be read, so the Windows and Linux app can't be compared`]; }
  const app = desktopApp(commit);
  const changed = [...new Set([...Object.keys(before.files), ...Object.keys(app.files)])].filter(f => before.files[f] !== app.files[f]).sort();
  if (!changed.length || newer(app.version, before.version)) return [];
  return [`the Windows and Linux app changed but its version ${app.version} is not above the public ${before.version} ` +
    `(apps/desktop/package.json): ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}`];
}
// Faults in an upload's names, given {name: sha256}: a public name missing, or an alias whose bytes are not its twin's.
function uploadNameFaults(digests, version) {
  const faults = SITE_NAMES.filter(n => !(n in digests)).map(n => `upload lacks the site file ${n}`);
  const twins = Object.values(INSTALLERS).map(i => i.names);
  for (const kinds of Object.values(PACKAGES)) for (const p of Object.values(kinds)) {
    const numbered = p.built(version);
    if (!(numbered in digests)) faults.push(`upload lacks ${numbered}, the numbered twin of ${p.name}`);
    twins.push([p.name, numbered]);
  }
  for (const names of twins) {
    const present = names.filter(n => n in digests);
    if (new Set(present.map(n => digests[n])).size > 1) faults.push(`${present.join(' and ')} differ: they are one file under two names`);
  }
  return faults;
}
function publicKey(raw) {
  return crypto.createPublicKey({format: 'der', type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(raw, 'base64')])});
}
// Signed envelope {content, signature}: returns the decoded manifest or throws.
function openManifest(bytes, keys) {
  const envelope = JSON.parse(bytes);
  const content = Buffer.from(envelope.content, 'base64');
  const sig = Buffer.from(envelope.signature, 'base64');
  if (!keys.some(k => crypto.verify(null, content, k, sig))) throw Error('manifest signature does not verify with the commit\'s keys');
  return JSON.parse(content);
}
// ---- the Windows and Linux apps' own announcements (announce-app.py; read by apps/desktop/app-update.cjs) ------------
const appName = t => `fire-app-${t}.json`;
// Each announced under its fixed name, so latest/download/<name> never changes; a package also under its own system's.
const APP_FILES = {'win-x64': {nsis: 'Fire-Setup-x64.exe'}, 'win-arm64': {nsis: 'Fire-Setup.exe'}, 'linux-x64': {appimage: 'Fire.AppImage', deb: 'Fire.deb', rpm: 'Fire.rpm'},
  'linux-arm64': {appimage: 'Fire-arm64.AppImage', deb: 'Fire-arm64.deb', rpm: 'Fire-arm64.rpm'}};
const packageNames = (t, v) => Object.fromEntries(Object.entries(PACKAGES[t] || {}).map(([kind, p]) => [kind, p.built(v)]));
const versionOver = (a, b) => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};
// {announced: {target: content}, problems}: `digestOf(name)` answers the sha256 of a file that goes out with them.
function checkApps(dir, keys, digestOf, previousDir) {
  const announced = {}, problems = [];
  for (const t of DESKTOP) {
    const read = d => openManifest(fs.readFileSync(path.join(d, appName(t))), keys);
    if (!fs.existsSync(path.join(dir, appName(t)))) { problems.push(`${t}: no ${appName(t)} (announce-app.py writes it)`); continue; }
    let a;
    try { a = read(dir); } catch (e) { problems.push(`${appName(t)}: ${e.message}`); continue; }
    if (a.kind !== 'app' || a.target !== t || !/^\d+(\.\d+)+$/.test(a.version)) { problems.push(`${appName(t)} is not ${t}'s app announcement`); continue; }
    announced[t] = a;
    const named = o => Object.keys(o).sort().map(k => o[k].name || o[k]).join(', ');
    if (named(a.files) !== named(APP_FILES[t])) problems.push(`${appName(t)} names ${named(a.files)}, not ${named(APP_FILES[t])}`);
    for (const [kind, name] of Object.entries(packageNames(t, a.version))) if (a.files[kind] && digestOf(name) !== a.files[kind].sha256) problems.push(`${name} is not in the release with ${a.files[kind].name}'s bytes`);
    for (const f of Object.values(a.files)) if (digestOf(f.name) !== f.sha256) problems.push(`${appName(t)}: ${f.name} is not in the release with the announced bytes`);
    if (previousDir && fs.existsSync(path.join(previousDir, appName(t)))) {
      const before = read(previousDir), step = versionOver(a.version, before.version);
      if (step < 0) problems.push(`${appName(t)}: ${a.version} is older than the public ${before.version}`);
      if (step === 0 && JSON.stringify(a.files) !== JSON.stringify(before.files)) problems.push(`${appName(t)}: ${a.version} is already public with other files; a new app needs a new version`);
    }
  }
  if (new Set(Object.values(announced).map(a => a.version)).size > 1) problems.push('the app announcements name different versions');
  return {announced, problems};
}
// Faults: a payload that says another release number than the tag it goes out under. `dir` holds manifests and archives.
function releaseNumberFaults(dir, tag, keys, name) {
  const faults = [], want = String(tag).replace(/^v/, '');
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) return [`tag ${tag} is not vX.Y.Z`];
  for (const t of TARGETS) {
    let m;
    try { m = openManifest(fs.readFileSync(path.join(dir, name(t))), keys); } catch (e) { faults.push(`${name(t)}: ${e.message}`); continue; }
    const archive = path.join(dir, archiveName(t, m.version));
    if (!fs.existsSync(archive)) { faults.push(`${t}: no ${path.basename(archive)}`); continue; }
    let says = null;
    try { says = JSON.parse(execFileSync('tar', ['-xzOf', archive, './web/release.json'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 20})).release; } catch {}
    if (says !== want) faults.push(`${t}: the payload says it is release ${says ?? 'nothing'}, not ${want} (stage.sh with FIRE_RELEASE=${want})`);
  }
  return faults;
}
const digestIn = dir => name => fs.existsSync(path.join(dir, name)) ? shaFile(path.join(dir, name)) : null;
function appFaults(o) {
  const dir = path.resolve(o.dir), keys = commitInfo(o.commit).macKeys.filter(Boolean).map(publicKey);
  const {announced, problems} = checkApps(dir, keys, digestIn(dir), o.previous && path.resolve(o.previous));
  return {announced, problems: [...problems, ...releaseNumberFaults(dir, o.tag, keys, feedManifestName)]};
}
function appCheck(o) {
  need(o, 'commit', 'dir', 'tag');
  const {announced, problems} = appFaults(o);
  if (problems.length) die(problems.join('; '));
  for (const [t, a] of Object.entries(announced)) console.log(`${t} ${a.version}: ${Object.values(a.files).map(f => f.name).join(', ')}`);
}

function verifyArchive(m, file, keys) {
  const bytes = fs.readFileSync(file);
  const problems = [];
  if (bytes.length !== m.bytes) problems.push(`size ${bytes.length} is not the signed ${m.bytes}`);
  if (sha(bytes) !== m.sha256) problems.push(`sha256 ${sha(bytes)} is not the signed ${m.sha256}`);
  if (!keys.some(k => crypto.verify(null, bytes, k, Buffer.from(m.archiveSignature || '', 'base64')))) problems.push('archive signature does not verify');
  return problems;
}

// ---- installer seeds, read from the installer bytes themselves -------------------------------------------------------
// 7-Zip reads the DMG (HFS), the AppImage (SquashFS) and the NSIS installer (its $PLUGINSDIR/app-64.7z, or app-arm64.7z) without mounting or
// running anything. The binary is electron-builder's own cached 7zz, or FIRE_7ZZ.
const SEED_INSTALLER = {'mac-arm64': 'Fire.dmg', 'win-x64': 'Fire-Setup.exe', 'win-arm64': 'Fire-Setup.exe', 'linux-x64': 'Fire.AppImage', 'linux-arm64': 'Fire-arm64.AppImage'};
function sevenZip() {
  if (process.env.FIRE_7ZZ) return fs.existsSync(process.env.FIRE_7ZZ) ? process.env.FIRE_7ZZ : null;
  for (const cache of [path.join(os.homedir(), 'Library/Caches/electron-builder'), path.join(os.homedir(), '.cache/electron-builder')]) {
    if (!fs.existsSync(cache)) continue;
    for (const d of fs.readdirSync(cache).filter(n => n.startsWith('7zip@')).sort().reverse()) {
      for (const e of fs.readdirSync(path.join(cache, d))) {
        const z = path.join(cache, d, e, 'bin', '7zz');
        if (e.includes(`${process.platform}-${process.arch}`) && fs.existsSync(z)) return z;
      }
    }
  }
  return null;
}
function extractorInfo(z) {
  const banner = spawnSync(z, [], {encoding: 'utf8'}).stdout || '';
  return {path: z, sha256: shaFile(z), version: (banner.match(/7-Zip[^\n]*/) || [''])[0].trim()};
}
// The FirstPayload files inside one installer: {dir (a scratch folder holding them), work (remove when done), files {name: sha256}}.
function installerSeed(z, installer, target) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'release-seed-'));
  const run7 = args => {
    const r = spawnSync(z, args, {encoding: 'utf8', maxBuffer: 256 << 20});
    if (r.status !== 0) throw Error(`7zz ${args[0]} ${path.basename(installer)} exited ${r.status}: ${String(r.stderr || r.stdout).trim().split('\n').pop()}`);
    return r.stdout;
  };
  try {
    let src = installer;
    if (target.startsWith('win-')) {
      const app = target === 'win-x64' ? 'app-64.7z' : 'app-arm64.7z';
      run7(['e', '-y', '-bso0', '-bsp0', `-o${path.join(work, 'nsis')}`, installer, '$PLUGINSDIR/' + app]);
      src = path.join(work, 'nsis', app);
      if (!fs.existsSync(src)) throw Error(`no $PLUGINSDIR/${app} in ${path.basename(installer)}`);
    }
    const entries = run7(['l', '-slt', '-ba', src]).split('\n').filter(l => l.startsWith('Path = ')).map(l => l.slice(7).trim());
    const files = entries.filter(e => /(^|\/)(Contents\/Resources|resources)\/FirstPayload\/[^/]+$/.test(e) && !entries.some(x => x.startsWith(e + '/')));
    const dirs = new Set(files.map(f => path.posix.dirname(f)));
    if (!files.length || dirs.size !== 1) throw Error(`${path.basename(installer)} holds ${dirs.size} FirstPayload folders, not one`);
    run7(['x', '-y', '-bso0', '-bsp0', `-o${path.join(work, 'x')}`, src, ...files]);
    const dir = path.join(work, 'seed');
    fs.mkdirSync(dir);
    for (const f of files) fs.renameSync(path.join(work, 'x', f), path.join(dir, path.posix.basename(f)));
    return {dir, work, files: Object.fromEntries(files.map(f => path.posix.basename(f)).sort().map(n => [n, shaFile(path.join(dir, n))]))};
  } catch (e) { fs.rmSync(work, {recursive: true, force: true}); throw e; }
}
// seed --installer FILE --target T --out DIR: the installer's FirstPayload, with what it was read from and by what.
function seed(o) {
  need(o, 'installer', 'target', 'out');
  if (!TARGETS.includes(o.target)) die(`unknown target ${o.target}`);
  const z = sevenZip();
  if (!z) die('no 7zz: set FIRE_7ZZ (electron-builder caches one)');
  const out = path.resolve(o.out);
  if (fs.existsSync(out)) die(`output exists: ${out}`);
  const x = installerSeed(z, path.resolve(o.installer), o.target);
  try {
    fs.mkdirSync(out, {recursive: true});
    for (const n of Object.keys(x.files)) fs.copyFileSync(path.join(x.dir, n), path.join(out, n));
  } finally { fs.rmSync(x.work, {recursive: true, force: true}); }
  writeJson(path.join(out, 'seed-extraction.json'), {kind: 'installer-seed', target: o.target,
    installer: {name: path.basename(o.installer), sha256: shaFile(o.installer), bytes: fs.statSync(o.installer).size},
    extractor: extractorInfo(z), files: x.files, extractedAt: now()});
  for (const [n, d] of Object.entries(x.files)) console.log(`${d}  ${n}`);
}

// ---- guards -----------------------------------------------------------------------------------------------------------
function guards(o) {
  need(o, 'commit', 'out');
  const info = commitInfo(o.commit);
  let list;
  try { list = JSON.parse(gitShow(info.commit, 'tools/release/guards.json')); } catch { die(`no tools/release/guards.json at ${info.commit}`); }
  for (const g of list.guards || []) {
    const extra = Object.keys(g).filter(k => !['name', 'argv', 'timeoutSeconds'].includes(k));
    if (extra.length || !g.name || !Array.isArray(g.argv) || !g.argv.length) die(`guards.json at ${info.commit}: guard ${g.name} has ${extra.length ? 'unknown keys ' + extra.join(', ') : 'no name or argv'} (every guard is strict)`);
  }
  const absent = REQUIRED_GUARDS.filter(n => !(list.guards || []).some(g => g.name === n));
  if (absent.length) die(`guards.json at ${info.commit} lacks ${absent.join(', ')}`);
  const out = path.resolve(o.out);
  if (fs.existsSync(out)) die(`output exists: ${out}`);
  fs.mkdirSync(path.join(out, 'logs'), {recursive: true});
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'release-guards-'));
  const result = {kind: 'guards', commit: info.commit, tree: info.tree, ranAt: now(),
                  host: {platform: process.platform, arch: process.arch}, guards: []};
  try {
    const exp = path.join(work, 'export'), home = path.join(work, 'home');
    fs.mkdirSync(exp); fs.mkdirSync(home);
    execFileSync('/bin/sh', ['-c', 'git -C "$1" archive "$2" | tar -x -C "$3"', 'sh', repo, info.commit, exp]);
    for (const g of list.guards || []) {
      const log = path.join(out, 'logs', `${g.name}.log`);
      const python = process.env.FIRE_BUILD_PYTHON || path.join(repo, '.venv/bin/python');
      const argv = g.argv.map(a => a.replaceAll('{export}', exp).replaceAll('{repo}', repo).replaceAll('{python}', python));
      const script = argv.find(a => /^(tools|apps|engine|packages)\//.test(a));
      let exit, output;
      if (script && !fs.existsSync(path.join(exp, script))) { exit = 127; output = `${script} is not in ${info.commit}\n`; }
      else {
        const r = spawnSync(argv[0], argv.slice(1), {cwd: exp, encoding: 'utf8', maxBuffer: 64 << 20, timeout: (g.timeoutSeconds || 600) * 1000,
          env: {PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', RELEASE_COMMIT: info.commit}});
        exit = r.error && r.error.code === 'ENOENT' ? 127 : r.status === null ? 124 : r.status; output = (r.stdout || '') + (r.stderr || '') + (r.error ? String(r.error) + '\n' : '');
      }
      fs.writeFileSync(log, `$ ${argv.join(' ')}\n${output}exit ${exit}\n`);
      result.guards.push({name: g.name, argv: g.argv, exit, status: exit === 0 ? 'pass' : 'fail',
                          log: `logs/${g.name}.log`, logSha256: shaFile(log)});
    }
  } finally { fs.rmSync(work, {recursive: true, force: true}); }
  writeJson(path.join(out, 'guards.json'), result);
  for (const g of result.guards) console.log(`${g.status} ${g.name} (exit ${g.exit})`);
  const missing = REQUIRED_GUARDS.filter(n => !result.guards.some(g => g.name === n));
  if (missing.length) die(`guards.json at ${info.commit} lacks ${missing.join(', ')}`);
  if (result.guards.some(g => g.status === 'fail')) process.exit(1);
}

// ---- evidence ---------------------------------------------------------------------------------------------------------
function record(o) {
  need(o, 'evidence', 'commit', 'target', 'check', 'mode', 'status', 'artifact', 'log');
  let info;
  try { info = commitInfo(o.commit); } catch (e) {
    // A native host without the repository: the full commit and its sequence are given.
    if (!/^[0-9a-f]{40}$/.test(o.commit) || !/^\d+$/.test(o.sequence || '')) die(`${o.commit} is not in this repository; give the full commit and --sequence`);
    info = {commit: o.commit, sequence: Number(o.sequence)};
  }
  if (o.sequence !== undefined && Number(o.sequence) !== info.sequence) die(`--sequence ${o.sequence} is not ${info.commit}'s ${info.sequence}`);
  const fixtures = o.fixtures && o.fixtures !== true ? String(o.fixtures).split(',').map(s => s.trim()).filter(Boolean) : [];
  for (const f of fixtures) if (!FIXTURES.includes(f)) die(`unknown fixture ${f} (${FIXTURES.join(', ')})`);
  if (!TARGETS.includes(o.target)) die(`unknown target ${o.target}`);
  if (!CHECKS.includes(o.check)) die(`unknown check ${o.check} (${CHECKS.join(', ')})`);
  if (!MODES.includes(o.mode)) die(`unknown mode ${o.mode} (${MODES.join(', ')})`);
  if (!['pass', 'warn', 'fail'].includes(o.status)) die('status is pass, warn or fail');
  const host = {platform: process.platform, arch: process.arch, release: os.release()};
  if (o.mode === 'native' && (host.platform !== HOSTS[o.target][0] || host.arch !== HOSTS[o.target][1])) {
    die(`native ${o.target} evidence must be recorded on ${HOSTS[o.target].join('/')}, not ${host.platform}/${host.arch}`);
  }
  if (o.check === 'update' && !o.from) die('an update check names the manifest it updated from (--from)');
  const dir = path.resolve(o.evidence), logs = path.join(dir, 'logs');
  fs.mkdirSync(logs, {recursive: true});
  const id = `${o.target}.${o.check}.${o.mode}${o.label ? '.' + String(o.label).replace(/[^A-Za-z0-9_-]/g, '-') : ''}`;
  if (fs.existsSync(path.join(dir, `${id}.json`))) die(`evidence ${id} exists; give another --label`);
  fs.copyFileSync(o.log, path.join(logs, `${id}.log`));
  const entry = {schema: 1, commit: info.commit, sequence: info.sequence, target: o.target, check: o.check, mode: o.mode, status: o.status,
    host, runner: o.runner || 'local', fixtures, artifact: {name: path.basename(o.artifact), sha256: shaFile(o.artifact)},
    log: {path: `logs/${id}.log`, sha256: shaFile(path.join(logs, `${id}.log`))}, recordedAt: now()};
  if (o.from) {
    const bytes = fs.readFileSync(o.from);
    let m = {};
    try { m = JSON.parse(Buffer.from(JSON.parse(bytes).content, 'base64')); } catch { die(`${o.from} is not a signed manifest`); }
    entry.from = {manifestSha256: sha(bytes), sequence: m.sequence, version: m.version};
  }
  if (o.note) entry.note = String(o.note);
  writeJson(path.join(dir, `${id}.json`), entry);
  console.log(`${id}: ${o.status}`);
}

function importNative(o) {
  need(o, 'result', 'dir', 'evidence');
  // Everything is checked before anything is written, so a refused import leaves no rows behind.
  const raw = fs.readFileSync(o.result), r = JSON.parse(raw), dir = fs.realpathSync(path.resolve(o.dir)), ev = path.resolve(o.evidence);
  if (r.schema !== 'fire-native-proof/1') die(`${o.result}: schema ${r.schema} is not fire-native-proof/1`);
  if (!DESKTOP.includes(r.target)) die(`${o.result}: target ${r.target}`);
  const c = r.candidate || {};
  if (!/^[0-9a-f]{40}$/.test(c.sha || '') || !Number.isSafeInteger(c.sequence)) die(`${o.result}: candidate sha or sequence missing`);
  const run = r.run || {}, image = run.image || {};
  if (!/^[1-9]\d{0,19}$/.test(String(run.runId)) || !/^[1-9]\d{0,5}$/.test(String(run.runAttempt))) {
    die(`${o.result}: run id ${JSON.stringify(run.runId)} and attempt ${JSON.stringify(run.runAttempt)} must be positive integers`);
  }
  const host = {platform: {windows: 'win32', linux: 'linux'}[String(image.os).toLowerCase()] || String(image.os),
                arch: String(run.arch || '').toLowerCase(), release: String(image.version || '')};
  const asset = role => (r.assets || []).find(a => a.role === role && a.verified === true);
  const keys = {install: 'install', setup: 'setup', firstChat: 'first-chat', voice: 'voice', update: 'update'};
  const runner = `native-host:${run.repository}/${run.runId}/${run.runAttempt}/${run.job}`;
  const id0 = `${r.target}.hosted.${run.runId}.${run.runAttempt}`;
  // An evidence path is a plain relative path to a regular file inside the artifact folder: no absolute path, no "..",
  // no link (in any component) leading out of it.
  const inside = rel => {
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.includes('\\') || rel.split('/').some(p => p === '..' || p === '.' || p === '')) return null;
    const src = path.join(dir, rel);
    let real;
    try { real = fs.realpathSync(src); } catch { return null; }
    if (real !== src || !real.startsWith(dir + path.sep) || !fs.lstatSync(src).isFile()) return null;
    return src;
  };
  const rows = [], copies = [];
  for (const [k, check] of Object.entries(keys)) {
    const x = (r.checks || {})[k];
    if (!x || x.status === 'not-run') { console.log(`${r.target} ${check}: not run (fails closed at assemble)`); continue; }
    if (!['pass', 'fail', 'warn'].includes(x.status)) die(`${r.target} ${check}: status ${x.status}`);
    const mode = {native: 'native', 'native-fixture': 'native', simulated: 'simulated'}[x.mode];
    if (!mode) die(`${r.target} ${check}: mode ${x.mode}`);
    if (x.mode === 'native-fixture' && !(x.fixtures || []).length) die(`${r.target} ${check}: native-fixture without fixtures`);
    for (const f of x.fixtures || []) if (!FIXTURES.includes(f)) die(`${r.target} ${check}: unknown fixture ${f} (${FIXTURES.join(', ')})`);
    const art = asset(check === 'update' ? 'candidate-payload' : 'candidate-installer');
    if (!art) die(`${r.target} ${check}: no verified ${check === 'update' ? 'candidate-payload' : 'candidate-installer'} asset`);
    const attachments = [];
    for (const e of x.evidence || []) {
      const src = inside(e.path);
      if (!src) die(`${r.target} ${check}: evidence ${JSON.stringify(e.path)} is not a file inside ${dir}`);
      if (shaFile(src) !== e.sha256) die(`${r.target} ${check}: evidence ${e.path} does not match its sha256`);
      const dest = path.join('logs', id0, e.path);
      copies.push([src, dest]);
      attachments.push({path: dest, sha256: e.sha256});
    }
    const row = {schema: 1, commit: c.sha, sequence: c.sequence, target: r.target, check, mode, status: x.status, host, runner,
      fixtures: x.fixtures || [], artifact: {name: art.name, sha256: art.sha256},
      log: {path: `logs/${id0}.result.json`, sha256: sha(raw)}, attachments, exercised: x.exercised || [], outside: r.outsideHosted || [],
      recordedAt: run.finishedAt || now(), source: 'fire-native-proof/1'};
    // Pinned fixture files the run used (e.g. the voice check's silero_vad.onnx), kept with the row.
    const fixtureAssets = (r.assets || []).filter(a => a.role === 'voice-fixture' && a.verified === true).map(a => ({role: a.role, name: a.name, bytes: a.bytes, sha256: a.sha256}));
    if (check === 'voice' && fixtureAssets.length) row.fixtureAssets = fixtureAssets;
    if (check === 'update') {
      const from = asset('old-manifest');
      if (!from) die(`${r.target} update: no verified old-manifest asset (the manifest the update started from)`);
      row.from = {manifestSha256: from.sha256, name: from.name};
    }
    const id = `${r.target}.${check}.${mode}.hosted-${run.runId}-${run.runAttempt}`;
    if (fs.existsSync(path.join(ev, `${id}.json`))) die(`evidence ${id} exists`);
    rows.push([id, row]);
  }
  if (!rows.length) die('no checks in the result');
  if (fs.existsSync(path.join(ev, 'logs', id0))) die(`evidence for run ${run.runId} attempt ${run.runAttempt} exists`);
  fs.mkdirSync(path.join(ev, 'logs', id0), {recursive: true});
  fs.writeFileSync(path.join(ev, 'logs', `${id0}.result.json`), raw);
  for (const [src, dest] of copies) { fs.mkdirSync(path.dirname(path.join(ev, dest)), {recursive: true}); fs.copyFileSync(src, path.join(ev, dest)); }
  for (const [id, row] of rows) {
    writeJson(path.join(ev, `${id}.json`), row);
    console.log(`${id}: ${row.status}${row.fixtures.length ? ` (fixtures ${row.fixtures.join('+')})` : ''}`);
  }
}

// ---- assemble ---------------------------------------------------------------------------------------------------------
function assemble(o) {
  need(o, 'commit', 'tag', 'previous', 'previous-tag', 'public-digests', 'stage', 'installers', 'app', 'guards', 'evidence', 'out');
  const info = commitInfo(o.commit);
  const failures = [], fail = m => failures.push(m);
  const out = path.resolve(o.out);
  if (fs.existsSync(out)) die(`output exists: ${out}`);
  if (!/^v\d+\.\d+\.\d+$/.test(o.tag)) fail(`tag ${o.tag} is not vX.Y.Z`);
  if (!/^v\d+\.\d+\.\d+$/.test(o['previous-tag'])) fail(`previous tag ${o['previous-tag']} is not vX.Y.Z`);
  const previousDir = path.resolve(o.previous), stageDir = path.resolve(o.stage), instDir = path.resolve(o.installers);

  // The tool itself and the keys: the commit's own.
  try { if (sha(gitShow(info.commit, 'tools/release/candidate.cjs')) !== shaFile(__filename)) fail('this candidate.cjs differs from the commit\'s'); }
  catch { fail('tools/release/candidate.cjs is not in the commit'); }
  if (info.macKeys.some(k => !k) || [...info.macKeys].sort().join() !== [...info.desktopKeys].sort().join()) {
    fail('the Mac (Release.xcconfig) and desktop (payload.cjs) payload keys differ or are missing');
  }
  if (!info.releaseRepo) fail('Release.xcconfig lacks the release repository');
  const keys = info.macKeys.filter(Boolean).map(publicKey);
  const z = sevenZip();
  if (!z) fail('no 7zz to read the installers\' seeds (set FIRE_7ZZ; electron-builder caches one)');
  // The FirstPayload inside an installer file must be exactly these files (name -> sha256).
  const seedIs = (label, file, target, expected) => {
    if (!z || !fs.existsSync(file)) return null;
    try {
      const x = installerSeed(z, file, target);
      fs.rmSync(x.work, {recursive: true, force: true});
      const got = JSON.stringify(x.files), want = JSON.stringify(Object.fromEntries(Object.entries(expected).sort()));
      if (got !== want) fail(`${label}: its FirstPayload is ${Object.entries(x.files).map(([n, d]) => `${n} ${d.slice(0, 12)}`).join(', ')}, ` +
                             `not ${Object.entries(expected).map(([n, d]) => `${n} ${String(d).slice(0, 12)}`).join(', ')}`);
      return x.files;
    } catch (e) { fail(`${label}: ${e.message}`); return null; }
  };
  // GitHub's latest link twice: the second is a retry, and every Mac shell accepts exactly two archive URLs.
  const urlsFor = name => Array(2).fill(`https://github.com/${info.releaseRepo}/releases/latest/download/${name}`);

  // Previous release: every asset, matched against the public digests.
  const prevNames = fs.readdirSync(previousDir).filter(n => !n.startsWith('.') && fs.statSync(path.join(previousDir, n)).isFile()).sort();
  const prevSha = Object.fromEntries(prevNames.map(n => [n, shaFile(path.join(previousDir, n))]));
  const publicList = readJson(o['public-digests']);
  if (publicList.tagName !== undefined && publicList.tagName !== o['previous-tag']) fail(`public digests are ${publicList.tagName}'s, not ${o['previous-tag']}'s`);
  if (o['previous-tag'] === o.tag) fail(`the new tag ${o.tag} is the previous release's`);
  const publicSha = Object.fromEntries((Array.isArray(publicList) ? publicList : publicList.assets).map(a => [a.name, String(a.digest || '').replace(/^sha256:/, '')]));
  for (const n of prevNames) if (publicSha[n] !== prevSha[n]) fail(`previous ${n}: local ${prevSha[n].slice(0, 12)} is not the public ${String(publicSha[n] || 'missing').slice(0, 12)}`);
  for (const n of Object.keys(publicSha)) if (!(n in prevSha)) fail(`public asset ${n} is missing from ${previousDir}`);

  // Every sequence published before: the previous release's manifests and any history folders.
  const previous = {};
  const published = [];
  const scan = (dir, label) => {
    for (const n of fs.readdirSync(dir)) {
      if (!/^(fire-)?manifest(-(win-x64|win-arm64|linux-x64|linux-arm64))?\.json$/.test(n)) continue;
      try {
        const m = openManifest(fs.readFileSync(path.join(dir, n)), keys);
        published.push({target: m.target || 'mac-arm64', sequence: m.sequence, version: m.version, from: `${label}/${n}`});
        const t = m.target || 'mac-arm64';
        if (dir === previousDir && (!previous[t] || m.sequence > previous[t].sequence)) {
          previous[t] = {name: n, sequence: m.sequence, version: m.version, manifestSha256: prevSha[n]};
        }
      } catch (e) { fail(`${label}/${n}: ${e.message}`); }
    }
  };
  scan(previousDir, 'previous');
  for (const h of o.history || []) scan(path.resolve(h), path.resolve(h));
  // A target's first release has no earlier one: nothing public carries its name.
  for (const t of TARGETS) if (!previous[t] && (t === 'mac-arm64' || prevNames.some(n => n.includes(t)))) fail(`previous release has no ${manifestName(t)}`);
  const maxPublished = Math.max(0, ...published.map(p => p.sequence));

  // The stage: five signed payloads, one commit, one sequence.
  const targets = {};
  const versions = new Set(), sequences = new Set();
  for (const t of TARGETS) {
    const mf = path.join(stageDir, manifestName(t));
    if (!fs.existsSync(mf)) { fail(`stage lacks ${manifestName(t)} (target ${t})`); continue; }
    let m;
    try { m = openManifest(fs.readFileSync(mf), keys); } catch (e) { fail(`${t}: ${e.message}`); continue; }
    versions.add(m.version); sequences.add(m.sequence);
    const entry = targets[t] = {manifest: {name: manifestName(t), publicName: feedManifestName(t), sha256: shaFile(mf)}, version: m.version, sequence: m.sequence};
    if (m.version !== info.commit) fail(`${t}: payload commit ${m.version} is not ${info.commit}`);
    if (m.sequence !== info.sequence) fail(`${t}: sequence ${m.sequence} is not the commit's ${info.sequence}`);
    if (!(m.sequence > maxPublished)) fail(`${t}: sequence ${m.sequence} is not above every published sequence (${maxPublished})`);
    if (t === 'mac-arm64' ? m.target !== undefined : m.target !== t) fail(`${t}: manifest target is ${m.target}`);
    const name = archiveName(t, m.version);
    if (JSON.stringify(m.archives) !== JSON.stringify(urlsFor(name))) fail(`${t}: archive URLs ${JSON.stringify(m.archives)} are not the release hosts`);
    const expectedMinimum = info.minimumShell;
    if (m.minimumShell !== expectedMinimum) fail(`${t}: minimumShell ${m.minimumShell} is not ${expectedMinimum}`);
    const af = path.join(stageDir, name);
    if (!fs.existsSync(af)) { fail(`${t}: stage lacks ${name}`); continue; }
    for (const p of verifyArchive(m, af, keys)) fail(`${t}: ${p}`);
    entry.archive = {name, sha256: shaFile(af), bytes: fs.statSync(af).size};
    if (name in prevSha) fail(`${t}: ${name} is already a published asset; a release never replaces a historical payload`);
  }
  if (versions.size > 1) fail(`payloads come from different commits: ${[...versions].join(', ')}`);
  if (sequences.size > 1) fail(`payloads carry different sequences: ${[...sequences].join(', ')}`);

  // The number a person sees is the tag's.
  for (const f of releaseNumberFaults(stageDir, o.tag, keys, manifestName)) fail(f);

  // Stage provenance.
  const provFile = path.join(stageDir, 'provenance.json');
  if (!fs.existsSync(provFile)) fail('stage lacks provenance.json (stage.sh writes it)');
  else {
    const prov = readJson(provFile);
    if (prov.commit !== info.commit || prov.tree !== info.tree || prov.sequence !== info.sequence) fail('stage provenance names another commit, tree or sequence');
    // Every release on fire-releases is the alpha edition (engine/fire_engine/editions.json); dev never ships there.
    if (prov.edition !== 'alpha') fail(`stage is the ${prov.edition ?? 'unnamed'} edition; a release is built only from an alpha stage (FIRE_EDITION=alpha stage.sh)`);
    for (const t of TARGETS) {
      const p = (prov.targets || {})[t], e = targets[t];
      if (!p) { fail(`stage provenance lacks ${t}`); continue; }
      if (e && e.archive && (p.archiveSha256 !== e.archive.sha256 || p.manifestSha256 !== e.manifest.sha256)) fail(`${t}: staged files changed after stage.sh`);
    }
  }

  // The Windows and Linux app: a changed one has a new version, whichever public payload commit it is compared with.
  const desktopVersion = desktopApp(info.commit).version;
  const previousCommits = new Set(DESKTOP.filter(t => previous[t]).map(t => previous[t].version));
  for (const c of previousCommits) for (const f of desktopVersionFaults(info.commit, c)) fail(f);

  const replace = {};   // public name -> source file
  // Installers: built from the staged seeds, with the install identity kept.
  const iprovFile = path.join(instDir, 'provenance.json');
  const iprov = fs.existsSync(iprovFile) ? readJson(iprovFile) : (fail('installers lack provenance.json (package-desktop.sh writes it)'), {targets: {}});
  if (iprov.commit && iprov.commit !== info.commit) fail(`installers were packaged from ${iprov.commit}`);
  for (const t of DESKTOP) {
    const spec = INSTALLERS[t], p = (iprov.targets || {})[t], e = targets[t];
    const file = path.join(instDir, spec.built);
    if (!fs.existsSync(file)) { fail(`${t}: no installer at ${spec.built}`); continue; }
    if (!p) { fail(`${t}: installer provenance missing`); continue; }
    const digest = shaFile(file);
    if (p.sha256 !== digest) fail(`${t}: installer changed after packaging`);
    if (e && e.archive && (p.seed.manifestSha256 !== e.manifest.sha256 || p.seed.archiveSha256 !== e.archive.sha256)) {
      fail(`${t}: the installer's FirstPayload is not the staged ${manifestName(t)} and archive`);
    }
    for (const [k, v] of Object.entries(IDENTITY)) if ((p.identity || {})[k] !== v) fail(`${t}: install identity ${k} is ${(p.identity || {})[k]}, not ${v}`);
    for (const [kind, k] of Object.entries(PACKAGES[t] || {})) {
      const built = `${t}/${k.built(desktopVersion)}`, from = path.join(instDir, built), q = (p.packages || {})[kind];
      if (!fs.existsSync(from)) { fail(`${t}: no ${kind} at ${built}`); continue; }
      if (!q || q.file !== built || q.sha256 !== shaFile(from)) fail(`${t}: ${built} is not the ${kind} in the installers' provenance`);
      for (const n of [k.name, k.built(desktopVersion)]) replace[n] = from;
    }
    if (e) e.installer = {built: spec.built, names: spec.names, sha256: digest, bytes: fs.statSync(file).size, seed: e.manifest.sha256};
    if (e && e.archive && seedIs(`${t} installer ${path.basename(file)}`, file, t, {[e.manifest.name]: e.manifest.sha256, [e.archive.name]: e.archive.sha256})) {
      e.installer.seedReadFromInstaller = true;
    }
  }

  // The apps' announcements and packages (announce-app.py's folder): everything in it is published.
  const appDir = path.resolve(o.app);
  const apps = checkApps(appDir, keys, digestIn(appDir), previousDir);
  for (const p of apps.problems) fail(p);
  for (const [t, a] of Object.entries(apps.announced)) if (a.version !== desktopVersion) fail(`${appName(t)} announces ${a.version}, not the commit's ${desktopVersion}`);
  for (const t of DESKTOP) {
    const main = (apps.announced[t] || {files: {}}).files[Object.keys(APP_FILES[t])[0]];
    if (main && targets[t] && targets[t].installer && main.sha256 !== targets[t].installer.sha256) fail(`${t}: the announced ${main.name} is not this release's installer`);
    if (targets[t] && apps.announced[t]) targets[t].app = {announcement: appName(t), sha256: shaFile(path.join(appDir, appName(t))), version: apps.announced[t].version, files: apps.announced[t].files};
  }

  // Mac app frame: kept unless release-frame.sh made a new one (only when the shell changes).
  const previousAppcast = ['fire-appcast.xml', 'appcast.xml'].map(n => path.join(previousDir, n)).find(p => fs.existsSync(p));
  const appcast = previousAppcast ? fs.readFileSync(previousAppcast, 'utf8') : '';
  const publicShell = {version: (appcast.match(/<sparkle:shortVersionString>([^<]+)</) || [])[1], build: (appcast.match(/<sparkle:version>([^<]+)</) || [])[1]};
  let frame = null;
  if (o.frame) {
    const dir = path.resolve(o.frame), v = info.shell.version, b = info.shell.build;
    const dmg = path.join(dir, `Fire-${v}.dmg`), upd = path.join(dir, `updates-${b}`), zip = `Fire-${v}-${b}.zip`;
    if (!(Number(b) > Number(publicShell.build))) fail(`frame build ${b} is not above the public ${publicShell.build}`);
    for (const f of [dmg, path.join(upd, zip), path.join(upd, 'fire-appcast.xml'), path.join(upd, 'manifest.json')]) if (!fs.existsSync(f)) fail(`frame lacks ${f}`);
    if (fs.existsSync(path.join(upd, 'manifest.json')) && targets['mac-arm64'] && shaFile(path.join(upd, 'manifest.json')) !== targets['mac-arm64'].manifest.sha256) {
      fail('the new Mac app\'s FirstPayload is not the staged manifest.json');
    }
    const mac = targets['mac-arm64'];
    if (mac && mac.archive) seedIs(`new Fire-${v}.dmg`, dmg, 'mac-arm64', {[mac.manifest.name]: mac.manifest.sha256, [mac.archive.name]: mac.archive.sha256});
    if (`Fire-${v}.dmg` in prevSha || zip in prevSha) fail(`frame ${v} (${b}) is already published`);
    Object.assign(replace, {'Fire.dmg': dmg, [`Fire-${v}.dmg`]: dmg, [zip]: path.join(upd, zip), 'fire-appcast.xml': path.join(upd, 'fire-appcast.xml')});
    frame = {version: v, build: b, dmgSha256: fs.existsSync(dmg) ? shaFile(dmg) : null};
  } else if (info.shell.version !== publicShell.version || info.shell.build !== publicShell.build) {
    fail(`the commit's Mac shell ${info.shell.version} (${info.shell.build}) is not the public ${publicShell.version} (${publicShell.build}): a shell change needs release-frame.sh (--frame)`);
  }
  if (targets['mac-arm64']) targets['mac-arm64'].installer = frame
    ? {names: ['Fire.dmg', `Fire-${frame.version}.dmg`], sha256: frame.dmgSha256, seed: targets['mac-arm64'].manifest.sha256}
    : {names: ['Fire.dmg'], sha256: prevSha['Fire.dmg'], kept: true};

  // Seeds kept installers start from: a payload-only update must also work from there. A seed is bound to the public
  // installer by reading that installer's own bytes (whose digest matched the public release above): the given folder must
  // hold exactly its FirstPayload. Its manifest and archive signatures are checked like any payload's. The archive may be
  // embedded only (a seed that never was a release asset); if an asset of that name is published, it must be the same bytes.
  const seeds = {};
  for (const s of o.seed || []) {
    const at = String(s).indexOf('='), t = String(s).slice(0, at), dir = at > 0 ? String(s).slice(at + 1) : '';
    if (!TARGETS.includes(t) || !dir) { fail(`--seed ${s} is not TARGET=DIR`); continue; }
    try {
      const bytes = fs.readFileSync(path.join(dir, manifestName(t)));
      const m = openManifest(bytes, keys);
      const name = archiveName(t, m.version);
      for (const p of verifyArchive(m, path.join(dir, name), keys)) fail(`${t} seed: ${p}`);
      const installer = SEED_INSTALLER[t];
      if (!(installer in prevSha)) { fail(`${t} seed: the previous release has no ${installer}`); continue; }
      const read = seedIs(`${t} seed from public ${installer}`, path.join(previousDir, installer), t, {[manifestName(t)]: sha(bytes), [name]: shaFile(path.join(dir, name))});
      if (name in prevSha && prevSha[name] !== m.sha256) fail(`${t} seed archive ${name} differs from the published asset of that name`);
      seeds[t] = {manifestSha256: sha(bytes), sequence: m.sequence, version: m.version, archive: name, archiveSha256: m.sha256,
                  installer: {name: installer, sha256: prevSha[installer]}, readFromInstaller: !!read, embeddedOnly: !(name in prevSha)};
    } catch (e) { fail(`${t} seed: ${e.message}`); }
  }
  if (!frame && !seeds['mac-arm64']) fail('the kept Fire.dmg needs its seed (--seed mac-arm64=<its FirstPayload folder>)');

  // Guards from the clean export.
  const gfile = path.join(path.resolve(o.guards), 'guards.json');
  let guardResult = null;
  if (!fs.existsSync(gfile)) fail('no guards result (candidate.cjs guards)');
  else {
    guardResult = readJson(gfile);
    let declared = [];
    try { declared = JSON.parse(gitShow(info.commit, 'tools/release/guards.json')).guards.map(g => g.name); }
    catch { fail('no tools/release/guards.json in the commit'); }
    if (guardResult.commit !== info.commit) fail(`guards ran on ${guardResult.commit}`);
    for (const n of new Set([...REQUIRED_GUARDS, ...declared])) {
      const g = guardResult.guards.find(x => x.name === n);
      if (!g) fail(`guard ${n} did not run`);
      else if (g.status !== 'pass') fail(`guard ${n} failed (exit ${g.exit})`);
      else if (shaFile(path.join(path.resolve(o.guards), g.log)) !== g.logSha256) fail(`guard ${n} log changed`);
    }
  }

  // Evidence: install, setup, first chat, voice and update, native on each target, nothing warning or failing.
  const evDir = path.resolve(o.evidence);
  const entries = fs.existsSync(evDir) ? fs.readdirSync(evDir).filter(n => n.endsWith('.json')).map(n => ({file: n, ...readJson(path.join(evDir, n))})) : [];
  for (const x of entries) {
    if (!TARGETS.includes(x.target) || !CHECKS.includes(x.check) || !MODES.includes(x.mode) || !x.host || !x.log || !x.artifact) {
      fail(`${x.file}: not an evidence row for a known target, check and mode`);
    }
  }
  for (const t of TARGETS) {
    const e = targets[t];
    if (!e) continue;
    const allowed = new Set([e.archive && e.archive.sha256, e.installer && e.installer.sha256].filter(Boolean));
    e.evidence = {};
    const fromRequired = [previous[t] && previous[t].manifestSha256, seeds[t] && seeds[t].manifestSha256].filter(Boolean);
    for (const c of CHECKS) {
      const mine = entries.filter(x => x.target === t && x.check === c && MODES.includes(x.mode) && x.host && x.log && x.artifact);
      const valid = [];
      for (const x of mine) {
        const where = `${x.file}`;
        if (x.commit !== info.commit || x.sequence !== info.sequence) { fail(`${where}: evidence for ${x.commit} ${x.sequence}, not this candidate`); continue; }
        if (x.status !== 'pass') { fail(`${where}: ${x.status} (a warning is a failure)`); continue; }
        if (!allowed.has(x.artifact && x.artifact.sha256)) { fail(`${where}: tested ${x.artifact && x.artifact.name} ${String(x.artifact && x.artifact.sha256).slice(0, 12)}, not this candidate's ${t} payload or installer`); continue; }
        const log = path.join(evDir, (x.log || {}).path || '-');
        if (!fs.existsSync(log) || shaFile(log) !== x.log.sha256) { fail(`${where}: log missing or changed`); continue; }
        if ((x.attachments || []).some(a => !fs.existsSync(path.join(evDir, a.path)) || shaFile(path.join(evDir, a.path)) !== a.sha256)) {
          fail(`${where}: an attached log or screenshot is missing or changed`); continue;
        }
        if (x.mode === 'native' && (x.host.platform !== HOSTS[t][0] || x.host.arch !== HOSTS[t][1])) { fail(`${where}: native on ${x.host.platform}/${x.host.arch}`); continue; }
        valid.push(x);
      }
      const strict = (o.real || []).includes(`${t}:${c}`);
      const standIn = x => (x.fixtures || []).filter(f => strict ? f !== 'controlled-feed' : DISQUALIFY[c].includes(f));
      const native = valid.filter(x => x.mode === 'native' && !standIn(x).length);
      const describe = x => `${x.file} (${x.mode}${standIn(x).length ? `, stand-in ${standIn(x).join('+')}` : ''}` +
                            `${(x.fixtures || []).length ? `; fixtures ${x.fixtures.join('+')}` : ''}; ${x.host.platform}/${x.host.arch}; ${x.runner})`;
      e.evidence[c] = {native: native.map(describe), supporting: valid.filter(x => !native.includes(x)).map(describe)};
      if (!native.length) fail(`${t} ${c}: no native pass${valid.length ? ` (only ${valid.map(x => x.mode + (standIn(x).length ? ` with stand-in ${standIn(x).join('+')}` : '')).join(', ')})` : ''}`);
      if (c === 'update') {
        for (const f of fromRequired) if (!native.some(x => x.from && x.from.manifestSha256 === f)) {
          fail(`${t} update: no native pass from ${f === (seeds[t] || {}).manifestSha256 ? 'the kept installer\'s seed' : 'the last public payload'} (${f.slice(0, 12)})`);
        }
      }
    }
  }

  // Upload: the previous release, with only the active manifests, the new archives and the installers changed.
  for (const t of TARGETS) {
    const e = targets[t];
    if (!e || !e.archive) continue;
    replace[e.manifest.publicName] = path.join(stageDir, e.manifest.name);
    replace[e.archive.name] = path.join(stageDir, e.archive.name);
    if (e.app) for (const n of [e.app.announcement, ...Object.values(e.app.files).map(f => f.name), ...Object.values(packageNames(t, e.app.version))]) replace[n] = path.join(appDir, n);
    if (t !== 'mac-arm64' && e.installer) for (const n of e.installer.names) replace[n] = path.join(instDir, INSTALLERS[t].built);
  }
  const plan = {schema: 1, tag: o.tag, repo: info.releaseRepo, commit: info.commit, tree: info.tree, sequence: info.sequence,
    previous: {tag: o['previous-tag'], folder: previousDir,
               manifests: Object.fromEntries(TARGETS.filter(t => previous[t]).map(t => [previous[t].name, previous[t].manifestSha256])), sequences: Object.fromEntries(TARGETS.map(t => [t, previous[t] && previous[t].sequence])), maxPublished,
               publicShell, assets: prevNames.length},
    targets, seeds, frame, extractor: z ? extractorInfo(z) : null, guards: guardResult && guardResult.guards.map(g => ({name: g.name, status: g.status, exit: g.exit})),
    assets: [], verdict: 'blocked', failures};
  fs.mkdirSync(path.join(out, 'upload'), {recursive: true});
  const link = (from, to) => { try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to); } };
  const names = [...new Set([...prevNames, ...Object.keys(replace)])].sort();
  for (const n of names) {
    const from = replace[n] || path.join(previousDir, n);
    if (!fs.existsSync(from)) { fail(`no source for ${n}`); continue; }
    link(from, path.join(out, 'upload', n));
    const digest = shaFile(path.join(out, 'upload', n));
    const kind = !(n in prevSha) ? 'added' : replace[n] ? 'replaced' : 'kept';
    if (kind === 'kept' && digest !== prevSha[n]) fail(`kept asset ${n} changed`);
    plan.assets.push({name: n, sha256: digest, bytes: fs.statSync(path.join(out, 'upload', n)).size, kind});
  }
  for (const f of uploadNameFaults(Object.fromEntries(plan.assets.map(a => [a.name, a.sha256])), desktopVersion)) fail(f);
  const extra = plan.assets.filter(a => a.kind === 'replaced' && !Object.keys(replace).includes(a.name));
  if (extra.length) fail(`unplanned replacements: ${extra.map(a => a.name).join(', ')}`);

  fs.writeFileSync(path.join(out, 'SHA256SUMS'), plan.assets.map(a => `${a.sha256}  ${a.name}`).join('\n') + '\n');
  plan.verdict = failures.length ? 'blocked' : 'approved';
  writeJson(path.join(out, 'release.json'), plan);
  if (failures.length) {
    fs.writeFileSync(path.join(out, 'BLOCKED.txt'), failures.join('\n') + '\n');
    console.error(`BLOCKED: ${failures.length} problem(s)\n` + failures.map(f => `  ${f}`).join('\n'));
    process.exit(1);
  }
  const changed = plan.assets.filter(a => a.kind !== 'kept');
  const notes = `Fire ${o.tag}: Mac, Windows and Linux payloads from ${info.commit.slice(0, 8)}, sequence ${info.sequence}. ` +
    `${changed.length} files new or replaced; the other ${plan.assets.length - changed.length} are ${prevNames.length ? 'the previous release\'s, unchanged' : ''}.`;
  fs.writeFileSync(path.join(out, 'notes.txt'), notes + '\n');
  const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const tool = q(path.join(repo, 'tools/release/candidate.cjs'));
  fs.writeFileSync(path.join(out, 'publish.sh'), [
    '#!/bin/bash',
    `# Generated by candidate.cjs assemble for ${info.commit} (sequence ${info.sequence}). Approved: every check passed.`,
    '# Run by hand, by the meta, after reviewing release.json. This is the only step that writes to GitHub.',
    'set -euo pipefail',
    `cd ${q(out)}`,
    `node ${tool} check --plan release.json`,
    `node ${tool} latest --plan release.json   # the public latest is still ${o['previous-tag']} with the assembled manifests`,
    `gh release create ${q(o.tag)} -R ${q(info.releaseRepo)} --latest --title ${q('Fire ' + o.tag)} --notes-file notes.txt upload/* > publish.log 2>&1`,
    `gh release view ${q(o.tag)} -R ${q(info.releaseRepo)} --json assets > served-assets.json`,
    `node ${tool} served --plan release.json --assets-json served-assets.json --wait 900 | tee served.log`,
    ''].join('\n'), {mode: 0o755});
  console.log(`APPROVED ${o.tag}: ${info.commit} sequence ${info.sequence}; ${plan.assets.length} assets, ${changed.length} new or replaced.\n` +
    `Review ${path.join(out, 'release.json')}; the publish command is ${path.join(out, 'publish.sh')}.`);
}

function upload(o) {
  need(o, 'dir', 'commit', 'tag', 'previous-commit');
  const dir = path.resolve(o.dir);
  const commitOf = c => spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${c}^{commit}`], {encoding: 'utf8'}).stdout.trim();
  const commit = commitOf(o.commit);
  if (!commit) die(`--commit ${o.commit} is not a commit in this repository`);
  if (commit === commitOf(o['previous-commit'])) die('--previous-commit is the release\'s own commit; it is the last public release\'s');
  if (!fs.existsSync(dir)) die(`no upload folder ${dir}`);
  const digests = Object.fromEntries(fs.readdirSync(dir).filter(n => fs.statSync(path.join(dir, n)).isFile()).map(n => [n, shaFile(path.join(dir, n))]));
  const faults = [...uploadNameFaults(digests, desktopApp(commit).version), ...desktopVersionFaults(commit, o['previous-commit']), ...appFaults(o).problems];
  if (faults.length) { for (const f of faults) console.error(`FAIL: ${f}`); process.exit(1); }
  console.log(`upload has every public name, and the Windows and Linux app's version is right: ${Object.keys(digests).length} files`);
}

function latest(o) {
  need(o, 'plan');
  const plan = readJson(path.resolve(o.plan));
  const text = o['release-json'] ? fs.readFileSync(o['release-json'], 'utf8')
    : execFileSync('gh', ['release', 'view', '-R', plan.repo, '--json', 'tagName,assets'], {encoding: 'utf8'});
  const rel = JSON.parse(text);
  const listed = Object.fromEntries((rel.assets || []).map(a => [a.name, String(a.digest || '').replace(/^sha256:/, '')]));
  const problems = [];
  if (rel.tagName !== plan.previous.tag) problems.push(`the public latest is ${rel.tagName}, not ${plan.previous.tag} (assembled from); reassemble on it`);
  for (const [name, digest] of Object.entries(plan.previous.manifests || {})) {
    if (listed[name] !== digest) problems.push(`latest ${name} is ${String(listed[name] || 'missing').slice(0, 12)}, assembled from ${digest.slice(0, 12)}`);
  }
  const before = Object.keys(plan.previous.manifests || {}).length;
  if (!before || before !== Object.values(plan.previous.sequences || {}).filter(Boolean).length) problems.push('the plan does not record the previous manifests');
  if (problems.length) die(problems.join('; '));
  console.log(`public latest is still ${rel.tagName} with the ${before} assembled manifests`);
}

function check(o) {
  need(o, 'plan');
  const planFile = path.resolve(o.plan), plan = readJson(planFile), dir = path.join(path.dirname(planFile), 'upload');
  const problems = [];
  if (plan.verdict !== 'approved') problems.push(`plan verdict is ${plan.verdict}`);
  const present = fs.readdirSync(dir).filter(n => !n.startsWith('.')).sort();
  if (present.join('\n') !== plan.assets.map(a => a.name).sort().join('\n')) problems.push('upload folder names differ from the plan');
  for (const a of plan.assets) if (fs.existsSync(path.join(dir, a.name)) && shaFile(path.join(dir, a.name)) !== a.sha256) problems.push(`${a.name} changed since assembly`);
  if (problems.length) die(problems.join('; '));
  console.log(`upload matches the plan: ${plan.assets.length} assets`);
}

// ---- served (read only) -----------------------------------------------------------------------------------------------
async function served(o) {
  need(o, 'plan');
  const plan = readJson(path.resolve(o.plan));
  const gh = `https://github.com/${plan.repo}/releases`;
  const map = u => {
    if (o.base && u.startsWith(gh)) return String(o.base).replace(/\/$/, '') + u.slice(gh.length);
    return u;
  };
  const deadline = Date.now() + Number(o.wait || 0) * 1000;
  const problems = [], lines = [];
  const fetchSha = async url => {
    const r = await fetch(map(url), {redirect: 'follow'});
    if (!r.ok) throw Error(`HTTP ${r.status}`);
    return sha(Buffer.from(await r.arrayBuffer()));
  };
  const expect = async (label, url, digest, retry) => {
    for (;;) {
      let got;
      try { got = await fetchSha(url); } catch (e) { got = e.message; }
      if (got === digest) { lines.push(`ok ${label} ${url}`); return; }
      if (!retry || Date.now() > deadline) { problems.push(`${label} ${url}: ${got === digest ? '' : got.length === 64 ? `served ${got.slice(0, 12)}, signed ${digest.slice(0, 12)}` : got}`); return; }
      await new Promise(r => setTimeout(r, 15000));
    }
  };
  if (o['assets-json']) {
    const listed = readJson(o['assets-json']);
    const served = Object.fromEntries((listed.assets || listed).map(a => [a.name, String(a.digest || '').replace(/^sha256:/, '')]));
    for (const a of plan.assets) if (served[a.name] !== a.sha256) problems.push(`release asset ${a.name}: listed ${String(served[a.name] || 'missing').slice(0, 12)}, planned ${a.sha256.slice(0, 12)}`);
    for (const n of Object.keys(served)) if (!plan.assets.some(a => a.name === n)) problems.push(`release has an unplanned asset ${n}`);
    lines.push(`listed asset digests compared: ${plan.assets.length}`);
  }
  for (const t of TARGETS) {
    const e = plan.targets[t];
    await expect(`${t} manifest (tag)`, `${gh}/download/${plan.tag}/${e.manifest.publicName}`, e.manifest.sha256, false);
    await expect(`${t} manifest (latest)`, `${gh}/latest/download/${e.manifest.publicName}`, e.manifest.sha256, true);
    await expect(`${t} archive (tag)`, `${gh}/download/${plan.tag}/${e.archive.name}`, e.archive.sha256, false);
    await expect(`${t} archive (latest)`, `${gh}/latest/download/${e.archive.name}`, e.archive.sha256, true);
    // Installed apps read these through the latest alias only.
    if (e.app) for (const [n, digest] of [[e.app.announcement, e.app.sha256], ...Object.values(e.app.files).map(f => [f.name, f.sha256])]) {
      await expect(`${t} app (latest)`, `${gh}/latest/download/${n}`, digest, true);
    }
  }
  for (const t of TARGETS) {
    const legacy = plan.assets.find(a => a.name === manifestName(t) && a.kind === 'kept');
    if (legacy) await expect(`${t} legacy manifest (latest)`, `${gh}/latest/download/${legacy.name}`, legacy.sha256, true);
  }
  console.log(lines.join('\n'));
  if (problems.length) die(`served release differs from the plan:\n  ${problems.join('\n  ')}`);
  console.log(`served ${plan.tag} matches the signed plan on GitHub (tag and latest)`);
}

if (require.main === module) {
  const o = args(process.argv.slice(2));
  const commands = {guards, seed, record, 'import-native': importNative, assemble, upload, app: appCheck, check, latest, served};
  if (!commands[o._[0]]) { console.error('usage: candidate.cjs guards|seed|record|import-native|assemble|upload|app|check|latest|served [options] (see the header)'); process.exit(2); }
  Promise.resolve(commands[o._[0]](o)).catch(e => die(e.stack || e.message));
} else {
  module.exports = {commitInfo, openManifest, publicKey, verifyArchive, sevenZip, installerSeed, TARGETS, CHECKS, HOSTS, manifestName, archiveName,
    desktopApp, NOT_THE_APP, DESKTOP_APP, PACKAGES, SITE_NAMES};
}
