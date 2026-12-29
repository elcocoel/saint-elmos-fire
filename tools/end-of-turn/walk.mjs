#!/usr/bin/env node
// On which computers the end of turn asking costs time (README.md). It is tools/arm-trial/waits/walk.mjs with a third sentence,
// one busy program beside Fire, fewer processors for Fire, and Macs. The public Fire is installed from its public file, opened
// and spoken to, with clocks laid beside it (fire_times.py). Every time goes to SPEED_OUT/results.json as it is measured.
// It ends by itself before SPEED_MINUTES are over, also when Fire hangs, and always with 0: a fault is a line in the result.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {randomUUID} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from '../speed-check/node_modules/playwright-core/index.mjs';
import {PORT, REPLY, startModel} from '../speed-check/model.mjs';
import {instruments} from '../speed-check/page.mjs';
import {direct} from './direct.mjs';

const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
const MINE = path.dirname(fileURLToPath(import.meta.url));
const HERE = path.join(MINE, '../speed-check');
const OUT = path.resolve(process.env.SPEED_OUT);
const MINUTES = Number(process.env.SPEED_MINUTES ?? 100);
const TURNS = Number(process.env.SPEED_TURNS ?? 10); // counted ones; the first turn comes on top and stands apart
const RUN = JSON.parse(fs.readFileSync(path.join(HERE, 'run.json'), 'utf8')); // which Fire this is about: README.md
RUN.mac = RUN.windows.replace('Fire-Setup-x64.exe', 'Fire-0.2.9-13.zip'); // the app itself, for its own uv; it isn't opened
const WANTED = RUN.version; // by its commit
const LINK = process.env.SPEED_LINK ?? RUN[WIN ? 'windows' : MAC ? 'mac' : os.arch() === 'arm64' ? 'linux-arm64' : 'linux'];
const FILE = decodeURIComponent(new URL(LINK).pathname.split('/').at(-1));
const END = Date.now() + (MINUTES - 5) * 60_000;
const HOME = os.homedir();
// On a Mac Fire runs in a home folder of its own; the person's Fire is never touched.
if (MAC && !process.env.GITHUB_ACTIONS && HOME === os.userInfo().homedir) { console.log('HOME must be a scratch folder here'); process.exit(1); }
const DATA = WIN ? path.join(process.env.LOCALAPPDATA, 'Fire') : MAC ? path.join(HOME, 'Library/Application Support/Fire') : path.join(HOME, '.local/share/Fire');
const LOG = WIN ? path.join(DATA, 'logs/engine.log') : MAC ? path.join(HOME, 'Library/Logs/Fire/engine.log') : path.join(HOME, '.local/state/Fire/logs/engine.log');
const PROGRAM = WIN ? path.join(process.env.LOCALAPPDATA, 'Programs/fire-desktop/Fire.exe') : '/opt/Fire/fire-desktop';
const SENTENCES = {
  short: path.join(HERE, '../../engine/fire_engine/boxes/samples/check.wav'),
  long: path.join(HERE, 'twelve-seconds.wav'),
  unfinished: path.join(MINE, 'unfinished.wav'),
};
// Fire gets a person's environment: none of the build machine's own variables.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => (MAC ? /^(HOME|USER|LOGNAME|LANG|TMPDIR|SHELL)$/ : /^(?!GITHUB_|RUNNER_|ACTIONS_|CI$|SPEED_|FIRE_|NODE_)/).test(k)));
if (MAC) ENV.PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`;

fs.mkdirSync(OUT, {recursive: true});
const result = {name: RUN.name, file: FILE, system: null, machine: null, launches: [], installs: [], series: [], alone: {}, library: {}, notes: [], ended: null};
const save = () => fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(result, null, 1));
const say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
const fault = (line) => { result.notes.push(line); save(); say(`FAULT ${line}`); };
const seconds = (from, to = Date.now()) => Math.round((to - from) / 10) / 100;
const run = (program, args, options = {}) => {
  const r = spawnSync(program, args, {encoding: 'utf8', env: ENV, timeout: 600_000, maxBuffer: 1e8, windowsHide: true, ...options});
  return {code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? r.error?.message ?? '').trim()};
};
const powershell = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {timeout: 60_000});
async function until(ask, {within, every = 250}) {
  for (const end = Math.min(Date.now() + within * 1000, END); Date.now() < end; await sleep(every)) { const got = await ask(); if (got) return got; }
  return null;
}
/** A page that hangs never answers: whoever asks it something waits this long and no longer. */
const atMost = (seconds, promise, instead) => Promise.race([promise, sleep(seconds * 1000).then(() => { if (instead instanceof Error) throw instead; return instead; })]);
const version = () => { try { if (MAC) return fs.readlinkSync(path.join(DATA, 'payload/current')); return JSON.parse(fs.readFileSync(path.join(DATA, 'payload/versions.json'), 'utf8')).current; } catch { return null; } };
const logLines = (from = 0) => { try { return fs.readFileSync(LOG, 'utf8').slice(from); } catch { return ''; } };

let mac = null, busy = null, child = null, browser = null, page = null, model = null;
const calls = [];

/** Fire's programs that still run, by number. */
function running() {
  if (MAC) return run('ps', ['-axo', 'pid=,command=']).out.split('\n').filter((l) => l.includes(`${DATA}/`) || l.includes(`${HOME}/.local/`)).map((l) => parseInt(l, 10)).filter((pid) => pid !== process.pid);
  const r = WIN
    ? powershell(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${DATA}\\*' -or $_.ExecutablePath -like '${path.dirname(PROGRAM)}\\*' } | ForEach-Object { $_.ProcessId }`)
    : run('bash', ['-c', `pgrep -u ${process.getuid()} -f '^(/opt/Fire/|${DATA}/)'`]);
  return r.out.split(/\s+/).filter(Boolean).map(Number);
}
const named = (pids) => (WIN ? powershell(`Get-Process -Id ${pids.join(',') || 0} -EA 0 | ForEach-Object { $_.ProcessName }`) : run('ps', ['-o', 'args=', '-p', pids.join(',') || '0'])).out.replaceAll(HOME, '~').split(/\r?\n/).map((l) => l.slice(0, 160)).join(' | ');
function kill() { for (const pid of running()) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } }

