// The app around the payload updates itself on Windows and Linux, as Sparkle does it on the Mac: a newer app is found
// where payloads are found, downloaded quietly, checked, and offered through the page's one update link (`frame`,
// packages/side-pane/src/update-link.ts). Nothing is installed without that press.
//
// Trust is the payload's own: `fire-app-<target>.json` is an envelope signed with the payload keys. It names the newest
// app and, for each format, the published file, its size and its SHA-256 (tools/release/announce-app.py writes it).
// Nothing runs that doesn't match it, and only a version above this app's is taken.
//
// The old AppImage and the old Windows app stay until the new one has shown its window:
//   AppImage   the new file is tried first (--update-check), then renamed over the old one; reopen.sh puts the old one
//              back if the new one closes before its window is up.
//   .deb .rpm  pkexec, the system's own password window, asks; update-package.sh has the system's package manager install
//              the file as root and waits for the new app's window. If the install fails or no window comes, it puts the
//              old version back, in the package manager as well, and ends. Nothing stays running as root.
//   Windows    a copy of this app (previous\\FireUpdate.exe --finish-update) runs the installer, opens the new app and
//              puts the copy back if either fails; after a power cut, Windows runs it at the next sign-in (RunOnce).
//              The open app closes only once that copy's window is up. A Fire started meanwhile knocks at the copy's door
//              (`Door`): the copy's window comes forward, and the started one closes again. After a power cut the copy
//              shows no window and opens nothing by itself, but a Fire started meanwhile gets one: it waits for the copy,
//              or starts it when it comes first (`recovers`), and the copy opens Fire once it is whole.
// On Linux too the updating screen stands in between: the old app, started once more with --finish-update, shows it until
// a Fire's window is up (`cover`). It only shows that window; what is installed and opened doesn't depend on it.
// electron-updater isn't used: it deletes the old AppImage before the new one is in place, can't put a Windows install
// back, and installs packages as root from a file the user's programs can still change after its check.
const {execFile, spawn} = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');
const {setTimeout: wait} = require('node:timers/promises');
const {openSigned, compatible, FEEDS} = require('./payload.cjs');
const {ending, UPDATE} = require('./said.cjs');
// Electron's fs reads app.asar as a folder; copying an install needs the file.
const fs = (() => { try { return require('original-fs'); } catch { return require('node:fs'); } })();
const fsp = fs.promises;
const execute = promisify(execFile);
// Windows refuses some programs (a damaged one: "spawn UNKNOWN") by throwing at once, before there is a promise to catch
// on. As an async function it always answers with one.
const run = async (...args) => execute(...args);

const DOWNLOADS = 'https://github.com/elcocoel/fire-releases/releases/latest';
const EXE = 'Fire.exe', GUARD = 'FireUpdate.exe';
// electron-builder's registry keys for appId com.elementarycomplexity.fire (UUID v5; test/app-update.test.mts checks it).
const GUID = '8d80dfd9-525b-5ec6-9707-d1ca5d1f5645';
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + GUID;
const REGISTRY = ['HKCU\\Software\\' + GUID, UNINSTALL_KEY];
const RUN_ONCE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce';
const FORMATS = ['nsis', 'appimage', 'deb', 'rpm'];
const LINE = {
  unknown: 'This copy can’t update itself',
  repeated: 'The update didn’t go through',
  moved: 'Fire’s file was moved',
  folder: 'Fire’s folder is read-only',
  noPassword: 'Can’t ask for the password here',
  refused: 'The update needs your password',
  closed: 'Password window closed',
  damaged: 'The download was damaged',
  space: 'Not enough free space',
  stopped: 'The update didn’t go through',
  busy: 'Already updating',
};

const newer = (a, b) => !compatible({minimumShell: a}, b);

function readAnnouncement(bytes, target) {
  const a = openSigned(bytes);
  const files = Object.entries(a.files || {});
  if (a.kind !== 'app' || a.target !== target || !/^\d+(\.\d+)+$/.test(a.version) || !files.length
      || !files.every(([format, f]) => FORMATS.includes(format) && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.name)
        && /^[a-f0-9]{64}$/.test(f.sha256) && Number.isSafeInteger(f.bytes) && f.bytes > 0 && f.bytes <= 1024 ** 3)) {
    throw Error('Invalid app announcement');
  }
  return a;
}

