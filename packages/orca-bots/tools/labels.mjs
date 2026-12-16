#!/usr/bin/env node
// The words Orca's bot pages show: every t('key', 'English') / translate('key', 'English') in the references
// (lift/ref) and the lifted runtime files, as { key: English }. Fire's pages show these words by key
// (src/labels.ts reads src/generated/labels.json); check_rows.mjs checks the file is fresh and that each row's
// words are there.
//
//   node packages/orca-bots/tools/labels.mjs           write src/generated/labels.json
//   node packages/orca-bots/tools/labels.mjs --check   exit 1 unless the committed file is what this would write
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(PKG, 'src/generated/labels.json')
const rows = fs.readFileSync(path.join(PKG, 'lift/LIFT-MANIFEST.tsv'), 'utf8').split('\n').slice(1).filter(Boolean).map((l) => l.split('\t'))

/** Every (key, English) a file asks for, in order. Strings in single quotes, double quotes or backticks without ${}. */
export function wordsOf(text) {
  const out = []
  const str = String.raw`(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|\x60((?:[^\x60\\$]|\\.)*)\x60)`
  const re = new RegExp(String.raw`\b(?:t|translate)\(\s*${str}\s*,\s*${str}`, 'g')
  let m
  while ((m = re.exec(text))) {
    const key = m[1] ?? m[2] ?? m[3]
    const en = (m[4] ?? m[5] ?? m[6]).replace(/\\(.)/g, '$1')
    out.push([key, en])
  }
  return out
}

const words = {}
const where = {}
for (const [dest, , mode, role] of rows) {
  if (!(mode === 'R' || (mode === 'V' && role === 'runtime' && (dest.includes('/bots') || dest.includes('/automations/'))))) continue
  for (const [key, en] of wordsOf(fs.readFileSync(path.join(PKG, 'lift', dest), 'utf8'))) {
    if (key in words && words[key] !== en) continue // the first wins; Orca's own catalog has one English per key
    words[key] = en
    ;(where[dest] ??= []).push(key)
  }
}
const text = JSON.stringify(Object.fromEntries(Object.entries(words).sort(([a], [b]) => (a < b ? -1 : 1))), null, 1) + '\n'
if (process.argv.includes('--check')) {
  const was = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : null
  if (was !== text) { console.log('FAIL packages/orca-bots/src/generated/labels.json is stale: run node packages/orca-bots/tools/labels.mjs'); process.exit(1) }
  console.log(`orca-bots labels: fresh (${Object.keys(words).length} words)`)
} else if (process.argv.includes('--where')) {
  for (const [file, keys] of Object.entries(where)) console.log(`== ${file}\n${keys.map((k) => `  ${k}: ${words[k]}`).join('\n')}`)
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, text)
  console.log(`orca-bots labels: ${Object.keys(words).length} words`)
}
