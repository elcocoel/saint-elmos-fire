#!/usr/bin/env node
// Copy Orca's bot settings code into lift/ from one Orca release, byte for byte, and record what was copied.
// The same command is the update: give it a newer tag and it re-copies, rewrites the manifest and the pin,
// prints what changed, and runs the package's checks.
//
//   node packages/orca-bots/tools/lift.mjs v1.4.308            fetch that tag's source from GitHub, copy, check
//   node packages/orca-bots/tools/lift.mjs v1.4.308 --source DIR   copy from a source tree already on disk
//   node packages/orca-bots/tools/lift.mjs v1.4.308 --no-check     copy only
//
// What is copied: the files lift/ORCA-PIN.json's entries reach through every import, runtime and type-only (tools/closure.mjs),
// plus its assets. Its shims are Fire's own, kept as they are, and the walk stops at them. Every copied file gets a
// three-line provenance header; the manifest records each file's Orca path, role and the sha256 of Orca's bytes, so
// the check tells a hand edit from Orca's code. The pin records the release; nothing here refuses another one.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { closure } from '../../orca-sidebar/tools/closure.mjs'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(PKG, '../..')
const LIFT = path.join(PKG, 'lift')
const PIN_PATH = path.join(LIFT, 'ORCA-PIN.json')
const MANIFEST = path.join(LIFT, 'LIFT-MANIFEST.tsv')
const CACHE = path.join(REPO, '.gate', 'orca-bots')
const REPO_URL = 'https://github.com/stablyai/orca'

const args = process.argv.slice(2)
const tag = args.find((a) => /^v\d+\.\d+\.\d+$/.test(a))
if (!tag) {
  console.error('usage: lift.mjs <tag, e.g. v1.4.308> [--source DIR] [--no-check]')
  process.exit(2)
}
const sourceArg = args.includes('--source') ? path.resolve(args[args.indexOf('--source') + 1]) : null
const runChecks = !args.includes('--no-check')
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

// 1. The tag's commit, from the public repository.
const peeled = execFileSync('git', ['ls-remote', REPO_URL, `refs/tags/${tag}^{}`, `refs/tags/${tag}`], { encoding: 'utf8' })
  .split('\n').filter(Boolean).map((l) => l.split('\t'))
const commit = (peeled.find(([, ref]) => ref.endsWith('^{}')) ?? peeled[0])?.[0]
if (!commit) throw new Error(`${tag}: no such tag in ${REPO_URL}`)

// 2. The source tree: given, or the tag's tarball, kept under .gate (downloaded data: read as text only, never run).
let source = sourceArg
let tarballSha = null
if (!source) {
  source = path.join(CACHE, 'src', tag)
  const tarball = path.join(CACHE, 'dl', `orca-${tag}.tar.gz`)
  if (!fs.existsSync(path.join(source, 'package.json'))) {
    fs.mkdirSync(path.dirname(tarball), { recursive: true })
    fs.mkdirSync(source, { recursive: true })
    execFileSync('curl', ['-sSfL', '-o', tarball, `https://codeload.github.com/stablyai/orca/tar.gz/${commit}`])
    execFileSync('tar', ['-xzf', tarball, '-C', source, '--strip-components=1'])
  }
  if (fs.existsSync(tarball)) tarballSha = sha256(fs.readFileSync(tarball))
}
const version = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')).version
if (`v${version}` !== tag) throw new Error(`${source} is Orca ${version}, not ${tag}`)

// 3. What to copy.
const pin = JSON.parse(fs.readFileSync(PIN_PATH, 'utf8'))
const shims = new Set(Object.keys(pin.shims))
for (const entry of pin.entries) {
  if (!fs.existsSync(path.join(source, entry))) throw new Error(`entry ${entry} is not in Orca ${version}: the bot settings moved; update ORCA-PIN.json's entries`)
}
const readSource = (rel) => (shims.has(rel) ? '' : fs.readFileSync(path.join(source, rel), 'utf8'))
const walk = closure(source, pin.entries, readSource)
if (walk.unresolved.length) throw new Error(`unresolved imports in Orca ${version}:\n${walk.unresolved.join('\n')}`)

// 4. The old record, for the diff.
const before = new Map()
if (fs.existsSync(MANIFEST)) {
  for (const line of fs.readFileSync(MANIFEST, 'utf8').split('\n').slice(1).filter(Boolean)) {
    const [dest, , mode, role, hash] = line.split('\t')
    before.set(dest, { mode, role, hash })
  }
}
const fromVersion = pin.orca.version