async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const part of fs.createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}
const exists = file => fsp.access(file).then(() => true, () => false);
const remove = file => fsp.rm(file, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}).catch(() => {});
async function writeWhole(file, text) {
  await fsp.writeFile(file + '.new', text, {mode: 0o600});
  await fsp.rename(file + '.new', file);
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } }
/** The version an installed Fire answers with (main.cjs --update-check), or null when it doesn't start here. */
async function answers(program, env = process.env, log = () => {}) {
  try {
    const {stdout} = await run(program, ['--update-check'], {env, timeout: 90000, windowsHide: true});
    const version = /^Fire (\S+)$/m.exec(stdout)?.[1];
    if (!version) log('App update: the new app answered: ' + ending(stdout));
    return version ?? null;
  } catch (error) { log(`App update: the new app didn't answer: ${error.code ?? error.signal}: ${ending(error.stderr || error.message)}`); return null; }
}

/** How this copy was installed, asked of what installed it: the AppImage runtime, dpkg, rpm or the Windows installer.
 *  null: something else (an unpacked folder, the AUR's package), which Fire never touches. */
async function installedAs(program, env = process.env, platform = process.platform) {
  if (platform === 'win32') return await exists(path.join(path.dirname(program), 'Uninstall Fire.exe')) ? 'nsis' : null;
  // A Fire started from inside another AppImage inherits that one's APPIMAGE.
  if (env.APPIMAGE && env.APPDIR && program.startsWith(path.join(env.APPDIR, path.sep))) return 'appimage';
  for (const [format, command] of [['deb', ['dpkg-query', '-S', program]], ['rpm', ['rpm', '-qf', program]]]) {
    try { if ((await run(command[0], command.slice(1))).stdout.startsWith('fire-desktop')) return format; } catch {}
  }
  return null;
}

/** The environment a new AppImage starts in: the user's own, without what this one's runtime and AppRun added. */
function outsideAppImage(env) {
  const {APPIMAGE, APPDIR, ARGV0, OWD, ...rest} = env;
  if (!APPDIR) return env;
  for (const name of ['PATH', 'XDG_DATA_DIRS', 'LD_LIBRARY_PATH', 'GSETTINGS_SCHEMA_DIR']) {
    const kept = (rest[name] || '').split(':').filter(part => part && !part.startsWith(APPDIR)).join(':');
    if (kept) rest[name] = kept; else delete rest[name];
  }
  return rest;
}

