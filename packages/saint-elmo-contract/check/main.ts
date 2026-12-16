// The Fire self-test, an agent's own tool if it wants one (Fire never runs it), from the command line:
//
//   node check.mjs <home id> [--homes <registry folder>] [--by agent|test] [--turn-timeout-ms N] [--keep a,b,…]
//
// It reads ~/.fire/homes/<id>.json (--homes or SAINT_ELMO_HOMES overrides the folder; run from a Fire folder's
// connect/, it reads that folder's homes/), starts the bridge from its recipe if no live bridge is registered, tries
// the four core parts and every capability the bridge declares in a test chat of the agent's own (the entry's
// check.chat), and writes <id>.check.json and <id>.check.txt beside the entry. --keep skips what an earlier run tried
// (live, driven, capabilities). Exit 0 when the core works, 1 when something in it doesn't, 2 when it could not run.
// Nothing it finds changes what Fire shows: Fire shows whatever the bridge sends.

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CAPABILITY_ORDER, checkCapabilities, checkDriven, checkLive, checkSafe, checkSettings, checkShown, checkShownAtEnd,
  checkTokenNotLogged, cleanUp, fileUri, KEPT, NEED_LIVE, Recorder, type Check, type Context,
} from './checks.js';
import { Link } from './link.js';
import { validate } from './schema.js';

const CAPABILITY_WORDS: Record<string, string> = {
  steer: 'steer queued words into a running turn', queueEdit: 'reorder and edit queued messages',
  queuePause: "pause the queue after a Stop and resume it", questions: 'answer questions', start: 'start chats',
  closeReopen: 'close and reopen chats', handoff: 'hand a chat off', reveal: 'open a chat in the app',
  olderHistory: 'load older history', outline: 'show the navigator', attachments: 'send and show attachments',
  attachmentUpload: "store attachments in the app's own store", files: 'open and edit files in the chat folders',
  search: 'search the chat folders', git: 'show git status and diffs', backgroundWork: 'show background work',
  usage: 'show how full the context is', workspaces: 'show workspaces', statusWords: 'show status words',
  items: "show the transcript exactly as Fire draws it", where: 'show where a chat runs',
  homeState: 'say when the app is unreachable', pace: 'follow watched chats at a glance', agentRef: 'show each chat once',
  crew: 'show who runs whom (the crew)', rename: 'rename chats', accountUsage: 'show the usage meter',
  models: "pick each chat's model", continue: 'carry on read-only chats here',
};

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

/** Run from a Fire folder's connect/ (as the guide says), the registry is that folder's homes/. */
function besideMe(): string | undefined {
  const here = path.dirname(process.argv[1] ?? '');
  const homes = path.join(here, '..', 'homes');
  return path.basename(here) === 'connect' && fs.existsSync(homes) ? homes : undefined;
}

function readJson(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; }
}

function writePrivate(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Stop a bridge the check started, and wait until it has exited (SIGKILL after 5 s). */
async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const late = setTimeout(() => child.kill('SIGKILL'), 5_000);
  await exited;
  clearTimeout(late);
}

/** One check, or one bridge start, per home at a time: <id>.lock holds the pid of whoever has it (Fire takes it
 * too while it starts the bridge). A lock whose process is gone is stale and is cleared. */
async function takeLock(homes: string, id: string): Promise<() => void> {
  const file = path.join(homes, `${id}.lock`);
  const deadline = Date.now() + 15 * 60_000;
  let said = false;
  for (;;) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, by: 'check', at: new Date().toISOString() }) + '\n', { mode: 0o600, flag: 'wx' });
      const release = () => { try { if (readJson(file)?.pid === process.pid) fs.rmSync(file); } catch { /* gone */ } };
      process.once('exit', release);
      for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => { release(); process.exit(2); });
      return release;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      const holder = readJson(file);
      if (!holder || !alive(Number(holder.pid))) { try { fs.rmSync(file); } catch { /* raced */ } continue; }
      if (Date.now() > deadline) throw new Error(`another check of ${id} (pid ${holder.pid}) has held ${file} for 15 minutes`);
      if (!said) { process.stderr.write(`waiting for another check of ${id} (pid ${holder.pid}) to finish\n`); said = true; }
      await new Promise(r => setTimeout(r, 500));
    }
  }
}

