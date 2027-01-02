// The files Orca's browser picker and agent cursor needs: every import, runtime and type-only, followed from the entries in
// lift/ORCA-PIN.json through relative paths and Orca's '@/' (src/renderer/src) and '#shared/' (src/shared) aliases. Shared by lift.mjs
// (copy from an Orca source) and check_lift.mjs (the copy has exactly these files).
import fs from 'node:fs'
import path from 'node:path'

const EXTS = ['', '.ts', '.tsx', '.d.ts', '/index.ts', '/index.tsx']

/** Module specifiers in a TypeScript file, each marked type-only or runtime. */
export function importsOf(text) {
  const out = []
  const re = /(?:^|[\n;])\s*(import|export)\s+(type\s+)?([^'";]*?\sfrom\s+)?['"]([^'"\n]+)['"]|import\(\s*['"]([^'"\n]+)['"]\s*\)|\/\/\/\s*<reference\s+path=['"]([^'"]+)['"]/g
  let m
  while ((m = re.exec(text))) {
    if (m[6]) { out.push({ spec: m[6].startsWith('.') ? m[6] : `./${m[6]}`, typeOnly: true }); continue }
    if (m[5]) { out.push({ spec: m[5], typeOnly: false }); continue }
    let typeOnly = Boolean(m[2])
    const clause = (m[3] || '').trim()
    const inner = clause.match(/^\{([\s\S]*)\}\s*from$/)
    if (!typeOnly && inner) {
      const names = inner[1].split(',').map((x) => x.trim()).filter(Boolean)
      typeOnly = names.length > 0 && names.every((x) => x.startsWith('type '))
    }
    out.push({ spec: m[4], typeOnly })
  }
  return out
}

/** Resolve a specifier from `fromRel` inside `root`; null when it is a package. */
export function resolveSpec(root, fromRel, spec) {
  let base
  if (spec.startsWith('@/')) base = path.join('src/renderer/src', spec.slice(2))
  else if (spec.startsWith('#shared/')) base = path.join('src/shared', spec.slice(8))
  else if (spec.startsWith('.')) base = path.join(path.dirname(fromRel), spec)
  else return null
  base = base.split(path.sep).join('/')
  for (const ext of EXTS) {
    const rel = base + ext
    const full = path.join(root, rel)
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return rel
  }
  return { unresolved: base }
}

/**
 * Walk from `entries` (paths relative to `root`). `read(rel)` gives a file's text, so the same walk runs over
 * an Orca source tree or over the lift (where read() strips the provenance header).
 * Returns { files: Map<rel, 'runtime'|'type'>, packages: Map<pkg, Set<rel>>, unresolved: string[] }.
 */
export function closure(root, entries, read) {
  const role = new Map()
  const packages = new Map()
  const unresolved = []
  // runtime first: a file reached at runtime anywhere is runtime
  const visit = (start, runtimeOnly) => {
    const queue = [...start]
    const seen = new Set()
    while (queue.length) {
      const rel = queue.shift()
      if (seen.has(rel)) continue
      seen.add(rel)
      role.set(rel, runtimeOnly ? 'runtime' : role.get(rel) ?? 'type')
      for (const { spec, typeOnly } of importsOf(read(rel))) {
        if (runtimeOnly && typeOnly) continue
        const hit = resolveSpec(root, rel, spec)
        if (hit === null) {
          const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
          if (!packages.has(pkg)) packages.set(pkg, new Set())
          packages.get(pkg).add(rel)
        } else if (typeof hit === 'object') unresolved.push(`${rel} -> ${spec}`)
        else queue.push(hit)
      }
    }
  }
  visit(entries, true)
  visit(entries, false)
  return { files: role, packages, unresolved }
}
