// The app's own update on Windows and Linux (apps/desktop/app-update.cjs), without installing anything: what is
// accepted as a newer app, the download, the AppImage's one-rename switch with stand-in apps, and what a failed one
// leaves. Real installs on real systems: tools/native-proof/app-update (made-up releases on test keys).
import assert from 'node:assert/strict';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = path.join(here, '..');
const require = createRequire(import.meta.url);
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-app-update-')));
after(() => fs.rmSync(work, {recursive: true, force: true}));

// The shipped code with a key this test holds.
const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
const stranger = crypto.generateKeyPairSync('ed25519').privateKey;
const raw = publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64');
fs.mkdirSync(path.join(work, 'code'));
fs.mkdirSync(path.join(work, 'node_modules'));
fs.symlinkSync(path.dirname(require.resolve('tar/package.json')), path.join(work, 'node_modules/tar'));
fs.copyFileSync(path.join(shell, 'said.cjs'), path.join(work, 'code/said.cjs'));
fs.writeFileSync(path.join(work, 'code/payload.cjs'), fs.readFileSync(path.join(shell, 'payload.cjs'), 'utf8').replace(/'BzHR[^']+'/, `'${raw}'`));
fs.copyFileSync(path.join(shell, 'app-update.cjs'), path.join(work, 'code/app-update.cjs'));
const {AppUpdate, finish, Door, knock, readAnnouncement, installedAs, outsideAppImage, newer, GUID, LINE} = require(path.join(work, 'code/app-update.cjs'));
const {readManifest} = require(path.join(work, 'code/payload.cjs'));

const sha = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
function sealed(content: object, key = privateKey) {
  const bytes = Buffer.from(JSON.stringify(content));
  return JSON.stringify({content: bytes.toString('base64'), signature: crypto.sign(null, bytes, key).toString('base64')});
}
const file = (bytes: Buffer, name = 'Fire.AppImage') => ({name, bytes: bytes.length, sha256: sha(bytes)});
const announce = (version: string, bytes: Buffer, more = {}) => ({kind: 'app', target: 'linux-x64', version, files: {appimage: file(bytes)}, ...more});
// A stand-in app: it answers --update-check with its version, and opened otherwise says it is up.
const app = (version: string, check = `echo "Fire ${version}"`) => Buffer.from(`#!/bin/sh\n[ "$1" = --update-check ] && { ${check}; exit; }\n${'#'.repeat(4000)}\n`);

// A feed whose answers a test sets: `cut` ends a download after that many bytes.
const served = {announcement: '', bytes: Buffer.alloc(0), cut: 0, asked: [] as string[]};
const server = http.createServer((req, res) => {
  served.asked.push(`${req.url} ${req.headers.range ?? ''}`.trim());
  if (req.url!.endsWith('.json')) return void (served.announcement ? res.end(served.announcement) : res.writeHead(404).end());
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
  const rest = served.bytes.subarray(from);
  res.writeHead(from ? 206 : 200, {'Content-Length': rest.length});
  if (served.cut) { res.write(rest.subarray(0, served.cut)); setTimeout(() => res.destroy(), 50); } else res.end(rest);
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
after(() => { server.closeAllConnections(); server.close(); });
const feeds = [`http://127.0.0.1:${(server.address() as {port: number}).port}/`];

let count = 0;
async function installed(version = '0.2.9') {
  const home = path.join(work, `home ${++count}`), folder = path.join(home, 'My Apps');
  fs.mkdirSync(folder, {recursive: true});
  const own = path.join(folder, 'Fire (1).AppImage');
  fs.writeFileSync(own, app(version));
  fs.chmodSync(own, 0o750);
  const logs: string[] = [];
  const update = new AppUpdate({data: path.join(home, 'data'), target: 'linux-x64', version, resources: '/r', program: '/mnt/fire-desktop',
    env: {PATH: process.env.PATH}, args: [], platform: 'linux', feeds, log: (line: string) => logs.push(line)});
  await update.start();
  // Linux answers these from /proc; everything after them is the shipped code.
  update.format = 'appimage';
  update.ownFile = async () => fs.existsSync(own) ? own : null;
  update.cover = async () => {};
  const reopened: unknown[][] = [];
  update.reopen = async (...args: unknown[]) => { reopened.push(args); };
  return {update, own, folder, logs, reopened, files: () => fs.readdirSync(update.dir).sort()};
}

test('only an announcement signed with Fire\'s key, for this system, is read; a payload\'s manifest is not one', () => {
  const good = announce('0.3.0', app('0.3.0'));
  assert.equal(readAnnouncement(sealed(good), 'linux-x64').version, '0.3.0');
  assert.throws(() => readAnnouncement(sealed(good, stranger), 'linux-x64'), /signature/);
  assert.throws(() => readAnnouncement(sealed(good), 'linux-arm64'), /Invalid/);
  const turned = JSON.parse(sealed(good));
  turned.content = Buffer.from(JSON.stringify({...good, version: '9.9.9'})).toString('base64');
  assert.throws(() => readAnnouncement(JSON.stringify(turned), 'linux-x64'), /signature/);
  const manifest = {target: 'linux-x64', version: 'a'.repeat(40), sequence: 9, minimumShell: '0.2.0', bytes: 1, sha256: 'b'.repeat(64), archives: ['https://x/y']};
  assert.equal(readManifest(sealed(manifest), 'linux-x64').sequence, 9);
  assert.throws(() => readAnnouncement(sealed(manifest), 'linux-x64'), /Invalid/);
  assert.throws(() => readManifest(sealed(good), 'linux-x64'), /Invalid/, 'and the other way round');
  for (const bad of [{kind: 'x'}, {version: '1'}, {version: '1.0-beta'}, {files: {}}, {files: {snap: file(app('1'))}},
    {files: {appimage: {...file(app('1')), name: '../Fire'}}}, {files: {appimage: {...file(app('1')), bytes: 2 ** 31}}},
    {files: {appimage: {...file(app('1')), sha256: 'zz'}}}])
    assert.throws(() => readAnnouncement(sealed({...good, ...bad}), 'linux-x64'), /Invalid/, JSON.stringify(bad));
  assert.ok(newer('0.2.10', '0.2.9') && !newer('0.2.9', '0.2.9') && !newer('0.2.8', '0.2.9') && !newer('0.2.9.0', '0.2.9'));
});

test('a newer app downloads, waits, and replaces its own file by one rename', async () => {
  const {update, own, folder, reopened, logs} = await installed();
  served.bytes = app('0.3.0'); served.announcement = sealed(announce('0.3.0', served.bytes));
  assert.equal(await update.look(), true);
  assert.equal(update.offer.version, '0.3.0');
  assert.equal(await update.look(), false, 'nothing new to say');
  assert.deepEqual(fs.readFileSync(own), app('0.2.9'), 'nothing happens without the press');
  const before = fs.statSync(own).ino;
  await update.install().catch((error: Error) => assert.fail([error.message, ...logs].join('\n')));
  assert.deepEqual(fs.readFileSync(own), app('0.3.0'), 'same name, same folder');
  assert.equal(fs.statSync(own).mode & 0o777, 0o750);
  assert.deepEqual(fs.readdirSync(folder), ['Fire (1).AppImage'], 'nothing beside it');
  assert.equal(fs.statSync(update.previous).ino, before, 'the old one is kept until the new one has opened');
  assert.deepEqual(reopened, [[own, {PATH: process.env.PATH}, update.previous]]);
  // The new app's launch: its window is up, so the update is done and its leftovers go.
  const next = new AppUpdate({data: path.dirname(update.dir), target: 'linux-x64', version: '0.3.0', env: {}, program: '/x', platform: 'linux', feeds});
  await next.start();
  assert.equal(await next.opened(), null);
  assert.ok(fs.existsSync(next.marker));
  assert.equal(await next.look(), false);
  next.ownFile = update.ownFile;
  // A copy cut off by a power cut goes; the person's own files beside it stay.
  for (const name of ['.Fire (1).AppImage.0c9de918', '.Fire (1).AppImage.mine', 'Fire (2).AppImage']) fs.writeFileSync(path.join(folder, name), 'x');
  await next.tidy();
  assert.deepEqual(fs.readdirSync(folder).sort(), ['.Fire (1).AppImage.mine', 'Fire (1).AppImage', 'Fire (2).AppImage']);
  assert.deepEqual(fs.readdirSync(next.dir), ['state.json']);
});

test('an older or the same version is never offered, nor a file that isn\'t the announced one', async () => {
  const {update, files} = await installed();
  for (const version of ['0.2.8', '0.2.9']) {
    served.bytes = app(version); served.announcement = sealed(announce(version, served.bytes));
    assert.equal(await update.look(), false, version);
  }
  served.bytes = app('0.3.0');
  served.announcement = sealed(announce('0.3.0', served.bytes), stranger);
  assert.equal(await update.look(), false, 'another key');
  served.announcement = sealed(announce('0.3.0', served.bytes));
  served.bytes = Buffer.from(served.bytes); served.bytes[served.bytes.length - 2] ^= 1;
  assert.equal(await update.look(), false, 'another file');
  const asked = served.asked.length;
  assert.equal(await update.look(), false);
  assert.equal(served.asked.length, asked + 1, 'only the announcement: the wrong file is not downloaded again right away');
  assert.equal(update.offer, null);
  assert.deepEqual(files(), [], 'and none of it is kept');
});

test('a cut download goes on where it stopped, also after a restart; offline, a finished one is still offered', async () => {
  const {update} = await installed();
  served.bytes = app('0.3.0'); served.announcement = sealed(announce('0.3.0', served.bytes));
  served.cut = 1000;
  assert.equal(await update.look(), false);
  await update.tidy();
  const again = new AppUpdate({data: path.dirname(update.dir), target: 'linux-x64', version: '0.2.9', env: {}, program: '/x', platform: 'linux', feeds});
  await again.start(); again.format = 'appimage'; again.ownFile = update.ownFile;
  served.cut = 0; served.asked = [];
  assert.equal(await again.look(), true);
  assert.deepEqual(served.asked, ['/fire-app-linux-x64.json', '/Fire.AppImage bytes=1000-']);
  served.announcement = '';
  const offline = new AppUpdate({data: path.dirname(update.dir), target: 'linux-x64', version: '0.2.9', env: {}, program: '/x', platform: 'linux', feeds});
  await offline.start(); offline.format = 'appimage'; offline.ownFile = update.ownFile;
  assert.equal(await offline.look(), true);
  assert.equal(offline.offer.version, '0.3.0');
});

test('a press that can\'t go through leaves the old app, says why, and twice for the same version offers the download', async () => {
  const {update, own, folder, reopened, logs} = await installed();
  served.bytes = app('0.3.0', 'exit 1'); served.announcement = sealed(announce('0.3.0', served.bytes));
  await update.look();
  for (const _ of [1, 2]) await assert.rejects(update.install(), {message: LINE.stopped});
  assert.match(logs.join('\n'), /didn't answer: 1/, 'the log has the reason');
  await assert.rejects(update.install(), {message: LINE.repeated});
  assert.equal(await update.look(), true);
  assert.equal(update.offer.manual, LINE.repeated);
  // Another version answers than the announced one.
  served.bytes = app('0.3.0'); served.announcement = sealed(announce('0.3.1', served.bytes));
  await update.look();
  await assert.rejects(update.install(), {message: LINE.stopped});
  // The waiting file changed on disk.
  served.bytes = app('0.3.2'); served.announcement = sealed(announce('0.3.2', served.bytes));
  await update.look();
  fs.appendFileSync(update.offer.path, 'x');
  await assert.rejects(update.install(), {message: LINE.damaged});
  assert.equal(await update.look(), true, 'and it is fetched again');
  fs.chmodSync(folder, 0o500);
  try { await assert.rejects(update.install(), {message: LINE.folder}); } finally { fs.chmodSync(folder, 0o700); }
  assert.deepEqual(fs.readFileSync(own), app('0.2.9'));
  assert.deepEqual(fs.readdirSync(folder), ['Fire (1).AppImage']);
  assert.deepEqual(reopened, []);
  fs.rmSync(own);
  await assert.rejects(update.install(), {message: LINE.moved});
});

test('a password window the user closed is told apart from a refused password and from a system that can\'t ask', async () => {
  const {update, logs} = await installed();
  const bin = path.join(work, 'polkit'), path_ = process.env.PATH;
  fs.mkdirSync(bin);
  const answers = (code: number, said: string) => fs.writeFileSync(path.join(bin, 'pkexec'), `#!/bin/sh\necho 'Error executing command as another user: ${said}' >&2\nexit ${code}\n`, {mode: 0o755});
  const press = () => update.installPackage({version: '0.3.0', file: {sha256: 'a'}, path: '/x'}).then(() => null, (error: Error & {closed?: true}) => [error.message, !!error.closed]);
  process.env.PATH = `${bin}:${path_}`;
  try {
    answers(126, 'Request dismissed'); assert.deepEqual(await press(), [LINE.closed, true]);
    const pkcheck = (code: number) => fs.writeFileSync(path.join(bin, 'pkcheck'), `#!/bin/sh\n[ "$2" = com.elementarycomplexity.fire.update ] || exit 9\nexit ${code}\n`, {mode: 0o755});
    answers(127, 'Not authorized');
    pkcheck(2); assert.deepEqual(await press(), [LINE.closed, true], 'KDE says this when its window is closed');
    pkcheck(1); assert.deepEqual(await press(), [LINE.refused, false], 'this user may not');
    answers(127, 'No authentication agent found.'); assert.deepEqual(await press(), [LINE.noPassword, false]);
  } finally { process.env.PATH = path_; }
  assert.deepEqual(update.state.failures ?? {}, {}, 'none of them counts against the version');
  assert.equal(logs.at(-1), 'App update: pkexec ended with 127: Error executing command as another user: No authentication agent found.');
});

test('a package that went in opens only once the new app answers here; otherwise the open one stays and the press opens the download', async () => {
  const {update, reopened} = await installed();
  const bin = path.join(work, 'packaged app'), path_ = process.env.PATH, asked = path.join(bin, 'asked');
  fs.mkdirSync(bin);
  // As update-package.sh does: the word, then the wait for the new app's window or for the word that none will come.
  fs.writeFileSync(path.join(bin, 'pkexec'), `#!/bin/sh
echo "$@" > '${asked}'; echo installed; exec >&2
i=0; while [ ! -e "$6" ] && [ ! -e "$6.closed" ] && [ $i -lt 100 ]; do i=$((i + 1)); sleep 0.1; done
[ -e "$6.closed" ] && { sleep 0.5; echo back >> '${asked}'; exit 1; }; exit 0\n`, {mode: 0o755});
  update.program = path.join(bin, 'fire-desktop'); update.format = 'deb';
  const press = () => update.installPackage({version: '0.3.0', file: {sha256: 'a'}, path: '/x.deb'});
  process.env.PATH = `${bin}:${path_}`;
  try {
    fs.writeFileSync(update.program, app('0.2.9'), {mode: 0o755});
    await assert.rejects(press(), {message: LINE.stopped});
    assert.deepEqual([reopened, update.state.updating], [[], null]);
    assert.match(fs.readFileSync(asked, 'utf8'), /back$/m, 'the old package is back before Fire says it is as it was');
    for (const left of [update.marker, update.marker + '.closed']) fs.rmSync(left);
    fs.writeFileSync(update.program, app('0.3.0'), {mode: 0o755});
    await press();
    assert.equal(reopened.length, 1);
    assert.equal(fs.readFileSync(asked, 'utf8').trim(), `/r/update-package.sh deb /x.deb a 0.3.0 ${update.marker}`, 'the system\'s window is asked for this one file');
    assert.ok(Number(reopened[0][2]) > 1, 'whoever opens the new app knows the helper that waits');
    fs.writeFileSync(update.marker, '');
  } finally { process.env.PATH = path_; }
});

test('with the internet off: nothing is offered and nothing written; what is already downloaded installs all the same', async () => {
  const dead = ['http://127.0.0.1:9/'];
  const {update, own, folder, reopened, files} = await installed();
  update.feeds = dead;
  assert.equal(await update.look(), false);
  assert.deepEqual([update.offer, files(), fs.readdirSync(folder)], [null, [], ['Fire (1).AppImage']]);
  update.feeds = feeds;
  served.bytes = app('0.3.0'); served.announcement = sealed(announce('0.3.0', served.bytes));
  assert.equal(await update.look(), true);
  update.feeds = dead;
  await update.install();
  assert.deepEqual(fs.readFileSync(own), app('0.3.0'));
  assert.equal(reopened.length, 1);
});

test('without the press nothing outside Fire\'s own folder changes: not while it waits, not at the next start', async () => {
  const {update, own, folder} = await installed();
  const before = [fs.statSync(own).mtimeMs, fs.statSync(own).ino, fs.readdirSync(folder)];
  served.bytes = app('0.3.0'); served.announcement = sealed(announce('0.3.0', served.bytes));
  await update.look(); await update.tidy();
  const next = new AppUpdate({data: path.dirname(update.dir), target: 'linux-x64', version: '0.2.9', env: {}, program: '/x', platform: 'linux', feeds});
  await next.start(); next.format = 'appimage'; next.ownFile = update.ownFile;
  await next.look(); await next.opened(); await next.tidy();
  assert.equal(next.offer.version, '0.3.0', 'it still waits for the press');
  assert.deepEqual([fs.statSync(own).mtimeMs, fs.statSync(own).ino, fs.readdirSync(folder)], before);
  const main = fs.readFileSync(path.join(shell, 'main.cjs'), 'utf8');
  assert.equal(main.match(/appUpdate\.install\(/g)?.length, 1, 'one place installs, and it is the link\'s press');
});

test('the old app opening after an update means it didn\'t go through: counted and told', async () => {
  const {update, logs} = await installed();
  await update.save({updating: {from: '0.2.9', to: '0.3.0'}});
  assert.equal(await update.opened(), LINE.stopped);
  assert.deepEqual(update.state.failures, {'0.3.0': 1});
  assert.equal(await update.opened(), null, 'told once');
  assert.ok(fs.existsSync(update.marker), 'a Fire is up: the updating window can go');
  await fs.promises.writeFile(update.packageLog, '(Reading database ... 5%\r(Reading database ... done.\ndpkg: error processing');
  await update.save({updating: {from: '0.2.9', to: '0.3.0'}});
  await update.opened();
  assert.match(String(logs), /App update: 0\.3\.0 went in, but did not open, so 0\.2\.9 was put back\.,App update: the package manager said: \(Reading database \.\.\. done\.\ndpkg: error processing/, 'why, then the short end');
  // The helper's own line is Fire's, wherever it stands in that log; without another's there is nothing the package manager said.
  const own = 'App update: The new Fire showed no window: the old one goes back in.', why = 'App update: 0.3.0 went in, but did not open, so 0.2.9 was put back.';
  for (const [text, lines] of [[`${own}\n`, [why, own]], [`Unpacking\n${own}\ndpkg: warning\n`, [why, own, 'App update: the package manager said: Unpacking\ndpkg: warning']]] as [string, string[]][]) {
    logs.length = 0;
    await fs.promises.writeFile(update.packageLog, text);
    await update.save({updating: {from: '0.2.9', to: '0.3.0'}});
    await update.opened();
    assert.deepEqual(logs, lines);
  }
});

test('the log keeps only the end of what another program said, where the reason is, and so does Copy', () => {
  const {ending, details} = require(path.join(shell, 'said.cjs'));
  // What rpm 6.1 says about the walk's broken file: six lines, 4,000 times over, then dnf's reason.
  const noise = ['This', 'is', 'not', 'an', 'app.', 'Fire-arm64.rpm'].map(word => `error: open of ${word} failed: No such file or directory\n`).join('').repeat(4000);
  const reason = 'Failed to load RPM "/opt/x.rpm": not a rpm';
  const kept = ending(noise + reason + '\n');
  assert.deepEqual([kept.split('\n').length, kept.split('\n').at(-1)], [7, reason], 'each line once, the reason last');
  assert.equal(ending('10%\r20%\rdone\r\nE: broken\n'), 'done\nE: broken', 'a counting line is what it ended on, Windows line ends too');
  assert.ok(ending(('x'.repeat(900) + '\n').repeat(3) + 'y'.repeat(5000)).length <= 2000);
  assert.equal(ending(undefined), '');
  const copied = details('', `App update: pkexec ended with 1: ${kept}`, 'Fire 0.2.0', '/home/zoe');
  assert.ok(copied.length < 1000 && copied.includes(reason));
});

test('how Fire was installed: another AppImage\'s variables don\'t count, and an unknown copy is left alone', async () => {
  const env = {APPIMAGE: '/home/u/Fire.AppImage', APPDIR: '/tmp/.mount_Fire'};
  assert.equal(await installedAs('/tmp/.mount_Fire/fire-desktop', env, 'linux'), 'appimage');
  assert.equal(await installedAs('/tmp/.mount_FireX/fire-desktop', env, 'linux'), null);
  assert.equal(await installedAs(path.join(work, 'Fire.exe'), {}, 'win32'), null);
  fs.writeFileSync(path.join(work, 'Uninstall Fire.exe'), '');
  assert.equal(await installedAs(path.join(work, 'Fire.exe'), {}, 'win32'), 'nsis');
  assert.deepEqual(outsideAppImage({...env, OWD: '/', ARGV0: 'x', HOME: '/h', PATH: '/tmp/.mount_Fire:/tmp/.mount_Fire/usr/sbin:/usr/bin',
    LD_LIBRARY_PATH: '/tmp/.mount_Fire/usr/lib'}), {HOME: '/h', PATH: '/usr/bin'});
});

test('Windows\' registry id is the one electron-builder gives this app, and the packages carry both scripts', () => {
  const ns = Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex');
  const hash = crypto.createHash('sha1').update(ns).update(require('../desktop-integration.cjs').APP_ID).digest().subarray(0, 16);
  hash[6] = hash[6] & 0x0f | 0x50; hash[8] = hash[8] & 0x3f | 0x80;
  assert.equal(GUID, hash.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'));
  const builder = fs.readFileSync(path.join(shell, 'builder.cjs'), 'utf8');
  assert.match(builder, /'app-update\.cjs'/);
  for (const name of ['update-package.sh', 'reopen.sh']) {
    assert.ok(builder.includes(`'${name}'`), name);
    assert.ok(fs.statSync(path.join(shell, 'packaging/linux', name)).mode & 0o100, name);
  }
  // Every version answers the question an update asks a new app, before it does anything else.
  const main = fs.readFileSync(path.join(shell, 'main.cjs'), 'utf8');
  assert.ok(main.indexOf("'--update-check'") > 0 && main.indexOf("'--update-check'") < main.indexOf('appendSwitch'));
});

const STANDS = 'touch ../standing';  // the installing copy's window is up
// The Windows guard's own code, with a stand-in registry (`reg`), installer and app: what it does at every ending.
async function windows(installer: string, opens = true, guard = STANDS, limit?: number) {
  const root = path.join(work, `windows ${++count}`), folder = path.join(root, 'Programs/fire-desktop'), bin = path.join(root, 'bin');
  const registry = path.join(root, 'registry'), once = path.join(root, 'runonce');
  fs.mkdirSync(folder, {recursive: true}); fs.mkdirSync(bin);
  const exe = (version: string, up: boolean) => `#!/bin/sh\n[ "$1" = --update-check ] && { echo "Fire ${version}"; exit; }\n[ "$1" = --finish-update ] && { ${guard}; exit; }\necho ${version} >> '${root}/launched'\n${up ? `touch '${root}/data/app-update/opened'; sleep 1` : 'exit 1'}\n`;
  fs.writeFileSync(path.join(folder, 'Fire.exe'), exe('0.2.9', true), {mode: 0o755});
  fs.writeFileSync(path.join(folder, 'old.dll'), 'old');
  fs.writeFileSync(registry, '0.2.9');
  fs.writeFileSync(path.join(root, 'new.exe'), exe('0.3.0', opens), {mode: 0o755});
  fs.writeFileSync(path.join(bin, 'reg'), `#!/bin/sh
case "$1$2" in
query*RunOnce) [ -e '${once}' ]; exit ;;
esac
case "$1" in
query) [ -s '${registry}' ] && echo "    DisplayVersion    REG_SZ    $(cat '${registry}')" ;;
add) echo "$6" > '${once}' ;; delete) rm -f '${once}' ;; export) cp '${registry}' "$3" ;; import) cp "$2" '${registry}' ;;
esac\n`, {mode: 0o755});
  // Which Fires run from the program's file: none, unless a test says so.
  fs.writeFileSync(path.join(bin, 'powershell'), `#!/bin/sh\necho "$FIRE_PROGRAM" >> '${root}/ended'; [ ! -e '${root}/open' ] || { rm '${root}/open'; echo 4242; }\n`, {mode: 0o755});
  const path_ = process.env.PATH, logs: string[] = [];
  process.env.PATH = `${bin}:${path_}`;
  // 'not an app': the system refuses to start it.
  const bytes = installer === 'not an app' ? crypto.randomBytes(4000) : Buffer.from('#!/bin/sh\n' + installer.replaceAll('FOLDER', `'${folder}'`).replaceAll('NEW', `'${root}/new.exe'`).replaceAll('REGISTRY', `'${registry}'`) + '\n');
  served.bytes = bytes; served.announcement = sealed({kind: 'app', target: 'win-x64', version: '0.3.0', files: {nsis: file(bytes, 'Fire-Setup-x64.exe')}});
  const update = new AppUpdate({data: path.join(root, 'data'), target: 'win-x64', version: '0.2.9', resources: '/r', program: path.join(folder, 'Fire.exe'),
    env: {}, args: [], platform: 'win32', feeds, log: (line: string) => logs.push(line)});
  await update.start();
  update.format = 'nsis';
  assert.equal(await update.look(), true);
  fs.chmodSync(update.offer.path, 0o755);
  const read = (at: string) => fs.existsSync(at) ? fs.readFileSync(at, 'utf8').trim() : null;
  if (limit) update.limit = limit;
  const from = Date.now(), refused = await update.install().then(() => null, (error: Error) => error);
  if (refused) {
    process.env.PATH = path_;
    return {update, logs, refused, took: Date.now() - from, once: read(once)} as never;
  }
  assert.match(fs.readFileSync(once, 'utf8'), /FireUpdate\.exe" --finish-update --signed-in/, 'a power cut from here on is finished at the next sign-in');
  // The app has closed: a process id nothing holds.
  const state = path.join(update.dir, 'state.json'), now = JSON.parse(fs.readFileSync(state, 'utf8'));
  now.updating.pid = spawnSync('true').pid;
  fs.writeFileSync(state, JSON.stringify(now));
  return {update, logs, took: Date.now() - from, end: () => { process.env.PATH = path_; }, data: path.join(root, 'data'), finish: (signedIn = false, door = undefined as unknown, limit?: number) => finish({data: path.join(root, 'data'), signedIn, door, limit, log: (line: string) => logs.push(line)}),
    now: () => ({app: /Fire (\d[\d.]+)/.exec(read(path.join(folder, 'Fire.exe')) ?? '')?.[1], listed: read(registry), once: read(once), dll: read(path.join(folder, 'old.dll'))}),
    launched: () => read(path.join(root, 'launched'))?.split('\n') ?? [], left: () => fs.readdirSync(folder).sort()};
}
const INSTALLS = 'rm FOLDER/old.dll; cp NEW FOLDER/Fire.exe; printf 0.3.0 > REGISTRY';
const OLD_BACK = {app: '0.2.9', listed: '0.2.9', once: null, dll: 'old'};

test('Windows: the installer ends well and the new app opens; every other ending puts the whole old app back and opens it', async () => {
  const cases: [string, string, boolean, object, string[]][] = [
    ['it goes well', INSTALLS, true, {app: '0.3.0', listed: '0.3.0', once: null, dll: null}, ['0.3.0']],
    ['the installer fails at once', 'exit 2', true, OLD_BACK, ['0.2.9']],
    ['the installer is killed halfway', 'rm FOLDER/old.dll FOLDER/Fire.exe; : > REGISTRY; kill -9 $$', true, OLD_BACK, ['0.2.9']],
    ['the installer ends without a new app', 'cp NEW FOLDER/Fire.exe', true, OLD_BACK, ['0.2.9']],
  ];
  for (const [name, installer, opens, after, launched] of cases) {
    const fire = await windows(installer, opens);
    try {
      await fire.finish();
      assert.deepEqual(fire.now(), after, `${name}: ${fire.logs}`);
      await new Promise(done => setTimeout(done, 300));
      assert.deepEqual(fire.launched(), launched, name);
      assert.ok(!fire.left().includes('FireUpdate.exe'), name);
    } finally { fire.end(); }
  }
});

test('Windows: a new app that closes before its window is put back; so is an installer changed on disk', async () => {
  const broken = await windows(INSTALLS, false);
  try {
    await broken.finish();
    assert.deepEqual(broken.now(), OLD_BACK, String(broken.logs));
  } finally { broken.end(); }
  const changed = await windows(INSTALLS);
  try {
    fs.appendFileSync(changed.update.offer.path, '# more');
    await changed.finish();
    assert.deepEqual(changed.now(), OLD_BACK);
    assert.match(String(changed.logs), /changed after it was checked/);
  } finally { changed.end(); }
});

test('Windows: after a power cut the next sign-in leaves a whole app, and opens nothing', async () => {
  for (const [name, cut, after] of [
    ['before the installer', () => {}, OLD_BACK],
    ['halfway', (folder: string, registry: string) => { fs.rmSync(path.join(folder, 'Fire.exe')); fs.rmSync(path.join(folder, 'old.dll')); fs.writeFileSync(registry, ''); }, OLD_BACK],
    ['after it', (folder: string, registry: string) => { fs.rmSync(path.join(folder, 'old.dll')); fs.copyFileSync(path.join(folder, '../../new.exe'), path.join(folder, 'Fire.exe')); fs.writeFileSync(registry, '0.3.0'); },
      {app: '0.3.0', listed: '0.3.0', once: null, dll: null}],
  ] as [string, (folder: string, registry: string) => void, object][]) {
    const fire = await windows(INSTALLS), folder = path.dirname(fire.update.program);
    try {
      cut(folder, path.join(folder, '../../registry'));
      await fire.finish(true);
      assert.deepEqual(fire.now(), after, name);
      assert.deepEqual(fire.launched(), [], name);
    } finally { fire.end(); }
  }
});

test('Windows: the open app goes on until the installing window stands, however slow; when it never does, Fire is as it was', async () => {
  const slow = await windows(INSTALLS, true, 'sleep 2; ' + STANDS);
  try {
    assert.ok(slow.took >= 2000, `the press was over after ${slow.took} ms, before the window stood`);
    assert.equal(slow.update.state.failures?.['0.3.0'], undefined);
  } finally { slow.end(); }
  for (const [name, guard, limit, log] of [
    ['the copy closes without a window', 'exit 3', undefined, /closed before its window was up/],
    ['no window ever comes', 'exec sleep 30', 1000, /no window within 1 seconds/],
  ] as [string, string, number | undefined, RegExp][]) {
    const {update, refused, once, logs, took} = await windows(INSTALLS, true, guard, limit) as unknown as {update: any, refused: any, once: string | null, logs: string[], took: number};
    assert.equal(refused?.message, 'The update didn’t go through', name);
    assert.equal(refused.stopped, true, name);
    assert.match(String(logs), log, name);
    assert.ok(took < 10000, name);
    assert.equal(once, null, 'nothing is left for the next sign-in');
    assert.deepEqual([update.state.updating, update.state.failures], [null, {'0.3.0': 1}], name);
    assert.equal(await update.cannot('0.3.0'), null, 'the link stays; the second time the press opens the download');
  }
});

test('Windows: however the installer fails to start or end, the old Fire opens, says so once, and is offered the download after two', async () => {
  const refused = path.join(work, 'refused');
  fs.writeFileSync(refused, crypto.randomBytes(4000), {mode: 0o755});
  assert.throws(() => execFile(refused), /spawn/, 'a file that isn\'t a program makes the start itself throw, as on Windows');
  const cases: [string, string, RegExp, ((fire: any) => void)?, number?][] = [
    ['the start throws', 'not an app', /The installer did not start: spawn/],
    ['the start fails a moment later', INSTALLS, /The installer did not start: .*EACCES/, fire => fs.chmodSync(fire.update.offer.path, 0o644)],
    ['it ends badly', 'rm FOLDER/old.dll; exit 1223', /The installer ended with/],
    ['it never ends', 'rm FOLDER/old.dll; exec sleep 30', /The installer did not end within 0.5 seconds/, undefined, 500],
    ['it is gone', INSTALLS, /changed after it was checked/, fire => fs.rmSync(fire.update.offer.path)],
    ['the new app never shows a window', 'rm FOLDER/old.dll; cp NEW FOLDER/Fire.exe; printf 0.3.0 > REGISTRY', /showed no window/,
      fire => { const at = path.join(path.dirname(fire.data), 'new.exe'); fs.writeFileSync(at, fs.readFileSync(at, 'utf8').replace(/^touch .*/m, 'exec sleep 30')); }, 700],
  ];
  for (const [name, installer, log, before, limit] of cases) {
    const fire = await windows(installer) as any;
    try {
      before?.(fire);
      await fire.finish(false, undefined, limit);
      await new Promise(done => setTimeout(done, 300));
      assert.match(String(fire.logs), log, name);
      assert.match(String(fire.logs), /Putting the old app back/, name);
      assert.deepEqual(fire.now(), OLD_BACK, `${name}: ${fire.logs}`);
      assert.equal(fire.launched().at(-1), '0.2.9', name);
      // What the old Fire does as it opens: one count, one sentence, the link still there; the second time it is the download.
      for (const [time, cannot] of [[1, null], [2, LINE.repeated]] as [number, string | null][]) {
        const again = new AppUpdate({data: fire.data, target: 'win-x64', version: '0.2.9', resources: '/r', program: fire.update.program, env: {}, args: [], platform: 'win32', feeds});
        await again.start();
        again.format = 'nsis';
        assert.equal(await again.opened(), LINE.stopped, name);
        assert.deepEqual([again.state.updating, again.state.failures], [null, {'0.3.0': time}], name);
        assert.equal(await again.cannot('0.3.0'), cannot, name);
        await again.save({updating: {from: '0.2.9', to: '0.3.0'}});
      }
    } finally { fire.end(); }
  }
});

test('Windows: after a power cut, a refused start of anything still leaves a whole old Fire', async () => {
  const fire = await windows(INSTALLS);
  try {
    // The half-made install's program is one the system refuses.
    const program = path.join(path.dirname(fire.update.program), 'Fire.exe');
    fs.writeFileSync(program, crypto.randomBytes(4000), {mode: 0o755});
    fs.writeFileSync(path.join(path.dirname(fire.data), 'registry'), '0.3.0');
    await fire.finish(true);
    assert.deepEqual([fire.now(), fire.launched()], [OLD_BACK, []], String(fire.logs));
  } finally { fire.end(); }
});

test('an AppImage whose new app can\'t be opened is the old one again, and says so', async () => {
  const fire = await installed();
  served.bytes = app('0.3.0'); served.announcement = sealed(announce('0.3.0', served.bytes));
  await fire.update.look();
  const old = fs.readFileSync(fire.own);
  fire.update.reopen = async () => { throw Error('spawn UNKNOWN'); };
  await assert.rejects(fire.update.install(), {message: LINE.stopped, stopped: true});
  assert.deepEqual(fs.readFileSync(fire.own), old);
  assert.deepEqual(fs.readdirSync(fire.folder), [path.basename(fire.own)]);
  assert.deepEqual([fire.update.state.updating, fire.update.state.failures], [null, {'0.3.0': 1}]);
});

test('Windows: the silent installer is told not to check itself, which would show its own box; the hash comes first', async () => {
  const fire = await windows(`printf '%s ' "$@" > REGISTRY.args; ${INSTALLS}`);
  try {
    await fire.finish();
    const root = path.dirname(fire.data);
    assert.equal(fs.readFileSync(path.join(root, 'registry.args'), 'utf8').trim(), '/NCRC /S --updated');
  } finally { fire.end(); }
});

test('Windows: a Fire started during the update finds the installing window and closes; none is there before or after', async () => {
  const data = path.join(work, 'knocked');
  assert.equal(await knock(data), false, 'no update: Fire opens');
  let forward = 0;
  const door = new Door(data, () => { forward++; });
  await door.hold();
  assert.deepEqual([await knock(data), await knock(data.toUpperCase()), forward, door.asked], [true, true, 2, true]);
  await door.close();
  assert.equal(await knock(data), false, 'the installing copy is about to open an app');

  // It answers through the whole install, and no longer once an app is opened.
  const fire = await windows('sleep 1; ' + INSTALLS), held = new Door(fire.data);
  try {
    await held.hold();
    const done = fire.finish(false, held);
    await new Promise(next => setTimeout(next, 400));
    assert.equal(await knock(fire.data), true, 'while the installer runs');
    await done;
    assert.equal(await knock(fire.data), false);
    assert.equal(fire.now().app, '0.3.0', String(fire.logs));
    assert.deepEqual(fire.launched(), ['0.3.0'], 'one Fire');
  } finally { fire.end(); }

  // After a power cut nothing opens by itself; a Fire the user started meanwhile does, once the app is whole.
  const cut = await windows(INSTALLS), asked = new Door(cut.data);
  try {
    await asked.hold();
    assert.equal(await knock(cut.data), true);
    await cut.finish(true, asked);
    assert.deepEqual([cut.now(), cut.launched()], [OLD_BACK, ['0.2.9']]);
  } finally { cut.end(); }
});

test('Windows: a Fire that runs from the half-made files during the recovery is ended, and Fire opens at the end', async () => {
  for (const [name, code, tries, open, launched] of [
    ['it stays: it is ended', 'EPERM', 12, true, ['0.2.9']], ['it closes by itself', 'EPERM', 3, false, []],
    ['it has just closed, the file is still held', 'EBUSY', 3, false, ['0.2.9']], ['something else than Fire', 'EPERM', 12, false, []],
  ] as [string, string, number, boolean, string[]][]) {
    const fire = await windows(INSTALLS), root = path.dirname(fire.data), copy = fs.promises.copyFile;
    if (open) fs.writeFileSync(path.join(root, 'open'), '');
    let held = tries;
    fs.promises.copyFile = async (...args: Parameters<typeof copy>) => { if (held-- > 0) throw Object.assign(Error(code + ': copyfile'), {code}); return copy(...args); };
    try {
      await fire.finish(true);
      assert.deepEqual([fire.now(), fire.launched()], [OLD_BACK, launched], `${name}: ${fire.logs}`);
      const ended = path.join(root, 'ended');
      if (tries < 10) assert.equal(fs.existsSync(ended), false, 'PowerShell takes half a minute on a slow machine');
      else assert.equal(fs.readFileSync(ended, 'utf8').split('\n')[0], fire.update.program, 'only what runs from this file');
    } finally { fs.promises.copyFile = copy; fire.end(); }
  }
});

test('Windows: a Fire started after a power cut before the installing copy starts that copy, or waits for the one Windows started', async () => {
  const guard = `echo "$@" >> ../../../guards; ${STANDS}`;
  const again = (fire: any, version: string, program = fire.update.program) => new AppUpdate({data: fire.data, target: 'win-x64', version, resources: '/r', program, env: {}, args: [], platform: 'win32', feeds});
  const guards = (fire: any) => fs.readFileSync(path.join(path.dirname(fire.data), 'guards'), 'utf8').trim().split('\n');
  for (const windowsStarted of [false, true]) {
    const fire = await windows(INSTALLS, true, guard), door = new Door(fire.data), once = path.join(path.dirname(fire.data), 'runonce');
    try {
      if (windowsStarted) fs.rmSync(once);
      setTimeout(() => door.hold(), 700);  // the copy takes a moment
      assert.equal(await again(fire, '0.3.0').recovers(), true, 'this Fire closes');
      assert.deepEqual([door.asked, fs.existsSync(once)], [true, false]);
      assert.deepEqual(guards(fire), windowsStarted ? ['--finish-update'] : ['--finish-update', '--finish-update --signed-in'], 'one copy, never two');
      await fire.finish(true, door);
      assert.deepEqual([fire.now(), fire.launched()], [OLD_BACK, ['0.2.9']], String(fire.logs));
      assert.equal(await again(fire, '0.2.9').recovers(), false, 'the old app is back: Fire opens');
    } finally { await door.close(); fire.end(); }
  }
  // Windows' own copy never came, or was stopped too: this Fire starts one after its wait.
  const alone = await windows(INSTALLS, true, guard), door = new Door(alone.data);
  try {
    fs.rmSync(path.join(path.dirname(alone.data), 'runonce'));
    setTimeout(() => door.hold(), 1200);
    assert.equal(await again(alone, '0.2.9').recovers(300), true);
    assert.equal(guards(alone).length, 2);
  } finally { await door.close(); alone.end(); }
  // Nothing to put right: the installing copy opens a whole new app itself; no update; another Fire on the same data.
  const whole = await windows(INSTALLS, true, guard);
  try {
    fs.writeFileSync(path.join(path.dirname(whole.data), 'registry'), '0.3.0');
    assert.equal(await again(whole, '0.3.0').recovers(), false);
    assert.equal(await again(whole, '0.2.9', '/elsewhere/Fire.exe').recovers(), false);
    const linux = again(whole, '0.2.9');
    linux.platform = 'linux';
    assert.equal(await linux.recovers(), false);
    assert.equal(guards(whole).length, 1);
  } finally { whole.end(); }
});

test('Windows: after a failed update the updating window stands until the old Fire\'s is up; a Fire that closes before is opened once more', async () => {
  const slow = await windows('exit 2');
  try {
    const previous = path.join(slow.update.dir, 'previous/FireUpdate.exe');
    fs.writeFileSync(previous, fs.readFileSync(previous, 'utf8').replace(/^touch /m, 'sleep 2; touch '));
    const from = Date.now();
    await slow.finish();
    assert.ok(Date.now() - from >= 2000 && fs.existsSync(path.join(slow.update.dir, 'opened')), 'it waited for the window');
  } finally { slow.end(); }
  // What the real old Fire does as its window is up, on both systems.
  for (const platform of ['win32', 'linux']) {
    const {update} = await installed();
    update.platform = platform;
    update.state = {updating: {from: update.version, to: '0.3.0'}};
    fs.rmSync(update.marker, {force: true});
    assert.equal(await update.opened(), LINE.stopped);
    assert.ok(fs.existsSync(update.marker), platform);
  }
  const closes = await windows('exit 2');
  try {
    const previous = path.join(closes.update.dir, 'previous/FireUpdate.exe'), once = path.join(path.dirname(closes.data), 'closed-once');
    fs.writeFileSync(previous, fs.readFileSync(previous, 'utf8').replace(/^touch /m, `[ -e '${once}' ] || { : > '${once}'; exit 1; }; touch `));
    await closes.finish();
    assert.deepEqual(closes.launched(), ['0.2.9', '0.2.9']);
  } finally { closes.end(); }
});

// update-package.sh in Debian's own shell where there is one, on stand-in folders and stand-in package managers. The new
// Fire (`window`) writes that its window is up, or whoever opens it that none came. What the real ones do with the real
// packages: tools/native-proof/app-update, `broken-release`.
type Packaged = {kind?: 'deb' | 'rpm', install?: string, dpkg?: string, back?: string, window?: string, records?: string};
const NEW_IN = "printf 0.3.0 > VERSION.new && mv VERSION.new VERSION; [ -z \"$DB\" ] || echo fire-desktop-0.3.0 > \"$DB\"; echo new > OUTSIDE.only-new";
async function packaged({kind = 'deb', install = NEW_IN, dpkg = install, back = 'cp "$new" VERSION', window = 'opened', records = 'echo records'}: Packaged = {}) {
  const root = path.join(work, `package ${++count}`), bin = path.join(root, 'bin'), opt = path.join(root, 'opt');
  const outside = path.join(root, 'usr/share/fire.desktop'), db = path.join(root, 'db'), opened = path.join(root, 'opened');
  fs.mkdirSync(path.join(opt, 'Fire/resources'), {recursive: true}); fs.mkdirSync(bin); fs.mkdirSync(path.dirname(outside), {recursive: true});
  const version = path.join(opt, 'Fire/version');
  const put = (name: string, text: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nDB='${kind === 'rpm' ? db : ''}'\nfor new; do :; done\n${text.replaceAll('VERSION', `'${version}'`).replaceAll('OUTSIDE', `'${outside}'`)}\n`, {mode: 0o755});
  fs.writeFileSync(version, '0.2.9');
  fs.writeFileSync(outside, 'old menu entry');
  fs.writeFileSync(db, 'fire-desktop-0.2.9\n');
  fs.writeFileSync(path.join(opt, 'Fire/fire-desktop'), `#!/bin/sh\ncat '${version}'\n`, {mode: 0o755});
  fs.writeFileSync(path.join(opt, 'Fire/chrome-sandbox'), 'sandbox');
  fs.chmodSync(path.join(opt, 'Fire/chrome-sandbox'), 0o4755);
  const list = `printf '%s\n' '${opt}/Fire' '${version}' OUTSIDE; [ ! -e OUTSIDE.only-new ] || echo OUTSIDE.only-new`;
  put('sha256sum', 'shasum -a 256');
  put('dpkg-query', `case "$1" in -W) printf 'installed %s' "$(cat VERSION)" ;; -L) ${list} ;; -s) printf 'Package: fire-desktop\nStatus: install ok installed\nConffiles:\n /etc/x 1\nVersion: 0.2.9\n' ;;
--control-list) echo postinst ;; --control-show) echo '#!/bin/sh' ;; esac`);
  put('dpkg-deb', `cp "$3/DEBIAN/control" '${root}/control'; [ -x "$3/DEBIAN/postinst" ] && cat "$3${version}" > "$4"`);
  put('apt-get', `case " $* " in *' --allow-downgrades '*) rm -f OUTSIDE.only-new; ${back} ;; *) ${install}\n;; esac`);
  put('dpkg', `case "$new" in */old.deb) rm -f OUTSIDE.only-new; ${back} ;; *) ${dpkg}\n;; esac`);
  put('rpm', `case "$1" in -q) case "$2" in --qf) sed 's/fire-desktop-//' "$DB" | tr -d '\\n' ;; *) cat "$DB" ;; esac ;; -ql) ${list} ;; -V) exit 1 ;; -U) ${install}\n;;
-e) echo "$*" >> '${root}/erased'; grep -v "^$new$" "$DB" > "$DB.new"; mv "$DB.new" "$DB" ;; esac`);
  put('dnf', 'exit 1');
  put('rpmdb', `case "$1" in --exportdb) ${records} ;; --importdb) grep -q . && echo fire-desktop-0.2.9 >> "$DB" ;; esac`);
  const script = path.join(root, 'update.sh'), own = path.join(root, 'new.' + kind);
  fs.writeFileSync(script, fs.readFileSync(path.join(shell, 'packaging/linux/update-package.sh'), 'utf8')
    .replace(/^PATH=.*$/m, `PATH='${bin}':/usr/bin:/bin`).replace('/opt/Fire before=/opt/.Fire-before', `'${opt}/Fire' before='${opt}/.Fire-before'`)
    .replace('"$tries" -gt "$limit"', '"$tries" -gt 2'));
  fs.writeFileSync(own, 'a package');
  const sh = fs.existsSync('/bin/dash') ? '/bin/dash' : '/bin/sh', from = Date.now();
  let waited = false, stood = '';
  let said = '';
  const code = await new Promise(done => {
    const helper = execFile(sh, [script, kind, own, sha(Buffer.from('a package')), '0.3.0', opened], (error, _, log) => { said = log; done(error ? error.code : 0); });
    helper.stdout!.on('data', async word => {
      stood += word;
      await new Promise(next => setTimeout(next, 700));
      waited = helper.exitCode === null;
      fs.writeFileSync(opened + (window === 'opened' ? '' : '.closed'), '');
    });
  });
  const read = (at: string) => fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : '';
  return {code, said, seconds: (Date.now() - from) / 1000, opt, root, waited, stood, version: () => read(version), listed: () => read(db).trim(), read: (name: string) => read(path.join(root, name)),
    outside: () => [read(outside), fs.existsSync(outside + '.only-new')], sandbox: () => fs.statSync(path.join(opt, 'Fire/chrome-sandbox')).mode & 0o7777};
}
/** What the helper leaves: the app's folder alone. */
const left = (at: {opt: string}) => fs.readdirSync(at.opt);
const CLEAN = ['Fire'];
const running = (root: string) => execFileSync('ps', ['-axo', 'command'], {encoding: 'utf8', maxBuffer: 64 << 20}).includes(root);

test('the root helper installs with the system\'s package manager, waits for the new Fire\'s window and ends: nothing stays running or behind', async () => {
  for (const kind of ['deb', 'rpm'] as const) {
    const good = await packaged({kind});
    assert.deepEqual([good.code, good.version(), good.waited, good.stood], [0, '0.3.0', true, 'installed\n'], kind);
    assert.ok(good.seconds < 10, `the answer came after ${good.seconds}s`);
    assert.deepEqual(left(good), CLEAN);
    assert.ok(!running(good.root), 'nothing of it still runs');
  }
  // dpkg cut off halfway: apt-get refuses from then on, dpkg itself finishes. No internet is the same: apt-get fails, dpkg needs none.
  const cut = await packaged({install: 'exit 100', dpkg: `[ $1 = -i ] || exit 0; ${NEW_IN}`});
  assert.deepEqual([cut.code, cut.version(), left(cut)], [0, '0.3.0', CLEAN]);
});

test('a package that doesn\'t install, or whose Fire shows no window, leaves the old Fire, and the package manager lists it', async () => {
  const half = 'printf half > VERSION.new && mv VERSION.new VERSION; exit 1';
  const cases: [string, Packaged, boolean][] = [
    ['deb, half installed', {install: half}, false],
    ['rpm, half installed', {kind: 'rpm', install: half}, false],
    ['deb, no window', {window: 'closed'}, true],
    ['rpm, no window', {kind: 'rpm', window: 'closed'}, true],
    ['deb, no window, and apt and dpkg fail to go back', {window: 'closed', back: 'exit 1'}, true],
  ];
  for (const [name, how, told] of cases) {
    const at = await packaged(how);
    assert.deepEqual([at.code, at.version(), at.stood], [1, '0.2.9', told ? 'installed\n' : ''], name);
    assert.equal(/^App update: The new Fire showed no window: the old one goes back in\.$/m.test(at.said), told, `${name}: said as Fire's own`);
    assert.deepEqual(left(at), CLEAN, name);
    assert.deepEqual(at.outside(), ['old menu entry', false], name);
    assert.equal(at.sandbox(), 0o4755, `${name}: Chromium's sandbox may still start as root`);
    assert.ok(!running(at.root), name);
    if (how.kind === 'rpm') assert.equal(at.listed(), 'fire-desktop-0.2.9', name);
    if (how.kind === 'rpm' && told) assert.match(at.read('erased'), /--justdb --noscripts .*fire-desktop-0\.3\.0$/m, 'only the new record goes, no file and no script');
    if (how.kind !== 'rpm') assert.equal(at.read('control'), 'Package: fire-desktop\nVersion: 0.2.9\n', 'the old package again, without what dpkg notes for itself');
  }
});

test('Fedora waits for a busy package manager as Ubuntu does, then says the old Fire is as it was', async () => {
  const busy = 'printf 1 >> "$DB.tries"; [ "$(cat "$DB.tries")" != 1 ] || { echo "error: can\'t create transaction lock on /x (Resource temporarily unavailable)" >&2; exit 1; }; ';
  const freed = await packaged({kind: 'rpm', install: busy + NEW_IN});
  assert.deepEqual([freed.code, freed.version()], [0, '0.3.0']);
  const never = await packaged({kind: 'rpm', install: busy.replace('!= 1', '= never')});
  assert.deepEqual([never.code, never.version(), never.listed(), left(never)], [1, '0.2.9', 'fire-desktop-0.2.9', CLEAN]);
  assert.equal(never.read('db.tries').length, 6, 'both tries waited');
  // Reading rpm's records takes the same lock.
  const reading = await packaged({kind: 'rpm', records: busy + 'echo records'});
  assert.deepEqual([reading.code, reading.version()], [0, '0.3.0']);
});

test('of rpm\'s records only Fire\'s own is kept, byte for byte', () => {
  const script = fs.readFileSync(path.join(shell, 'packaging/linux/update-package.sh'), 'utf8');
  const code = /own_record='\n([^']+)'/.exec(script)![1];
  const record = (name: string, filler: number) => {
    const store = Buffer.from('C\0' + name + '\0' + '.'.repeat(filler)), head = Buffer.alloc(16 + 32);
    head.writeUInt32BE(0x8eade801, 0); head.writeUInt32BE(2, 8); head.writeUInt32BE(store.length, 12);
    [[100, 0], [1000, 2]].forEach(([tag, at], i) => { head.writeUInt32BE(tag, 16 + 16 * i); head.writeUInt32BE(at, 24 + 16 * i); });
    return Buffer.concat([head, store]);
  };
  const fire = record('fire-desktop', 33);
  const run = (input: Buffer) => spawnSync(process.execPath, ['-e', code], {input});
  assert.deepEqual(run(Buffer.concat([record('bash', 7), fire, record('fire-desktop-extra', 1)])).stdout, fire);
  assert.equal(run(record('bash', 7)).stdout.length, 0);
  assert.notEqual(run(Buffer.from('something else, long enough')).status, 0);
});

test('Fire never adds a package source, a service or anything that starts by itself', () => {
  const folder = path.join(shell, 'packaging/linux');
  const texts = [...fs.readdirSync(folder).map(name => path.join(folder, name)), path.join(shell, 'app-update.cjs'), path.join(shell, 'main.cjs'), path.join(shell, 'packaging/windows/installer.nsh')]
    .map(file => [file, fs.readFileSync(file, 'utf8').split('\n').filter(line => !/^\s*(#|\/\/)/.test(line)).join('\n')]);
  for (const [file, text] of texts)
    assert.doesNotMatch(text, /sources\.list|yum\.repos|zypper (ar|addrepo)|add-apt-repository|apt-key|rpm --import|systemctl|crontab|autostart|schtasks|CurrentVersion\\\\Run['"\\]|polkit-1\/(rules|actions)/i, file);
});

test('while the new app takes the old one\'s place: one window like the page\'s, where that stood, with the page\'s own updating screen, on every system', () => {
  for (const [system, maximized] of [['win32', false], ['win32', true], ['linux', false], ['linux', true]] as [string, boolean][]) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-updating-')));
    try {
      const data = path.join(root, 'local/Fire'), bounds = {x: 120, y: 60, width: 1000, height: 700};
      fs.mkdirSync(path.join(data, 'shell'), {recursive: true});
      fs.mkdirSync(path.join(data, 'app-update'));
      fs.writeFileSync(path.join(data, 'app-update/state.json'), '{}');
      if (system === 'linux') fs.writeFileSync(path.join(data, 'app-update/opened'), '');  // a Fire is up: it closes
      fs.writeFileSync(path.join(data, 'shell/windows.json'), JSON.stringify({version: 1, main: {bounds, maximized}, windows: []}));
      const out = execFileSync(process.execPath, [path.join(here, 'shell-fixture.cjs')], {encoding: 'utf8', timeout: 30000,
        env: {PATH: process.env.PATH!, HOME: root, SHELL_FIXTURE: system, SHELL_ROOT: root, SHELL_ARGS: '--finish-update', LOCALAPPDATA: path.join(root, 'local'),
          XDG_DATA_HOME: path.join(root, 'local'), XDG_STATE_HOME: path.join(root, 'state')}});
      const seen = JSON.parse(out.trim().split('\n').at(-1)!);
      assert.equal(seen.windows.length, 1);
      const [w] = seen.windows;
      assert.equal(w.file, path.join(data, 'app-update/updating.html'), 'not the splash');
      assert.deepEqual([w.bar, w.bounds, w.title, w.shown, w.maximized], [null, Object.values(bounds), 'Fire', true, maximized]);
      const place = maximized ? ['maximized'] : [], told = system === 'linux' ? ', told' : '';  // that mark is there from the start
      assert.deepEqual(w.steps, (system === 'win32' ? ['drawn with its font', 'opacity 0', ...place, 'shown', 'opacity 1'] : ['drawn with its font', ...place, 'shown']).map(step => step + told), 'never without its words');
      assert.equal(seen.exited, true, system);
      assert(seen.stood >= 295, `${system}: it goes 0.3 s after the next window stands, not at once (${seen.stood} ms)`);
      assert.equal(seen.menu, null, 'no menu bar, as on Fire\'s own window');
      assert(fs.existsSync(path.join(data, 'app-update/standing')), 'the app closes only now');
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  }
});

test('a started Fire closes at once while an update is being installed; the old app back after a failed one says so in its window, once', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-second-')));
  const before = process.env.TMPDIR;
  try {
    const data = path.join(root, 'local/Fire');
    fs.mkdirSync(path.join(data, 'app-update'), {recursive: true});
    fs.mkdirSync(path.join(data, 'logs'));
    const at = '2026-12-27T11:07:33.617Z', state = path.join(data, 'app-update/state.json'), updating = JSON.stringify({updating: {from: '0.2.0', to: '0.3.0'}});
    fs.writeFileSync(state, updating);
    fs.writeFileSync(path.join(data, 'logs/engine.log'), [`${at} App update: 0.2.5 did not go in or did not open, so 0.2.0 was put back.`, `${at} App update: The update didn’t go through`,
      `${at} App update: the package manager said: one\n  two`, 'INFO:     127.0.0.1:1 - "GET /api/usage HTTP/1.1" 200 OK', '  File "x.py", line 1', ''].join('\n'));
    const start = (platform: string, env = {}) => new Promise<any>((done, fail) => execFile(process.execPath, [path.join(here, 'shell-fixture.cjs')], {encoding: 'utf8', timeout: 30000,
      env: {PATH: process.env.PATH!, HOME: root, SHELL_FIXTURE: platform, SHELL_ROOT: root, LOCALAPPDATA: path.join(root, 'local'), ...env}},
      (error, out) => error ? fail(error) : done(JSON.parse(out.trim().split('\n').at(-1)!))));
    process.env.TMPDIR = root;
    let forward = 0;
    const door = new Door(data, () => { forward++; });
    await door.hold();
    const second = await start('win32');
    assert.deepEqual([second.exited, second.windows.length, forward], [true, 0, 1]);
    assert.equal(fs.readFileSync(state, 'utf8'), updating, 'the update goes on untouched');
    await door.close();
    const line = 'The update didn’t go through';
    for (const [platform, env] of [['win32', {}], ['linux', {XDG_DATA_HOME: path.join(root, 'local'), XDG_STATE_HOME: path.join(root, 'state')}]] as [string, object][]) {
      fs.writeFileSync(state, updating);
      const {failed} = await start(platform, env);
      assert.deepEqual(failed.map((one: {error: string} | null) => one?.error ?? null), [line, line, null, null], platform);
      const lines = failed[0].errorDetails.split('\n').map((text: string) => text.replace(/^\S+Z /, ''));
      assert.deepEqual(lines, [...(platform === 'win32' ? ['App update: the package manager said: one', '  two'] : []),
        `App update: 0.3.0 ${platform === 'win32' ? 'did not go in or did not open' : 'went in, but did not open'}, so 0.2.0 was put back.`,
        'App update: ' + line, lines.at(-1)], 'this update\'s own lines, not the engine\'s nor an earlier update\'s');
      assert.match(lines.at(-1), /^Fire 0\.2\.0 with v1, /, platform);
    }
  } finally {
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('Linux: the opened Fire says its window is up once the splash is drawn, not when it is only loaded', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-over-')));
  try {
    const data = path.join(root, 'local/Fire');
    for (const folder of ['app-update', 'logs']) fs.mkdirSync(path.join(data, folder), {recursive: true});
    fs.writeFileSync(path.join(data, 'app-update/state.json'), JSON.stringify({updating: {from: '0.1.0', to: '0.2.0'}}));
    const out = execFileSync(process.execPath, [path.join(here, 'shell-fixture.cjs')], {encoding: 'utf8', timeout: 30000,
      env: {PATH: process.env.PATH!, HOME: root, SHELL_FIXTURE: 'linux', SHELL_ROOT: root, SHELL_WAIT: '1000', XDG_DATA_HOME: path.join(root, 'local'), XDG_STATE_HOME: path.join(root, 'state')}});
    const [w] = JSON.parse(out.trim().split('\n').at(-1)!).windows;
    assert.deepEqual(w.steps, ['shown', 'drawn'], 'nothing told yet at either');
    assert(fs.existsSync(path.join(data, 'app-update/opened')), 'told then');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('Windows: the updating window stays until the opened Fire has something drawn, and that one is at its place at once', () => {
  for (const [standing, maximized] of [[true, false], [true, true], [false, false]]) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-over-')));
    try {
      const data = path.join(root, 'local/Fire'), place = {bounds: {x: 120, y: 60, width: 1000, height: 700}, maximized};
      for (const folder of ['app-update', 'shell', 'logs']) fs.mkdirSync(path.join(data, folder), {recursive: true});
      fs.writeFileSync(path.join(data, 'app-update/state.json'), JSON.stringify({updating: {from: '0.2.0', to: '0.3.0'}}));
      fs.writeFileSync(path.join(data, 'shell/windows.json'), JSON.stringify({version: 1, main: place, windows: []}));
      if (standing) fs.writeFileSync(path.join(data, 'app-update/standing'), '');
      const out = execFileSync(process.execPath, [path.join(here, 'shell-fixture.cjs')], {encoding: 'utf8', timeout: 30000,
        env: {PATH: process.env.PATH!, HOME: root, SHELL_FIXTURE: 'win32', SHELL_ROOT: root, SHELL_WAIT: '1000', LOCALAPPDATA: path.join(root, 'local')}});
      const [splash] = JSON.parse(out.trim().split('\n').at(-1)!).windows;
      assert.equal(splash.show, !standing, 'any other start shows its window at once');
      assert.deepEqual(splash.steps, standing ? ['opacity 0', ...(maximized ? ['maximized'] : []), 'shown', 'opacity 1'] : []);
      assert(fs.existsSync(path.join(data, 'app-update/opened')), 'and then the updating window goes');
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  }
});

test('the updating window stands until a Fire is up, whichever; when it can\'t open, the update goes on', async () => {
  const {update} = await installed(), log: string[] = [];
  update.log = (line: string) => log.push(line);
  let over = false;
  const waits = update.uncovered().then(() => { over = true; });
  await new Promise(done => setTimeout(done, 300));
  assert.equal(over, false);
  fs.writeFileSync(update.marker, '');
  await waits;
  const cover = Object.getPrototypeOf(update).cover.bind(update), program = path.join(work, 'cover app');
  fs.writeFileSync(program, `#!/bin/sh\necho "$@" > '${program}.args'; touch '${update.standing}'\n`, {mode: 0o755});
  update.args = ['--no-sandbox'];
  await cover(program, process.env);
  assert.deepEqual([fs.readFileSync(program + '.args', 'utf8'), log], ['--finish-update --no-sandbox\n', []]);
  fs.rmSync(update.standing);
  await cover('/nowhere/Fire', process.env);
  assert.match(String(log), /the updating window did not start: .*ENOENT/);
});

test('the browser never opens over Fire\'s own notice, on any system', () => {
  const main = fs.readFileSync(path.join(shell, 'main.cjs'), 'utf8');
  assert.match(main, /if \(error\.stopped\) updateFailed = failure\(error\.message\);\n    if \(!error\.closed && !error\.stopped\) await external\(/);
});

test('Copy details names the release beside the commit, and the commit alone when the build was given no number', () => {
  const {Payloads} = require(path.join(work, 'code/payload.cjs'));
  const root = fs.mkdtempSync(path.join(work, 'named-')), commit = 'b'.repeat(40);
  const store = new Payloads(root, root, 'linux-x64', '0.2.11');
  store.state = {};
  assert.equal(store.name(), 'no payload');
  store.state = {current: commit};
  assert.equal(store.name(), commit);
  fs.mkdirSync(path.join(root, commit, 'web'), {recursive: true});
  fs.writeFileSync(path.join(root, commit, 'web/release.json'), '{"release":"0.2.109"}\n');
  assert.equal(store.name(), `release 0.2.109 (${commit})`);
  fs.writeFileSync(path.join(root, commit, 'web/release.json'), '{"release":"soon"}\n');
  assert.equal(store.name(), commit);
  assert.match(fs.readFileSync(path.join(shell, 'main.cjs'), 'utf8'), /' with ' \+ store\.name\(\)/);
});

test('Windows: the installer\'s own loading box stands from its first step until the installing window has its words', () => {
  const script = fs.readFileSync(path.join(shell, 'packaging/windows/installer.nsh'), 'utf8');
  const macro = (name: string) => new RegExp(`!macro ${name}\\n([\\s\\S]*?)!macroend`).exec(script)![1];
  const quiet = /\$\{IfNot\} \$\{Silent\}\s+Banner::(\w+)/;
  assert.equal(quiet.exec(macro('preInit'))?.[1], 'show', 'an update installs silently, without it');
  assert.equal(quiet.exec(macro('customCheckAppRunning'))?.[1], 'destroy');
  assert.match(macro('preInit'), /Banner::show ""/, 'the box says "Please wait while Setup is loading..." by itself');
  // electron-builder's order: preInit first, the running check right after the window's words.
  const nsis = path.join(shell, 'node_modules/app-builder-lib/templates/nsis');
  if (!fs.existsSync(nsis)) return;
  const start = fs.readFileSync(path.join(nsis, 'installer.nsi'), 'utf8'), section = fs.readFileSync(path.join(nsis, 'installSection.nsh'), 'utf8');
  assert(start.indexOf('!insertmacro preInit') < start.indexOf('ALLOW_ONLY_ONE_INSTALLER_INSTANCE'));
  assert(section.indexOf('$(installing)') < section.indexOf('!insertmacro CHECK_APP_RUNNING'));
});