async function startRecipe(entry: any, homes: string, id: string): Promise<ChildProcess> {
  const recipe = entry.recipe;
  const out = fs.openSync(recipe.log, 'a', 0o600);
  const child = spawn(recipe.command[0], recipe.command.slice(1), {
    cwd: recipe.cwd, stdio: ['ignore', out, out], detached: false,
    env: { ...process.env, ...(recipe.env ?? {}), SAINT_ELMO_HOME_ID: id, SAINT_ELMO_HOMES: homes,
           SAINT_ELMO_LIVE_FILE: path.join(homes, `${id}.live.json`) },
  });
  fs.closeSync(out);
  const liveFile = path.join(homes, `${id}.live.json`);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const live = readJson(liveFile);
    if (live && live.pid === child.pid) return child;
    if (child.exitCode !== null) throw new Error(`the recipe exited with code ${child.exitCode}; see ${recipe.log}`);
    await new Promise(r => setTimeout(r, 100));
  }
  child.kill('SIGTERM');
  throw new Error(`the recipe started but wrote no live file within 30 s; see ${recipe.log}`);
}

function summary(name: string, passed: boolean, core: Record<string, Check>, caps: Record<string, Check>, plainAhp: boolean,
                 keep: ReadonlySet<string> = new Set()): string {
  const lines: string[] = [];
  const failedCore = Object.entries(core).filter(([, c]) => c.result !== 'passed' && c.reason !== KEPT);
  lines.push(passed ? `${name}: the self-test passed.`
    : `${name}: the self-test found something in the core that doesn't work. ${failedCore.map(([k, c]) => `${k}: ${c.reason}`).join(' ')}`);
  if (passed) lines.push('Fire can show your chats live, send, queue and stop, answer approvals and change settings.');
  const worked = Object.entries(caps).filter(([, c]) => c.result === 'passed').map(([k]) => CAPABILITY_WORDS[k] ?? k);
  if (worked.length) lines.push(`It can also ${worked.join(', ')}.`);
  for (const [k, c] of Object.entries(caps)) if (c.result === 'failed') lines.push(`Didn't work, ${k}: ${c.reason}`);
  for (const [k, c] of Object.entries(caps)) if (c.result === 'notOffered') lines.push(`Not offered, ${k}: ${c.reason}`);
  for (const [k, c] of Object.entries(caps)) if (c.result === 'unconfirmed') lines.push(`Unconfirmed, ${k}: ${c.reason}`);
  if (plainAhp) lines.push('This is a plain AHP host (no saint-elmo/1.0 profile): only the core was tried.');
  if (keep.size) lines.push(`Kept from the last run: ${[...keep].join(', ')}.`);
  return lines.join('\n') + '\n';
}

