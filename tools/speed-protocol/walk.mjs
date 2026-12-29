#!/usr/bin/env node
// Fire's speech with other settings, turn by turn (README.md). It is tools/speed-check/walk.mjs, shorter: the public Fire,
// installed from its public file, opened and spoken to, with clocks (fire_times.py) and switches (speed_settings.py) laid
// beside it. Every time goes to SPEED_OUT/results.json as it is measured. It ends by itself before SPEED_MINUTES are over,
// also when Fire hangs, and always with 0: a fault is a line in the result.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from '../speed-check/node_modules/playwright-core/index.mjs';
import {PORT, REPLY, startModel} from '../speed-check/model.mjs';
import {instruments} from '../speed-check/page.mjs';

const WIN = process.platform === 'win32';
const MINE = path.dirname(fileURLToPath(import.meta.url));
const HERE = path.join(MINE, '../speed-check');
const OUT = path.resolve(process.env.SPEED_OUT);
const MINUTES = Number(process.env.SPEED_MINUTES ?? 100);
const TURNS = Number(process.env.SPEED_TURNS ?? 10); // counted ones; the first turn comes on top and stands apart
const RUN = JSON.parse(fs.readFileSync(path.join(HERE, 'run.json'), 'utf8')); // which Fire this is about: README.md
const WANTED = RUN.version; // by its commit
const LINK = process.env.SPEED_LINK ?? RUN[WIN ? 'windows' : os.arch() === 'arm64' ? 'linux-arm64' : 'linux'];
const FILE = decodeURIComponent(new URL(LINK).pathname.split('/').at(-1));
const END = Date.now() + (MINUTES - 5) * 60_000;
const HOME = os.homedir();
const DATA = WIN ? path.join(process.env.LOCALAPPDATA, 'Fire') : path.join(HOME, '.local/share/Fire');
const LOG = WIN ? path.join(DATA, 'logs/engine.log') : path.join(HOME, '.local/state/Fire/logs/engine.log');
const PROGRAM = WIN ? path.join(process.env.LOCALAPPDATA, 'Programs/fire-desktop/Fire.exe') : '/opt/Fire/fire-desktop';
const TARGET = `${WIN ? 'win' : 'linux'}-${os.arch()}`;
const SUFFIX = WIN ? 'dll' : 'so';
const SENTENCES = {
  short: path.join(HERE, '../../engine/fire_engine/boxes/samples/check.wav'),
  long: path.join(HERE, 'twelve-seconds.wav'),
};
// Fire gets a person's environment: none of the build machine's own variables.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|RUNNER_|ACTIONS_|CI$|SPEED_|FIRE_|NODE_)/.test(k)));

fs.mkdirSync(OUT, {recursive: true});
const result = {name: RUN.name, file: FILE, system: null, machine: null, launches: [], installs: [], turns: [], notes: [], ended: null};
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
const version = () => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'payload/versions.json'), 'utf8')).current; } catch { return null; } };
const logLines = (from = 0) => { try { return fs.readFileSync(LOG, 'utf8').slice(from); } catch { return ''; } };

let child = null, browser = null, page = null, model = null;
const calls = [];