// Whatever hangs, this ends the walk in time with what it has.
setTimeout(() => {
  fault('The time for this machine was over; what was measured until then is written down.');
  result.ended = 'out of time';
  save();
  try { kill(); } finally { process.exit(0); }
}, END + 60_000 - Date.now()).unref();

async function theMachine() {
  if (MAC) {
    const of = (name) => run('sysctl', ['-n', name]).out;
    const kinds = [0, 1, 2].map((n) => [of(`hw.perflevel${n}.physicalcpu`), of(`hw.perflevel${n}.name`)]).filter(([n]) => Number(n)).map((k) => k.join(' '));
    result.system = `macOS ${run('sw_vers', ['-productVersion']).out}, ${os.arch()}`;
    result.machine = `${of('machdep.cpu.brand_string')}, ${os.cpus().length} processors (${kinds.join(', ')}), ${Math.round(os.totalmem() / 2 ** 30)} GB memory`;
    save();
    say(`${result.system}: ${result.machine}`);
    return;
  }
  const cores = WIN
    ? powershell('$p=@(Get-CimInstance Win32_Processor); "$(($p | Measure-Object NumberOfCores -Sum).Sum)"').out
    : run('bash', ['-c', "lscpu -p=CORE,SOCKET | grep -v '^#' | sort -u | wc -l"]).out;
  const name = WIN ? powershell('(Get-CimInstance Win32_OperatingSystem).Caption').out : run('bash', ['-c', '. /etc/os-release; echo "$PRETTY_NAME"']).out;
  result.system = `${name}, ${os.arch()}`;
  const named = os.cpus()[0]?.model?.trim(); // Linux on ARM has a number there, and lscpu the name
  const chip = (named && named !== 'unknown') || WIN ? named : run('bash', ['-c', "lscpu | sed -n 's/^Model name: *//p' | head -1"]).out;
  result.kinds = WIN ? '' : run('bash', ['-c', "lscpu | grep -E '^(CPU family|Model|Stepping|CPU max MHz|L2|L3)'; grep -m1 -oE 'flags.*|Features.*' /proc/cpuinfo | tr ' ' '\\n' | grep -E '^(avx2|avx512f|avx512_vnni|avx_vnni|amx_int8|asimddp|i8mm|sve)$' | tr '\\n' ' '"]).out;
  // The processors in the order a smaller machine gets them: one of every core first.
  const at = WIN ? [] : run('bash', ['-c', "lscpu -p=CPU,CORE | grep -v '^#'"]).out.split('\n').map((l) => l.split(',').map(Number));
  const firsts = WIN ? os.cpus().map((_, i) => i).filter((i) => i % (os.cpus().length / Number(cores)) === 0) : at.filter(([, core], i) => at.findIndex((o) => o[1] === core) === i).map(([cpu]) => cpu);
  result.firsts = firsts;
  if (!WIN) for (const n of [1, 2]) { // a cpuset a program can't leave (fire_times.py, hold)
    const r = run('sudo', ['-n', 'bash', '-c', `echo +cpuset > /sys/fs/cgroup/cgroup.subtree_control; mkdir -p /sys/fs/cgroup/fire-${n} && echo ${firsts.slice(0, n).join(',')} > /sys/fs/cgroup/fire-${n}/cpuset.cpus && cat /sys/fs/cgroup/fire-${n}/cpuset.cpus.effective`]);
    say(`${n} of its processors: ${r.out} ${r.err}`);
  }
  result.machine = `${chip || 'unnamed processor'}, ${os.cpus().length} processors (${cores} cores), ${Math.round(os.totalmem() / 2 ** 30)} GB memory`;
  save();
  say(`${result.system}: ${result.machine}; one processor of each core: ${firsts}\n${result.kinds}`);
}

