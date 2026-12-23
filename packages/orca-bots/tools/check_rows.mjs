#!/usr/bin/env node
// The 51 rows of Orca's bot settings and operations (rows.json) against Fire, and Fire against Orca's code:
//   - labels.json is what Orca's pages say (tools/labels.mjs --check), at the version lift/ORCA-PIN.json names; an Orca
//     installed on this machine must be that version (a newer Orca: re-lift, then this check reads the new pages);
//   - every row's words are Orca's (in labels.json) and every write is a method the engine sends
//     (engine/fire_engine/orca_bot_settings.py OWNER_METHODS) and the pairing carries (orca_live_sidecar.cjs);
//   - model: src/settings.ts names each word and each method; page: Fire's bot pages name the row too;
//     done: the scratch Orca round trip (apps/fire/tests/e2e/test_bot_settings.py) names the row (`row <n>`).
//
//   node packages/orca-bots/tools/check_rows.mjs        exit 0 = green
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(PKG, '../..')
const read = (rel) => (fs.existsSync(path.join(REPO, rel)) ? fs.readFileSync(path.join(REPO, rel), 'utf8') : '')
const pin = JSON.parse(fs.readFileSync(path.join(PKG, 'lift/ORCA-PIN.json'), 'utf8'))
const { rows } = JSON.parse(fs.readFileSync(path.join(PKG, 'rows.json'), 'utf8'))
const labels = JSON.parse(fs.readFileSync(path.join(PKG, 'src/generated/labels.json'), 'utf8'))
// Words Orca dropped or reworded that Fire's pages keep as they were.
const kept = JSON.parse(fs.readFileSync(path.join(PKG, 'src/kept-words.json'), 'utf8')).words
const failures = []
const fail = (m) => failures.push(m)

// The labels are fresh from the references.
try { execFileSync(process.execPath, [path.join(PKG, 'tools/labels.mjs'), '--check'], { stdio: 'pipe' }) } catch (e) { fail(String(e.stdout || e.message).trim()) }

// The installed Orca, where there is one, is the version Fire's copy is.
let installed = null
const plist = '/Applications/Orca.app/Contents/Info.plist' // ui-gate-ok: a developer machine's installed Orca, read by a gate tool only
if (fs.existsSync(plist)) {
  installed = fs.readFileSync(plist, 'utf8').match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? null
  if (installed && installed !== pin.orca.version) fail(`the installed Orca is ${installed}, Fire's copy is ${pin.orca.version}: node packages/orca-bots/tools/lift.mjs v${installed}`)
}

const engine = read('engine/fire_engine/orca_bot_settings.py')
const owner = new Set([...engine.slice(engine.indexOf('OWNER_METHODS'), engine.indexOf('}', engine.indexOf('OWNER_METHODS'))).matchAll(/"([\w.]+)":/g)].map((m) => m[1]))
const sidecar = read('engine/fire_engine/orca_live_sidecar.cjs')
const model = fs.readFileSync(path.join(PKG, 'src/settings.ts'), 'utf8')
// Words Orca's own code says where it runs in Fire (the lift's runtime files: page titles, every-labels, row values).
const lifted = fs.readFileSync(path.join(PKG, 'lift/LIFT-MANIFEST.tsv'), 'utf8').split('\n').slice(1).filter(Boolean)
  .map((line) => line.split('\t')).filter(([, , mode, role]) => mode === 'V' && role === 'runtime')
  .map(([dest]) => fs.readFileSync(path.join(PKG, 'lift', dest), 'utf8')).join('\n')
// Fire's pages: the bot's settings view and panel (packages/side-pane/src/bot-page, every file under it), the Bots
// section and the bot row (OrcaPanel.tsx), the new-chat menu (BotNewChatMenu.tsx).
const pagesDir = path.join(REPO, 'packages/side-pane/src/bot-page')
const walk = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? walk(path.join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [path.join(dir, entry.name)] : []) : []
const pages = [...walk(pagesDir).map((file) => fs.readFileSync(file, 'utf8')), read('packages/side-pane/src/OrcaPanel.tsx'),
  read('packages/chat-lifecycle/src/orca/components/tab-bar/BotNewChatMenu.tsx')].join('\n')
const e2e = read('apps/fire/tests/e2e/test_bot_settings.py')
const STATES = ['todo', 'model', 'page', 'done']

if (rows.length !== 51 || rows.some((row, i) => row.n !== i + 1)) fail('rows.json must hold rows 1 to 51 in order')
for (const row of rows) {
  const at = `row ${row.n} (${row.name})`
  const level = STATES.indexOf(row.state)
  if (level < 0) { fail(`${at}: unknown state ${row.state}`); continue }
  for (const key of row.words) if (!(key in labels) && !(key in kept)) fail(`${at}: Orca ${pin.orca.version}'s pages don't say ${key}`)
  for (const method of row.writes) {
    if (level >= 1 && !owner.has(method)) fail(`${at}: the engine doesn't send ${method}`)
    if (level >= 1 && !sidecar.includes(`'${method}'`)) fail(`${at}: the pairing doesn't carry ${method}`)
  }
  if (level >= 1) {
    for (const key of row.words) if (!model.includes(`'${key}'`) && !lifted.includes(`'${key}'`)) fail(`${at}: neither src/settings.ts nor the Orca code it runs says ${key}`)
    for (const method of row.writes) if (!model.includes(`'${method}'`) && !(method === 'bots.update' && model.includes('update(bot.id'))) fail(`${at}: src/settings.ts doesn't write ${method}`)
  }
  if (level >= 2 && !new RegExp(`\\brow ${row.n}\\b`).test(pages)) fail(`${at}: Fire's bot pages don't draw it (no "row ${row.n}" there)`)
  if (level >= 3 && !new RegExp(`\\brow ${row.n}\\b`).test(e2e)) fail(`${at}: no scratch Orca round trip names it`)
}
const count = Object.fromEntries(STATES.map((s) => [s, rows.filter((r) => r.state === s).length]))
console.log(`orca-bots rows @ Orca ${pin.orca.version}${installed ? ` (installed ${installed})` : ' (no Orca installed here)'}: ${STATES.map((s) => `${s} ${count[s]}`).join(', ')} of ${rows.length}`)
if (failures.length) {
  for (const m of failures) console.log(`FAIL ${m}`)
  console.log(`check_rows: ${failures.length} failure(s)`)
  process.exit(1)
}
console.log('check_rows: green')