async function main(): Promise<number> {
  const id = process.argv[2];
  if (!id || id.startsWith('-')) {
    process.stderr.write('usage: node check.mjs <home id> [--homes <folder>] [--by agent|test] [--turn-timeout-ms N] [--keep a,b,…]\n');
    return 2;
  }
  const homes = path.resolve(arg('--homes') ?? process.env.SAINT_ELMO_HOMES ?? besideMe() ?? path.join(os.homedir(), '.fire', 'homes'));
  const by = arg('--by', 'agent')!;
  const turnTimeoutMs = Number(arg('--turn-timeout-ms', '180000'));
  const keep = new Set((arg('--keep', '') ?? '').split(',').map(s => s.trim()).filter(Boolean));
  const unknownKeep = [...keep].filter(k => k !== 'live' && k !== 'driven' && !CAPABILITY_ORDER.includes(k));
  if (unknownKeep.length) {
    process.stderr.write(`--keep names what can be kept (live, driven, a capability), not: ${unknownKeep.join(', ')}\n`);
    return 2;
  }
  const entryFile = path.join(homes, `${id}.json`);
  const entry = readJson(entryFile);
  if (!entry) { process.stderr.write(`no registry entry at ${entryFile}\n`); return 2; }
  if (!entry.check?.chat) {
    process.stderr.write(`The self-test runs its turns in a test chat of your own: name it in ${entryFile} as check.chat (with check.folder and check.model).\n`);
    return 2;
  }
  let release: () => void;
  try { release = await takeLock(homes, id); } catch (err) { process.stderr.write(`${(err as Error).message}\n`); return 2; }
  const started = Date.now();
  let child: ChildProcess | undefined;
  const liveFile = path.join(homes, `${id}.live.json`);
  let live = readJson(liveFile);
  try {
    if (!live || !alive(Number(live.pid))) {
      if (!Array.isArray(entry.recipe?.command)) throw new Error(`no live bridge, and no recipe in ${entryFile} to start one`);
      child = await startRecipe(entry, homes, id);
      live = readJson(liveFile);
    }
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 2;
  }
  const link = new Link(live.url, live.token, 30_000);
  const folder = path.resolve(entry.check?.folder ?? '.');
  const ctx: Context = {
    id, homes, entry, live, url: live.url, token: live.token, logPath: entry.recipe?.log, link,
    chat: '', session: '', folder, folderUri: fileUri(folder), turnTimeoutMs, created: [],
  };
  const core: Record<string, Check> = {};
  let caps: Record<string, Check> = {};
  let notes: string[] = [];
  try {
    const safe = new Recorder(link);
    const opened = await safe.step('connect and initialize with the profile', async () => {
      await link.open();
      const init = await link.initialize();
      return `AHP ${init.protocolVersion}`;
    });
    await checkSafe(ctx, safe);
    const shown = new Recorder(link);
    const live3 = new Recorder(link);
    const driven = new Recorder(link);
    if (opened !== undefined) {
      await checkShown(ctx, shown);
      if (ctx.chat) {
        const declared = new Set<string>(link.profile?.capabilities ?? []);
        const needLive = !keep.has('live') || !keep.has('driven') || NEED_LIVE.some(c => declared.has(c) && !keep.has(c));
        if (needLive) await checkLive(ctx, live3);
        if (keep.has('driven')) await checkSettings(ctx, driven);
        else await checkDriven(ctx, driven);
        caps = await checkCapabilities(ctx, keep);
        await checkShownAtEnd(ctx, shown);
      }
      notes = await cleanUp(ctx);
    }
    await checkTokenNotLogged(ctx, safe);
    core.safe = safe.result();
    core.shown = shown.steps.length ? shown.result() : { result: 'skipped', reason: 'could not connect', steps: [] };
    core.live = live3.steps.length ? live3.result()
      : ctx.chat && keep.has('live') ? { result: 'skipped', reason: KEPT, steps: [] }
      : { result: 'skipped', reason: 'the check chat was not found', steps: [] };
    core.driven = driven.steps.length ? driven.result() : { result: 'skipped', reason: 'the check chat was not found', steps: [] };
    if (keep.has('driven') && core.driven.result === 'passed') core.driven.reason = `${KEPT} Its settings step ran again.`;
  } finally {
    await link.close();
    // A bridge the check started is gone before the lock is let go: a bridge that removes its socket on the way out
    // would otherwise remove the socket of the next one (Fire starts it as soon as the lock is free).
    if (child) await stopChild(child);
    release();
  }
  const coreOk = ['safe', 'shown', 'live', 'driven'].every(k => core[k]?.result === 'passed'
    || (keep.has(k) && core[k]?.result === 'skipped' && core[k]?.reason === KEPT));
  const passed = coreOk;
  const text = summary(entry.name ?? id, passed, core, caps, !link.profile, keep);
  const report = {
    home: id, contract: 'saint-elmo/1.0', ahp: link.init?.protocolVersion, ranAt: new Date(started).toISOString(),
    durationMs: Date.now() - started, by, homeVersion: live.homeVersion ?? null, passed,
    core, capabilities: caps, created: ctx.created, summary: text + (notes.length ? notes.join('\n') + '\n' : ''),
    ...(keep.size ? { keep: [...keep] } : {}), declared: [...(link.profile?.capabilities ?? [])],
  };
  const problems = validate('report', null, report);
  if (problems.length) process.stderr.write(`warning: the report does not match its schema: ${problems.join('; ')}\n`);
  const stem = `${id}.check`;
  const whose = by === 'test' ? 'A test run of the self-test' : 'The self-test';
  writePrivate(path.join(homes, `${stem}.json`), JSON.stringify(report, null, 1) + '\n');
  writePrivate(path.join(homes, `${stem}.txt`), `${whose}, ${report.ranAt}:\n${report.summary}`);
  process.stdout.write(report.summary);
  return passed ? 0 : 1;
}

main().then(code => process.exit(code), err => { process.stderr.write(`the self-test could not run: ${err?.stack ?? err}\n`); process.exit(2); });