/** The maker's own Codex, by npm, on the made-up model. */
function codex() {
  const prefix = WIN ? path.join(process.env.APPDATA, 'npm') : path.join(HOME, '.local');
  fs.mkdirSync(prefix, {recursive: true});
  const quoted = WIN ? `"${prefix}"` : prefix;
  const r = run(WIN ? 'npm.cmd' : 'npm', ['install', '-g', '--prefix', quoted, '@openai/codex', '--no-audit', '--no-fund'], {shell: WIN, cwd: HOME});
  if (r.code) throw new Error(`Codex didn't install: ${r.err.slice(-300)}`);
  fs.mkdirSync(path.join(HOME, '.codex'), {recursive: true});
  fs.writeFileSync(path.join(HOME, '.codex/config.toml'), 'model = "made-up"\nmodel_provider = "local"\n[model_providers.local]\nname = "Made up"\n'
    + `base_url = "http://127.0.0.1:${PORT}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n`);
  if (!WIN) ENV.PATH = `${prefix}/bin:${ENV.PATH}`;
}

/** A test copy on a Mac: the public payload in a home folder of its own, started as the app starts it, and the page in Chromium. */
function installMac() {
  const app = path.join(HOME, 'app'), payload = path.join(DATA, 'payload', WANTED);
  if (!fs.existsSync(path.join(payload, 'engine/start'))) {
    fs.mkdirSync(app, {recursive: true});
    fs.mkdirSync(payload, {recursive: true});
    for (const [file, link] of [['app.zip', LINK], ['payload.tgz', LINK.replace(FILE, `payload-${WANTED}.tar.gz`)]]) {
      const got = run('curl', ['-fsSL', '--retry', '3', '-o', path.join(app, file), link]);
      if (got.code) throw new Error(`${file} didn't download: ${got.err}`);
    }
    const a = run('ditto', ['-xk', path.join(app, 'app.zip'), app]), b = run('tar', ['-xzf', path.join(app, 'payload.tgz'), '-C', payload]);
    if (a.code || b.code) throw new Error(`it didn't unpack: ${a.err} ${b.err}`);
    if (!fs.existsSync(path.join(payload, 'engine'))) { // the archive has a folder of its own
      const inner = path.join(payload, fs.readdirSync(payload)[0]);
      for (const one of fs.readdirSync(inner)) fs.renameSync(path.join(inner, one), path.join(payload, one));
    }
    fs.symlinkSync(WANTED, path.join(DATA, 'payload/current'));
    fs.mkdirSync(path.dirname(LOG), {recursive: true});
  }
  say('Fire is unpacked');
}
const free = (port) => new Promise((yes) => { const s = net.createServer().once('error', () => yes(false)).listen(port, '127.0.0.1', () => s.close(() => yes(true))); });

