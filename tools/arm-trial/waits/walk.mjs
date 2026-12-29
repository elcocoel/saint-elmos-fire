#!/usr/bin/env node
// Where Fire's seconds of hearing go (README.md). It is tools/speed-check/walk.mjs, shorter: the public Fire, installed from
// its public file, opened and spoken to, with clocks laid beside it (fire_times.py), and on ARM once more with the ARM64 listener.
// Every time goes to SPEED_OUT/results.json as it is measured.
// It ends by itself before SPEED_MINUTES are over, also when Fire hangs, and always with 0: a fault is a line in the result.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from '../../speed-check/node_modules/playwright-core/index.mjs';
import {PORT, REPLY, startModel} from '../../speed-check/model.mjs';
import {instruments} from '../../speed-check/page.mjs';

const WIN = process.platform === 'win32';
const MINE = path.dirname(fileURLToPath(import.meta.url));
const HERE = path.join(MINE, '../../speed-check');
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
const result = {name: RUN.name, file: FILE, system: null, machine: null, launches: [], installs: [], series: [], alone: [], library: {}, notes: [], ended: null};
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

async function series(voice, sentence, patience, budget) {
  const speech = await page.evaluate((name) => { const c = window.__speed.clips[name]; return c.last - c.first; }, sentence);
  const row = {voice, sentence, load: 'idle', speech: Math.round(speech * 10) / 10, began: Date.now(), turns: []};
  result.series.push(row);
  const stop = Math.min(END, Date.now() + budget * 60_000);
  let misses = 0;
  for (let i = 0; i <= (TURNS); i++) {
    if (Date.now() > stop) { fault(`${voice}, ${sentence} sentence: the time was over after ${i} turns.`); break; }
    const t = await turn(sentence, patience);
    row.turns.push(t);
    save();
    say(`${voice}, ${sentence}, ${row.load}, ${i || 'first'}: words ${t.words}, model asked ${t.asked}, model ${t.model}, sound ${t.sound} (hearing ${t.hearing}, speaking ${t.speaking}) ${t.note.join('; ')} "${t.text}"`);
    misses = t.sound === null ? misses + 1 : 0;
    if (misses === 3) { fault(`${voice}, ${sentence} sentence: three turns in a row without an answer, so it stopped there.`); break; }
  }
}

/** Fire freshly opened and spoken to in one voice, both sentences. */
async function talk(voice, patience, budget, sentences = ['short', 'long']) {
  await page.evaluate(instruments, Object.fromEntries(Object.entries(SENTENCES).map(([name, file]) => [name, fs.readFileSync(file).toString('base64')])));
  const state = await page.evaluate(() => window.__speed.ready);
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
  for (const sentence of sentences) { if (!(await listens())) await listen(); await series(voice, sentence, patience, budget); }
}

/** Which of the listener's libraries Fire's programs hold now. */
function library(label) {
  const out = WIN ? powershell("Get-Process | ForEach-Object { $_.Modules } | Where-Object { $_.FileName -like '*libparakeet*' } | ForEach-Object { $_.FileName }").out
    : run('bash', ['-c', 'cat /proc/[0-9]*/maps 2>/dev/null | grep libparakeet']).out;
  result.library[label] = [...new Set(out.match(/libparakeet[\w-]*\.(?:so|dll)/g) ?? [])].join(', ') || 'none seen';
  save();
  say(`${label}: the listener runs ${result.library[label]}`);
}

const TIMES = path.join(OUT, 'times');
const PYTHON = () => path.join(DATA, 'rt/environments', version(), WIN ? '.venv/Scripts/python.exe' : '.venv/bin/python');

/** Fire opened with the clocks beside it, and spoken to. `native`: the command its listener is started as instead. */
async function once(label, native) {
  fs.mkdirSync(TIMES, {recursive: true});
  const runtime = path.join(DATA, 'rt/environments', version());
  for (const venv of ['.venv', '.venv-asr-latest']) {
    const packages = path.join(runtime, venv, WIN ? 'Lib/site-packages' : 'lib/python3.12/site-packages');
    if (!fs.existsSync(packages)) throw new Error(`no package folder in ${venv}`);
    for (const file of ['fire_times.py', 'fire_times.pth']) fs.copyFileSync(path.join(MINE, file), path.join(packages, file));
    fs.writeFileSync(path.join(packages, 'fire_times.json'), JSON.stringify({out: TIMES, native}));
  }
  const from = logLines().length;
  await open(label);
  const python = process.env.ARM_PYTHON && fs.existsSync(process.env.ARM_PYTHON) ? process.env.ARM_PYTHON : WIN ? 'python' : 'python3';
  const watcher = spawn(python, [path.join(MINE, 'usage.py'), path.join(TIMES, `usage-${native ? 'native' : 'shipped'}.jsonl`)], {stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true});
  watcher.on('error', (error) => fault(`Who holds the processors was not watched: ${error.message}`));
  try {
    await talk(label, 120, 20);
    const list = WIN ? powershell('Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.CommandLine)" }').out : run('ps', ['-eo', 'pid=,args=']).out.replace(/^ *(\d+) /gm, '$1\t');
    const kinds = /--type=[\w-]+|fire_engine|asr_worker_unified|native_listener|tts_worker|usage\.py|walk\.mjs|codex/;
    (result.programs ??= {})[label] = Object.fromEntries(list.split(/\r?\n/).map((l) => l.split('\t')).filter((l) => l[1]).map(([pid, line]) => [pid, line.match(kinds)?.[0] ?? '']).filter((l) => l[1]));
  } finally {
    watcher.kill();
    (result.log ??= {})[label] = logLines(from).split(/\r?\n/).filter((l) => /STT #|Turn ended|live pass|warm:|WARN|ERROR/.test(l)).map((l) => l.slice(0, 260));
    save();
  }
  library(label);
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
    && await part('Setup', 35, async () => { await setUp(); await arrived('Light', 'kitten'); });
  if (ready) {
    await close();
    await part('Fire as it ships', 45, () => once('as it ships', null));
    await close();
    const {ARM_PYTHON, ARM_LIBRARY, ARM_MODEL} = process.env;
    if (ARM_LIBRARY) {
      if ([ARM_PYTHON, ARM_LIBRARY, ARM_MODEL].every((f) => fs.existsSync(f))) await part('Fire with the ARM64 listener', 45, () => once('ARM64 listener', [ARM_PYTHON, '-I', path.join(MINE, 'native_listener.py'), ARM_LIBRARY, ARM_MODEL, '3', TIMES]));
      else fault('The ARM64 listener was not built, or its Python or model is missing.');
      await close();
    }
    await part('By itself, Fire closed', 25, async () => {
      const r = run(PYTHON(), [path.join(MINE, 'alone.py'), path.join(DATA, 'payload', version(), 'engine'), DATA, SENTENCES.long, OUT, ARM_PYTHON ?? '', ARM_LIBRARY ?? ''], {timeout: 1_400_000});
      say(`by itself: ${r.out} ${r.code ? r.err.slice(-900) : ''}`);
      try { result.alone = JSON.parse(r.out.split(/\r?\n/).at(-1)); } catch { fault('By itself gave no numbers.'); }
      save();
    });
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