/** Fire's programs that still run, by number. */
function running() {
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
  const cores = WIN
    ? powershell('$p=@(Get-CimInstance Win32_Processor); "$(($p | Measure-Object NumberOfCores -Sum).Sum)"').out
    : run('bash', ['-c', "lscpu -p=CORE,SOCKET | grep -v '^#' | sort -u | wc -l"]).out;
  const name = WIN ? powershell('(Get-CimInstance Win32_OperatingSystem).Caption').out : run('bash', ['-c', '. /etc/os-release; echo "$PRETTY_NAME"']).out;
  result.system = `${name}, ${os.arch()}`;
  const named = os.cpus()[0]?.model?.trim(); // Linux on ARM has a number there, and lscpu the name
  const chip = (named && named !== 'unknown') || WIN ? named : run('bash', ['-c', "lscpu | sed -n 's/^Model name: *//p' | head -1"]).out;
  result.machine = `${chip || 'unnamed processor'}, ${os.cpus().length} processors (${cores} cores), ${Math.round(os.totalmem() / 2 ** 30)} GB memory`;
  save();
  say(`${result.system}: ${result.machine}`);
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

function install() {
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

/** Every other listener and voice Fire offers, downloaded as its row in Voice settings does it. One that fails is a fault. */
async function theOthers(boxes) {
  const rows = () => page.evaluate(() => fetch('/api/voice-boxes').then((r) => r.json())).then((v) => v, () => null);
  const offered = await rows();
  result.offered = {edition: offered?.edition, boxes: offered?.boxes?.map((b) => ({id: b.id, kind: b.kind, locked: b.lockReason})), choices: offered?.voiceChoices?.map((c) => `${c.label}: ${c.voice}`)};
  save();
  say(`Fire offers ${JSON.stringify(result.offered)}`);
  for (const box of boxes) {
    const press = () => page.evaluate((id) => fetch(`/api/voice-boxes/${id}/download`, {method: 'POST'}).then((r) => r.text()), box).then((t) => say(`${box}: ${t.slice(0, 200)}`));
    const began = Date.now();
    let last = '', here = false;
    for (let tries = 1; tries <= 2 && !here; tries++) {
      await press();
      here = await until(async () => {
        const row = (await rows())?.boxes?.find((b) => b.id === box);
        const now = row?.installed && (!row.download || row.download.state === 'ready') ? 'here' : `${row?.download?.state ?? 'not here'} ${row?.download?.error ?? ''}`.trim();
        if (now !== last) { last = now; say(`${box} ${now}`); }
        return now === 'here' ? 'here' : row?.download?.state === 'failed' ? 'failed' : null;
      }, {within: 1500, every: 1000}) === 'here';
    }
    result.installs.push({voice: box, seconds: seconds(began), end: here ? 'ready' : `not ready: ${last}`, states: last});
    if (!here) fault(`${box} didn't arrive: ${last}`);
    save();
  }
}

/** Fire's own Python, and what its engine runs with, kept while it is open: voices.py measures with both. */
const PYTHON = () => path.join(DATA, 'rt/environments', version(), WIN ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const KEPT = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'fire-environment.json');
function keepEnvironment() {
  const r = run(PYTHON(), [path.join(HERE, 'voices.py'), 'environment', KEPT], {cwd: path.join(DATA, 'payload', version(), 'engine')});
  if (r.code) throw new Error(`Fire's environment wasn't kept: ${r.out} ${r.err.slice(-300)}`);
}

const TIMES = path.join(OUT, 'times'), NOW = path.join(OUT, 'now.json');
const CORES = () => Number(result.machine.match(/\((\d+) cores\)/)?.[1]) || os.cpus().length;
/** The settings that take turns. What each word means: speed_settings.py. */
function settings() {
  const n = CORES(), some = (rows) => rows.filter(([threads], i) => threads <= n && rows.findIndex((r) => String(r) === String(rows[i])) === i);
  const older = some([[0, 'spin'], [1, 'spin'], [2, 'spin'], [2, 'off'], [2, 'stop'], [n, 'spin'], [n, 'off'], [n, 'stop']]);
  const newer = some([...older, [2, '1ms'], [n, '1ms']]);
  return {eot: older, 'eot, newer': newer, kitten: some([[0, 'spin'], [n, 'spin'], [n, 'off'], [n, 'stop'], [n, '1ms'], [2, 'stop']]), parakeet: ['spin', 'off', 'stop']};
}
/** Whole turns: what is asked of Fire in each of them. */
function ways() {
  const n = CORES(), one = {math: 1, eot: [1, 'spin']}, all = {
    'as it is': {}, 'model 1': {eot: [1, 'spin']}, 'sums 1': {math: 1}, 'sums 1, model 1': one, 'sums 1, model 2': {math: 1, eot: [2, 'spin']},
    'sums 1, model 2, stop': {math: 1, eot: [2, 'stop']}, ...(n > 2 ? {[`sums 1, model ${n}, stop`]: {math: 1, eot: [n, 'stop']}} : {}),
    'both 1, kitten stops': {...one, kitten: [n, 'stop']},
    'both 1, asked once': {...one, asks: 'once'}, 'both 1, asked aside': {...one, asks: 'aside'}, 'both 1, no live words': {...one, live: false},
  };
  return {long: all, short: Object.fromEntries(['as it is', 'sums 1, model 1', 'sums 1, model 2, stop', 'both 1, kitten stops'].map((k) => [k, all[k]]))};
}
const hold = (now) => { fs.writeFileSync(`${NOW}.new`, JSON.stringify(now)); fs.renameSync(`${NOW}.new`, NOW); };

/** The clocks and the switches, beside Fire's own packages. */
function lay() {
  fs.mkdirSync(TIMES, {recursive: true});
  hold({});
  const runtime = path.join(DATA, 'rt/environments', version());
  const venvs = fs.readdirSync(runtime).filter((v) => v.startsWith('.venv'));
  say(`Fire's Pythons: ${venvs.join(', ')}`);
  for (const venv of venvs) {
    const packages = path.join(runtime, venv, WIN ? 'Lib/site-packages' : 'lib/python3.12/site-packages');
    if (!fs.existsSync(packages)) { fault(`no package folder in ${venv}`); continue; }
    for (const file of ['fire_times.py', 'speed_settings.py', 'speed_settings.pth']) fs.copyFileSync(path.join(MINE, file), path.join(packages, file));
    fs.writeFileSync(path.join(packages, 'fire_times.json'), JSON.stringify({out: TIMES, now: NOW, ...settings()}));
  }
}

/** Whole turns of one sentence, every setting once, again and again, forwards and then backwards; the first round is thrown away. */
async function rounds(sentence, minutes) {
  const stop = Math.min(END, Date.now() + minutes * 60_000), all = Object.entries(ways()[sentence]);
  let misses = 0;
  for (let i = 0; i <= TURNS; i++) {
    for (const [way, now] of i % 2 ? all : [...all].reverse()) {
      if (Date.now() > stop) { fault(`${sentence} sentence: the time was over in round ${i}.`); return; }
      hold(now);
      const began = Date.now(), t = await turn(sentence, 60);
      result.turns.push({sentence, way, round: i, began, ended: Date.now(), ...t});
      save();
      say(`${sentence}, ${i}, ${way}: words ${t.words}, sound ${t.sound} (hearing ${t.hearing}, speaking ${t.speaking}) ${t.note.join('; ')} "${t.text.slice(0, 200)}"`);
      misses = t.sound === null ? misses + 1 : 0;
      if (misses === 4) { fault(`${sentence} sentence: four turns in a row without an answer, so it stopped there.`); return; }
    }
  }
}

async function talk(minutes) {
  await open('With the clocks');
  await page.evaluate(instruments, Object.fromEntries(Object.entries(SENTENCES).map(([name, file]) => [name, fs.readFileSync(file).toString('base64')])));
  const state = await page.evaluate(() => window.__speed.ready);
  if (state !== 'running') fault(`The page's own sound clock is ${state}.`);
  if (!(await listen())) throw new Error(`Fire didn't start listening: ${(await words()).slice(-300)}`);
  await sleep(3000);
  const from = logLines().length;
  const watcher = spawn(WIN ? 'python' : 'python3', [path.join(MINE, 'usage.py'), path.join(TIMES, 'usage.jsonl')], {stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true});
  watcher.on('error', (error) => fault(`Who holds the processors was not watched: ${error.message}`));
  try {
    await rounds('short', minutes * 0.2);
    await rounds('long', minutes * 0.8);
    const list = WIN ? powershell('Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.CommandLine)" }').out : run('ps', ['-eo', 'pid=,args=']).out.replace(/^ *(\d+) /gm, '$1\t');
    const kinds = /--type=[\w-]+|fire_engine|asr_worker_unified|tts_worker|usage\.py|walk\.mjs|codex/;
    result.programs = Object.fromEntries(list.split(/\r?\n/).map((l) => l.split('\t')).filter((l) => l[1]).map(([pid, line]) => [pid, line.match(kinds)?.[0] ?? '']).filter((l) => l[1]));
  } finally {
    watcher.kill();
    result.log = logLines(from).split(/\r?\n/).filter((l) => /WARN|ERROR/.test(l)).slice(0, 40).map((l) => l.slice(0, 260));
    save();
    hold({});
  }
}

/** Fire's own new files (after/), laid over the installed release, or taken away again. Fire is closed. */
function swap(rules) {
  const engine = path.join(DATA, 'payload', version(), 'engine'), kept = path.join(OUT, 'shipped'), after = path.join(MINE, 'after');
  if (!rules && !fs.existsSync(kept)) return; // nothing was laid
  // What shipped is kept once, before the first laying: later a file that stands there can be one of ours.
  const first = rules && !fs.existsSync(kept);
  for (const folder of ['fire_engine', 'tools']) for (const file of fs.readdirSync(path.join(after, folder)).filter((f) => /\.(py|json)$/.test(f))) {
    const its = path.join(engine, folder, file), old = path.join(kept, folder, file);
    fs.mkdirSync(path.dirname(old), {recursive: true});
    if (rules) { if (first && fs.existsSync(its)) fs.copyFileSync(its, old); fs.copyFileSync(path.join(after, folder, file), its); }
    else if (fs.existsSync(old)) fs.copyFileSync(old, its);
    else fs.rmSync(its, {force: true});
    if (fs.existsSync(its)) fs.utimesSync(its, new Date(), new Date()); // Python keeps what it made of a file by its time
  }
  const ours = fs.existsSync(path.join(engine, 'fire_engine', 'speech_rules.py'));
  if (ours !== rules) throw new Error(`The engine's folder has ${ours ? 'the new files' : 'the shipped files'}, and it should not`);
}

/** Whole turns in Fire as it ships and with the rules, in blocks: shipped, rules, rules, shipped. Alone, then beside one busy program. */
async function before_after(minutes) {
  const stop = Math.min(END, Date.now() + minutes * 60_000), blocks = ['as it is', 'rules', 'rules', 'as it is'], loop = 'const end = Date.now() + 36e5; while (Date.now() < end);';
  for (const [b, way] of blocks.entries()) {
    swap(way === 'rules');
    await open(`Whole turns, ${way}`);
    await page.evaluate(instruments, Object.fromEntries(Object.entries(SENTENCES).map(([name, file]) => [name, fs.readFileSync(file).toString('base64')])));
    if (!(await listen())) throw new Error(`Fire didn't start listening: ${(await words()).slice(-300)}`);
    await sleep(3000);
    const until = Date.now() + (stop - Date.now()) / (blocks.length - b);
    for (const [k, [sentence, beside]] of [['long', 'alone'], ['long', 'busy'], ['short', 'alone'], ['short', 'busy']].entries()) {
      const other = beside === 'busy' ? spawn(process.execPath, ['-e', loop], {stdio: 'ignore', windowsHide: true}) : null;
      const end = Date.now() + (until - Date.now()) * [0.3, 0.45, 0.45, 1][k];
      try {
        for (let i = 0; i <= TURNS / 2 && (i < 3 || Date.now() < end); i++) {
          const began = Date.now(), t = await turn(sentence, 90);
          result.turns.push({sentence, way: `${way}, ${beside}`, block: b, round: i, began, ended: Date.now(), ...t});
          save();
          say(`${sentence}, ${beside}, ${b}.${i}, ${way}: words ${t.words}, sound ${t.sound} (hearing ${t.hearing}, speaking ${t.speaking}) ${t.note.join('; ')} "${t.text.slice(0, 200)}"`);
        }
      } finally { other?.kill('SIGKILL'); }
    }
    result.log = [...(result.log ?? []), ...logLines().split(/\r?\n/).filter((l) => /ERROR/.test(l)).slice(-10).map((l) => l.slice(0, 260))];
    await close();
  }
  swap(false);
}

/** The parts by themselves, Fire closed (parts.py). Its lines go to the log as they come. */
async function parts(minutes, script = 'parts.py') {
  const {cwd, env} = JSON.parse(fs.readFileSync(KEPT, 'utf8'));
  const it = spawn(PYTHON(), ['-u', path.join(MINE, script), 'measure', path.join(OUT, 'parts.json'), String(minutes), SENTENCES.long, script === 'parts.py' ? NOW : 'all'], {cwd, env: {...env, SPEED_TURNS: String(TURNS)}, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true});
  const code = await new Promise((resolve) => { it.on('error', (e) => resolve(e.message)); it.on('exit', resolve); });
  if (code !== 0) fault(`The parts by themselves ended with ${code}`);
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
  const {turns = 125, parts: alone = 150} = JSON.parse(process.env.SPEED_BUDGET ?? '{}');
  const ready = version() || (await part('Install', 25, async () => { codex(); install(); })
    && await part('First launch', 25, () => open('First launch, straight after installing'))
    && await part('Setup', 45, async () => {
      await setUp();
      for (let tries = 1; ; tries++) {
        try { return await arrived('Light', 'kitten'); } catch (error) { // a page elsewhere that refused once
          if (tries === 5) throw error;
          say(`${error.message}; asked again`);
          await sleep(30_000);
          for (const box of ['unified', 'kitten']) await page.evaluate((id) => fetch(`/api/voice-boxes/${id}/download`, {method: 'POST'}).then((r) => r.status), box);
          await sleep(3000);
        }
      }
    }));
  if (ready) {
    if (page) {
      await part('Parakeet', 60, () => theOthers(process.env.SPEED_RULES ? ['parakeet', 'whisper', 'chatterbox'] : ['parakeet']));
      await part('What Fire runs with', 2, async () => keepEnvironment());
      await close();
    } else ENV.PATH = `${path.join(HOME, '.local/bin')}:${ENV.PATH}`; // a rehearsal, set up before
    if (process.env.SPEED_RULES) {
      await part('Whole turns, as it ships and with the rules', 100, () => before_after(90));
      await close();
      swap(false);
      await part('Every part, as it ships and with the rules', 190, () => parts(185, 'compare.py'));
    } else {
    lay();
    if (turns) await part('Whole turns', turns + 10, () => talk(turns));
    await close();
    if (alone) await part('The parts by themselves', alone + 5, () => parts(alone));
    }
  }
  result.ended = 'by itself';
} catch (error) {
  fault(`The walk stopped: ${error.message}`);
  result.ended = 'by a fault';
} finally {
  save();
  await Promise.race([close().catch(() => {}), sleep(60_000)]);
  kill();
  save();
}
process.exit(0);