async function openMac(label) {
  // One port for good, as the app keeps one: the page's own memory belongs to it.
  const kept = path.join(DATA, 'port');
  let port = fs.existsSync(kept) ? Number(fs.readFileSync(kept, 'utf8')) : 18999;
  while (!(await free(port))) port -= 1;
  fs.writeFileSync(kept, String(port));
  const secret = randomUUID() + randomUUID(), began = Date.now(), from = logLines().length, log = fs.openSync(LOG, 'a');
  child = spawn(path.join(DATA, 'payload/current/engine/start'), [], {cwd: path.join(DATA, 'payload/current'), stdio: ['ignore', log, log], detached: true, env: {...ENV,
    FIRE_UV: path.join(HOME, 'app/Fire.app/Contents/Helpers/uv'), FIRE_DIR: DATA, FIRE_LOG_DIR: path.dirname(LOG), FIRE_PORT: String(port), FIRE_SESSION_SECRET: secret, FIRE_SHELL_VERSION: '0.2.9',
    FIRE_PAYLOAD_VERSION: WANTED, FIRE_ORCA_LIVE: '0', FIRE_ORCA_RUNTIME: '/nonexistent/orca-runtime.json', FIRE_ORCA_APPS: '/nonexistent/Orca.app', FIRE_OTHER_PROGRAM: '0'}});
  let ended = null;
  child.on('error', (error) => { ended = error.message; });
  child.on('exit', (code) => { ended ??= `code ${code}`; });
  const answers = await until(async () => {
    if (ended !== null) throw new Error(`Fire's engine ended by itself, ${ended}: ${logLines(from).slice(-600)}`);
    return fetch(`http://127.0.0.1:${port}/api/health`, {headers: {cookie: `fire_session=${secret}`}}).then((r) => r.ok, () => false);
  }, {within: 1200, every: 500});
  if (!answers) throw new Error('Fire\'s engine never answered');
  // No sound device is opened: the microphone is made up (page.mjs), and Chromium has no output.
  mac = await chromium.launchPersistentContext(path.join(HOME, 'browser'), {headless: true, viewport: {width: 1366, height: 768}, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-audio-output', '--mute-audio', '--autoplay-policy=no-user-gesture-required']});
  browser = {close: () => mac.close()};
  await mac.addCookies([{name: 'fire_session', value: secret, domain: '127.0.0.1', path: '/'}]);
  page = await mac.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(`http://127.0.0.1:${port}/`);
  const look = (within) => until(() => page.evaluate(() => (document.querySelector('[data-app="codex"]')?.checkVisibility() && 'setup')
    || ([...document.querySelectorAll('textarea.se-composer-textarea')].some((e) => e.checkVisibility()) && 'chat')).catch(() => null), {within, every: 50});
  let ready = await look(30);
  if (!ready) { // no chat in the window: the first one in the list
    await page.getByText('Hello', {exact: true}).first().click().catch(() => {});
    ready = await look(60);
  }
  result.launches.push({label, seconds: seconds(began), to: ready, version: version()});
  save();
  say(`${label}: ${seconds(began)} s to ${ready}, version ${version()}`);
  if (!ready) throw new Error(`Fire's page came and never got ready: ${(await words()).slice(0, 300)}`);
}

function install() {
  if (MAC) return installMac();
  const file = path.join(OUT, FILE);
  const got = run(WIN ? 'curl.exe' : 'curl', ['-fsSL', '--retry', '3', '-o', file, LINK]);
  if (got.code) throw new Error(`Fire's file didn't download: ${got.err}`);
  const r = WIN ? run(file, ['/S']) : run('sudo', ['apt-get', 'install', '-y', file]);
  if (r.code || !fs.existsSync(PROGRAM)) throw new Error(`Fire didn't install, code ${r.code}: ${r.err.slice(-300)}`);
  try { fs.rmSync(file); } catch { /* still held: it stays */ }
  if (running().length) { say('The installer opened Fire by itself; closed again, so the first launch can be timed'); kill(); }
  say('Fire is installed');
}

/** Windows' virus scanner: whether it reads files as they are opened, and the seconds of a processor it has used. */
function scanner() {
  if (!WIN) return null;
  try { return JSON.parse(powershell("$p = Get-CimInstance Win32_Process -Filter \"Name='MsMpEng.exe'\"; @{reads = [bool](Get-MpComputerStatus -ErrorAction SilentlyContinue).RealTimeProtectionEnabled; cpu = [double](($p.KernelModeTime + $p.UserModeTime) / 1e7); here = [bool]$p} | ConvertTo-Json -Compress").out.trim()); } catch { return null; }
}

/** Start Fire as its icon does and wait until its window can be used. The times are from the start of the program. */
async function open(label) {
  if (MAC) return openMac(label);
  const scanned = scanner(), from = logLines().length, began = Date.now();
  let output = '', ended = null;
  // The last two only let this walk press buttons and keep the machine's own sound out of it.
  child = spawn(PROGRAM, ['--remote-debugging-port=0', '--mute-audio'], {env: ENV, cwd: HOME, stdio: ['ignore', 'pipe', 'pipe'], detached: !WIN});
  child.on('error', (error) => { ended = error.message; });
  child.on('exit', (code) => { ended ??= `code ${code}`; });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { output = (output + part).slice(-20_000); });
  const alive = () => { if (ended !== null) throw new Error(`Fire ended by itself, ${ended}: ${output.slice(-400)}`); return true; };
  const address = await until(() => alive() && output.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1], {within: 120, every: 50});
  if (!address) throw new Error('Fire opened no window within 120 seconds');
  browser = await chromium.connectOverCDP(address, {timeout: 60_000});
  const splash = [];
  page = await until(async () => {
    alive();
    const pages = browser.contexts().flatMap((c) => c.pages());
    for (const p of pages.filter((p) => p.url().startsWith('file:'))) {
      const line = (await p.evaluate(() => document.body.innerText).catch(() => '')).trim().split('\n').at(-1)?.replace(/\d+\s*%/, '').trim();
      if (line && line !== splash.at(-1)?.line) splash.push({line, after: seconds(began)});
    }
    return pages.find((p) => /^http:\/\/127\.0\.0\.1:/.test(p.url()));
  }, {within: 900, every: 50});
  if (!page) throw new Error(`Fire's window never came: ${splash.map((s) => s.line).join(' > ')}`);
  page.setDefaultTimeout(30_000);
  const ready = await until(() => page.evaluate(() => (document.querySelector('[data-app="codex"]')?.checkVisibility() && 'setup')
    || ([...document.querySelectorAll('textarea.se-composer-textarea')].some((e) => e.checkVisibility()) && 'chat')).catch(() => null), {within: 120, every: 50});
  const row = {label, seconds: ready ? seconds(began) : null, to: ready, version: version(), steps: splash};
  // Where the seconds went: what Fire's log says and when, and how much Windows' own virus scanner worked meanwhile.
  const now = scanner();
  row.scanner = now && scanned && {...now, worked: Math.round((now.cpu - scanned.cpu) * 10) / 10};
  row.log = logLines(from).split(/\r?\n/).slice(0, 60).map((l) => l.slice(0, 170));
  result.launches.push(row);
  save();
  say(`${label}: ${row.seconds} s to ${ready}, version ${row.version}`);
  if (WIN) say(`the virus scanner meanwhile: ${JSON.stringify(row.scanner)}`);
  say(`started ${new Date(began).toISOString().slice(11, 23)}; Fire's log until the window was ready:\n${row.log.join('\n')}`);
  if (!ready) throw new Error(`Fire's window came and never got ready: ${(await words()).slice(0, 300)}`);
  if (row.version !== WANTED) fault(`${label} ran version ${row.version}, not ${WANTED}.`);
  return began;
}
const words = () => atMost(10, page.evaluate(() => document.body.innerText).catch((e) => e.message), 'the page didn\'t answer');

