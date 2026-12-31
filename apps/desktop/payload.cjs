const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const tar = require('tar');

const keys = [
  'BzHRHQgCXpL3jHCX/Fg2JBuYD2Gl+3meo0bvMVXLcas=',
  'YJuhOptjtv83fV3KPHjKm/R6Z01ZvYWW1m3C8wpYLo4=',
].map(raw => crypto.createPublicKey({format: 'der', type: 'spki', key: Buffer.concat([
  Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(raw, 'base64'),
])}));

function verify(bytes, signature) {
  const sig = Buffer.from(signature, 'base64');
  if (!keys.some(key => crypto.verify(null, bytes, key, sig))) throw Error('Invalid payload signature');
}

// What a signed envelope holds, once one of Fire's keys signed it: a payload's manifest here, the app's own
// announcement in app-update.cjs.
function openSigned(bytes) {
  const envelope = JSON.parse(bytes);
  const content = Buffer.from(envelope.content, 'base64');
  verify(content, envelope.signature);
  return JSON.parse(content);
}

function readManifest(bytes, target) {
  const m = openSigned(bytes);
  if (m.target !== target || !/^[a-f0-9]{40,64}$/.test(m.version) || !/^[a-f0-9]{64}$/.test(m.sha256)
      || !Number.isSafeInteger(m.sequence) || m.sequence < 1 || !Number.isSafeInteger(m.bytes)
      || m.bytes <= 0 || m.bytes > 512 * 1024 ** 2 || !/^\d+(\.\d+)*$/.test(m.minimumShell)
      || !Array.isArray(m.archives) || !m.archives.every(url => new URL(url).protocol === 'https:')) {
    throw Error('Invalid payload manifest');
  }
  return m;
}

function compatible(release, version) {
  const current = version.split('.').map(Number);
  const minimum = release.minimumShell.split('.').map(Number);
  for (let i = 0; i < Math.max(current.length, minimum.length); i++) {
    const difference = (current[i] || 0) - (minimum[i] || 0);
    if (difference) return difference > 0;
  }
  return true;
}

async function install(root, m, archive) {
  if (archive.length !== m.bytes || crypto.createHash('sha256').update(archive).digest('hex') !== m.sha256) {
    throw Error('Payload archive digest mismatch');
  }
  verify(archive, m.archiveSignature);
  const dest = path.join(root, m.version);
  try { await fs.access(path.join(dest, 'web/index.html')); return; } catch {}
  const tmp = await fs.mkdtemp(path.join(root, '.install-'));
  try {
    const file = path.join(tmp, 'archive');
    const tree = path.join(tmp, 'tree');
    await fs.mkdir(tree);
    await fs.writeFile(file, archive);
    await tar.x({file, cwd: tree, strict: true, filter(name, entry) {
      if (!['File','Directory'].includes(entry.type) || name.includes('\\') || name.includes(':')
          || name.startsWith('/') || name.split('/').includes('..')) throw Error('Unsafe payload member');
      return true;
    }});
    await fs.access(path.join(tree, 'engine/fire_engine/__main__.pyc'));
    await fs.access(path.join(tree, 'web/index.html'));
    await fs.rename(tree, dest);
  } finally { await fs.rm(tmp, {recursive: true, force: true}); }
}

const FEEDS = ['https://github.com/elcocoel/fire-releases/releases/latest/download/'];

