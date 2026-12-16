#!/usr/bin/env node
// Verifies packages/orca-bots/lift against its manifest. Read-only. No Orca source needed: the manifest holds the
// sha256 of Orca's bytes for every copied file (ORCA_SOURCE=<tree> also compares the bytes themselves).
//
//   V  verbatim: the three-line provenance header naming the pinned tag, then Orca's bytes (sha256 as recorded)
//   A  asset: Orca's bytes, no header (sha256 as recorded)
//   R  reference: Orca's own page (React), header and bytes as V, kept under lift/ref, never compiled or run
//   S  shim: Fire's own file at the import boundary, header "Mode: shim", its reviewed bytes pinned by sha256
// plus: every file under lift/src is a row, and the rows are exactly what ORCA-PIN.json's entries reach through
// every import (runtime and type-only) inside the copy, each with its role.
//
//   node packages/orca-bots/tools/check_lift.mjs        exit 0 = green
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { closure } from '../../orca-sidebar/tools/closure.mjs'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LIFT = path.join(PKG, 'lift')
const pin = JSON.parse(fs.readFileSync(path.join(LIFT, 'ORCA-PIN.json'), 'utf8'))
const { tag, commit, version } = pin.orca
const short = commit.slice(0, 12)
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const failures = []
const fail = (m) => failures.push(m)
const counts = {}

const rows = fs.readFileSync(path.join(LIFT, 'LIFT-MANIFEST.tsv'), 'utf8').split('\n').slice(1).filter(Boolean).map((l) => l.split('\t'))
const listed = new Map()
const bodies = new Map()
const orcaSource = process.env.ORCA_SOURCE || null

for (const [dest, source, mode, role, hash, modifications] of rows) {
  counts[`${mode}${mode === 'V' ? `/${role}` : ''}`] = (counts[`${mode}${mode === 'V' ? `/${role}` : ''}`] ?? 0) + 1
  listed.set(dest, { mode, role })
  const file = path.join(LIFT, dest)
  if (!fs.existsSync(file)) { fail(`${mode} ${dest}: missing`); continue }
  const bytes = fs.readFileSync(file)
  if (!/^[a-f0-9]{64}$/.test(hash ?? '')) { fail(`${mode} ${dest}: no sha256 in the manifest`); continue }
  if (mode === 'A') {
    if (sha256(bytes) !== hash) fail(`A ${dest}: differs from Orca ${version}'s ${source}`)
    continue
  }
  const text = bytes.toString('utf8')
  if (mode === 'S') {
    const lines = text.split('\n', 3)
    if (lines[0] !== `// Fire shim at the boundary of: orca ${source}` || lines[1] !== '// Mode: shim' || !lines[2]?.startsWith('// Modifications: ')) {
      fail(`S ${dest}: shim header missing or malformed`)
    }
    if (!modifications || modifications === 'none') fail(`S ${dest}: the manifest gives no reason`)
    if (sha256(bytes) !== hash) fail(`S ${dest}: differs from the reviewed shim (update its sha256 in the manifest after review)`)
    bodies.set(dest, '')
    continue
  }
  if (mode !== 'V' && mode !== 'R') { fail(`${dest}: unknown mode ${mode}`); continue }
  const want = `// Lifted from: orca ${source} @ ${tag} (${short})\n// Mode: verbatim\n// Modifications: none\n`
  if (!text.startsWith(want)) { fail(`V ${dest}: provenance header missing, malformed or not ${tag}`); continue }
  if (modifications !== 'none') fail(`V ${dest}: a verbatim row lists modifications`)
  const body = bytes.subarray(Buffer.byteLength(want))
  if (sha256(body) !== hash) fail(`V ${dest}: body differs from Orca ${version}'s ${source} (a hand edit, or an update without lift.mjs)`)
  if (orcaSource) {
    const theirs = path.join(orcaSource, source)
    if (!fs.existsSync(theirs) || !fs.readFileSync(theirs).equals(body)) fail(`V ${dest}: not byte-identical to ${theirs}`)
  }
  if (mode === 'V') bodies.set(dest, body.toString('utf8'))
}

// Every file under lift/src is a row.
const walkDir = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walkDir(path.join(dir, e.name)) : [path.relative(LIFT, path.join(dir, e.name)).split(path.sep).join('/')])
for (const file of [...walkDir(path.join(LIFT, 'src')), ...walkDir(path.join(LIFT, 'ref'))]) {
  if (!listed.has(file)) fail(`${file}: under lift/src but not a manifest row`)
}

// The rows are exactly the closure of the entries, inside the copy.
const shims = new Set(Object.keys(pin.shims))
const walk = closure(LIFT, pin.entries, (rel) => (bodies.has(rel) ? bodies.get(rel) : (() => { throw new Error(`${rel}: reached but not copied`) })()))
for (const u of walk.unresolved) fail(`unresolved import inside the copy: ${u}`)
for (const [rel, role] of walk.files) {
  const row = listed.get(rel)
  if (!row) fail(`${rel}: reached from the entries but not a manifest row`)
  else if (!shims.has(rel) && row.role !== role) fail(`${rel}: manifest role ${row.role}, reached as ${role}`)
}
for (const [dest, row] of listed) {
  if (row.mode === 'V' && !walk.files.has(dest)) fail(`${dest}: a manifest row no entry reaches`)
}
const refs = new Set(pin.references.map((rel) => 'ref/' + rel))
for (const [dest, row] of listed) if (row.mode === 'R' && !refs.has(dest)) fail(`${dest}: a reference row ORCA-PIN.json doesn't name`)
for (const ref of refs) if (listed.get(ref)?.mode !== 'R') fail(`${ref}: a reference in ORCA-PIN.json without an R row`)
for (const shim of shims) if (listed.get(shim)?.mode !== 'S') fail(`${shim}: a shim in ORCA-PIN.json without an S row`)

console.log(`orca-bots lift @ Orca ${version} (${tag} ${short}): ${rows.length} rows (${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')})${orcaSource ? `; bytes compared with ${orcaSource}` : ''}`)
if (failures.length) {
  for (const m of failures) console.log(`FAIL ${m}`)
  console.log(`check_lift: ${failures.length} failure(s)`)
  process.exit(1)
}
console.log('check_lift: green')