async function close() {
  if (MAC && child) {
    if (browser) await atMost(10, browser.close().catch(() => {}));
    try { process.kill(child.pid, 'SIGTERM'); } catch { /* gone */ }
    if (!(await until(() => !running().length, {within: 30, every: 1000}))) kill();
    child = null; browser = null; page = null;
    return;
  }
  if (!child) return;
  if (page) await atMost(10, page.evaluate(() => window.close()).catch(() => {}));
  if (!(await until(() => !running().length, {within: 45, every: 1000}))) { fault(`Fire didn't end after its window was closed; still running: ${named(running())}.`); kill(); }
  if (browser) await atMost(10, browser.close().catch(() => {}));
  child = null; browser = null; page = null;
}

/** Setup, as a person goes through it: Light, Codex, Done. */
async function setUp() {
  await page.locator('[data-voice-choice="light"]').click();
  const tile = page.locator('[data-app="codex"]');
  await tile.getByRole('button').first().click();
  if (!(await until(() => tile.locator('[data-state="connected"]').count(), {within: 180}))) throw new Error(`Codex didn't connect: ${await tile.innerText()}`);
  await page.getByRole('button', {name: /^(done|set up later)$/i}).first().click();
  // A first chat with a typed line, so every later launch opens on a chat, as it does for a person.
  const box = page.locator('textarea.se-composer-textarea').first();
  await sleep(1000);
  if (!(await box.isVisible())) await page.getByRole('button', {name: /^new chat$/i}).last().click();
  await box.waitFor({state: 'visible', timeout: 60_000});
  await box.fill('Hello');
  await box.press('Enter');
  await page.getByText(REPLY).first().waitFor({state: 'visible', timeout: 90_000});
}

