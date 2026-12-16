#!/usr/bin/env node
// The update watcher: when the running Orca is not the release Fire's copy of Orca's sidebar code came from, carry the
// new release over in a fresh worktree, unattended, and say green or red.
//
//   node packages/orca-sidebar/tools/watch.mjs --runtime <orca-runtime.json> [--live] [--base <ref>]
//   node packages/orca-sidebar/tools/watch.mjs --version 1.4.310 [--source DIR] [--base <ref>]
//
// 1. The running version: status.get through the runtime file (read only; --runtime has no default, so it never finds
//    an Orca by itself), or --version. Same as lift/ORCA-PIN.json: it says so and stops (exit 0).
// 2. Different: a new worktree under .gate/orca-watch/v<new> on branch orca-update/v<new>, from --base (default HEAD),
//    with node_modules and .venv linked to this checkout's, as every worktree here has them.
// 3. There, in order, each step's output kept in its log: lift.mjs v<new> (Orca's files re-copied, the manifest and pin
//    rewritten; its own checks wait for the bundles), the organizer and tab-action bundles, the gate's orca-sidebar step (lift check, bundle check,
//    typecheck, tests), Fire's page build, and the parity check over the fixture worlds; with --live (and --runtime),
//    a fresh read-only snapshot of the running Orca is compared too.
// 4. The result is committed on the branch, green or red, and written to .gate/orca-watch/v<new>.json and .md in this
//    checkout: green is ready to merge; red needs a fix on the branch, from the failing step's log.
//    Exit 0 green, 1 red, 2 when it could not run.
//
// Until the branch is merged Fire keeps drawing with the older copy and says so on the panel ("Orca 1.4.310 · sidebar
// from 1.4.309", OrcaPanel.tsx); a read the older copy cannot plan is said there too, and the rest of the window works.
// Nothing here writes to Orca, pushes, merges or releases.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(PKG, '../..')
const args = process.argv.slice(2)
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const pin = JSON.parse(fs.readFileSync(path.join(PKG, 'lift/ORCA-PIN.json'), 'utf8')).orca.version

function fail(message) {
  console.error(`orca-watch: ${message}`)
  process.exit(2)
}

// 1. The running version.
const runtime = arg('--runtime') ? path.resolve(arg('--runtime')) : null
let running = arg('--version')?.replace(/^v/, '') ?? null
if (!running) {
  if (!runtime) fail('give --runtime <orca-runtime.json> or --version <x.y.z>')
  const read = spawnSync(path.join(REPO, '.venv/bin/python'), ['-I', '-c', [
    'import asyncio, json, sys',
    `sys.path.insert(0, ${JSON.stringify(path.join(REPO, 'engine'))})`,
    'from fire_engine.orca_rpc import OrcaRpc',
    'frame = asyncio.run(OrcaRpc(runtime_json=sys.argv[1]).call("status.get", {}, timeout_s=20))',
    'print(json.dumps((frame.get("result") or {}).get("appVersion")))'
  ].join('\n'), runtime], { encoding: 'utf8' })
  running = read.status === 0 ? JSON.parse(read.stdout.trim() || 'null') : null
  if (!running) fail(`status.get gave no version: ${read.stderr.trim()}`)
}
if (!/^\d+\.\d+\.\d+$/.test(running)) fail(`not a release: ${running}`)
if (running === pin) {
  console.log(`orca-watch: Orca ${running} is the copied release; nothing to do`)
  process.exit(0)
}
const tag = `v${running}`
console.log(`orca-watch: Orca ${running} is running, Fire's copy is from ${pin}: carrying ${tag} over`)

// 2. A fresh worktree.
const WATCH = path.join(REPO, '.gate/orca-watch')
const tree = path.join(WATCH, tag)
const branch = `orca-update/${tag}`
if (fs.existsSync(tree)) fail(`${path.relative(REPO, tree)} already exists: read its result, or remove the worktree first`)
fs.mkdirSync(WATCH, { recursive: true })
const base = spawnSync('git', ['rev-parse', '--verify', `${arg('--base') ?? 'HEAD'}^{commit}`], { cwd: REPO, encoding: 'utf8' }).stdout.trim()
if (!base) { console.error(`orca-watch: no commit ${arg('--base')}`); process.exit(2) }
const added = spawnSync('git', ['worktree', 'add', '-q', '-b', branch, tree, base], { cwd: REPO, encoding: 'utf8' })
if (added.status !== 0) fail(`git worktree add: ${added.stderr.trim()}`)
// The repo's node_modules and every app's or package's own (as tools/meta/gate-worktree.sh links them).
const withModules = ['', ...['apps', 'packages'].flatMap((top) => fs.readdirSync(path.join(REPO, top)).map((name) => `${top}/${name}`))]
for (const dir of withModules) {
  const own = path.join(REPO, dir, 'node_modules')
  if (fs.existsSync(own) && fs.existsSync(path.join(tree, dir))) fs.symlinkSync(fs.realpathSync(own), path.join(tree, dir, 'node_modules'))
}
if (fs.existsSync(path.join(REPO, '.venv'))) fs.symlinkSync(fs.realpathSync(path.join(REPO, '.venv')), path.join(tree, '.venv'))