class AppUpdate {
  constructor({data, target, version, resources = process.resourcesPath, program = process.execPath, env = process.env,
    args = process.argv.slice(1), platform = process.platform, feeds = FEEDS, log = () => {}}) {
    Object.assign(this, {target, version, resources, program, env, args, platform, feeds, log});
    this.dir = path.join(data, 'app-update');
    this.previous = path.join(this.dir, 'previous');
    this.marker = path.join(this.dir, 'opened');
    // The page's updating screen (updating-screen.cjs), and the sign that the old app's copy shows it.
    this.screen = path.join(this.dir, 'updating.html');
    this.standing = path.join(this.dir, 'standing');
    this.back = path.join(this.dir, 'back');  // Windows: the installing copy has put the old app back
    this.state = {};
    this.offer = null;  // {version, file, path} ready to install, or {version, file, manual: why}
    this.format = null;
    this.finding = null;
    this.busy = false;
    // Only for a copy whose window never comes and that doesn't end either. Without it Windows installs nothing; Linux goes on.
    this.limit = platform === 'win32' ? 180000 : 30000;
    this.packageLog = path.join(this.dir, 'package.log');  // .deb and .rpm: what the package manager and update-package.sh said
  }
  async save(patch) {
    this.state = {...this.state, ...patch};
    await writeWhole(path.join(this.dir, 'state.json'), JSON.stringify(this.state));
  }
  /** Once per launch, before anything is offered. The AppImage stays open here, so its file is known after a move. */
  async start() {
    if (this.env.APPIMAGE) { try { this.own = await fsp.open(this.env.APPIMAGE); } catch {} }
    await fsp.mkdir(this.dir, {recursive: true, mode: 0o700});
    try { this.state = JSON.parse(await fsp.readFile(path.join(this.dir, 'state.json'), 'utf8')); } catch {}
    this.format = await installedAs(this.program, this.env, this.platform);
  }
  /** This app's window is up. After an update that is the sign the new app works; the old one opening instead means it
   *  didn't go through, which is counted and told ('stopped'). */
  async opened() {
    const {updating, failures = {}} = this.state;
    if (updating) await fsp.writeFile(this.marker, '');  // the updating window can go
    if (updating?.to === this.version) {
      await this.save({updating: null, failures: {}});
      if (this.platform === 'win32') await forgetRunOnce();
    } else if (updating) {
      const {own, others} = await this.heard();
      // Why, before anything else: on Linux only a Fire that went in is ever opened, and Windows' own copy has said its part.
      this.log(`App update: ${updating.to} ${this.platform === 'win32' ? 'did not go in or did not open' : 'went in, but did not open'}, so ${this.version} was put back.`);
      for (const line of own) this.log(line);
      if (others) this.log('App update: the package manager said: ' + others);
      await this.save({updating: null, failures: {...failures, [updating.to]: (failures[updating.to] || 0) + 1}});
      return LINE.stopped;
    }
    return null;
  }
  /** What the last update left behind, once nothing uses it any more. */
  async tidy() {
    if (this.busy || this.state.updating) return;
    for (const name of await fsp.readdir(this.dir)) {
      const download = /^[a-f0-9]{64}\./.test(name) || name === 'offer.json';
      // A download, whole or cut off, stays as long as it is the newest app's (`wanted`: what the last look named).
      if (name === 'state.json' || (download && this.wanted === undefined)
        || (this.wanted && (name.startsWith(this.wanted) || name === 'offer.json'))) continue;
      await remove(path.join(this.dir, name));
    }
    // The copy an update was writing beside the AppImage when the machine stopped.
    const own = await this.ownFile();
    if (!own) return;
    const folder = path.dirname(own), start = `.${path.basename(own)}.`;
    for (const name of await fsp.readdir(folder).catch(() => []))
      if (name.startsWith(start) && /^[a-f0-9]{8}$/.test(name.slice(start.length))) await remove(path.join(folder, name));
  }
  async latest() {
    for (const base of this.feeds) {
      try {
        const res = await fetch(base + 'fire-app-' + this.target + '.json',
          {signal: AbortSignal.timeout(10000), cache: 'no-store', headers: {'Cache-Control': 'no-cache'}});
        if (res.ok) return await res.text();
      } catch {}
    }
    return null;
  }
  /** Why this copy can't replace itself, or null. Then the press says so and opens the download. */
  async cannot(version) {
    if (!this.format) return LINE.unknown;
    if ((this.state.failures?.[version] || 0) >= 2) return LINE.repeated;
    if (this.format === 'appimage') {
      const file = await this.ownFile();
      if (!file) return LINE.moved;
      return fsp.access(path.dirname(file), fs.constants.W_OK).then(() => null, () => LINE.folder);
    }
    if (this.format === 'deb' || this.format === 'rpm') {
      const found = await Promise.all((this.env.PATH || '/usr/bin').split(':').map(dir => exists(path.join(dir, 'pkexec'))));
      if (!found.includes(true)) return LINE.noPassword;
    }
    return null;
  }
  /** Where the running AppImage's file is now: a rename or a move on the same disk keeps it, a deletion doesn't. */
  async ownFile() {
    if (!this.own) return null;
    try {
      const file = await fsp.readlink('/proc/self/fd/' + this.own.fd);
      const [here, open] = await Promise.all([fsp.stat(file), this.own.stat()]);
      return here.ino === open.ino && here.dev === open.dev ? file : null;
    } catch { return null; }
  }
  /** Looks for a newer app and downloads it. Answers whether what is offered changed. One look at a time. */
  look() {
    this.finding ??= this.find().catch(error => { this.log('App update: ' + error.message); return false; })
      .finally(() => { this.finding = null; });
    return this.finding;
  }
  async find() {
    if (this.busy) return false;
    const saved = path.join(this.dir, 'offer.json');
    const text = await this.latest() ?? await fsp.readFile(saved, 'utf8').catch(() => null);
    if (!text) return false;
    const {version, files} = readAnnouncement(text, this.target);
    const file = files[this.format] ?? null;
    this.wanted = newer(version, this.version) ? file?.sha256 : null;
    if (!this.wanted && file) return false;
    if (!newer(version, this.version) || (this.offer && newer(this.offer.version, version))) return false;
    const manual = await this.cannot(version) ?? (file ? null : LINE.unknown);
    if (this.offer?.version === version && this.offer.file?.sha256 === file?.sha256 && this.offer.manual == manual) return false;
    if (manual) { this.offer = {version, file, manual}; return true; }
    const at = await this.download(file);
    if (!at || this.busy) return false;
    await writeWhole(saved, text);
    this.offer = {version, file, path: at};
    return true;
  }
  url(file) { return file ? this.feeds[0] + file.name : DOWNLOADS; }
  /** The file, whole and checked, or null. A cut download goes on where it stopped at the next look. */
  async download(file) {
    const at = path.join(this.dir, file.sha256 + path.extname(file.name)), part = at + '.part';
    if (await exists(at)) {
      if (await digest(at) === file.sha256) return at;
      await remove(at);
    }
    // The feed gave another file than the announced one: not downloaded again within the hour.
    if (this.wrong?.sha256 === file.sha256 && Date.now() - this.wrong.at < 3600000) return null;
    if (await this.free() < file.bytes * 3) throw Error('not enough free space to download it');
    let have = (await fsp.stat(part).catch(() => null))?.size ?? 0;
    if (have > file.bytes) { await remove(part); have = 0; }
    if (have < file.bytes) {
      const stop = new AbortController();
      let idle;
      const still = () => { clearTimeout(idle); idle = setTimeout(() => stop.abort(), 15000); };
      let out;
      try {
        still();
        const res = await fetch(this.url(file), {signal: stop.signal, headers: have ? {Range: `bytes=${have}-`} : {}});
        if (!res.ok || !res.body) return null;
        if (res.status !== 206) have = 0;
        out = await fsp.open(part, have ? 'a' : 'w', 0o600);
        for await (const bytes of res.body) {
          still();
          have += bytes.length;
          if (have > file.bytes) break;
          await out.writeFile(bytes);
        }
      } catch { return null; } finally { clearTimeout(idle); await out?.close(); }
      if (have < file.bytes) return null;
    }
    if (await digest(part) !== file.sha256) { await remove(part); this.wrong = {sha256: file.sha256, at: Date.now()}; throw Error(file.name + ' is not the announced file'); }
    await fsp.rename(part, at);
    return at;
  }
  async free() { const disk = await fsp.statfs(this.dir); return disk.bavail * disk.bsize; }
  /** The press. When it returns, the new app opens as soon as this one is closed; when it throws, nothing changed and
   *  the message says why. */
  async install() {
    if (this.busy) throw Error(LINE.busy);
    const offer = this.offer;
    if (!offer) throw Error('No update is ready.');
    const manual = offer.manual ?? await this.cannot(offer.version);
    if (manual) throw Error(manual);
    this.busy = true;
    try {
      if (!newer(offer.version, this.version)) throw Error('No update is ready.');
      if (await digest(offer.path).catch(() => null) !== offer.file.sha256) {
        await remove(offer.path);
        this.offer = null;
        throw Error(LINE.damaged);
      }
      for (const left of [this.marker, this.marker + '.closed', this.standing, this.back, this.previous]) await remove(left);
      if (this.format === 'appimage') await this.replaceAppImage(offer);
      else if (this.format === 'nsis') await this.startGuard(offer);
      else await this.installPackage(offer);
    } catch (error) {
      if (error.code === 'ENOSPC') throw Error(LINE.space);
      throw error;
    } finally { this.busy = false; }
  }
  /** True once the old app's copy shows its window, however long that takes here; false when the copy closed without one,
   *  or none came within `limit`. */
  async stands(guard) {
    const ended = () => guard.exitCode !== null || guard.signalCode !== null;
    for (const end = Date.now() + this.limit; Date.now() < end; await wait(50)) {
      if (await exists(this.standing)) return true;
      if (ended()) { this.log('App update: the old app’s copy closed before its window was up'); return false; }
    }
    this.log(`App update: the old app’s copy showed no window within ${this.limit / 1000} seconds`);
    return false;
  }
  async failed(version, line = LINE.stopped) {
    const failures = this.state.failures || {};
    await this.save({updating: null, failures: {...failures, [version]: (failures[version] || 0) + 1}});
    return Object.assign(Error(line), {stopped: true});
  }
  async replaceAppImage({version, file, path: from}) {
    const own = await this.ownFile();
    if (!own) throw Error(LINE.moved);
    const fresh = path.join(path.dirname(own), `.${path.basename(own)}.${crypto.randomBytes(4).toString('hex')}`);
    const env = outsideAppImage(this.env);
    try {
      // Beside the old file, so the last step is one rename: at every moment the name holds a whole app.
      await fsp.copyFile(from, fresh, fs.constants.COPYFILE_FICLONE);
      await fsp.chmod(fresh, ((await fsp.stat(own)).mode & 0o777) | 0o100);
      const written = await fsp.open(fresh, 'r');
      try { await written.sync(); } finally { await written.close(); }
      if (await digest(fresh) !== file.sha256) throw Error(LINE.damaged);
      if (await answers(fresh, env, this.log) !== version) throw await this.failed(version);
      await fsp.link(own, this.previous).catch(() => fsp.copyFile(own, this.previous));
      await this.save({updating: {from: this.version, to: version}});
      if (await this.ownFile() !== own) throw Error(LINE.moved);
      await fsp.rename(fresh, own);
    } catch (error) {
      await remove(fresh);
      if (this.state.updating) await this.save({updating: null});
      throw error;
    }
    try {
      await this.cover(this.previous, env);
      await this.reopen(own, env, this.previous);
    } catch (error) {
      this.log('App update: the new app could not be opened: ' + ending(error.message));
      await fsp.writeFile(this.marker, '');
      await fsp.copyFile(this.previous, fresh);
      await fsp.rename(fresh, own);
      throw await this.failed(version);
    }
  }
  async installPackage({version, file, path: from}) {
    const {helper, code, ended} = await this.asRoot([this.format, from, file.sha256, version, this.marker]);
    const {own, others} = await this.heard();
    if (code && code !== 126 && code !== 127) this.log(`App update: ${version} did not go in, so ${this.version} stays.`);
    if (code) {
      for (const line of own) this.log(line);
      this.log(`App update: pkexec ended with ${code}` + (others && ': ' + others));
    }
    // 126: the user closed its window, which changes nothing. 127: refused, or nothing here can ask. KDE's window says
    // "not authorized" too when it is closed, as after three wrong passwords; the system still taking a password (pkcheck
    // answers 2) tells both from a system that refuses this user.
    const refused = code === 127 && /not authorized/i.test(others);
    if (code === 126 || (refused && await this.passwordTaken())) throw Object.assign(Error(LINE.closed), {closed: true});
    if (refused) throw Error(LINE.refused);
    if (code === 127) throw Error(LINE.noPassword);
    if (code) throw await this.failed(version);
    try {
      // The new app must start for this user too, before the open one closes.
      if (await answers(this.program, this.env, this.log) !== version) throw Error('it does not start for this user');
      await this.save({updating: {from: this.version, to: version}});
      await this.cover(path.join(path.sep, 'opt/.Fire-before/root', this.program), this.env);
      await this.reopen(this.program, this.env, String(helper.pid));
    } catch (error) {
      this.log('App update: the new app could not be opened: ' + ending(error.message));
      await fsp.writeFile(this.marker + '.closed', '');  // the helper puts the old one back, and this one stays open
      await ended;
      await fsp.writeFile(this.marker, '');
      throw await this.failed(version);
    }
  }
  /** The helper's log: Fire's own lines, which update-package.sh begins with UPDATE, and the end of what the others said. */
  async heard() {
    const own = [], others = [];
    for (const line of (await fsp.readFile(this.packageLog, 'utf8').catch(() => '')).split('\n')) (line.startsWith(UPDATE) ? own : others).push(line);
    return {own, others: ending(others.join('\n'))};
  }
  /** Runs update-package.sh behind the system's password window. `code` 0: the new package is in, and the helper waits for
   *  the new app's window; anything else: it ended, and nothing changed. `ended` resolves when it has. */
  async asRoot(args) {
    const log = await fsp.open(this.packageLog, 'w', 0o600);
    try {
      const helper = spawn('pkexec', [path.join(this.resources, 'update-package.sh'), ...args], {stdio: ['ignore', 'pipe', log.fd]});
      const ended = new Promise(done => {
        helper.once('error', error => done(error.code ?? 1));
        helper.once('exit', (code, signal) => done(code ?? signal));
      });
      const code = await Promise.race([new Promise(done => helper.stdout.once('data', () => done(0))), ended.then(code => code || 1)]);
      helper.unref();
      return {helper, code, ended};
    } finally { await log.close(); }
  }
  /** Would the system let this user go on with a password? The action is the package's own (packaging/linux/*.policy). */
  passwordTaken() {
    return run('pkcheck', ['--action-id', 'com.elementarycomplexity.fire.update', '--process', String(process.pid)])
      .then(() => true, error => error.code === 2);
  }
  /** Linux: the updating screen, in a window of the old app's own (main.cjs finishing), from before this one closes until a
   *  Fire's window is up. `program`: the old app where it is kept meanwhile. Fire goes on without it when it can't open. */
  async cover(program, env) {
    try { await this.stands(await started(spawn(program, ['--finish-update', ...this.args], {env, detached: true, stdio: 'ignore'}))); }
    catch (error) { this.log('App update: the updating window did not start: ' + error.message); }
  }
  /** The updating window's side: resolves once a Fire's window is up, or none can come any more. */
  async uncovered(limit = 900000) {
    for (const end = Date.now() + limit; Date.now() < end && !await exists(this.marker);) await wait(100);
  }
  /** Linux: a shell that waits for this app to close, then opens the new one. Its text is passed whole, as the AppImage
   *  it comes from is gone by then. */
  async reopen(program, env, previous) {
    const script = await fsp.readFile(path.join(this.resources, 'reopen.sh'), 'utf8');
    await started(spawn('/bin/sh', ['-c', script, 'reopen', String(process.pid), program, this.marker, previous, ...this.args],
      {env, cwd: this.env.HOME || '/', detached: true, stdio: 'ignore'}));
  }
  async startGuard({version, file, path: installer}) {
    const folder = path.dirname(this.program);
    let size = 0;
    for (const entry of await fsp.readdir(folder, {recursive: true, withFileTypes: true}))
      if (entry.isFile()) size += (await fsp.stat(path.join(entry.parentPath, entry.name))).size;
    if (await this.free() < size * 3) throw Error(LINE.space);   // the copy, what the installer unpacks, the new app
    await fsp.cp(folder, this.previous, {recursive: true});
    await fsp.rename(path.join(this.previous, EXE), path.join(this.previous, GUARD));
    for (const [i, key] of REGISTRY.entries()) await run('reg', ['export', key, path.join(this.dir, `registry-${i}.reg`), '/y'], {windowsHide: true});
    const guard = path.join(this.previous, GUARD);
    await this.save({updating: {from: this.version, to: version, pid: process.pid, folder, installer, sha256: file.sha256, args: this.args}});
    try {
      await run('reg', ['add', RUN_ONCE, '/v', 'FireUpdate', '/d', `"${guard}" --finish-update --signed-in`, '/f'], {windowsHide: true});
      const copy = await started(spawn(guard, ['--finish-update'], {cwd: this.previous, detached: true, stdio: 'ignore'}));
      if (await this.stands(copy)) return;
      copy.kill();  // it waits for this app to close before it changes anything, so nothing has changed
    } catch (error) { this.log('App update: the installing copy did not start: ' + error.message); }
    await forgetRunOnce();
    throw await this.failed(version);
  }
  /** Windows, as Fire starts: a power cut left an update half installed, and the installing copy hasn't put it right yet.
   *  True once that copy has heard of this Fire: this one closes, as the copy replaces its files, and the copy opens
   *  Fire at the end. Windows starts the copy itself soon after the sign-in; when it hasn't yet, this Fire does. */
  async recovers(patience = 30000) {
    if (this.platform !== 'win32') return false;
    const guard = path.join(this.previous, GUARD);
    let u;
    try { u = JSON.parse(await fsp.readFile(path.join(this.dir, 'state.json'), 'utf8')).updating; } catch {}
    if (!u?.folder || path.relative(u.folder, path.dirname(this.program)) || await exists(this.back) || !await exists(guard)) return false;
    if (u.to === this.version && await listed() === u.to) return false;  // whole: the copy has opened it, or need not
    const heard = async time => {
      for (const end = Date.now() + time; Date.now() < end; await wait(100)) if (await knock(path.dirname(this.dir))) return true;
      return false;
    };
    // Windows takes the note away as it starts the copy, so there is never a second one.
    const waiting = await run('reg', ['query', RUN_ONCE, '/v', 'FireUpdate'], {windowsHide: true}).then(() => true, () => false);
    if (!waiting && await heard(patience)) return true;
    try {
      // On a disk that can't take the copy's note this would start over with every Fire it opens.
      await fsp.writeFile(this.back, '');
      await fsp.rm(this.back);
      await started(spawn(guard, ['--finish-update', '--signed-in'], {cwd: this.previous, detached: true, stdio: 'ignore'}));
      await forgetRunOnce();
      return await heard(60000);
    } catch (error) { this.log('App update: the installing copy did not start: ' + error.message); return false; }
  }
}