class Payloads {
  constructor(root, seed, target, shell, feeds = FEEDS) {
    this.writes = Promise.resolve();
    Object.assign(this, {root, seed, target, shell, feeds, state: {}, newest: null, reason: '', staging: null, page: null});
  }
  save(patch) {
    const operation = this.writes.then(() => this.writeState(patch));
    this.writes = operation.catch(() => {});
    return operation;
  }
  async writeState(patch) {
    const next = {...this.state, ...patch};
    const name = path.join(this.root, 'versions.json');
    await fs.writeFile(name + '.new', JSON.stringify(next), {mode: 0o600});
    await fs.rename(name + '.new', name);
    this.state = next;
  }
  async load() {
    await fs.mkdir(this.root, {recursive: true, mode: 0o700});
    try { this.state = JSON.parse(await fs.readFile(path.join(this.root, 'versions.json'))); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  async seedManifest() {
    return readManifest(await fs.readFile(path.join(this.seed, 'manifest-' + this.target + '.json')), this.target);
  }
  // A staged update switches at launch (this launch may have staged the newest one); the app's own payload replaces
  // what runs when it is newer than anything offered here so far. `sequence` is that mark: a release at or below it is
  // never taken again. A return to an older version lowers it to that version's, and raises it back over the version
  // left behind only once the one returned to has worked (painted): a release blocks nothing when every version fails
  // here, or when its setup only lacked a connection.
  async prepare() {
    await this.load();
    const m = await this.seedManifest();
    if (!compatible(m, this.shell)) throw Error('This payload needs a newer shell');
    if (this.state.staged) await this.save({current: this.state.staged, staged: null});
    if (!this.state.current || m.sequence > (this.state.sequence || 0)) {
      await install(this.root, m, await fs.readFile(path.join(this.seed, this.filename(m))));
      await this.save({current: m.version, sequence: m.sequence, staged: null, sequences: this.known(m)});
    }
  }
  known(...releases) {
    return Object.fromEntries([...Object.entries(this.state.sequences || {}),
      ...releases.map(m => [m.version, m.sequence])].slice(-16));
  }
  // Every launch, under the splash (one behaviour): a release newer than anything here (what
  // runs, what is staged, the app's own) is downloaded, verified and staged, its share shown; prepare() then starts on
  // it. A slow connection is waited out; no network, or nothing newer, and the launch goes on with what it has. A
  // first launch keeps the app's own payload beside it to go back to.
  async prepareNewest(share = () => {}) {
    await this.load();
    const own = await this.seedManifest();
    const m = await this.latest(8000);
    const mark = Math.max(this.state.sequence || 0, this.state.blame || 0, own.sequence);
    if (!m || m.sequence <= mark || !compatible(m, this.shell)) return false;
    if (!await this.download(m, share)) return false;
    if (this.state.current) {
      await this.save({staged: m.version, sequence: m.sequence, sequences: this.known(m)});
      return true;
    }
    await install(this.root, own, await fs.readFile(path.join(this.seed, this.filename(own))));
    await this.save({staged: m.version, sequence: m.sequence, previous: own.version, sequences: this.known(own, m)});
    return true;
  }
  /** The running payload for a person's report: its release's number (web/release.json, tools/release/stage.sh) beside its commit. */
  name() {
    const current = this.state?.current;
    if (!current) return 'no payload';
    try {
      const {release} = JSON.parse(readFileSync(path.join(this.root, current, 'web/release.json'), 'utf8'));
      if (/^\d+\.\d+\.\d+$/.test(release)) return `release ${release} (${current})`;
    } catch {}
    return current;
  }
  // Whether the staged release changes only the page: every file outside web/ is the same in both version folders.
  // Then the running engine serves it (fire_engine/update_routes.py page_root) and a hard reload applies it; anything
  // else is a restart. Worked out from what the two releases contain, never labelled by hand.
  async onlyPage(running, next) {
    if (!running || !next || running === next) return false;
    const files = async (version) => {
      const base = path.join(this.root, version);
      const found = new Map();
      const walk = async (folder) => {
        for (const entry of await fs.readdir(folder, {withFileTypes: true})) {
          const full = path.join(folder, entry.name);
          const relative = path.relative(base, full).split(path.sep).join('/');
          if (relative === 'web' || relative === 'manifest.json') continue;
          if (entry.isDirectory()) await walk(full);
          else if (entry.isFile()) found.set(relative, full);
        }
      };
      await walk(base);
      return found;
    };
    try {
      const [before, after] = await Promise.all([files(running), files(next)]);
      if (before.size !== after.size) return false;
      for (const [relative, file] of before) {
        const other = after.get(relative);
        if (!other) return false;
        const [a, b] = await Promise.all([fs.readFile(file), fs.readFile(other)]);
        if (!a.equals(b)) return false;
      }
      return true;
    } catch { return false; }
  }
  filename(m) { return 'payload-' + this.target + '-' + m.version + '.tar.gz'; }
  // The version running worked through probation: remember it, keep the one before it to go back to (a first launch's
  // own payload included), and block the version a return left behind.
  async painted() {
    const patch = {};
    if (this.state.current !== this.state.good)
      Object.assign(patch, {previous: this.state.good || this.state.previous, good: this.state.current});
    if (this.state.blame) Object.assign(patch, {sequence: Math.max(this.state.sequence || 0, this.state.blame), blame: null});
    if (this.state.setupFailures?.[this.state.current]) {  // R3: a version that works starts clean
      const counts = {...this.state.setupFailures};
      delete counts[this.state.current];
      patch.setupFailures = counts;
    }
    if (Object.keys(patch).length) await this.save(patch);
  }
  // R2: the version returned to failed its own streak too, so the fault is likely the machine's: blame nobody.
  async clearBlame() {
    if (this.state.blame != null) await this.save({blame: null});
  }
  // Go back to the last version that worked. `reject`: the version left behind is blocked once the one returned to
  // works; without it (setup couldn't finish) the left one is offered again. An old versions.json without sequences
  // keeps the mark where it was, as before.
  async rollback({reject = true} = {}) {
    const version = [this.state.good, this.state.previous].find(v => v && v !== this.state.current);
    if (!version) return false;
    const mark = this.state.sequence || 0;
    const back = this.state.sequences?.[version];
    await this.save({current: version, staged: null, sequence: back ?? mark, blame: reject && back != null ? mark : null});
    return true;
  }
  // Launches in which a version's setup failed while online (bounded like the Mac's: two, then it is left).
  async countSetupFailure(version) {
    const counts = {...(this.state.setupFailures || {})};
    counts[version] = (counts[version] || 0) + 1;
    await this.save({setupFailures: Object.fromEntries(Object.entries(counts).slice(-16))});
    return counts[version];
  }
  // The newest release seen, while it is one to take. Asked for each time: a return to an older version (rollback) makes
  // the one left behind an update again, unless it is blamed: that one isn't offered while its blame is pending either.
  get offer() {
    return this.newest && this.newest.sequence > Math.max(this.state.sequence || 0, this.state.blame || 0) ? this.newest : null;
  }
  async latest(timeout = 10000) {
    for (const base of this.feeds) {
      try {
        const res = await fetch(base + 'fire-manifest-' + this.target + '.json',
          {signal: AbortSignal.timeout(timeout), cache: 'no-store', headers: {'Cache-Control': 'no-cache'}});
        if (!res.ok) continue;
        return this.newest = readManifest(await res.text(), this.target);
      } catch {}
    }
    return null;
  }
  async check() { return !!await this.latest(); }
  // One archive at a time, read as it arrives: `share` gets the part done (the manifest names the size). A connection
  // that sends nothing for 15 s gives up; a slow one is waited out.
  async download(m, share = () => {}) {
    for (const url of m.archives) {
      const stop = new AbortController();
      let idle;
      const alive = () => { clearTimeout(idle); idle = setTimeout(() => stop.abort(), 15000); };
      try {
        alive();
        const res = await fetch(url, {signal: stop.signal});
        if (!res.ok || !res.body) continue;
        const parts = [];
        let done = 0;
        for await (const part of res.body) {
          alive();
          parts.push(Buffer.from(part));
          done += part.length;
          share(Math.min(1, done / m.bytes));
        }
        clearTimeout(idle);
        await install(this.root, m, Buffer.concat(parts));
        return true;
      } catch {} finally { clearTimeout(idle); }
    }
    return false;
  }
  // What the page reads. `restart`: a payload is staged; `page`: it changes only the page (worked out when it was
  // staged), so the update link's click reloads the page instead of restarting.
  status() {
    const staged = this.state.staged;
    return {available: !!this.offer, needsShell: !!this.offer && !compatible(this.offer, this.shell),
      restart: !!staged, page: !!staged && this.page?.staged === staged && this.page?.current === this.state.current
        && this.page.only, downloadPage: 'https://github.com/elcocoel/fire-releases/releases/latest'};
  }
  // The update link's click on a page-only release: it becomes current while the engine runs.
  async applyPage() {
    if (!this.status().page) return false;
    await this.save({current: this.state.staged, staged: null});
    return true;
  }
  // Download, verify and stage the offered release; the latest alias can move while an offer waits, so look again
  // first. A second caller shares the first one's download.
  stage() {
    if (!this.staging) this.staging = this.stageNow().finally(() => { this.staging = null; });
    return this.staging;
  }
  async stageNow() {
    await this.check();
    const m = this.offer;
    if (!m) return this.status();
    if (!compatible(m, this.shell)) throw Error('No compatible update available');
    if (!await this.download(m)) throw Error('Could not download and verify the update');
    await this.save({staged: m.version, sequence: m.sequence, sequences: this.known(m)});
    this.page = {current: this.state.current, staged: m.version, only: await this.onlyPage(this.state.current, m.version)};
    return this.status();
  }
}
module.exports = {Payloads, openSigned, readManifest, install, compatible, FEEDS};