/** Wait until every part of a voice is downloaded, checked and set up. */
async function arrived(voice, box) {
  const began = Date.now();
  let states = '';
  const done = await until(async () => {
    const rows = await page.evaluate(() => fetch('/api/voice-boxes').then((r) => r.json())).then((v) => v.boxes, () => []);
    const mine = rows.filter((b) => b.download || b.id === box);
    const now = mine.map((b) => `${b.id} ${b.installed ? 'here' : b.download?.state ?? 'not here'}${b.download?.error ? `: ${b.download.error}` : ''}`).join(', ');
    if (now !== states) { states = now; say(now); }
    if (mine.some((b) => b.download?.state === 'failed') && Date.now() - began > 5000) return 'failed';
    return mine.length && mine.every((b) => b.installed && (!b.download || b.download.state === 'ready')) && 'ready';
  }, {within: 1800, every: 1000});
  result.installs.push({voice, seconds: seconds(began), end: done ?? 'not ready in 30 minutes', states});
  save();
  if (done !== 'ready') throw new Error(`${voice} didn't arrive: ${states}`);
}

const orb = () => page.locator('.se-voice-orb').first();
const listens = async () => /^Listening/.test(await orb().getAttribute('aria-label').catch(() => '') ?? '');
/** Press the wheel until Fire listens. */
async function listen(within = 300) {
  return until(async () => { if (await listens()) return true; await orb().click({timeout: 2000}).catch(() => {}); await sleep(1500); return listens(); }, {within, every: 500});
}