function started(child) {
  return new Promise((done, fail) => {
    child.once('error', fail);
    child.once('spawn', () => { child.unref(); done(child); });
  });
}
const forgetRunOnce = () => run('reg', ['delete', RUN_ONCE, '/v', 'FireUpdate', '/f'], {windowsHide: true}).catch(() => {});
/** The version Windows lists as installed: the installer writes it last, so it stands for a whole install. */
async function listed() {
  try {
    const {stdout} = await run('reg', ['query', UNINSTALL_KEY, '/v', 'DisplayVersion'], {windowsHide: true});
    return /DisplayVersion\s+REG_SZ\s+(\S+)/.exec(stdout)?.[1] ?? null;
  } catch { return null; }
}

/** Windows: where the installing copy answers a Fire started during the update. One per data folder. */
function doorOf(data) {
  const name = 'fire-update-' + crypto.createHash('sha256').update(data.toLowerCase()).digest('hex').slice(0, 16);
  return path.sep === '\\' ? '\\\\.\\pipe\\' + name : path.join(os.tmpdir(), name);  // elsewhere: this file's own tests
}
/** The installing copy's side: from before its window is up until it opens an app. `asked`: a Fire was started. */
class Door {
  constructor(data, knocked = () => {}) { Object.assign(this, {at: doorOf(data), knocked, asked: false, server: null, callers: new Set()}); }
  async hold() {
    if (this.server) return;
    const server = net.createServer(socket => {
      this.callers.add(socket);
      socket.on('error', () => {}).on('close', () => this.callers.delete(socket));
      socket.write('updating');
      this.asked = true;
      this.knocked();
    });
    await new Promise((done, fail) => { server.once('error', fail); server.listen(this.at, done); });
    this.server = server;
  }
  /** Resolves once every Fire that knocked has closed, so none stands in the way of the one opened next. */
  async close() {
    const server = this.server;
    this.server = null;
    if (server) await Promise.race([new Promise(done => server.close(done)), wait(2000)]);
    for (const socket of this.callers) socket.destroy();
  }
}
/** A starting Fire's side: true when an update is being installed, and its window has been brought forward. */
function knock(data) {
  return new Promise(done => {
    const socket = net.connect(doorOf(data));
    socket.once('data', () => { socket.unref(); done(true); });  // open until this Fire has closed
    socket.once('error', () => done(false));
    socket.once('close', () => done(false));
  });
}

