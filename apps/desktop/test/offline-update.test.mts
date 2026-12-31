// Windows and Linux: an update that needs a package this machine doesn't have, without internet. The release that ran
// opens at the first try, as on the Mac (engine/start), and the update is taken once the internet is there. The shell's
// real main.cjs, payload.cjs and broker.py run (offline-fixture.cjs); each release's engine is a few lines that stop as
// fire_engine/desktop_start.py does (engine/tests/test_update_offline.py holds what it says) or answer as Fire.
//   tsx --test apps/desktop/test/offline-update.test.mts
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const { UNREACHED, SILENT, DROPPED, BUSY } = createRequire(import.meta.url)('../said.cjs');
const PYTHON = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
const ONE = '1'.repeat(40), TWO = '2'.repeat(40);
const WAITING = 'Waiting for the internet…';

/** What stops a release's setup: `down` and `slow` are what it says on such a network; `always` stops it on any.
 *  `setsUp`: it stops at nothing, and says what a release does on its way. */
type Stop = { down?: string; slow?: string; always?: string; exit?: number; setsUp?: boolean };
const ENGINE = `
import json, os, socket, sys, time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
root, version = Path(os.environ["LAUNCH_ROOT"]), os.environ["FIRE_PAYLOAD_VERSION"]
with (root / "starts").open("a") as log: log.write(json.dumps([version, time.time() * 1000]) + "\\n")
stop = json.loads(Path("stop.json").read_text())
said = stop.get((root / "network").read_text(), stop.get("always"))
if said is not None:
    print("progress: First-time setup…", flush=True)
    if said: print("stopped: " + said, flush=True)
    sys.exit(stop.get("exit", 78))
port = os.environ["FIRE_PORT"]
if stop.get("setsUp"): print("progress: First-time setup…", flush=True); time.sleep(0.2)
print(f"progress: Starting Fire on port {port}...\\nprogress: Starting…", flush=True)
time.sleep(0.2)  # the splash has shown that line before the page is there, also on a busy machine
if stop.get("setsUp"): print("progress: Connecting to Mango", flush=True); time.sleep(0.2)
class Fire(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        body = json.dumps({"origins": {"fire": f"http://127.0.0.1:{port}"}}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
server = HTTPServer(("127.0.0.1", int(port)), Fire, bind_and_activate=False)
server.socket = socket.socket(fileno=0)
server.serve_forever()
`;

let next = 18999;
/** A port of the account's range for each launch here: never the first ones, an installed Fire's. */
async function port(): Promise<number> {
  for (;;) {
    const number = next--;
    assert(number > 18900, 'no free test port');
    const server = net.createServer();
    const free = await new Promise<boolean>((done) => server.once('error', () => done(false)).listen(number, '127.0.0.1', () => done(true)));
    if (free) { await new Promise((done) => server.close(done)); return number; }
  }
}