/** One turn: a recording is said, the words come, the answer sounds. Every time is from the recording's last sound. */
async function turn(sentence, patience) {
  if (!(await listens())) await listen();
  const from = logLines().length, asked = calls.length;
  const said = await page.evaluate((name) => window.__speed.say(name), sentence);
  const look = () => page.evaluate(() => ({now: performance.now(), words: window.__speed.words, sounds: window.__speed.sounds}));
  // Words that found the page's connection gone never reach it that way; Fire's log has the moment they were ready.
  const inLog = () => { const m = logLines(from).match(/^(\d+-\d+-\d+ \d+:\d+:\d+),(\d+) .*STT #\d+ \([\d.]+s\): (.+)$/m); return m && {at: Date.parse(m[1].replace(' ', 'T')) + Number(m[2]) - said.origin, text: m[3]}; };
  let seen = null;
  const heard = await until(async () => { seen = await look(); return seen.now > said.ended && (seen.words.some((w) => w.shown) || seen.sounds.length || (seen.now > said.ended + 5000 && inLog())); }, {within: said.speech + patience, every: 100});
  const answered = heard && await until(async () => { seen = await look(); return seen.sounds.length > 0; }, {within: patience, every: 100});
  // The turn is over when the answer has been said and nothing more came for two seconds.
  await until(async () => { seen = await look(); return seen.now > Math.max(said.ended, ...seen.sounds.map((s) => s.at + s.seconds * 1000)) + 2500; }, {within: 60, every: 200});
  const after = (at) => (at == null ? null : Math.round(at - said.ended) / 1000);
  const logged = seen.words.length ? null : inLog();
  const last = seen.words.at(-1), sound = seen.sounds[0], call = calls[asked];
  const log = logLines(from);
  const row = {
    began: said.origin + said.began, ended: said.origin + said.ended,
    words: after(last ? last.shown ?? last.came : logged?.at), sound: after(sound?.at),
    asked: call ? after(call.came - said.origin) : null, model: call ? (call.gone - call.came) / 1000 : null,
    hearing: Number(log.match(/STT #\d+ \(([\d.]+)s\)/)?.[1] ?? NaN), speaking: Number(log.match(/TTS sent \(.*?([\d.]+)s render/)?.[1] ?? NaN),
    text: seen.words.map((w) => w.text).join(' / ') || (logged?.text ?? ''), note: [],
  };
  if (!heard) row.note.push(`no words within ${patience} s`);
  else if (!answered) row.note.push(`no sound within ${patience} s`);
  if (logged) row.note.push('the page\'s voice connection had dropped; the time of the words is from Fire\'s log');
  if (seen.words.length > 1) row.note.push(`heard as ${seen.words.length} turns`);
  if (last && last.came < said.ended) row.note.push('the words came before the recording ended');
  if (calls.length > asked + 1) row.note.push(`${calls.length - asked} questions to the model`);
  if (sound && sound.state !== 'running') row.note.push(`the page's sound was ${sound.state}`);
  return row;
}

/** The share of all processors that worked since `before`: on a machine others use too, how quiet it was. */
const worked = () => os.cpus().reduce(([w, all], {times: t}) => [w + t.user + t.nice + t.sys + t.irq, all + t.user + t.nice + t.sys + t.irq + t.idle], [0, 0]);
const share = (before, now = worked()) => Math.round((now[0] - before[0]) / Math.max(1, now[1] - before[1]) * 100) / 100;
/** On a person's own Mac: a turn waits, up to an hour, until the others leave the machine. */
const quiet = () => (OURS && !process.env.SPEED_NOWAIT ? until(async () => { const a = worked(); await sleep(3000); return share(a) < 0.5; }, {within: 3600, every: 0}) : true);

async function series(voice, sentence, load, patience, budget) {
  const speech = await page.evaluate((name) => { const c = window.__speed.clips[name]; return c.last - c.first; }, sentence);
  const row = {voice, sentence, load, speech: Math.round(speech * 10) / 10, began: Date.now(), turns: []};
  result.series.push(row);
  const stop = Math.min(END, Date.now() + budget * 60_000);
  let misses = 0;
  for (let i = 0; i <= (TURNS); i++) {
    if (Date.now() > stop) { fault(`${voice}, ${sentence} sentence: the time was over after ${i} turns.`); break; }
    const calm = !!(await quiet()), before = worked();
    const t = await turn(sentence, patience);
    t.machine = share(before);
    t.calm = calm;
    row.turns.push(t);
    save();
    say(`${voice}, ${sentence}, ${row.load}, ${i || 'first'}: words ${t.words}, model asked ${t.asked}, model ${t.model}, sound ${t.sound} (hearing ${t.hearing}, speaking ${t.speaking}) ${t.note.join('; ')} "${t.text}" machine ${t.machine}${calm ? '' : ', never quiet'}`);
    misses = t.sound === null ? misses + 1 : 0;
    if (misses === 3) { fault(`${voice}, ${sentence} sentence: three turns in a row without an answer, so it stopped there.`); break; }
  }
}

/** Fire freshly opened and spoken to, every sentence, by itself and then beside one program that keeps one processor for itself. */
async function talk(voice, patience, budget, loads) {
  await page.evaluate(instruments, Object.fromEntries(Object.entries(SENTENCES).map(([name, file]) => [name, fs.readFileSync(file).toString('base64')])));
  const state = await page.evaluate(() => window.__speed.ready);
  if (process.env.SPEED_DIRECT) await page.evaluate(direct, Object.fromEntries(Object.entries(SENTENCES).map(([name, file]) => [name, fs.readFileSync(file).toString('base64')])));
  if (state !== 'running') fault(`The page's own sound clock is ${state}.`);
  result.drawing ??= await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const name = gl?.getExtension('WEBGL_debug_renderer_info');
    return name ? gl.getParameter(name.UNMASKED_RENDERER_WEBGL) : 'no WebGL';
  });
  const began = Date.now();
  if (!(await listen())) throw new Error(`Fire didn't start listening: ${(await words()).slice(-300)}`);
  result.launches.at(-1).listening = seconds(began);
  save();
  await sleep(3000);
  for (const load of loads.filter((one) => !process.env.SPEED_LOADS || process.env.SPEED_LOADS.split(',').includes(one))) {
    if (load === 'busy') { busy = spawn(process.execPath, ['-e', 'for (;;);'], {stdio: 'ignore', windowsHide: true}); await sleep(1000); }
    try {
      for (const sentence of ONLY ?? Object.keys(SENTENCES)) { if (!(await listens())) await listen(); await series(voice, sentence, load, patience, budget); }
    } finally { busy?.kill('SIGKILL'); busy = null; }
  }
}

const OURS = MAC && !process.env.GITHUB_ACTIONS; // a Mac someone works on: turns wait for it to be quiet
const ONLY = process.env.SPEED_SENTENCES?.split(',');
const TIMES = path.join(OUT, 'times');
const PYTHON = () => MAC ? path.join(DATA, 'rt/.venv/bin/python') : path.join(DATA, 'rt/environments', version(), WIN ? '.venv/Scripts/python.exe' : '.venv/bin/python');

const packagesOf = (venv) => path.join(MAC ? path.join(DATA, 'rt') : path.join(DATA, 'rt/environments', version()), venv, WIN ? 'Lib/site-packages' : 'lib/python3.12/site-packages');
const VENVS = ['.venv', '.venv-asr-latest', '.venv-kitten'];

/** Fire opened with the clocks beside it, and spoken to. `hold`: the processors its own programs keep to; null: all of them. */
async function once(label, hold, loads, budget) {
  fs.mkdirSync(TIMES, {recursive: true});
  for (const venv of VENVS) {
    const packages = packagesOf(venv);
    if (!fs.existsSync(packages)) { say(`no package folder in ${venv}`); continue; }
    for (const file of ['fire_times.py', 'fire_times.pth']) fs.copyFileSync(path.join(MINE, file), path.join(packages, file));
    fs.writeFileSync(path.join(packages, 'fire_times.json'), JSON.stringify({out: TIMES, hold}));
  }
  const from = logLines().length;
  await open(label);
  try { await talk(label, 420, budget, loads); } finally {
    (result.log ??= {})[label] = logLines(from).split(/\r?\n/).filter((l) => /STT #|Turn ended|live pass|WARN|ERROR|^\w*(Error|Exception)\b/.test(l)).map((l) => l.slice(0, 200));
    save();
  }
}

/** One part of the walk, with the minutes it may take. When it hangs, Fire is ended so the next part can open it again. */
async function part(name, minutes, work) {
  if (Date.now() > END) { fault(`${name}: no time left.`); return false; }
  say(`== ${name}`);
  let over = false;
  try { await atMost(Math.min(minutes * 60, (END - Date.now()) / 1000), work(), Object.assign(new Error(`it took longer than its ${minutes} minutes, or the time for this machine was over`), {over: true})); return true; } catch (error) {
    over = !!error.over;
    fault(`${name} stopped: ${error.message.split('\n').slice(0, 3).join(' ')}`);
    if (page) say(`on the screen: ${(await words()).replace(/\s+/g, ' ').slice(0, 800)}`);
    say(`the end of Fire's log:\n${logLines().split('\n').slice(-25).join('\n')}`);
    if (over) await close();
    return false;
  }
}

try {
  await theMachine();
  model = await startModel(calls);
  const ready = await part('Install', 25, async () => { codex(); install(); })
    && await part('First launch', 20, () => open('First launch, straight after installing'))
    && await part('Setup', 35, async () => { if (result.launches.at(-1).to === 'setup') await setUp(); await arrived('Light', 'kitten'); });
  if (ready) {
    await close();
    const small = MAC && !OURS ? [] : MAC ? [['slower cores', 'slow']] : [...new Set([2, 1])].filter((n) => result.firsts.length >= n).map((n) => [`${n} of its processors`, result.firsts.slice(0, n)]);
    const wanted = [['as it is', null], ...small].filter(([name]) => !process.env.SPEED_ONLY || process.env.SPEED_ONLY.split(',').includes(name));
    await part('By itself, Fire closed', 25, async () => {
      for (const venv of VENVS) fs.rmSync(path.join(packagesOf(venv), 'fire_times.json'), {force: true}); // an earlier walk's: no clocks and no hold here
      for (const [name, hold] of wanted) for (const load of ['alone', 'busy']) {
        if (load === 'busy') busy = spawn(process.execPath, ['-e', 'for (;;);'], {stdio: 'ignore', windowsHide: true});
        const r = run(PYTHON(), [path.join(MINE, 'alone.py'), path.join(DATA, 'payload', version(), 'engine'), DATA, JSON.stringify(hold)], {timeout: 600_000});
        busy?.kill('SIGKILL'); busy = null;
        say(`by itself, ${name}, ${load}: ${r.out} ${r.code ? r.err.slice(-600) : ''}`);
        try { result.alone[`${name}, ${load}`] = JSON.parse(r.out.split(/\r?\n/).at(-1)); } catch { fault(`By itself, ${name}, gave no numbers.`); }
        save();
      }
    });
    for (const [name, hold] of wanted) {
      await part(name, OURS ? 900 : 170, () => once(name, hold, !hold || MAC ? ['alone', 'busy'] : ['alone'], OURS ? 600 : 55));
      await close();
    }
  }
  result.ended = 'by itself';
} catch (error) {
  fault(`The walk stopped: ${error.message}`);
  result.ended = 'by a fault';
} finally {
  save();
  busy?.kill('SIGKILL');
  await Promise.race([close().catch(() => {}), sleep(60_000)]);
  kill();
  save();
}
process.exit(0);