/** The installer, run to its end: null when it ended well, else what happened. It can fail to start (Windows throws, or
 *  says so later), end badly, or never end. Its output goes nowhere, so nothing it leaves running holds this up. */
async function installs(installer, limit, running) {
  let timer;
  try {
    // /NCRC: the installer's own check of itself shows a box ("verifying installer") on a slow machine, also when silent.
    // The whole file has just been checked. An install by hand keeps its check and its box.
    const child = spawn(installer, ['/NCRC', '/S', '--updated'], {stdio: 'ignore', windowsHide: true});
    return await new Promise(done => {
      child.once('error', error => done('did not start: ' + error.message));
      child.once('spawn', running);
      child.once('exit', (code, signal) => done(code === 0 ? null : 'ended with ' + (code ?? signal)));
      timer = setTimeout(() => { child.kill(); done(`did not end within ${limit / 1000} seconds`); }, limit);
    });
  } catch (error) { return 'did not start: ' + error.message; } finally { clearTimeout(timer); }
}

/** Windows, in the copy of the old app: run the installer over the closed app, open the new one, and put the old one
 *  back when either doesn't work, whatever went wrong: an app always opens at the end. `signedIn`: Windows runs it after
 *  a restart cut the update off; then it only checks and puts back, and opens nothing, unless the user started Fire
 *  meanwhile (`door`). */
