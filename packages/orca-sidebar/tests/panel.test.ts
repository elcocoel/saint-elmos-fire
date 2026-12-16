// The panel reader (src/panel.ts) on the recorded scratch world: it names Orca's rows for drawing and decides nothing.
// Its rows are organize()'s rows, one for one, in the same order and at the same depth; the generated module the
// page loads (src/generated/organizer.js) plans the same as the source.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { organize, type OrcaReads } from '../src/organize'
import { orderCardChats, planPanel } from '../src/panel'

const here = new URL('./fixtures/', import.meta.url)
const reads = JSON.parse(fs.readFileSync(new URL('scratch-1.4.308.reads.json', here), 'utf8')) as OrcaReads

// What organize() decided, in its own terms: the key each drawn row stands for, and how far in it sits.
function organizedRows(input: OrcaReads): string[] {
  const out: string[] = []
  for (const row of organize(input).sectionRows) {
    if (row.type === 'header') out.push(`header ${row.collapseKey ?? row.key} ${row.projectGroupDepth ?? 0}`)
    else if (row.type === 'host-header') out.push(`header ${row.key} 0`)
    else if (row.type === 'item') out.push(`workspace ${row.worktree.id} ${row.groupDepth + row.depth}`)
    else if (row.type === 'folder-workspace') out.push(`workspace folder:${row.folderWorkspace.id} ${row.groupDepth + row.depth}`)
    else if (row.type !== 'pending-creation') out.push(`notice ${row.key}`)
  }
  return out
}

function plannedRows(plan: ReturnType<typeof planPanel>): string[] {
  return plan.rows.map((row) =>
    row.kind === 'header'
      ? `header ${row.collapseKey} ${row.depth}`
      : row.kind === 'workspace'
        ? `workspace ${row.id} ${row.depth}`
        : `notice ${row.key}`
  )
}

test("the panel's rows are organize()'s rows, in its order and at its depth", () => {
  const plan = planPanel(reads)
  assert.deepEqual(plannedRows(plan), organizedRows(reads))
  // The world has a parent with a nested child: the child sits one step in, right under it.
  const workspaces = plan.rows.filter((row) => row.kind === 'workspace')
  const child = workspaces.find((row) => row.depth > 0)
  assert.ok(child, 'a nested workspace')
  const parent = plan.rows[plan.rows.indexOf(child) - 1]
  assert.equal(parent.kind, 'workspace')
  assert.equal(parent.kind === 'workspace' && parent.lineageChildren, 1)
})

test("a family is one block in Orca's geometry: no gap inside it, the child set in, the guides that tie them", () => {
  const plan = planPanel(reads)
  const workspaces = plan.rows.flatMap((row) => (row.kind === 'workspace' ? [row] : []))
  const child = workspaces.find((row) => row.depth > 0)!
  const parent = workspaces[workspaces.indexOf(child) - 1]
  // buildLineageRowProjection: both rows share the parent's family, which has members; the parent leaves no gap.
  assert.equal(child.frame.root, parent.frame.root)
  assert.ok(parent.frame.family && !parent.frame.last && child.frame.last)
  assert.equal(parent.frame.after, 0)
  assert.ok(child.frame.left > parent.frame.left, "the child's surface is set in from its parent's")
  // The child draws its elbow from the parent's line, the last one rounded. This world draws Minimal (v2) cards, which
  // have no status lane, so the parent draws no stem through its second line (lineage-row-projection.ts:226).
  assert.equal(parent.frame.guides?.stem, null)
  assert.ok(child.frame.guides?.branch?.last)
  assert.ok(child.frame.closing > 0, "the family's last row closes it")
  // A workspace with no lineage is a family of one: no guides, a gap after it.
  const alone = workspaces.find((row) => !row.frame.family)!
  assert.equal(alone.frame.guides, null)
  assert.ok(alone.frame.after > 0)
})

test('a folded project in Orca drops its workspaces; the header stays, marked folded', () => {
  const header = planPanel(reads).rows.find((row) => row.kind === 'header' && row.name === 'alpha')
  assert.ok(header && header.kind === 'header')
  const folded = planPanel(reads, { collapsedGroups: [header.collapseKey] })
  assert.deepEqual(plannedRows(folded), organizedRows({ ...reads, ui: { ...reads.ui, collapsedGroups: [header.collapseKey] } }))
  const at = folded.rows.findIndex((row) => row.kind === 'header' && row.collapseKey === header.collapseKey)
  assert.equal(folded.rows[at].kind === 'header' && folded.rows[at].collapsed, true)
  assert.ok(folded.rows.length < planPanel(reads).rows.length)
})

test("Fire's choices stand in for Orca's view fields and nothing else", () => {
  const sorted = planPanel(reads, { sortBy: 'name' })
  assert.deepEqual(plannedRows(sorted), organizedRows({ ...reads, ui: { ...reads.ui, sortBy: 'name' } }))
})

test('hidden projects: the last hidden first, then by name', () => {
  const [first, ...rest] = reads.repos
  const hide = (repo: typeof first, hiddenAt: number) => ({ ...repo, hiddenAt })
  const repos = [hide(first, 10), ...rest.map((repo, i) => (i === 0 ? hide(repo, 20) : repo))]
  const plan = planPanel({ ...reads, repos })
  assert.deepEqual(
    plan.hiddenProjects.map((project) => project.id),
    [rest[0].id, first.id]
  )
  // The hidden projects leave the list, by Orca's own rule.
  const ids = new Set(plan.rows.filter((row) => row.kind === 'header').map((row) => row.key))
  assert.ok(![...ids].some((key) => key.endsWith(first.id)))
})

test("a card's chats keep Orca's listing order when no order fact ships, and follow the facts when they do", () => {
  const chats = ['c', 'a', 'b']
  assert.deepEqual(orderCardChats(chats, () => ({})), ['c', 'a', 'b'])
  const started: Record<string, number> = { a: 3, b: 1, c: 2 }
  assert.deepEqual(orderCardChats(chats, (chat) => ({ startedAt: started[chat] })), ['b', 'c', 'a'])
})

test('the generated module the page loads plans the same as the source', async () => {
  const generated = await import('../src/generated/organizer.js')
  assert.deepEqual(generated.planPanel(reads), planPanel(reads))
  assert.deepEqual(generated.orderCardChats(['c', 'a', 'b'], () => ({})), ['c', 'a', 'b'])
})