// 5. Copy. Remove every earlier copy (V and A rows), keep the shims.
for (const [dest, row] of before) {
  // A path that has become a shim is Fire's file now: never remove it.
  if ((row.mode === 'V' || row.mode === 'A' || row.mode === 'R') && !shims.has(dest)) fs.rmSync(path.join(LIFT, dest), { force: true })
}
const short = commit.slice(0, 12)
const header = (rel) => `// Lifted from: orca ${rel} @ ${tag} (${short})\n// Mode: verbatim\n// Modifications: none\n`
const rows = []
for (const [rel, role] of [...walk.files].sort(([a], [b]) => (a < b ? -1 : 1))) {
  if (shims.has(rel)) continue
  const bytes = fs.readFileSync(path.join(source, rel))
  const dest = path.join(LIFT, rel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, Buffer.concat([Buffer.from(header(rel)), bytes]))
  rows.push([rel, rel, 'V', role, sha256(bytes), 'none'])
}
// References: Orca's own pages (React), copied as they are and never compiled or run here. Fire's pages are checked
// against them (tools/check_rows.mjs): their labels, choices and the RPC each one sends.
for (const rel of pin.references) {
  const bytes = fs.readFileSync(path.join(source, rel))
  const dest = path.join(LIFT, 'ref', rel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, Buffer.concat([Buffer.from(header(rel)), bytes]))
  rows.push(['ref/' + rel, rel, 'R', 'reference', sha256(bytes), 'none'])
}
for (const asset of pin.assets) {
  const bytes = fs.readFileSync(path.join(source, asset))
  fs.writeFileSync(path.join(LIFT, asset), bytes)
  rows.push([asset, asset, 'A', 'asset', sha256(bytes), 'none'])
}
for (const [rel, reason] of Object.entries(pin.shims)) {
  const bytes = fs.readFileSync(path.join(LIFT, rel))
  rows.push([rel, rel, 'S', 'type', sha256(bytes), reason])
}
rows.sort((a, b) => (a[0] < b[0] ? -1 : 1))
fs.writeFileSync(MANIFEST, ['dest\tsource\tmode\trole\tsha256\tmodifications', ...rows.map((r) => r.join('\t'))].join('\n') + '\n')
// Folders the old release had and this one doesn't.
const pruneEmpty = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) pruneEmpty(path.join(dir, e.name))
  if (dir !== path.join(LIFT, 'src') && dir !== path.join(LIFT, 'ref') && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir)
}
pruneEmpty(path.join(LIFT, 'src'))
if (fs.existsSync(path.join(LIFT, 'ref'))) pruneEmpty(path.join(LIFT, 'ref'))

pin.orca = { ...pin.orca, version, tag, commit, ...(tarballSha ? { tarballSha256: tarballSha } : {}) }
if (!tarballSha) delete pin.orca.tarballSha256
pin.packages = Object.fromEntries([...walk.packages].map(([pkg, files]) => [pkg, files.size]).sort())
fs.writeFileSync(PIN_PATH, JSON.stringify(pin, null, 2) + '\n')

// 6. What changed.
const after = new Map(rows.map((r) => [r[0], { mode: r[2], role: r[3], hash: r[4] }]))
const added = [...after.keys()].filter((k) => !before.has(k))
const removed = [...before.keys()].filter((k) => !after.has(k))
const changed = [...after.keys()].filter((k) => before.has(k) && before.get(k).hash !== after.get(k).hash)
const roleMoved = [...after.keys()].filter((k) => before.has(k) && before.get(k).role !== after.get(k).role)
const runtime = rows.filter((r) => r[3] === 'runtime').length
console.log(`orca-bots lift: Orca ${fromVersion} -> ${version} (${tag}, ${short})`)
console.log(`  ${rows.length} rows: ${runtime} runtime, ${rows.filter((r) => r[3] === 'type').length - shims.size} type-only, ${shims.size} shim, ${pin.references.length} reference, ${pin.assets.length} asset`)
console.log(`  packages the copy imports: ${Object.keys(pin.packages).join(', ') || 'none'}`)
console.log(`  added ${added.length}, removed ${removed.length}, changed ${changed.length}, role changed ${roleMoved.length}`)
for (const k of added) console.log(`  + ${k} (${after.get(k).role})`)
for (const k of removed) console.log(`  - ${k}`)
for (const k of changed) console.log(`  ~ ${k} (${after.get(k).role})`)
for (const k of roleMoved) console.log(`  role ${k}: ${before.get(k).role} -> ${after.get(k).role}`)

// The diff itself, file by file, as git sees it.
spawnSync('git', ['--no-pager', 'diff', '--stat=120', '--', path.relative(REPO, LIFT)], { cwd: REPO, stdio: 'inherit' })

// 7. The checks.
if (runChecks) {
  const run = (label, cmd, cmdArgs, opts = {}) => {
    const r = spawnSync(cmd, cmdArgs, { cwd: REPO, stdio: 'inherit', ...opts })
    console.log(`${label}: ${r.status === 0 ? 'green' : 'FAILED'}`)
    return r.status === 0
  }
  const ok = [
    run('lift check', process.execPath, [path.join(PKG, 'tools/check_lift.mjs')]),
    run('typecheck', path.join(REPO, 'node_modules/.bin/tsc'), ['--noEmit', '-p', path.join(PKG, 'tsconfig.json')]),
    run('bundle', process.execPath, [path.join(PKG, 'tools/bundle.mjs')]),
    run('rows', process.execPath, [path.join(PKG, 'tools/check_rows.mjs')]),
  ].every(Boolean)
  if (!ok) process.exit(1)
}