/** A machine with the app installed (its own payload is release one) and this versions.json; `two` is on the feed. */
async function machine(as: 'win32' | 'linux', state: object | null, stops: { one?: Stop; two?: Stop }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fire-offline-')));
  const target = as === 'win32' ? 'win-x64' : 'linux-x64', data = path.join(root, 'data/Fire');
  const release = (version: string, sequence: number, stop: Stop, folder: string, names: [string, string]) => {
    const tree = path.join(root, 'trees', version);
    fs.mkdirSync(path.join(tree, 'engine/fire_engine'), { recursive: true });
    fs.mkdirSync(path.join(tree, 'web'));
    fs.writeFileSync(path.join(tree, 'web/index.html'), '');
    fs.writeFileSync(path.join(tree, 'engine/stop.json'), JSON.stringify(stop));
    fs.writeFileSync(path.join(tree, 'engine/fire_engine/__main__.pyc'), '');
    fs.writeFileSync(path.join(tree, 'engine/fire_engine/desktop_start.py'), ENGINE);
    fs.mkdirSync(folder, { recursive: true });
    execFileSync('tar', ['-czf', path.join(folder, names[1]), '-C', tree, 'engine', 'web'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    const archive = fs.readFileSync(path.join(folder, names[1]));
    const content = { version, sequence, target, sha256: crypto.createHash('sha256').update(archive).digest('hex'), bytes: archive.length,
      minimumShell: '0.1', archives: ['https://feed.invalid/' + names[1]], archiveSignature: '' };
    fs.writeFileSync(path.join(folder, names[0]), JSON.stringify({ content: Buffer.from(JSON.stringify(content)).toString('base64'), signature: '' }));
    return tree;
  };
  const resources = path.join(root, 'resources');
  const one = release(ONE, 1, stops.one ?? {}, path.join(resources, 'FirstPayload'), [`manifest-${target}.json`, `payload-${target}-${ONE}.tar.gz`]);
  const two = release(TWO, 2, stops.two ?? {}, path.join(root, 'feed'), [`fire-manifest-${target}.json`, `payload-${target}-${TWO}.tar.gz`]);
  execFileSync(PYTHON, ['-c', 'import py_compile, sys; py_compile.compile(sys.argv[1], cfile=sys.argv[2])', path.join(here, '../broker.py'), path.join(resources, 'broker.pyc')]);
  fs.mkdirSync(path.join(data, 'payload'), { recursive: true });
  fs.writeFileSync(path.join(data, 'port'), `${await port()}\n`);
  if (state) {
    fs.renameSync(one, path.join(data, 'payload', ONE));
    fs.renameSync(two, path.join(data, 'payload', TWO));
    fs.writeFileSync(path.join(data, 'payload/versions.json'), JSON.stringify(state));
  }
  return {
    state: () => JSON.parse(fs.readFileSync(path.join(data, 'payload/versions.json'), 'utf8')),
    /** Opens Fire on this network until its page is there: the releases it started, what the splash said, the seconds.
     *  `back`: the internet is there again once the splash says it waits. */
    async open(network: string, back = false) {
      fs.writeFileSync(path.join(root, 'network'), network);
      fs.rmSync(path.join(root, 'starts'), { force: true });
      const { stdout } = await promisify(execFile)(process.execPath, [path.join(here, 'offline-fixture.cjs')], { timeout: 60000,
        env: { PATH: process.env.PATH, HOME: root, LAUNCH_ROOT: root, LAUNCH_AS: as, LAUNCH_PYTHON: PYTHON, LOCALAPPDATA: path.join(root, 'data'),
          XDG_DATA_HOME: path.join(root, 'data'), XDG_STATE_HOME: path.join(root, 'state'), XDG_CACHE_HOME: path.join(root, 'cache'),
          ...(back && { LAUNCH_BACK: '1' }) } });
      const seen = JSON.parse(stdout.trim().split('\n').at(-1)!);
      const starts = fs.readFileSync(path.join(root, 'starts'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as [string, number]);
      return { seconds: seen.page / 1000, update: seen.update, dialog: seen.dialog, said: seen.lines.map((l: { line: string }) => l.line) as string[],
        ran: starts.map(([version]) => ({ [ONE]: 'one', [TWO]: 'two' })[version]), gaps: starts.slice(1).map(([, at], i) => (at - starts[i][1]) / 1000) };
    },
    gone: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
/** Release one worked here, and two waits for the next start. */
const UPDATED = { current: ONE, good: ONE, staged: TWO, sequence: 2, sequences: { [ONE]: 1, [TWO]: 2 } };
const NEEDS = { down: UNREACHED, slow: SILENT };

describe('an update without the internet it needs', { concurrency: 7 }, () => {
  for (const as of ['win32', 'linux'] as const) {
    test(`${as}: no internet: the last release opens at the first try, and the update comes with the internet`, async (t) => {
      const it = await machine(as, UPDATED, { two: NEEDS });
      try {
        const offline = await it.open('down');
        t.diagnostic(`${offline.seconds.toFixed(1)} s on the splash: ${offline.said.join(' / ')}`);
        assert.deepEqual(offline.ran, ['two', 'one']);
        assert(!offline.said.includes(WAITING), offline.said.join(' / '));
        assert(offline.seconds < 5, `${offline.seconds} s`);
        const { current, staged, sequence, blame, setupFailures } = it.state();
        assert.deepEqual({ current, staged, sequence, blame, setupFailures }, { current: ONE, staged: null, sequence: 1, blame: null, setupFailures: undefined });
        const online = await it.open('up');
        assert.deepEqual(online.ran, ['two'], 'taken at the next start with internet');
        assert.equal(it.state().current, TWO);
      } finally { it.gone(); }
    });

    for (const [name, said] of [['slow', SILENT], ['dropped', DROPPED], ['busy', BUSY]] as const) {
      test(`${as}: a ${name} connection is tried again, as before`, async () => {
        const it = await machine(as, UPDATED, { two: { slow: said } });
        try {
          const seen = await it.open('slow', true);
          assert.deepEqual(seen.ran, ['two', 'two']);
          assert(seen.gaps[0] >= 4.8, `${seen.gaps[0]} s between`);
          assert(seen.said.includes(said.split('. ')[0] + '. Trying again…'), seen.said.join(' / '));
        } finally { it.gone(); }
      });
    }

    test(`${as}: a first install without internet waits for it: nothing has worked here yet`, async () => {
      // The app's own payload alone; and beside the newest one, downloaded before the internet went.
      for (const state of [null, { current: TWO, previous: ONE, sequence: 2, sequences: { [ONE]: 1, [TWO]: 2 } }]) {
        const it = await machine(as, state, { one: NEEDS, two: NEEDS });
        try {
          const seen = await it.open('down', true);
          assert.deepEqual(seen.ran, state ? ['two', 'two'] : ['one', 'one']);
          assert(seen.said.includes(WAITING) && seen.gaps[0] >= 4.8, `${seen.said.join(' / ')}, ${seen.gaps[0]} s`);
        } finally { it.gone(); }
      }
    });

    test(`${as}: an update says one thing until its page is there; a first setup says it is one`, async () => {
      for (const [state, said] of [[UPDATED, ['Starting…', 'Updating…']],
        [null, ['Starting…', 'Updating…', 'Starting…', 'First-time setup…',  // the newest release comes first
          'Starting…', 'Connecting to Mango']],
        [{ ...UPDATED, staged: null, current: TWO, good: TWO }, ['Starting…', 'First-time setup…', 'Starting…', 'Connecting to Mango']]] as const) {
        const it = await machine(as, state, { one: { setsUp: true }, two: { setsUp: true } });
        try { assert.deepEqual((await it.open('up')).said, said); } finally { it.gone(); }
      }
    });

    test(`${as}: after an update that failed, the last release starts under its own words`, async () => {
      const it = await machine(as, UPDATED, { two: NEEDS });
      try { assert.deepEqual((await it.open('down')).said, ['Starting…', 'Updating…', 'Starting…']); } finally { it.gone(); }
    });

    test(`${as}: after going back for want of a package, the page hears that the update is there`, async () => {
      // The releases answer, the packages don't: the app looked while the newer release still ran.
      const it = await machine(as, UPDATED, { two: { slow: UNREACHED } });
      try {
        const seen = await it.open('slow');
        assert.deepEqual([seen.ran, seen.update.available, seen.update.restart], [['two', 'one'], true, false]);
      } finally { it.gone(); }
      const newest = await machine(as, { ...UPDATED, staged: null, current: TWO, good: TWO }, {});
      try { assert.equal((await newest.open('up')).update.available, false); } finally { newest.gone(); }
    });

    test(`${as}: a release that fails for another reason keeps its tries, then the last one opens`, async () => {
      for (const [stop, blame, tries] of [[{ always: '' }, null, [5, 10]], [{ always: '', exit: 1 }, 2, [1, 2]]] as const) {
        const it = await machine(as, UPDATED, { two: stop });
        try {
          const seen = await it.open('up');
          assert.deepEqual(seen.ran, ['two', 'two', 'two', 'one']);
          tries.forEach((wait, i) => assert(seen.gaps[i] >= wait - 0.2, `${seen.gaps} s between`));
          assert.equal(it.state().blame, blame);
        } finally { it.gone(); }
      }
    });

    test(`${as}: when the last release can't open without internet either, it goes back once and waits`, async () => {
      const it = await machine(as, UPDATED, { one: NEEDS, two: NEEDS });
      try {
        const seen = await it.open('down', true);
        assert.deepEqual(seen.ran, ['two', 'one', 'one']);
        assert(seen.said.includes(WAITING));
      } finally { it.gone(); }
    });
  }
});