// 3. The steps, each with its log; the first red one stops the rest.
const logs = path.join(tree, '.gate/orca-watch')
fs.mkdirSync(logs, { recursive: true })
const steps = []
function step(name, cmd, cmdArgs) {
  const started = Date.now()
  const r = spawnSync(cmd, cmdArgs, { cwd: tree, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, CHECK_BASE: base } })
  const log = path.join(logs, `${steps.length + 1}-${name.replace(/\W+/g, '-')}.log`)
  fs.writeFileSync(log, `$ ${cmd} ${cmdArgs.join(' ')}\n\n${r.stdout ?? ''}${r.stderr ?? ''}`)
  const ok = r.status === 0
  steps.push({ name, ok, seconds: Math.round((Date.now() - started) / 1000), log: path.relative(tree, log) })
  console.log(`orca-watch: ${ok ? 'green' : 'RED  '} ${name} (${steps.at(-1).seconds} s)`)
  return ok
}
const node = process.execPath
const source = arg('--source') ? ['--source', path.resolve(arg('--source'))] : []
const parityOut = path.join(tree, '.gate/orca-parity/run')
const green = step(`lift ${tag}`, node, ['packages/orca-sidebar/tools/lift.mjs', tag, ...source, '--no-check'])
  && step('organizer and tab-action bundles', node, ['packages/orca-sidebar/tools/bundle.mjs'])
  && step('gate: lift check', node, ['packages/orca-sidebar/tools/check_lift.mjs'])
  && step('gate: bundle check', node, ['packages/orca-sidebar/tools/bundle.mjs', '--check'])
  && step('gate: typecheck', path.join(tree, 'node_modules/.bin/tsc'), ['--noEmit', '-p', 'packages/orca-sidebar/tsconfig.json'])
  && step('gate: tests', 'npm', ['run', '--silent', 'test:orca-sidebar'])
  && step("Fire's page build", 'npm', ['run', 'build'])
  && step('parity: fixture worlds', node, ['tools/orca-parity/run.mjs', '--out', parityOut])
  && (!args.includes('--live') || !runtime || (
    step('snapshot: the running Orca, read only', path.join(tree, '.venv/bin/python'),
      ['tools/orca-parity/snapshot_live.py', '--runtime', runtime, '--out', path.join(tree, '.gate/orca-parity/live.json')])
    && step('parity: live', node, ['tools/orca-parity/run.mjs', '--worlds', path.join(parityOut, 'worlds'), '--out', parityOut,
      '--live', path.join(tree, '.gate/orca-parity/live.json'), '--only', 'live'])))

// 4. The result, committed on the branch and written beside this checkout's .gate.
const verdict = green ? 'green' : 'red'
spawnSync('git', ['add', '-A', 'packages/orca-sidebar'], { cwd: tree })
const committed = spawnSync('git', ['commit', '-q', '-m', `orca-sidebar: lift Orca ${tag} (update watcher: ${verdict})\n\n` +
  steps.map((s) => `${s.ok ? 'green' : 'red'}: ${s.name}`).join('\n') + '\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'],
{ cwd: tree, encoding: 'utf8' })
const diff = spawnSync('git', ['--no-pager', 'diff', '--stat=120', `${base}..${branch}`, '--', 'packages/orca-sidebar/lift'],
  { cwd: tree, encoding: 'utf8' }).stdout ?? ''
const result = { orca: { running, copiedFrom: pin }, tag, branch, worktree: path.relative(REPO, tree), base, verdict,
  committed: committed.status === 0, steps }
fs.writeFileSync(path.join(WATCH, `${tag}.json`), JSON.stringify(result, null, 1) + '\n')
fs.writeFileSync(path.join(WATCH, `${tag}.md`), [
  `# Orca ${tag}: ${verdict}`,
  '',
  `Orca ${running} is running; Fire's copy of Orca's sidebar code was from ${pin}. Branch \`${branch}\`, worktree \`${result.worktree}\`.`,
  green ? 'Green: merge the branch into the next payload release.' : `Red at "${steps.find((s) => !s.ok)?.name}": fix it on the branch, from that step's log.`,
  '',
  '| Step | Result | Seconds | Log |', '|---|---|---|---|',
  ...steps.map((s) => `| ${s.name} | ${s.ok ? 'green' : 'red'} | ${s.seconds} | \`${result.worktree}/${s.log}\` |`),
  '',
  '```', diff.trim(), '```', ''
].join('\n'))
console.log(`orca-watch: ${verdict}: ${path.relative(REPO, path.join(WATCH, `${tag}.md`))}`)
process.exit(green ? 0 : 1)
