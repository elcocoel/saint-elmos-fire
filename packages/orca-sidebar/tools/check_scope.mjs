#!/usr/bin/env node
// The design guard: a change that touches Orca's organizer (packages/orca-sidebar) touches nothing on screen.
// It compares the files changed since the base (git diff --name-only <base>, plus untracked files) with
// packages/orca-sidebar/scope.json. A change that does not touch packages/orca-sidebar is not this guard's business.
//
//   node packages/orca-sidebar/tools/check_scope.mjs [--base <commit>]     default: where HEAD left main
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(PKG, '../..')
const scope = JSON.parse(fs.readFileSync(path.join(PKG, 'scope.json'), 'utf8'))
const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8' })

const args = process.argv.slice(2)
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : git('merge-base', 'HEAD', 'main').trim()

const lines = (text) => text.split('\n').filter(Boolean)
const changed = [
  ...new Set([...lines(git('diff', '--name-only', base)), ...lines(git('ls-files', '--others', '--exclude-standard'))])
].sort()

// '**' any depth, '*' within one folder name.
const toRegExp = (glob) =>
  new RegExp(
    '^' +
      glob
        .split('**')
        .map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
        .join('.*') +
      '$'
  )
const allowed = scope.allowed.map(toRegExp)
const named = Object.entries(scope.named).map(([glob, what]) => [toRegExp(glob), what])

if (!changed.some((file) => file.startsWith('packages/orca-sidebar/'))) {
  console.log(`orca-sidebar scope: ${changed.length} file(s) changed since ${base.slice(0, 12)}, none in packages/orca-sidebar`)
  process.exit(0)
}
const outside = changed.filter((file) => !allowed.some((re) => re.test(file)))
for (const file of outside) {
  const what = named.find(([re]) => re.test(file))?.[1]
  console.log(`FAIL ${file}: ${what ? `${what} is out of this change's scope` : 'not in packages/orca-sidebar/scope.json'}`)
}
if (outside.length) {
  console.log(`orca-sidebar scope: ${outside.length} file(s) outside the organizer's scope`)
  process.exit(1)
}
console.log(`orca-sidebar scope: green (${changed.length} file(s) since ${base.slice(0, 12)}, all in scope)`)