async function finish({data, signedIn = false, log = () => {}, limit = 600000, door = new Door(data)}) {
  const dir = path.join(data, 'app-update');
  const {updating: u} = JSON.parse(await fsp.readFile(path.join(dir, 'state.json'), 'utf8'));
  if (!u) return forgetRunOnce();
  const program = path.join(u.folder, EXE);
  const open = () => spawn(program, u.args || [], {cwd: u.folder, detached: true, stdio: 'ignore'});
  // Once an installer has run, or may have, its program and number can look whole while other files are gone.
  const seen = {touched: signedIn};
  if (signedIn) await remove(path.join(dir, 'standing'));  // the updating window went with the power
  const marker = path.join(dir, 'opened');
  let good = false;
  try { good = await replace({u, seen, program, signedIn, log, limit, door, open, marker}); }
  catch (error) { log(error.message); }
  let whole = true;
  if (!good) {
    log('Putting the old app back');
    await door.hold().catch(error => log(error.message));
    try { if (seen.touched || await listed() !== u.from || await answers(program) !== u.from) await putBack(u.folder, dir, log, door); }
    catch (error) { whole = false; log('The old app is not back: ' + error.message); }
  }
  if (whole) await forgetRunOnce();  // else the next sign-in tries once more
  if (!good) await fsp.writeFile(path.join(dir, 'back'), '').catch(error => log(error.message));
  if (good && !signedIn) return door.close();
  await remove(marker);
  await door.close();
  if (signedIn && !door.asked) return;
  // The updating window stands until this Fire's own is up. One that closes before that is opened once more.
  for (let tries = 0; tries < 2; tries++) {
    if (await windowUp(await started(open()), marker, limit, () => log('Fire showed no window'))) return;
  }
}
/** Waits for the window of the Fire just opened; true when it is up. `late`: it is still open after the limit, without one. */
async function windowUp(child, marker, limit, late) {
  let closed = child.exitCode !== null;
  child.once('error', () => { closed = true; });
  child.once('exit', () => { closed = true; });
  for (const end = Date.now() + limit; !closed && !await exists(marker); await wait(250))
    if (Date.now() > end) { late(); break; }
  // Closed at once can also mean another window of the same app was already opening.
  for (const end = Date.now() + 15000; !await exists(marker) && Date.now() < end;) await wait(250);
  return exists(marker);
}
/** True when the new app is in place and, unless `signedIn`, its window has been up. */
async function replace({u, seen, program, signedIn, log, limit, door, open, marker}) {
  if (!signedIn) {
    for (const end = Date.now() + 60000; alive(u.pid) && Date.now() < end;) await wait(200);
    // It said it would close. The installer ends a Fire that is still open as well.
    if (alive(u.pid)) { log('Fire was still open, and is closed now'); process.kill(u.pid); await wait(2000); }
    if (await digest(u.installer).catch(() => null) !== u.sha256) { log('The installer changed after it was checked'); return false; }
    const problem = await installs(u.installer, limit, () => { seen.touched = true; });
    if (problem) { log('The installer ' + problem); return false; }
  }
  if (await listed() !== u.to || await answers(program) !== u.to) { log('The new app is not whole'); return false; }
  if (signedIn) return true;
  await door.close();
  const child = open();
  const up = await windowUp(child, marker, limit, () => { log('The new app showed no window'); child.kill(); });
  child.unref();
  return up;
}
/** Windows: ends every Fire that runs from this very file, no other program of that name. True when there was one. */
async function endFires(program, log) {
  try {
    const {stdout} = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-Process Fire -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:FIRE_PROGRAM } | ForEach-Object { $_.Id; Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }"],
      {windowsHide: true, timeout: 60000, env: {...process.env, FIRE_PROGRAM: program}});
    return !!stdout.trim();
  } catch (error) { log('Ending Fire: ' + ending(error.stderr || error.message)); return false; }
}
async function putBack(folder, dir, log, door) {
  const previous = path.join(dir, 'previous');
  for (let tries = 1; ; tries++) {
    try {
      await fsp.cp(previous, folder, {recursive: true, force: true, filter: file => path.basename(file) !== GUARD});
      await fsp.copyFile(path.join(previous, GUARD), path.join(folder, EXE));
      break;
    } catch (error) {
      log('Putting it back: ' + error.message);
      if (tries >= 40) throw error;
      // A Fire the user started has these files open. One that knocked is closing by itself; PowerShell alone can take
      // half a minute to start on a slow machine. One that stays runs from half of each app: it can't go on, and Fire opens
      // in its place.
      if (error.code === 'EBUSY') door.asked = true;
      if (tries <= 10) { await wait(500); continue; }
      if (await endFires(path.join(folder, EXE), log)) door.asked = true;
      await wait(1000);
    }
  }
  for (const i of REGISTRY.keys()) await run('reg', ['import', path.join(dir, `registry-${i}.reg`)], {windowsHide: true}).catch(error => log(error.message));
}

module.exports = {AppUpdate, finish, Door, knock, readAnnouncement, installedAs, outsideAppImage, newer, GUID, LINE, DOWNLOADS};
