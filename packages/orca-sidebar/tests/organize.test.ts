// The reader on answers recorded from scratch Orca worlds, 1.4.304 (the installed version) and the 1.4.308 release (tools/read_orca.py; paths replaced by /scratch):
// three projects, a parent with a nested child, a workspace in review. The expected rows were read from Orca's own
// code through organize() and checked by hand against the world's contents; a copy update that changes them shows here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import pin from '../lift/ORCA-PIN.json'
import { organize, type OrcaReads } from '../src/organize'
import { rowsText } from '../src/rows-text'

const here = new URL('./fixtures/', import.meta.url)
const reads = JSON.parse(fs.readFileSync(new URL('scratch-1.4.304.reads.json', here), 'utf8')) as OrcaReads
const expected = fs.readFileSync(new URL('scratch-1.4.304.rows.txt', here), 'utf8').trimEnd()

test('the scratch 1.4.304 world organizes into Orca\'s rows', () => {
  assert.equal(rowsText(organize(reads).sectionRows), expected)
})

test('the same world on the 1.4.308 release organizes the same way', () => {
  const reads308 = JSON.parse(fs.readFileSync(new URL('scratch-1.4.308.reads.json', here), 'utf8')) as OrcaReads
  const rows308 = fs.readFileSync(new URL('scratch-1.4.308.rows.txt', here), 'utf8').trimEnd()
  const result = organize(reads308)
  assert.equal(rowsText(result.sectionRows), rows308)
  assert.equal(result.orca.running, '1.4.308')
  // Same shape as 1.4.304's: only the ids differ.
  const shape = (text: string) => text.replace(/\[[^\]]*\]/g, '[]')
  assert.equal(shape(rows308), shape(expected))
})

test('the running version is reported beside the copied one, never refused', () => {
  const { orca } = organize(reads)
  assert.equal(orca.running, '1.4.304')
  assert.equal(orca.copiedFrom, pin.orca.version)
  assert.equal(orca.same, pin.orca.version === '1.4.304')
  const unknown = organize({ ...reads, status: {} })
  assert.equal(unknown.orca.running, null)
  assert.equal(unknown.orca.same, false)
})

test('every empty fact is named, and none is guessed', () => {
  const names = organize(reads).emptyFacts.map((fact) => fact.name)
  for (const name of ['sleeping', 'live Smart attention', 'PR group', 'pending creations', 'host labels', 'paired devices']) {
    assert.ok(names.includes(name), name)
  }
})

test('"Hide sleeping" on is reported as not applied, and changes nothing else', () => {
  const hidden = organize({ ...reads, ui: { ...reads.ui, hideSleepingWorkspaces: true } })
  assert.equal(hidden.sleepingFilter, 'not-applied')
  assert.equal(rowsText(hidden.sectionRows), expected)
  assert.equal(organize(reads).sleepingFilter, 'off')
})

test('the filters Orca persists still apply: a project filter keeps only that project', () => {
  const beta = reads.repos.find((repo) => repo.displayName === 'beta')!
  const filtered = organize({ ...reads, ui: { ...reads.ui, filterRepoIds: [beta.id] } })
  assert.deepEqual(
    [...new Set(filtered.visibleWorktrees.map((worktree) => worktree.repoId))],
    [beta.id]
  )
})

test('a collapsed project keeps its header and hides its rows', () => {
  const header = organize(reads).sectionRows.find((row) => row.type === 'header' && row.label === 'alpha')
  assert.ok(header && header.type === 'header')
  // header-event-guards.ts:58: a header toggles its collapseKey, else its key
  const collapsed = organize({ ...reads, ui: { ...reads.ui, collapsedGroups: [header.collapseKey ?? header.key] } })
  const text = rowsText(collapsed.sectionRows)
  assert.match(text, /> alpha \(3\)/)
  assert.doesNotMatch(text, /feat-a/)
})
